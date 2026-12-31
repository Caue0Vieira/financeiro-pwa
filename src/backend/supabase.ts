import { createClient } from "@supabase/supabase-js";
import { encodeAvatar } from "./avatar";
import { supabaseNotices } from "./notices";
import { oneAtATime, registerBank, syncBanks, type TrackedBankConnections } from "./bankSync";
import { prepareReceipt } from "./receiptFile";
import { filterText, normalizeTags, tagTotals } from "../search";
import { addDays, currentMonth, shiftMonth, todayInSaoPaulo } from "../date";
import { spendingWindow, summarizeSpending } from "./spending";
import { autoRecordDate, chargeDate, chargeInvoiceMonth } from "../recurring";
import { normalizePreferences } from "../notices";
import { summaryFrom } from "../summary";
import { buildInvoices, cardDaysOf, invoicesToPay, loadBills, loadInvoices, loadProjected, pendingCardCharges, readBills, withBankGap, type DateOverride } from "./invoices";
import { investmentFromRow, keptRatesSince, loadHistory, loadMarketData, loadMovements, loadPerformance, noMarketData, ratesNeededSince, redeemedRecently, withAnalysis } from "./investmentData";
import { detectAnnualPlans, detectSubscriptions, lookbackDays, sortSubscriptions, type ChargeGroup } from "../subscriptions";
import { detectedInMonth, detectSeries, linkedRules, withoutPaid } from "../detected";
import { moneyInPots } from "../netWorth";
import { monthBudget } from "../budget";
import { loadPastEntries } from "./history";
import { endSession } from "../frontend/signOut";
import { deviceStore } from "./lastPanel";
import { errorColumns, itemColumns, matchColumns, notMigrated, panelExtras, type BankNumbers, type ErrorRow, type LinkRow, type PanelDashboard, type PanelService } from "./panel";
import { readStoredSession, sessionKeyFor } from "./storedSession";
import { sendingFetch } from "../update";
import type {
  Account,
  Assistant,
  PluggyApp,
  Entry,
  Action,
  PushNotifications,
  Summaries,
  MonthlySummary,
  SubscriptionDetector,
  ChargeStore,
  ChargeAnswer,
  ForeignCharge,
  Receipts,
  Recurrence,
  PasswordSetup,
  Session,
  SavingsTarget,
  Valuation,
} from "../contracts";

const first = (month: string) => `${month.slice(0, 7)}-01`;
const monthEnd = (month: string) => {
  const [y, m] = month.slice(0, 7).split("-").map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
};
const entry = (r: any): Entry => ({
  id: r.id,
  date: r.occurred_on,
  description: r.description,
  amount: Number(r.amount_cents),
  kind: r.kind,
  category: r.category,
  status: r.status === "planned" ? "planned" : "confirmed",
  source:
    (
      {
        csv: "statement",
        ofx: "statement",
        recurring: "recurrence",
        settlement: "invoice",
      } as Record<string, Entry["source"]>
    )[r.source] ?? r.source,
  accountId: r.account_id ?? undefined,
  cardId: r.card_id ?? undefined,
  recurrenceId: r.recurring_rule_id ?? undefined,
  installmentNumber: r.installment_number ?? undefined,
  installmentCount: r.installment_count ?? undefined,
  invoiceMonth: r.invoice_month?.slice(0, 7),
  ...(r.bill_id && { billId: r.bill_id }),
  ...(r.bank_fee && { bankFee: r.bank_fee }),
  allocatedAmount:
    r.allocated_amount_cents == null
      ? undefined
      : Number(r.allocated_amount_cents),
  tags: r.tags ?? [],
});
const fail = (error: any) => {
  if (error) throw error;
};

const recurrence = (r: {
  id: string; description: string; amount_cents: number | string; kind: Recurrence["kind"];
  category: string; starts_on: string; day_of_month: number; ends_on: string | null;
  card_id: string | null; auto_record?: boolean;
}): Recurrence => ({
  id: r.id, description: r.description, amount: Number(r.amount_cents), kind: r.kind,
  category: r.category, startMonth: r.starts_on.slice(0, 7), day: r.day_of_month,
  endMonth: r.ends_on?.slice(0, 7), cardId: r.card_id ?? undefined, autoRecord: r.auto_record === true,
});

/** The accounts and cards whose history from the bank came in part. */
const historyIncomplete = (rows: { account_id: string | null; card_id?: string | null; history_incomplete?: boolean }[], id: string) =>
  rows.some((row) => row.history_incomplete && (row.account_id === id || row.card_id === id)) && { historyIncomplete: true };

/** One connection's money set aside, as the bank_reserves view adds it up (absent until its migration). */
type ReserveRow = {
  item_id: string; account_id: string | null; total_cents: number | string | null; counted_cents: number | string | null;
  reserved_at: string | null; missing: boolean;
  stale: boolean; arrived_on: string | null; arrived_cents: number | string | null;
};

function withReserve(account: Account, rows: ReserveRow[]): Account {
  const told = rows.filter((row) => row.account_id === account.id && row.total_cents != null);
  if (!told.length) return account;
  // The oldest date of the parts: the sum is only as fresh as that.
  const at = told.map((row) => row.reserved_at).filter((x): x is string => !!x).sort()[0];
  return {
    ...account,
    reserve: {
      cents: told.reduce((sum, row) => sum + Number(row.total_cents), 0),
      counted: told.reduce((sum, row) => sum + Number(row.counted_cents), 0),
      ...(at && { at }),
      ...(told.some((row) => row.stale) && { stale: true }),
    },
  };
}

/** Adds the balance Open Finance reported for the bank account(s) linked to this app account. */
function withBankBalance(
  account: Account,
  rows: { account_id: string | null; balance_cents: number | string | null; balance_synced_at: string | null }[],
): Account {
  const linked = rows.filter((row) => row.account_id === account.id && row.balance_cents != null);
  if (!linked.length) return account;
  const synced = linked.map((row) => row.balance_synced_at).filter((x): x is string => !!x).sort().at(-1);
  return {
    ...account,
    balance: linked.reduce((sum, row) => sum + Number(row.balance_cents), 0),
    ...(synced && { balanceSyncedAt: synced }),
  };
}

const passwordSetupKey = "nitido-password-setup";

/** type=invite|recovery (or an error) in the hash of a link from Supabase Auth. */
function readAuthLink(): { setup: PasswordSetup | null; error: string | null } {
  if (typeof location === "undefined") return { setup: null, error: null };
  const params = new URLSearchParams(location.hash.slice(1));
  const type = params.get("type");
  const setup = type === "invite" || type === "recovery" ? type : null;
  let error: string | null = null;
  if (params.get("error")) {
    error = params.get("error_code") === "otp_expired"
      ? "Este link expirou ou já foi usado. Peça um novo a quem te convidou."
      : "Não foi possível abrir este link. Peça um novo a quem te convidou.";
    history.replaceState(null, "", location.pathname + location.search);
  }
  return { setup, error };
}

export function createSupabaseService(
  url: string,
  key: string,
): PanelService & { storedSession(): Session | null } {
  // Read before createClient consumes the hash: an invite or reset link must end with a password.
  const link = readAuthLink();
  if (link.setup) sessionStorage.setItem(passwordSetupKey, link.setup);
  let linkError = link.error;
  const sessionKey = sessionKeyFor(url);
  const db = createClient(url, key, { auth: { storageKey: sessionKey }, global: { fetch: sendingFetch } });
  let avatarCache: { path: string; url: string; expires: number } | undefined;
  const user = async () => {
    const { data, error } = await db.auth.getUser();
    fail(error);
    if (!data.user) throw new Error("Sessão encerrada");
    return data.user;
  };
  const upsert = async (table: string, row: Record<string, unknown>) => {
    const { error } = await db.from(table).upsert(row);
    fail(error);
  };
  const remove = async (table: string, id: string) => {
    const { data, error } = await db
      .from(table)
      .delete()
      .eq("id", id)
      .select("id");
    fail(error);
    if (!data?.length)
      throw new Error("Não foi possível excluir este registro.");
  };
  const session = async (): Promise<Session | null> => {
    const { data, error } = await db.auth.getSession();
    fail(error);
    return data.session?.user.email ? { id: data.session.user.id, email: data.session.user.email } : null;
  };
  /** Calls the Worker's /api with the session token; the Pluggy secrets stay on the server. */
  const api = async <T>(path: string, method = "POST", body?: unknown): Promise<T> => {
    const { data } = await db.auth.getSession();
    if (!data.session) throw new Error("Sessão encerrada");
    const response = await sendingFetch(path.startsWith("/") ? path : `/api/pluggy/${path}`, {
      method,
      headers: { authorization: `Bearer ${data.session.access_token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error ?? "Não foi possível falar com o servidor.");
    return result as T;
  };
  const syncConnection = (itemId: string) =>
    api<{ inserted: number; warning?: string; partial?: boolean }>(`items/${encodeURIComponent(itemId)}/sync`);
  /**
   * One request per connection (a single Worker invocation can't import several banks at once),
   * all of them side by side. Kept here, not on the screen, which can be left while it goes.
   */
  const syncAll = oneAtATime(async (onProgress) => syncBanks(await bankConnections.list(), syncConnection, onProgress));
  let syncOwner: string | undefined;
  const recentFailures = () => db.from("sync_errors").select(errorColumns).order("created_at", { ascending: false }).limit(100);
  /** The day of the newest entry each connection has from its bank. A read that fails says nothing. */
  async function lastBankEntries(links: { item_id?: string | null; account_id?: string | null; card_id?: string | null }[]) {
    const found = new Map<string, string>();
    await Promise.all([...new Set(links.map((link) => link.item_id))].map(async (item) => {
      const mine = links.filter((link) => item && link.item_id === item);
      const parts = (["account_id", "card_id"] as const).flatMap((column) => {
        const ids = mine.flatMap((link) => link[column] ?? []);
        return ids.length ? [`${column}.in.(${ids.join(",")})`] : [];
      });
      if (!parts.length) return;
      // Up to today: installments announced for later days are not entries that came.
      const { data } = await db.from("transactions").select("occurred_on").eq("source", "pluggy").eq("status", "confirmed")
        .lte("occurred_on", todayInSaoPaulo()).or(parts.join(",")).order("occurred_on", { ascending: false }).limit(1);
      if (data?.[0]) found.set(item!, String(data[0].occurred_on).slice(0, 10));
    }));
    return found;
  }
  const bankConnections: TrackedBankConnections = {
    app: () => api("app", "GET"),
    saveApp: (clientId, clientSecret) => api<{ own: PluggyApp }>("app", "PUT", { clientId, clientSecret }).then((r) => r.own),
    removeApp: () => api<void>("app", "DELETE"),
    webhookUrl: () => api<{ url: string }>("app/webhook-token", "POST").then((r) => r.url),
    storedWebhookUrl: () => api<{ url: string }>("app/webhook-url", "GET").then((r) => r.url),
    async list() {
      const columns = "item_id, connector_name, status, last_synced_at, own_app";
      let { data, error }: { data: any[] | null; error: any } = await db.from("pluggy_items").select(`${columns}, investments_status, bank_updated_at`).order("created_at");
      // Before the bank_numbers and investments_pluggy migrations these columns don't exist.
      if (error) ({ data, error } = await db.from("pluggy_items").select(`${columns}, investments_status`).order("created_at"));
      if (error) ({ data, error } = await db.from("pluggy_items").select(columns).order("created_at"));
      fail(error);
      // Only a warning line: a missing table or a failed read never hides the connections.
      const [failed, links] = await Promise.all([recentFailures(), db.from("pluggy_accounts").select("item_id, account_id, card_id")]);
      const failures = (failed.data ?? []) as ErrorRow[];
      const entries = await lastBankEntries(links.data ?? []);
      return ((data ?? []) as any[]).map((x) => {
        const problem = failures.find((row) => row.item_id === x.item_id);
        return {
          itemId: x.item_id, bank: x.connector_name, status: x.status, lastSyncedAt: x.last_synced_at, ownApp: Boolean(x.own_app),
          investments: x.investments_status ?? null, bankUpdatedAt: x.bank_updated_at ?? null,
          lastEntryOn: entries.get(x.item_id) ?? null,
          lastProblem: problem ? { at: problem.created_at, stage: problem.stage, code: problem.code } : null,
        };
      });
    },
    // Linking imports too: while it goes, "Sincronizar" waits for it.
    // Marked as a link: who joins it through "Sincronizar" is told a bank was linked, not that all synced.
    register: (itemId) => syncAll.follow(registerBank(
      () => api<{ inserted: number; warning?: string; partial?: boolean }>("items", "POST", { itemId }),
      // Saved as Pluggy writes it, in lowercase; the pasted id may not be.
      () => syncConnection(itemId.toLowerCase()),
    ).then((result) => ({ ...result, linked: true }))),
    sync: syncAll.start,
    running: syncAll.running,
    remove: (itemId) => api<void>(`items/${encodeURIComponent(itemId)}`, "DELETE"),
  };
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const { error } = await db.rpc(name, args);
    fail(error);
  };
  const bankNumbers: BankNumbers = {
    acceptMatch: (id) => rpc("accept_bank_match", { p_id: id }),
    rejectMatch: (id) => rpc("reject_bank_match", { p_id: id }),
    confirmClosingDay: (cardId, day) => rpc("confirm_card_closing_day", { p_card: cardId, p_closing_day: day }),
    async syncBank(itemId) {
      const { warning: said } = await syncBanks([{ itemId, bank: "o banco" }], syncConnection);
      const warning = said?.replace(/^o banco: /, "");
      const { data, error } = await db.from("pluggy_items").select("stale_products").eq("item_id", itemId).maybeSingle();
      // Before the migration there is nothing to say about what is missing.
      return { stale: error ? [] : data?.stale_products ?? [], ...(warning && { warning }) };
    },
    async charges(year) {
      const [bills, marked] = await Promise.all([
        loadBills(db),
        // A purchase of the end of last year can sit on an invoice of this one.
        db.from("transactions").select("*").not("bank_fee", "is", null).neq("status", "review")
          .gte("occurred_on", `${Number(year) - 1}-11-01`).lte("occurred_on", `${year}-12-31`),
      ]);
      // Before the migration the bank marked nothing.
      if (marked.error && !notMigrated(marked.error)) throw marked.error;
      return {
        bills: (bills ?? []).filter((bill) => bill.month.startsWith(year)),
        entries: (marked.data ?? []).map(entry).filter((item) => (item.invoiceMonth ?? item.date).startsWith(year)),
      };
    },
  };
  /** Streams the Worker's /api/chat answer (plain text) into `onText`. */
  const assistant: Assistant = {
    async ask(question, context, history, onText, options) {
      const { data } = await db.auth.getSession();
      if (!data.session) throw new Error("Sessão encerrada");
      const response = await sendingFetch("/api/chat", {
        method: "POST",
        headers: { authorization: `Bearer ${data.session.access_token}`, "content-type": "application/json" },
        body: JSON.stringify({ question, context, history, ...options }),
      });
      if (!response.ok || !response.body) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error ?? "O Nix não respondeu. Tente de novo.");
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let answer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        answer += value;
        onText(value);
      }
      return answer;
    },
  };
  /** Each device writes its own subscription (RLS); the Worker sends from the cron. */
  const push: PushNotifications = {
    async publicKey() {
      const response = await fetch("/api/push/key").catch(() => null);
      if (!response?.ok) return null;
      const { publicKey } = await response.json().catch(() => ({}));
      return typeof publicKey === "string" && publicKey ? publicKey : null;
    },
    async preferences(endpoint, signal) {
      const query = db.from("push_subscriptions").select("preferences").eq("endpoint", endpoint);
      if (signal) query.abortSignal(signal);
      const { data, error } = await query.maybeSingle();
      fail(error);
      return data ? normalizePreferences(data.preferences) : null;
    },
    async save({ endpoint, p256dh, auth }, preferences, signal) {
      const query = db.from("push_subscriptions").upsert(
        { endpoint, p256dh, auth, preferences, user_agent: navigator.userAgent.slice(0, 300) },
        { onConflict: "endpoint" },
      );
      if (signal) query.abortSignal(signal);
      const { error } = await query;
      fail(error);
    },
    async update(endpoint, preferences, signal) {
      const query = db.from("push_subscriptions").update({ preferences }).eq("endpoint", endpoint).select("endpoint");
      if (signal) query.abortSignal(signal);
      const { data, error } = await query;
      fail(error);
      if (!data?.length) throw new Error("");
    },
    async remove(endpoint, signal) {
      const query = db.from("push_subscriptions").delete().eq("endpoint", endpoint);
      if (signal) query.abortSignal(signal);
      const { error } = await query;
      fail(error);
    },
    test: (endpoint) => api<void>("/api/push/test", "POST", { endpoint }),
  };
  const summaryColumns = "month, numbers, text, dismissed_at";
  const summaries: Summaries = {
    async list() {
      const { data, error } = await db.from("monthly_summaries").select(summaryColumns).order("month", { ascending: false }).limit(24);
      fail(error);
      return (data ?? []).map(summaryFrom);
    },
    async dismiss(month) {
      const { error } = await db.from("monthly_summaries").update({ dismissed_at: new Date().toISOString() }).eq("month", first(month));
      fail(error);
    },
    generate: () => api<{ summary: MonthlySummary | null }>("/api/summary").then((result) => result.summary),
  };
  const subscriptions: SubscriptionDetector = {
    async list() {
      const today = todayInSaoPaulo();
      const since = addDays(today, -lookbackDays);
      const [charges, decisions, plans] = await Promise.all([
        db.rpc("subscription_charges", { p_since: since }),
        db.from("subscription_decisions").select("merchant_key, status, updated_at"),
        // First installment of 12x purchases: yearly plans like Duo Gourmet.
        db.from("transactions").select("description, category, occurred_on, amount_cents, installment_count")
          .eq("kind", "expense").eq("installment_number", 1).eq("installment_count", 12).gte("occurred_on", since).limit(200),
      ]);
      fail(charges.error);
      fail(decisions.error);
      const rows = decisions.data ?? [];
      const decided = new Map(rows.map((row) => [row.merchant_key as string, row.status]));
      const cancelledOn = new Map(rows.filter((row) => row.status === "cancelled")
        .map((row) => [row.merchant_key as string, String(row.updated_at).slice(0, 10)]));
      const installmentPlans = (plans.error ? [] : plans.data ?? []).map((row) => ({
        description: row.description, category: row.category, date: row.occurred_on,
        amount: -Number(row.amount_cents), count: row.installment_count,
      }));
      return sortSubscriptions([
        ...detectSubscriptions((charges.data ?? []) as ChargeGroup[], decided, today, cancelledOn),
        ...detectAnnualPlans(installmentPlans, decided, today, cancelledOn),
      ]);
    },
    async decide(key, status) {
      if (!status) {
        const { error } = await db.from("subscription_decisions").delete().eq("merchant_key", key);
        fail(error);
        return;
      }
      const u = await user();
      const { error } = await db.from("subscription_decisions").upsert(
        { user_id: u.id, merchant_key: key, status, updated_at: new Date().toISOString() },
        { onConflict: "user_id,merchant_key" },
      );
      fail(error);
    },
  };
  // Before the migration there is no table: the screen opens with nothing kept.
  const absent = (error: { code?: string } | null) => ["42P01", "PGRST205"].includes(error?.code ?? "");
  const charges: ChargeStore = {
    async load() {
      const [answers, abroad] = await Promise.all([
        db.from("charge_answers").select("key, answer").limit(1000),
        // The newest first: when there are more than the limit, the recent ones are those asked about.
        db.from("foreign_charges").select("external_id, currency, amount_cents")
          .gte("occurred_on", addDays(todayInSaoPaulo(), -60)).order("occurred_on", { ascending: false }).order("external_id").limit(200),
      ]);
      if (!absent(answers.error)) fail(answers.error);
      if (!absent(abroad.error)) fail(abroad.error);
      const rows = (abroad.data ?? []) as { external_id: string; currency: string; amount_cents: number | string }[];
      let foreign: ForeignCharge[] = [];
      if (rows.length) {
        const found = await db.from("transactions").select("id, external_id").in("external_id", rows.map((row) => row.external_id));
        fail(found.error);
        const byId = new Map(rows.map((row) => [row.external_id, row]));
        foreign = ((found.data ?? []) as { id: string; external_id: string }[]).map((row) => {
          const item = byId.get(row.external_id)!;
          return { entryId: row.id, currency: item.currency, amount: Number(item.amount_cents) };
        });
      }
      return {
        answers: ((answers.data ?? []) as { key: string; answer: ChargeAnswer }[]).map((row): [string, ChargeAnswer] => [row.key, row.answer]),
        foreign,
        saves: !answers.error,
      };
    },
    async answer(key, answer) {
      if (!answer) {
        fail((await db.from("charge_answers").delete().eq("key", key)).error);
        return;
      }
      const u = await user();
      fail((await db.from("charge_answers").upsert(
        { user_id: u.id, key, answer, updated_at: new Date().toISOString() },
        { onConflict: "user_id,key" },
      )).error);
    },
  };
  /** Files in the private "receipts" bucket under the user's id; links last an hour. */
  type ReceiptRow = { id: string; path: string; thumb_path: string | null; name: string; content_type: string; size_bytes: number; created_at: string };
  const receiptColumns = "id, path, thumb_path, name, content_type, size_bytes, created_at";
  const signed = async (rows: ReceiptRow[]) => {
    if (!rows.length) return [];
    const paths = rows.flatMap((row) => [row.path, ...(row.thumb_path ? [row.thumb_path] : [])]);
    const { data, error } = await db.storage.from("receipts").createSignedUrls(paths, 3600);
    fail(error);
    const link = new Map((data ?? []).map((item) => [item.path, item.signedUrl ?? undefined]));
    return rows.map((row) => ({
      id: row.id, name: row.name, contentType: row.content_type, size: row.size_bytes, createdAt: row.created_at,
      url: link.get(row.path) ?? "", thumbnailUrl: row.thumb_path ? link.get(row.thumb_path) : undefined,
    }));
  };
  const receiptPaths = async (column: "id" | "transaction_id", value: string) => {
    const { data, error } = await db.from("receipts").select("path, thumb_path").eq(column, value);
    // Without the receipts migration there is nothing to remove.
    return error ? [] : (data ?? []).flatMap((row) => [row.path, ...(row.thumb_path ? [row.thumb_path] : [])]);
  };
  const removeReceiptFiles = async (column: "id" | "transaction_id", value: string) => {
    const paths = await receiptPaths(column, value);
    if (paths.length) await db.storage.from("receipts").remove(paths);
  };
  const receipts: Receipts = {
    async list(entryId) {
      const { data, error } = await db.from("receipts").select(receiptColumns).eq("transaction_id", entryId).order("created_at");
      fail(error);
      return signed((data ?? []) as ReceiptRow[]);
    },
    async add(entryId, file) {
      const u = await user();
      const prepared = await prepareReceipt(file);
      const folder = `${u.id}/${entryId}/${crypto.randomUUID()}`;
      const path = `${folder}.${prepared.contentType === "application/pdf" ? "pdf" : "jpg"}`;
      const thumbPath = prepared.thumb ? `${folder}-miniatura.jpg` : null;
      const uploaded = await db.storage.from("receipts").upload(path, prepared.main, { contentType: prepared.contentType });
      fail(uploaded.error);
      if (prepared.thumb && thumbPath) {
        const thumb = await db.storage.from("receipts").upload(thumbPath, prepared.thumb, { contentType: "image/jpeg" });
        fail(thumb.error);
      }
      const { data, error } = await db.from("receipts").insert({
        transaction_id: entryId, path, thumb_path: thumbPath, name: prepared.name,
        content_type: prepared.contentType, size_bytes: prepared.main.size,
      }).select(receiptColumns).single();
      if (error) {
        await db.storage.from("receipts").remove([path, ...(thumbPath ? [thumbPath] : [])]);
        fail(error);
      }
      return (await signed([data as ReceiptRow]))[0];
    },
    async remove(id) {
      await removeReceiptFiles("id", id);
      const { error } = await db.from("receipts").delete().eq("id", id);
      fail(error);
    },
  };
  return {
    session,
    storedSession: () => readStoredSession(deviceStore(), sessionKey),
    bankConnections,
    bankNumbers,
    assistant,
    push,
    summaries,
    subscriptions,
    charges,
    receipts,
    notices: supabaseNotices(db),
    onSessionChange(listener) {
      const { data } = db.auth.onAuthStateChange((event, s) => {
        if (event === "PASSWORD_RECOVERY") sessionStorage.setItem(passwordSetupKey, "recovery");
        if (event === "SIGNED_OUT") sessionStorage.removeItem(passwordSetupKey);
        if (s?.user.id !== syncOwner) {
          syncOwner = s?.user.id;
          syncAll.reset();
        }
        listener(s?.user.email ? { id: s.user.id, email: s.user.email } : null);
      });
      return () => data.subscription.unsubscribe();
    },
    async signIn(email, password) {
      const { error } = await db.auth.signInWithPassword({ email, password });
      fail(error);
    },
    async signOut() {
      // Slow server, offline or error: still forget the session on this device. supabase-js can be
      // stuck renewing an expired token without internet, so the stored copy is removed by hand too.
      await Promise.race([
        endSession(() => db.auth.signOut(), () => db.auth.signOut({ scope: "local" })),
        new Promise((resolve) => setTimeout(resolve, 8000)),
      ]);
      try { deviceStore()?.removeItem(sessionKey); } catch { /* storage blocked: nothing was kept */ }
      avatarCache = undefined;
    },
    account: {
      isAdmin: () => api<{ admin: boolean }>("/api/account", "GET").then((r) => r.admin),
      invite: (email) => api("/api/account/invite", "POST", { email }),
      async remove(password) {
        await api<void>("/api/account", "DELETE", { password });
        sessionStorage.removeItem(passwordSetupKey);
        await db.auth.signOut({ scope: "local" }).catch(() => undefined);
        avatarCache = undefined;
      },
    },
    async requestPasswordReset(email) {
      const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: location.origin });
      fail(error);
    },
    pendingPassword() {
      const value = sessionStorage.getItem(passwordSetupKey);
      return value === "invite" || value === "recovery" ? value : null;
    },
    async setNewPassword(password) {
      const { error } = await db.auth.updateUser({ password });
      fail(error);
      sessionStorage.removeItem(passwordSetupKey);
    },
    authLinkError() {
      const message = linkError;
      linkError = null;
      return message;
    },
    async changePassword(current, next) {
      const u = await user();
      if (!u.email) throw new Error("E-mail indisponível");
      const { error: e } = await db.auth.signInWithPassword({
        email: u.email,
        password: current,
      });
      fail(e);
      const { error } = await db.auth.updateUser({ password: next });
      fail(error);
    },
    async saveProfile(name, avatar, signal) {
      const u = await user();
      const current = db
        .from("profiles")
        .select("user_id,avatar_path")
        .eq("user_id", u.id);
      if (signal) current.abortSignal(signal);
      const { data: existing, error: readError } = await current.maybeSingle();
      fail(readError);
      let avatar_path: string | null | undefined;
      if (avatar) {
        const photo = await encodeAvatar(avatar);
        avatar_path = `${u.id}/${crypto.randomUUID()}.jpg`;
        const { error } = await db.storage
          .from("avatars")
          .upload(avatar_path, photo, {
            contentType: "image/jpeg",
          });
        fail(error);
      } else if (avatar === null) {
        if (existing?.avatar_path) {
          const { error } = await db.storage
            .from("avatars")
            .remove([existing.avatar_path]);
          fail(error);
        }
        avatar_path = null;
      }
      const row: Record<string, unknown> = {};
      if (name !== undefined) row.name = name;
      if (avatar_path !== undefined) row.avatar_path = avatar_path;
      // Nothing is written after the screen gave up waiting.
      signal?.throwIfAborted();
      const write = existing
        ? db.from("profiles").update(row).eq("user_id", u.id)
        : db.from("profiles").insert({ user_id: u.id, ...row });
      if (signal) write.abortSignal(signal);
      const result = await write;
      if (result.error) {
        if (avatar_path) await db.storage.from("avatars").remove([avatar_path]);
        fail(result.error);
      }
      if (avatar_path && existing?.avatar_path) {
        await db.storage.from("avatars").remove([existing.avatar_path]);
      }
      avatarCache = undefined;
    },
    async history(month, offset, limit) {
      const { data, error } = await db
        .from("transactions")
        .select("*")
        .gte("occurred_on", first(month))
        .lt("occurred_on", monthEnd(month))
        .neq("status", "review")
        .order("occurred_on", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + limit - 1);
      fail(error);
      return (data ?? []).map(entry);
    },
    async entries(from, to) {
      const rows: Entry[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await db.from("transactions").select("*")
          .gte("occurred_on", from).lte("occurred_on", to).neq("status", "review")
          .order("occurred_on").order("id").range(offset, offset + 999);
        fail(error);
        rows.push(...(data ?? []).map(entry));
        if ((data?.length ?? 0) < 1000) return rows;
      }
    },
    async search(filters, limit = 200) {
      let query = db.from("transactions").select("*").neq("status", "review")
        .order("occurred_on", { ascending: false }).order("id", { ascending: false }).limit(limit);
      const text = filterText(filters.text ?? "");
      if (filters.status) query = query.eq("status", filters.status);
      if (text) query = query.or(`description.ilike."*${text}*",category.ilike."*${text}*"`);
      // The value range applies to the amount whatever its sign (expenses are negative).
      if (filters.min || filters.max) {
        const min = filters.min ?? 0;
        const max = filters.max ?? 100_000_000_00;
        query = query.or(`and(amount_cents.gte.${min},amount_cents.lte.${max}),and(amount_cents.gte.${-max},amount_cents.lte.${-min})`);
      }
      if (filters.from) query = query.gte("occurred_on", filters.from);
      if (filters.to) query = query.lte("occurred_on", filters.to);
      if (filters.source?.startsWith("card:")) query = query.eq("card_id", filters.source.slice(5));
      if (filters.source?.startsWith("account:")) query = query.eq("account_id", filters.source.slice(8));
      const category = filterText(filters.category ?? "");
      if (category) query = query.ilike("category", category);
      if (filters.tag) query = query.contains("tags", [filters.tag]);
      const { data, error } = await query;
      fail(error);
      return (data ?? []).map(entry);
    },
    async tags() {
      const { data, error } = await db.from("transactions").select("tags").neq("tags", "{}").limit(2000);
      // Until the tags migration is applied there are none.
      if (error) return [];
      return [...new Set((data ?? []).flatMap((row) => row.tags as string[]))].sort((a, b) => a.localeCompare(b, "pt-BR"));
    },
    async confirmImport(payload) {
      const { data, error } = await db.rpc("import_transactions", {
        p_payload: {
          ...payload,
          month: payload.month ? first(payload.month) : null,
        },
      });
      fail(error);
      // Workers AI classifies what arrived as "Sem categoria"; the import does not wait for it.
      if (data?.inserted) void api("/api/categorize").catch(() => undefined);
      return data;
    },
    async expenseRecurrences(month) {
      const { data, error } = await db.from("recurring_rules")
        .select("id, description, amount_cents, kind, category, starts_on, day_of_month, ends_on, card_id, auto_record")
        .eq("kind", "expense").or(`ends_on.is.null,ends_on.gte.${first(month)}`);
      fail(error);
      return (data ?? []).map(recurrence);
    },
    async investmentMovements(from, to) {
      const movements = [];
      const size = 500;
      for (let offset = 0; offset < 5_000; offset += size) {
        const { data, error } = await db.from("investment_movements")
          .select("*").gte("occurred_on", from).lte("occurred_on", to)
          .order("occurred_on", { ascending: false }).order("id", { ascending: false }).range(offset, offset + size - 1);
        fail(error);
        const page = data ?? [];
        movements.push(...page.map((row) => ({
          id: row.id as string, investmentId: row.investment_id as string, date: row.occurred_on as string,
          kind: row.kind as "contribution" | "withdrawal" | "distribution", amount: Number(row.amount_cents),
          source: row.source === "pluggy" ? "pluggy" as const : "manual" as const,
        })));
        if (page.length < size) return movements;
      }
      throw new Error("Há muitas movimentações nesse período. Consulte um intervalo menor.");
    },
    investmentPerformance: () => loadPerformance(db),
    investmentHistory: () => loadHistory(db),
    async investmentPlan() {
      const { data, error } = await db.from("investment_plans")
        .select("objective,horizon_months,risk,stock_pct,fund_pct,fixed_income_pct,watchlist").maybeSingle();
      fail(error);
      return data ? {
        objective: data.objective, horizonMonths: data.horizon_months, risk: data.risk,
        allocation: { stock: data.stock_pct, fund: data.fund_pct, fixed_income: data.fixed_income_pct },
        watchlist: data.watchlist,
      } : null;
    },
    async mutate(action: Action) {
      switch (action.type) {
        case "saveEntry": {
          const e = action.entry;
          const row = {
            occurred_on: e.date,
            description: e.description,
            amount_cents: e.amount,
            kind: e.kind,
            category: e.category,
            status: e.status,
            account_id: e.accountId ?? null,
            card_id: e.cardId ?? null,
            recurring_rule_id: e.recurrenceId ?? null,
            invoice_month: e.invoiceMonth ? first(e.invoiceMonth) : null,
            ...(e.tags !== undefined && { tags: normalizeTags(e.tags) }),
          };
          if (action.proposalId) {
            const { error } = await db.from("transactions").upsert({
              ...row, id: action.proposalId, source: "manual",
            }, { onConflict: "id", ignoreDuplicates: true });
            fail(error);
          } else if (e.id && !e.id.startsWith("recurrence:")) {
            const { data, error } = await db
              .from("transactions")
              .update(row)
              .eq("id", e.id)
              .select("id");
            fail(error);
            if (!data?.length)
              throw new Error("Não foi possível alterar este lançamento.");
          } else {
            const { error } = await db.from("transactions").insert({
              ...row,
              source: e.recurrenceId ? "recurring" : "manual",
            });
            fail(error);
          }
          break;
        }
        case "deleteEntry":
          if (action.plannedExpenseOnly) {
            const paths = await receiptPaths("transaction_id", action.id);
            let query = db.from("transactions").delete().eq("id", action.id)
              .eq("status", "planned").eq("source", "manual").eq("kind", "expense")
              .is("recurring_rule_id", null).is("installment_count", null);
            if (action.expected) query = query.eq("occurred_on", action.expected.date)
              .eq("description", action.expected.description).eq("amount_cents", action.expected.amount);
            const { data, error } = await query.select("id").maybeSingle();
            fail(error);
            if (!data) throw new Error("O lançamento previsto não está mais disponível.");
            if (paths.length) await db.storage.from("receipts").remove(paths);
            break;
          }
          // A recognised bank entry first gives back what it replaced, so its receipts and files stay.
          {
            const matched = await db.from("bank_matches").select("id").eq("transaction_id", action.id).eq("status", "applied").eq("kind", "recurrence");
            // Without the migration there is nothing recognised to give back.
            if (!notMigrated(matched.error)) fail(matched.error);
            for (const { id } of matched.data ?? []) fail((await db.rpc("reject_bank_match", { p_id: id })).error);
          }
          // The rows go with the entry (on delete cascade); the files in storage are removed here.
          await removeReceiptFiles("transaction_id", action.id);
          await remove("transactions", action.id);
          break;
        case "saveAccount":
          await upsert("accounts", { ...action.account });
          break;
        case "saveCard": {
          const { id, name, bank, dueDay, closingDay } = action.card;
          const card = { p_id: id ?? null, p_name: name, p_bank: bank ?? null, p_due_day: dueDay };
          let { error } = await db.rpc("save_card", { ...card, p_closing_day: closingDay });
          // PGRST202: the invoice_dates migration (closing day) is not applied yet.
          if (error?.code === "PGRST202") ({ error } = await db.rpc("save_card", card));
          fail(error);
          if (id && action.card.design !== undefined) {
            const saved = await db.from("cards").update({ design: action.card.design }).eq("id", id);
            // PGRST204: the card_design migration is not applied yet; keep the standard model.
            if (saved.error?.code !== "PGRST204") fail(saved.error);
          }
          break;
        }
        case "archiveCard": {
          const { data, error } = await db.from("cards")
            .update({ archived: true })
            .eq("id", action.id)
            .select("id")
            .maybeSingle();
          fail(error);
          if (!data) throw new Error("Cartão não encontrado.");
          break;
        }
        case "saveInvestment": {
          const x = action.investment;
          await upsert("investments", {
            ...(x.id ? { id: x.id } : {}),
            name: x.name,
            institution: x.institution,
            contributed_cents: x.contributed,
            value_cents: x.value,
            as_of: x.updatedOn,
            ...(x.assetClass !== undefined && { asset_class: x.assetClass }),
            ...(x.assetCode !== undefined && { asset_code: x.assetCode }),
            ...(x.maturesOn !== undefined && { matures_on: x.maturesOn }),
            ...(x.liquidityDays !== undefined && { liquidity_days: x.liquidityDays }),
          });
          break;
        }
        case "deleteInvestment":
          await remove("investments", action.id);
          break;
        case "confirmInvestmentRedeemed":
          fail((await db.rpc("confirm_investment_redeemed", { p_id: action.id })).error);
          break;
        case "undoInvestmentRedeemed": {
          const { error } = await db.rpc("undo_investment_redeemed", { p_id: action.id });
          // CT001: the database refuses with the reason (another position took its place). Thrown as
          // an Error so that the screen shows it.
          if (error?.code === "CT001") throw Object.assign(new Error(error.message), { code: error.code });
          fail(error);
          break;
        }
        case "saveInvestmentMovement": {
          const movement = action.movement;
          const { error } = await db.from("investment_movements").upsert({
            id: movement.id, investment_id: movement.investmentId, occurred_on: movement.date,
            kind: movement.kind, amount_cents: movement.amount,
          }, { onConflict: "id", ignoreDuplicates: true });
          fail(error);
          break;
        }
        case "deleteInvestmentMovement":
          await remove("investment_movements", action.id);
          break;
        case "saveInvestmentPlan": {
          const u = await user();
          const { plan } = action;
          await upsert("investment_plans", {
            user_id: u.id, objective: plan.objective, horizon_months: plan.horizonMonths, risk: plan.risk,
            stock_pct: plan.allocation.stock, fund_pct: plan.allocation.fund,
            fixed_income_pct: plan.allocation.fixed_income, watchlist: plan.watchlist,
          });
          break;
        }
        case "saveGoal": {
          const u = await user();
          await upsert("monthly_goals", {
            user_id: u.id,
            month: first(action.month),
            amount_cents: action.amount,
          });
          break;
        }
        case "saveBudget": {
          const u = await user();
          await upsert("monthly_budgets", { user_id: u.id, month: first(action.month), amount_cents: action.amount });
          break;
        }
        case "saveTarget": {
          const { id, name, amount } = action.target;
          if (action.expected) {
            if (!id) throw new Error("Meta inválida.");
            const { data, error } = await db.from("savings_goals").update({ name, target_cents: amount })
              .eq("id", id).eq("name", action.expected.name).eq("target_cents", action.expected.amount)
              .select("id").maybeSingle();
            fail(error);
            if (!data) throw new Error("A meta mudou. Peça ao Nix uma nova proposta.");
            break;
          }
          await upsert("savings_goals", { ...(id ? { id } : {}), name, target_cents: amount });
          break;
        }
        case "deleteTarget":
          await remove("savings_goals", action.id);
          break;
        case "contributeTarget": {
          const { error } = await db.from("goal_contributions").insert({
            goal_id: action.id, amount_cents: action.amount, contributed_on: todayInSaoPaulo(),
          });
          fail(error);
          break;
        }
        case "savePlannedInstallments": {
          // One statement is atomic. Stable IDs make retries safe even if the response was lost.
          const { error } = await db.from("transactions").upsert(action.entries.map((entry) => ({
            id: entry.id, occurred_on: entry.date, description: entry.description, amount_cents: entry.amount,
            category: entry.category, kind: "expense", status: "planned", source: "manual",
          })), { onConflict: "id", ignoreDuplicates: true });
          fail(error);
          break;
        }
        case "addInstallments": {
          if (action.proposalId) {
            const { error } = await db.rpc("confirm_nix_creation", {
              p_proposal: action.proposalId, p_operation: "card_installments", p_payload: {
                card: action.cardId, description: action.description, category: action.category,
                total: -Math.abs(action.total), count: action.count, first: first(action.firstMonth),
              },
            });
            fail(error);
            break;
          }
          const { error } = await db.rpc("add_installments", {
            p_card: action.cardId,
            p_description: action.description,
            p_category: action.category,
            p_total: -Math.abs(action.total),
            p_count: action.count,
            p_first: first(action.firstMonth),
          });
          fail(error);
          break;
        }
        case "saveRecurrence": {
          const r = action.recurrence;
          if (action.proposalId) {
            const { error } = await db.rpc("confirm_nix_creation", {
              p_proposal: action.proposalId, p_operation: "recurrence",
              p_payload: { ...r, startMonth: first(r.startMonth), endMonth: null },
            });
            fail(error);
            break;
          }
          const { error } = await db.rpc("save_recurrence", {
            p_data: {
              ...r,
              startMonth: first(r.startMonth),
              endMonth: r.endMonth ? first(r.endMonth) : null,
            },
            p_effective: action.effectiveMonth
              ? first(action.effectiveMonth)
              : null,
          });
          fail(error);
          break;
        }
        case "endRecurrence": {
          const lastDay = addDays(first(action.endMonth), -1);
          let query = db
            .from("recurring_rules")
            .update({ ends_on: lastDay })
            .eq("id", action.id)
            .or(`ends_on.is.null,ends_on.gte.${lastDay}`);
          if (action.expected) {
            const expected = action.expected;
            query = query.eq("description", expected.description).eq("amount_cents", expected.amount)
              .gte("starts_on", first(expected.startMonth)).lt("starts_on", first(shiftMonth(expected.startMonth, 1)));
            query = expected.endMonth
              ? query.gte("ends_on", first(expected.endMonth)).lt("ends_on", first(shiftMonth(expected.endMonth, 1)))
              : query.is("ends_on", null);
          }
          const { data, error } = await query.select("id").maybeSingle();
          fail(error);
          if (!data) throw new Error("A recorrência já foi encerrada ou não está disponível.");
          break;
        }
        case "saveInvoiceDates": {
          const { cardId, month, closingDate, dueDate } = action;
          if (!closingDate && !dueDate) {
            const { error } = await db.from("card_invoice_dates").delete()
              .eq("card_id", cardId).eq("month", first(month));
            fail(error);
            break;
          }
          const u = await user();
          const { error } = await db.from("card_invoice_dates").upsert(
            { user_id: u.id, card_id: cardId, month: first(month), closing_on: closingDate, due_on: dueDate },
            { onConflict: "user_id,card_id,month" },
          );
          fail(error);
          break;
        }
        case "saveCategoryBudget": {
          const category = action.category.trim();
          if (action.amount > 0) {
            const u = await user();
            const { error } = await db.from("category_budgets").upsert(
              { user_id: u.id, category, amount_cents: action.amount },
              { onConflict: "user_id,category" },
            );
            fail(error);
          } else {
            const { error } = await db.from("category_budgets").delete().eq("category", category);
            fail(error);
          }
          break;
        }
        case "settleInvoice": {
          const { error } = await db.rpc("settle_invoice", {
            p_payment_id: action.paymentId,
            p_card_id: action.cardId,
            p_month: first(action.month),
            p_amount: action.amount,
          });
          fail(error);
          break;
        }
      }
    },
    async analysis(date, period) {
      const window = spendingWindow(date, period);
      const [{ data, error }, tagged] = await Promise.all([
        db.rpc("nitido_expense_days", { p_start: window.previous, p_end: window.end }),
        db.from("transactions").select("kind, amount_cents, tags")
          .gte("occurred_on", window.start).lt("occurred_on", window.end).eq("status", "confirmed")
          .in("kind", ["expense", "refund"]).neq("tags", "{}").limit(5000),
      ]);
      fail(error);
      const rows = (data as { date: string; category: string; amount: number }[]).map(
        (row) => ({ ...row, amount: Number(row.amount) }),
      );
      return {
        ...summarizeSpending(rows, window, period),
        // Without the tags migration the query fails and there is no tag section.
        tags: tagged.error ? [] : tagTotals((tagged.data ?? []).map((row) => ({ kind: row.kind, amount: Number(row.amount_cents), tags: row.tags }))),
      };
    },
    invoices: (month) => loadInvoices(db, month),
    async dashboard(month): Promise<PanelDashboard> {
      // Asked for together with the panel instead of after it: the movements of the imported
      // investments and, when this device already knows since when, the rates.
      const lotsAhead = loadMovements(db);
      const today = todayInSaoPaulo();
      // A year of entries for the detected bills and the reference budget; without it, neither shows.
      const pastAhead = loadPastEntries(db, addDays(today, -lookbackDays), today).catch(() => null);
      const keptSince = keptRatesSince();
      const ratesAhead = keptSince ? loadMarketData(db, keptSince) : undefined;
      const [{ data, error }, planning, adjustedDates, categoryLimits, lastSummary, bankBalances, worth, bankMatches, bankItems, bankFailures, decisions, lastBudget, reserves] = await Promise.all([
        db.rpc("monthly_dashboard", { p_month: first(month) }),
        db.rpc("nitido_planning", { p_month: first(month) }),
        db.from("card_invoice_dates").select("card_id, closing_on, due_on").eq("month", first(month)),
        db.from("category_budgets").select("category, amount_cents").order("category"),
        db.from("monthly_summaries").select(summaryColumns)
          .eq("month", first(shiftMonth(currentMonth(), -1))).is("dismissed_at", null).maybeSingle(),
        db.from("pluggy_accounts").select("*"),
        // Every column: reserved_cents only exists after its migration.
        db.from("net_worth_snapshots").select("*")
          .order("snapshot_on", { ascending: false }).limit(1000),
        // Every question still open, plus what happened to the bills of this month.
        db.from("bank_matches").select(matchColumns).or(`status.eq.suggested,month.eq.${first(month)}`)
          .order("created_at", { ascending: false }).limit(200),
        db.from("pluggy_items").select(itemColumns),
        recentFailures(),
        db.from("subscription_decisions").select("merchant_key, status"),
        // This month's own value (zero included) or the newest one before it.
        db.from("monthly_budgets").select("month, amount_cents").lte("month", first(month))
          .order("month", { ascending: false }).limit(1),
        db.from("bank_reserves").select("item_id, account_id, total_cents, counted_cents, reserved_at, missing, stale, arrived_on, arrived_cents"),
      ]);
      const reserveRows = (reserves.error ? [] : reserves.data ?? []) as ReserveRow[];
      fail(error);
      fail(planning.error);
      // Until the card_invoice_dates migration is applied, fall back to the cards' usual days.
      const dateOverrides = (adjustedDates.error ? [] : adjustedDates.data) as DateOverride[];
      const { budget, targets, valuations } = planning.data as {
        budget: number; targets: SavingsTarget[]; valuations: Valuation[];
      };
      const period = month.slice(0, 7);
      const saved = lastBudget.data?.[0] && {
        month: String(lastBudget.data[0].month).slice(0, 7), amount: Number(lastBudget.data[0].amount_cents),
      };
      // Without the read, a zero saved for this month can't be told from nothing saved.
      const own = saved?.month === period ? saved.amount : lastBudget.error && Number(budget) > 0 ? Number(budget) : undefined;
      const {
        profile,
        accounts,
        cards,
        investments,
        goals,
        batches,
        rules,
        recurring_rows,
        rows,
        invoice_rows,
        invoices,
        payments,
        trend,
      } = data as Record<
        | "profile"
        | "accounts"
        | "cards"
        | "investments"
        | "goals"
        | "batches"
        | "rules"
        | "recurring_rows"
        | "rows"
        | "invoice_rows"
        | "invoices"
        | "payments"
        | "trend",
        any[]
      >;
      let entries: Entry[] = rows.map(entry);
      const cardDays = cardDaysOf(cards);
      // Charges already recorded as transactions, by rule and month; the RPC adds the two months before.
      const recorded = new Set([
        ...entries.filter((e) => e.recurrenceId).map((e) => `${e.recurrenceId}:${e.date.slice(0, 7)}`),
        ...(recurring_rows ?? []).map((x: any) => `${x.recurring_rule_id}:${String(x.occurred_on).slice(0, 7)}`),
      ]);
      const ruleCharge = (r: any, date: string): Entry => ({
        id: `recurrence:${r.id}:${date.slice(0, 7)}`,
        date,
        description: r.description,
        amount: Number(r.amount_cents),
        kind: r.kind,
        category: r.category,
        status: "planned",
        source: "recurrence",
        recurrenceId: r.id,
        // Charged on a card: billed in the invoice its date falls into, by the card's closing day.
        ...(r.card_id ? { cardId: r.card_id, invoiceMonth: chargeInvoiceMonth(date, cardDays.get(r.card_id)) } : {}),
      });
      // Rules marked "lançar sozinho" whose day has come are recorded now as confirmed. A charge
      // recorded meanwhile (another device) hits the unique index per rule and month: skip it.
      const autoRows = await Promise.all(rules.map(async (r: any) => {
        const date = autoRecordDate(
          { startMonth: r.starts_on, endMonth: r.ends_on ?? undefined, day: r.day_of_month, autoRecord: r.auto_record, cardId: r.card_id ?? undefined },
          period, today,
        );
        if (!date || recorded.has(`${r.id}:${period}`)) return null;
        const { data: row, error: insertError } = await db.from("transactions").insert({
          occurred_on: date, description: r.description, amount_cents: r.amount_cents, kind: r.kind,
          category: r.category, status: "confirmed", source: "recurring", recurring_rule_id: r.id,
          account_id: r.account_id ?? null,
        }).select().single();
        if (insertError && insertError.code !== "23505") console.error("auto record", insertError);
        return row ?? null;
      }));
      for (const row of autoRows) {
        if (!row) continue;
        entries.push(entry(row));
        recorded.add(`${row.recurring_rule_id}:${period}`);
      }
      if (autoRows.some(Boolean)) entries.sort((a, b) => b.date.localeCompare(a.date));
      for (const r of rules) {
        const rule = { startMonth: r.starts_on, endMonth: r.ends_on ?? undefined, day: r.day_of_month };
        const date = chargeDate(rule, period);
        if (date && !recorded.has(`${r.id}:${period}`)) entries.push(ruleCharge(r, date));
      }
      // What the history shows as fixed bills and subscriptions, without anyone typing them.
      const past = await pastAhead;
      const decided = new Map((decisions.data ?? []).map((row) => [row.merchant_key as string, row.status]));
      const typedRules: Recurrence[] = rules.map(recurrence);
      // Without the decisions, what the user dismissed would come back: then nothing is detected.
      const detectedFailed = !past || Boolean(decisions.error);
      // The bank's questions: a receipt one of them is about is already in the month's income.
      const matches = (bankMatches.data ?? []) as any[];
      const open = matches.filter((row) => row.status === "suggested" && row.transactions?.amount_cents > 0);
      const receipt = (row: any) => `${row.transactions.occurred_on}:${Math.abs(row.transactions.amount_cents)}`;
      // A typed bill the bank shows as paid is not expected again (one with a question of its own is left to
      // it). "Not this one" closes an income's question; a bill stays whole, or that payment would prove it paid.
      const asked = new Map<string, number>();
      for (const row of matches) {
        if (row.status === "rejected" && row.transactions?.amount_cents > 0) continue;
        const key = `${row.recurring_rule_id}:${String(row.month).slice(0, 7)}`;
        asked.set(key, (asked.get(key) ?? 0) + (open.includes(row) ? Number(row.transactions.amount_cents) : 0));
      }
      const detected = detectedFailed ? null : detectedInMonth({
        series: detectSeries(past, decided, today, typedRules), decisions: decided, rules: typedRules,
        linked: linkedRules(past),
        asked: new Set(open.map(receipt)),
        refused: new Set(matches.flatMap((row) => row.status === "rejected" && row.transactions ? [`${row.recurring_rule_id}:${receipt(row)}`] : [])),
        monthEntries: entries, month: period, today, cards: cardDays,
      });
      if (detected) entries = [...withoutPaid(entries, detected, asked), ...detected.planned];
      const sum = (items: Entry[]) => items.reduce((a, e) => a + e.amount, 0);
      const confirmed = entries.filter((e) => e.status === "confirmed");
      const income = entries.filter((e) => e.kind === "income");
      const expenses = confirmed.filter((e) =>
        ["expense", "refund"].includes(e.kind),
      );
      let avatarUrl: string | undefined;
      const signAvatar = async () => {
        if (!profile[0]?.avatar_path) return;
        const path = profile[0].avatar_path as string;
        if (avatarCache?.path === path && avatarCache.expires > Date.now()) {
          avatarUrl = avatarCache.url;
        } else {
          try {
            const { data } = await db.storage
              .from("avatars")
              .createSignedUrl(path, 3600);
            if (data?.signedUrl) {
              avatarUrl = data.signedUrl;
              avatarCache = {
                path,
                url: avatarUrl,
                expires: Date.now() + 55 * 60 * 1000,
              };
            }
          } catch {
            /* A missing avatar must not block financial data. */
          }
        }
      };
      // Imported investments move to today along the curve or to the Treasury's price (no typing).
      const held = investments.filter((x) => !x.closed).map(investmentFromRow);
      const imported = held.some((x) => x.source === "pluggy");
      const readMarket = async () => {
        if (!imported) return noMarketData();
        await ratesAhead;
        return loadMarketData(db, ratesNeededSince(held, today));
      };
      const [market, movements] = await Promise.all([readMarket(), lotsAhead, signAvatar()]);
      const lots = imported ? movements : new Map();
      const categoryMap = new Map<string, number>();
      for (const e of expenses)
        categoryMap.set(
          e.category,
          (categoryMap.get(e.category) ?? 0) - e.amount,
        );
      // Card charges of recurring rules not recorded yet still count in the invoice they are billed in,
      // including those from earlier months (after their closing day).
      const pending = pendingCardCharges(rules, recorded, cardDays, period).map(({ rule, date }) => ruleCharge(rule, date));
      const invoiceEntries: Entry[] = [
        ...invoice_rows.map(entry),
        ...(detected ? withoutPaid(pending, detected, asked) : pending),
      ];
      const paid = new Map<string, number>(invoices.map((i: any) => [i.card_id, payments
        .filter((p: any) => p.invoice_id === i.id)
        .reduce((total: number, p: any) => total + Number(p.amount_cents), 0)]));
      const [{ bills, failed: billsFailed }, projected, lastEntries] = await Promise.all([
        readBills(db), loadProjected(db, month), lastBankEntries(bankBalances.data ?? []),
      ]);
      const built = buildInvoices({ month, cards: cards as any[], charges: invoiceEntries, paid, overrides: dateOverrides, bills, projected });
      const links = invoices.flatMap((i: any) => payments.filter((p: any) => p.invoice_id === i.id)
        .map((p: any) => ({ card_id: i.card_id as string, transaction_id: p.transaction_id as string })));
      const { list, failed: gapFailed } = billsFailed.length
        ? { list: built, failed: [] }
        : await withBankGap(db, built, links).then(
          (list) => ({ list, failed: [] }),
          () => ({ list: built, failed: ["invoices"] as const }),
        );
      // Invoices that could not be read are not data: none is listed, summed or said to be open.
      const invoiceList = billsFailed.length || gapFailed.length ? [] : list;
      const received = sum(income.filter((e) => e.status === "confirmed")),
        expectedIncome = sum(income),
        expenseTotal = -sum(expenses),
        toPay =
          -sum(
            entries.filter(
              (e) =>
                e.status === "planned" &&
                !e.cardId &&
                ["expense", "refund"].includes(e.kind),
            ),
          ) +
          invoicesToPay(invoiceList),
        projectedExpenses = -sum(
          entries.filter((e) => ["expense", "refund"].includes(e.kind)),
        );
      const portfolio = held.map((x) => withAnalysis(x, market, today, lots.get(x.id)));
      const extras = panelExtras({
        matches: bankMatches, items: bankItems,
        links: { data: (bankBalances.data ?? []) as LinkRow[], error: bankBalances.error }, cards: cards as any[],
        errors: { data: (bankFailures.data ?? []) as ErrorRow[], error: bankFailures.error },
      });
      // Both the bills and the bank reads can leave parts out: one list, or one would erase the other.
      // Without the saved value (or the history it is calculated from), no number is made up.
      const limit = monthBudget({ month: period, own, lastSet: saved, history: past ?? [], today });
      const budgetFailed = own === undefined && (Boolean(lastBudget.error) || (!past && !saved));
      const failedParts = [
        ...billsFailed, ...gapFailed, ...extras.failed,
        ...(detectedFailed ? ["detected" as const] : []), ...(budgetFailed ? ["budget" as const] : []),
      ];
      return {
        matches: extras.matches,
        banks: extras.banks.map((bank) => {
          const mine = reserveRows.filter((row) => row.item_id === bank.itemId);
          // What the bank says wins over the guess from the entries. The history already holds this
          // month's ones: adding both would count them twice.
          const pots = mine.some((row) => row.missing)
            || (!mine.some((row) => row.total_cents != null) && moneyInPots(bank.accountIds, past ?? entries));
          return { ...bank, lastEntryOn: lastEntries.get(bank.itemId) ?? null, ...(pots && { pots: true }),
            ...(mine.some((row) => row.stale) && { old: true }) };
        }),
        month,
        profile: { name: profile[0]?.name ?? "", avatarUrl },
        received,
        expectedIncome,
        expenses: expenseTotal,
        toPay,
        projectedSurplus: expectedIncome - projectedExpenses,
        goal: Number(
          goals.find((g) => g.month === first(month))?.amount_cents ?? 0,
        ),
        ...(budgetFailed ? { budget: 0 } : limit),
        targets: targets.map(({ amount, saved, ...target }) => ({ ...target, amount: Number(amount), saved: Number(saved) })),
        valuations: valuations.map(({ date, value }) => ({ date, value: Number(value) })),
        saved: -sum(confirmed.filter((e) => e.kind === "saving")),
        cashIn: sum(confirmed.filter((e) => !!e.accountId && e.amount > 0)),
        cashOut: -sum(confirmed.filter((e) => !!e.accountId && e.amount < 0)),
        invested: portfolio.reduce((a, x) => a + x.value, 0),
        // Until the net_worth migration is applied there is no history, only today's value.
        netWorthHistory: (worth.error ? [] : worth.data ?? []).map((x) => ({
          date: x.snapshot_on, accounts: Number(x.accounts_cents), investments: Number(x.investments_cents), cards: Number(x.cards_cents),
          ...(x.reserved_cents != null && { reserved: Number(x.reserved_cents) }),
        })).reverse(),
        reserveArrivals: reserveRows.flatMap((row) => (row.arrived_on ? [{ date: row.arrived_on, value: Number(row.arrived_cents) }] : [])),
        recent: confirmed.slice(0, 8),
        upcoming: entries.filter((e) => e.status === "planned"),
        // Card installments belong to the month of their invoice, not of the purchase date.
        installments: [...entries.filter((e) => !e.cardId), ...invoiceEntries].filter(
          (e) => (e.installmentCount ?? 0) > 1 && ["expense", "refund"].includes(e.kind),
        ),
        trend: trend.map((x) => ({
          month: x.month,
          income: Number(x.income),
          expenses: Number(x.expenses),
        })),
        categories: Array.from(categoryMap, ([name, amount]) => ({
          name,
          amount,
        })),
        accounts: accounts.map((x) => withReserve(withBankBalance({ id: x.id, name: x.name, ...historyIncomplete(bankBalances.data ?? [], x.id) },
          bankBalances.error ? [] : bankBalances.data ?? []), reserveRows)),
        cards: cards.map((x) => ({
          id: x.id,
          name: x.name,
          dueDay: x.due_day,
          ...(x.due_day_source && { dueDaySource: x.due_day_source }),
          closingDay: x.closing_day ?? null,
          design: x.design ?? undefined,
          accountId: x.account_id ?? undefined,
          archived: x.archived === true,
          ...(x.credit_limit_cents != null && { creditLimit: Number(x.credit_limit_cents) }),
          ...(x.available_limit_cents != null && { availableLimit: Number(x.available_limit_cents) }),
          ...(x.bill_balance_cents != null && { billBalance: Number(x.bill_balance_cents) }),
          connected: (bankBalances.data ?? []).some((row) => row.card_id === x.id),
          ...historyIncomplete(bankBalances.data ?? [], x.id),
          ...(bills && (bankBalances.data ?? []).some((row) => row.card_id === x.id) && { sendsBills: bills.some((bill) => bill.cardId === x.id) }),
          ...(x.limits_synced_at && { limitsUpdatedAt: x.limits_synced_at }),
          ...(x.closing_day_source && { closingDaySource: x.closing_day_source }),
        })),
        investments: portfolio,
        redeemedInvestments: redeemedRecently(investments, today),
        recurrences: [...typedRules, ...(detected?.recurrences ?? [])],
        dismissedBills: detected?.dismissed ?? [],
        ...(detected && { countedSubscriptions: detected.subscriptions, together: detected.together }),
        invoices: invoiceList,
        ...(failedParts.length && { failedParts }),
        projectedInstallments: projected,
        // Until the push_notifications migration is applied there are no category limits.
        categoryBudgets: (categoryLimits.error ? [] : categoryLimits.data ?? []).map((x) => ({
          category: x.category, amount: Number(x.amount_cents),
        })),
        // Until the monthly_summaries migration is applied there is no summary card.
        summary: lastSummary.error || !lastSummary.data ? null : summaryFrom(lastSummary.data),
        coverage: batches
          .filter((x) => x.coverage_start && x.coverage_end)
          .map((x) => ({ month, from: x.coverage_start, to: x.coverage_end })),
      };
    },
  };
}
