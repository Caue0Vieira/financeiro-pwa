import type { SupabaseClient } from "@supabase/supabase-js";
import { accountCents, bankFeeOf, bankNameFor, billsDueDay, dayOf, invoiceMonthFor, isTreasuryMove, mapTransaction, officialBills, purchasesAreNegative, saoPauloDate, spreadInstallments, type PluggyAccount, type PluggyTransaction } from "./mapping.ts";
import { inferCategory } from "../frontend/merchants.ts";
import { descriptionKey, loadRules } from "./categorize.ts";
import type { Pluggy, PluggyBill, PluggyItem } from "./pluggy.ts";
import { reserveFields, type StoredReserve } from "./reserves.ts";
import { syncInvestments } from "./investments.ts";
import type { SyncStage } from "./syncErrors.ts";
import { DatabaseError, errorDetail } from "./connections.ts";
import type { SubrequestBudget } from "./notifications.ts";

type Link = { pluggy_account_id: string; account_id: string | null; card_id: string | null; synced_at?: string | null } & StoredReserve;
type CardDays = {
  id: string; closing_day: number | null; due_day: number | null;
  closing_day_source?: string | null; due_day_source?: string | null; bills_read_at?: string | null; last_bill_due_on?: string | null;
};

const fail = (error: { message: string } | null) => {
  if (error) throw new DatabaseError(error.message);
};
/**
 * A failure of one named step of the sync, so the app can say what failed ("Falhou ao importar
 * lançamentos de Conta: …") instead of a generic message. `cause` keeps the original error.
 */
export class SyncError extends Error {
  readonly stage: string;
  constructor(stage: string, cause: unknown) {
    super(`Falhou ao ${stage}: ${errorDetail(cause)}`, { cause });
    this.stage = stage;
  }
}
async function step<T>(stage: string, task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (failure) {
    throw failure instanceof SyncError ? failure : new SyncError(stage, failure);
  }
}

/** Unique violation: another sync of the same item (webhook, cron, "Sincronizar") got there first. */
const duplicate = (error: { code?: string } | null) => error?.code === "23505";
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/**
 * The app account named after the bank (e.g. "Banco Inter"), created when missing. Two syncs of
 * a new connection can run at once (the app's registration and the item/created webhook), so
 * after creating it the oldest account with that name wins and a duplicate made here is removed.
 */
async function bankAccount(db: SupabaseClient, userId: string, bankName: string) {
  const same = ({ name }: { name: string }) => name.trim().toLowerCase() === bankName.trim().toLowerCase();
  const named = async () => {
    const { data, error } = await db.from("accounts").select("id, name, created_at").eq("user_id", userId);
    fail(error);
    return ((data ?? []) as { id: string; name: string; created_at: string }[]).filter(same)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  };
  const existing = (await named())[0];
  if (existing) return existing.id;
  const created = await db.from("accounts").insert({ user_id: userId, name: bankName }).select("id").single();
  fail(created.error);
  const id = created.data!.id as string;
  const winner = (await named())[0]?.id ?? id;
  if (winner !== id) {
    const removed = await db.from("accounts").delete().eq("id", id).eq("user_id", userId);
    if (removed.error) console.error("duplicate bank account", id, removed.error.message);
  }
  return winner;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Cards of this bank that no Pluggy account is linked to: the ones an earlier connection left
 * behind (disconnecting only removes the link, the card and its purchases stay). A new connection
 * to the same bank takes over the one with the same name instead of opening an empty twin, so the
 * purchases already there are seen when the new item's history is imported. The oldest one wins.
 */
async function orphanCards(db: SupabaseClient, userId: string, bankId: string) {
  const [cards, linked] = await Promise.all([
    db.from("cards").select("id, name, created_at").eq("user_id", userId).eq("account_id", bankId),
    db.from("pluggy_accounts").select("card_id").eq("user_id", userId),
  ]);
  fail(cards.error);
  fail(linked.error);
  const taken = new Set(((linked.data ?? []) as { card_id: string | null }[]).map(({ card_id }) => card_id));
  return ((cards.data ?? []) as { id: string; name: string; created_at: string }[])
    .filter((card) => !taken.has(card.id))
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

/**
 * Links each Pluggy account to an app account (BANK) or card (CREDIT), creating them once. `shared`
 * holds the accounts and cards that another connection still linked also feeds.
 */
async function linkAccounts(db: SupabaseClient, userId: string, item: PluggyItem, accounts: PluggyAccount[]) {
  const { data, error } = await db.from("pluggy_accounts").select("*").eq("user_id", userId);
  fail(error);
  const stored = data as (Link & { item_id: string })[];
  const links = new Map<string, Link>(stored.filter((link) => link.item_id === item.id).map((link) => [link.pluggy_account_id, link]));
  const shared = new Set(stored.filter((link) => link.item_id !== item.id).map((link) => link.card_id ?? link.account_id));
  const missing = accounts.filter((account) => !links.has(account.id));
  if (!missing.length) return { links, shared };
  // Asked once for all of them: every account of an item belongs to the same bank.
  const bankId = await bankAccount(db, userId, bankNameFor(item.connector.name, accounts));
  const orphans = missing.some((account) => account.type === "CREDIT") ? await orphanCards(db, userId, bankId) : [];
  for (const account of missing) {
    let link: Link;
    let madeCard = false;
    if (account.type === "CREDIT") {
      const name = account.marketingName || account.name;
      const free = orphans.findIndex((card) => sameName(card.name, name));
      let cardId = free < 0 ? null : orphans.splice(free, 1)[0].id;
      if (!cardId) {
        const card = await db.from("cards").insert({
          user_id: userId,
          name,
          account_id: bankId,
          closing_day: dayOf(account.creditData?.balanceCloseDate),
          closing_day_source: dayOf(account.creditData?.balanceCloseDate) && "bank",
          due_day: dayOf(account.creditData?.balanceDueDate),
          due_day_source: dayOf(account.creditData?.balanceDueDate) && "bank",
        }).select("id").single();
        fail(card.error);
        cardId = card.data!.id as string;
        madeCard = true;
      }
      link = { pluggy_account_id: account.id, account_id: null, card_id: cardId };
    } else {
      link = { pluggy_account_id: account.id, account_id: bankId, card_id: null };
    }
    const saved = await db.from("pluggy_accounts").insert({ ...link, user_id: userId, item_id: item.id });
    if (duplicate(saved.error)) {
      // A concurrent sync linked this account first: use its link and drop the card made here
      // (never one taken over from an earlier connection: it has the user's history).
      if (link.card_id && madeCard) {
        const removed = await db.from("cards").delete().eq("id", link.card_id).eq("user_id", userId);
        if (removed.error) console.error("duplicate card", link.card_id, removed.error.message);
      }
      const { data: winner, error: reread } = await db.from("pluggy_accounts")
        .select("pluggy_account_id, account_id, card_id, synced_at").eq("pluggy_account_id", account.id).single();
      fail(reread);
      link = winner as Link;
    } else {
      fail(saved.error);
    }
    links.set(account.id, link);
  }
  return { links, shared };
}

/** Categories the app chose by itself; rows with any other category were set by the user. */
const automaticCategories = new Set(["Sem categoria", "Transferências", "Investimentos", "Receitas"]);
/** Pluggy keeps about 12 months of history. */
const historyDays = 365;
const cents = (value: number | null | undefined) => (typeof value === "number" ? Math.round(value * 100) : null);

/** Official invoices with the purchases the bank put in each one, as set_card_cycle and save_card_bills read them. */
const billList = (bills: PluggyBill[], transactions: PluggyTransaction[]) => officialBills(bills).map((bill) => ({
  ...bill,
  purchases: transactions.filter((tx) => tx.creditCardMetadata?.billId === bill.id).map((tx) => tx.id),
}));

/**
 * How far back a card's purchases are read to put them in their bills: a year the first time, and
 * from the start of the cycle when the bank publishes a bill that wasn't there before (the bank only
 * names a purchase's bill once it exists). Returns null when the usual window is enough.
 */
function billsFrom(bills: PluggyBill[], card: CardDays | undefined, dateFrom: string) {
  if (!bills.length) return null;
  const yearAgo = daysAgo(historyDays);
  let from = yearAgo;
  if (card?.bills_read_at && card.last_bill_due_on) {
    const starts = officialBills(bills).filter((bill) => bill.due > card.last_bill_due_on!)
      .map((bill) => Date.parse(bill.closing ?? bill.due) - (bill.closing ? 40 : 50) * 86_400_000);
    if (!starts.length) return null;
    from = new Date(Math.max(Math.min(...starts), Date.parse(yearAgo))).toISOString().slice(0, 10);
  }
  return from < dateFrom ? from : null;
}

/** Which parts of the connection the bank did not refresh in its last update. */
const staleProducts = (item: PluggyItem) => ["accounts", "creditCards", "transactions", "investments"]
  .filter((product) => item.statusDetail?.[product]?.isUpdated === false);

/**
 * When the bank last sent data. The connection can be dated today while the bank failed to send its
 * parts: each one then says the date of the last data it has, and the oldest of them is the answer.
 * Investments are left out: each position carries its own date.
 */
function bankDataAt(item: PluggyItem) {
  const late = staleProducts(item).filter((product) => product !== "investments")
    .flatMap((product) => item.statusDetail?.[product]?.lastUpdatedAt ?? []);
  return [item.lastUpdatedAt ?? [], late].flat().sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
}

/**
 * Tesouro Direto purchases and redemptions stored as spending or income before they were recognised,
 * however old. A category the user taught stays. The old value is kept in data_fixes and marked done
 * once written, so undoing a correction holds and one that failed halfway is tried again. Costs one
 * request while there is nothing to correct, and `treasuryRequests` when there is.
 */
async function correctTreasuryMoves(db: SupabaseClient, userId: string, learned: (description: string) => string | undefined) {
  const { data, error } = await db.from("transactions").select("id, description, amount_cents, kind, category, category_source")
    .eq("user_id", userId).eq("source", "pluggy").is("card_id", null).in("kind", ["expense", "income"])
    .filter("description", "imatch", "\\m(td|tesouro)");
  fail(error);
  type Stored = { id: string; description: string; amount_cents: number; kind: string; category: string; category_source: string | null };
  const found = ((data ?? []) as Stored[]).filter((row) => (row.category_source === "ai" || automaticCategories.has(row.category))
    && (learned(row.description) ?? "Investimentos") === "Investimentos"
    && isTreasuryMove({ description: row.description, amount: row.amount_cents }));
  if (!found.length) return;
  const before = await db.from("data_fixes").select("row_id, new").eq("user_id", userId).eq("fix", "treasury").in("row_id", found.map((row) => row.id));
  fail(before.error);
  const corrected = new Set((before.data ?? []).filter((fix) => (fix.new as { done?: boolean }).done).map((fix) => fix.row_id as string));
  const rows = found.filter((row) => !corrected.has(row.id));
  if (!rows.length) return;
  const to = { kind: "investment", category: "Investimentos", category_source: null };
  // One row per entry (keep_first_fix): the second insert only replaces `new`.
  const note = async (value: object) => fail((await db.from("data_fixes").insert(rows.map((row) => ({
    user_id: userId,
    fix: "treasury",
    row_id: row.id,
    old: { kind: row.kind, category: row.category, category_source: row.category_source },
    new: value,
  })))).error);
  await note(to);
  // Only while still as read: a category chosen in the meantime stays.
  fail((await db.from("transactions").update(to).eq("user_id", userId).in("id", rows.map((row) => row.id))
    .in("category", [...new Set(rows.map((row) => row.category))])).error);
  await note({ ...to, done: true });
}
/** Reading the candidates and their past corrections, noting, writing and marking. */
const treasuryRequests = 5;

/**
 * Recognises paid invoices and recurring bills in what the bank sent (see match_bank_data). Never
 * fails the caller: whatever is left is picked up by the next pass.
 */
export async function matchBankData(db: SupabaseClient, userId: string) {
  const { error } = await db.rpc("match_bank_data", { p_user: userId });
  if (error) console.error("bank match", userId, error.message);
}

/** Days read again before the last sync, for entries the bank posts late. */
const windowFrom = (lastRead: string | null | undefined) =>
  daysAgo(lastRead ? Math.ceil((Date.now() - Date.parse(lastRead)) / 86_400_000) + 10 : historyDays);
/** Requests kept for what closes a sync: settle_sync, foreign_charges, the connection's status and the caller's own cleanup. */
const closing = 5;
/** Room an account finds when it is read first in a run: with that much and nothing saved, it never fits. */
const wholeRun = 32;

type Held = {
  id?: string; external_id: string | null; kind: string; category: string; source: string;
  occurred_on: string; amount_cents: number; description: string;
  status?: string; installment_number?: number | null; installment_count?: number | null; created_at?: string;
};

/** What an account or card already holds since `since`, from any source. */
async function heldRows(db: SupabaseClient, userId: string, target: Target, since: string) {
  const held: Held[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("transactions")
      .select("id, external_id, kind, category, source, occurred_on, amount_cents, description, status, installment_number, installment_count, created_at")
      .eq("user_id", userId).eq(target.column, target.id).gte("occurred_on", since).order("id").range(from, from + 999);
    fail(error);
    held.push(...(data ?? []) as Held[]);
    if ((data?.length ?? 0) < 1000) return held;
  }
}

/**
 * Imports the item's transactions since each account was last read (12 months the first time).
 * Rows already imported are skipped by external id, except that transfers between the user's own
 * accounts, savings-pot moves, yields and invoice payments that an older version recorded as
 * expense or income are corrected (unless the user chose a category). Categories come from the
 * user's learned rules first, then the built-in merchant patterns.
 *
 * Everything that closes the sync goes in one call (settle_sync): balances and card limits, each
 * card's closing day and invoice months, and the paid invoices and recurring bills recognised.
 * The connection's investments come last, without ever failing the transactions sync.
 *
 * One invocation has a limited number of requests (`budget`): accounts that don't fit are left
 * for the next call and the result says `partial`. Accounts read longest ago go first. An account
 * too big for a whole run would be partial forever: it counts as read, so new entries keep coming,
 * and the result warns that part of its history didn't.
 */
export async function syncItem(
  db: SupabaseClient,
  pluggy: Pluggy,
  userId: string,
  itemId: string,
  options: { dateFrom?: string; maxMovementReads?: number; budget?: SubrequestBudget; report?: (stage: SyncStage, failure: unknown) => void } = {},
) {
  const { budget, report } = options;
  const [item, accounts] = await step("ler a conexão e as contas na Pluggy", () => Promise.all([
    pluggy.item(itemId),
    pluggy.accounts(itemId),
  ]));
  const [stored, rules] = await step("ler os dados da conexão no banco", async () => {
    const [row, learnedRules] = await Promise.all([
      db.from("pluggy_items").select("last_synced_at, history_synced_at, created_at").eq("item_id", itemId).eq("user_id", userId).single(),
      loadRules(db, userId),
    ]);
    fail(row.error);
    return [row, learnedRules] as const;
  });
  const learned = (description: string) => rules.get(descriptionKey(description));
  const categorize = (description: string) => learned(description) ?? inferCategory(description);
  const lastSync = stored.data?.last_synced_at as string | null;
  const historyDone = Boolean(stored.data?.history_synced_at);
  const { links, shared } = await step("vincular as contas e os cartões", () => linkAccounts(db, userId, item, accounts));
  const registered = stored.data?.created_at as string | undefined;
  /** Stored before this connection was registered: none of its accounts can have brought it. */
  const olderThanIt = (row: Held) => Boolean(registered && row.created_at && row.created_at < registered);
  const today = saoPauloDate(new Date().toISOString());

  const readAt = (account: PluggyAccount) => links.get(account.id)!.synced_at ?? (historyDone ? lastSync : null);
  const dateFromOf = (account: PluggyAccount) => options.dateFrom ?? windowFrom(readAt(account));
  const queue = [...accounts].sort((a, b) => (links.get(a.id)!.synced_at ?? "").localeCompare(links.get(b.id)!.synced_at ?? ""));
  // Dates in São Paulo can be a day before Pluggy's UTC date, hence the margin.
  const marginOf = (dateFrom: string) => new Date(Date.parse(dateFrom) - 3 * 86_400_000).toISOString().slice(0, 10);
  const cards = await step("ler os cartões", async () => {
    const ids = accounts.map((account) => links.get(account.id)!.card_id).filter((id): id is string => Boolean(id));
    if (!ids.length) return new Map<string, CardDays>();
    const { data, error } = await db.from("cards").select("id, closing_day, due_day, closing_day_source, due_day_source, bills_read_at, last_bill_due_on").eq("user_id", userId).in("id", ids);
    fail(error);
    return new Map(((data ?? []) as CardDays[]).map((card) => [card.id, card]));
  });
  // Two Pluggy accounts can feed the same bank account.
  const feeding = (targetId: string) => accounts.filter((account) => (links.get(account.id)!.card_id ?? links.get(account.id)!.account_id) === targetId);
  // What the bank sent in this run, per account: an account another one asked about first is not read twice.
  const answered = new Map<string, { from: string; rows: PluggyTransaction[] }>();
  const read = async (accountId: string, from: string) => {
    const kept = answered.get(accountId);
    if (kept && kept.from <= from) return kept.rows.filter((tx) => tx.date.slice(0, 10) >= from);
    const rows = await pluggy.transactions(accountId, { dateFrom: from });
    answered.set(accountId, { from, rows });
    return rows;
  };
  // What each account or card already holds, read once.
  const holdings = new Map<string, Held[]>();
  const heldBy = async (target: Target) => {
    if (!holdings.has(target.id)) {
      const since = feeding(target.id).map((account) => marginOf(dateFromOf(account))).sort()[0];
      holdings.set(target.id, await heldRows(db, userId, target, since));
    }
    return holdings.get(target.id)!;
  };

  // Installments charged before what a card's read reaches: asked once for all cards, and only when needed.
  let earlier: (Slotted & { card_id: string })[] | undefined;
  const earlierOf = async (cardId: string, since: string) => {
    if (!earlier) {
      const cardAccounts = accounts.filter((account) => links.get(account.id)!.card_id);
      const { data, error } = await db.from("transactions")
        .select("card_id, occurred_on, amount_cents, description, status, installment_number, installment_count")
        .eq("user_id", userId).in("card_id", cardAccounts.map((account) => links.get(account.id)!.card_id!)).eq("source", "pluggy")
        .gt("installment_count", 1).neq("status", "planned")
        .lt("occurred_on", cardAccounts.map((account) => marginOf(dateFromOf(account))).sort().at(-1)!)
        // The newest ones: what one answer holds. Anything older counts as unknown, which hides rather than repeats.
        .order("occurred_on", { ascending: false }).limit(1000);
      fail(error);
      earlier = (data ?? []) as (Slotted & { card_id: string })[];
    }
    return earlier.filter((row) => row.card_id === cardId && row.occurred_on < since);
  };

  let inserted = 0;
  const done = new Set<string>();
  // Settled after every account is in: the payments that reveal a card's closing day are on the bank side.
  const cycles: Record<string, unknown>[] = [];
  /** Planned installments the bank now reports as made, or no longer reports: saved by the closing call. */
  const arrived: Record<string, unknown>[] = [];
  /** Entries the bank classifies as its own charge, also the ones imported before. */
  const fees: { external_id: string; kind: string }[] = [];
  /** Purchases charged in another currency, for "Cobrança estranha". */
  const foreign: { user_id: string; external_id: string; occurred_on: string; currency: string; amount_cents: number }[] = [];
  // Only a complete answer says an announced installment is gone.
  const whole = item.status === "UPDATED" && (!item.executionStatus || item.executionStatus === "SUCCESS")
    && !staleProducts(item).some((product) => product === "creditCards" || product === "transactions");
  /** Stored entries that already stood for an incoming one in this run: each does it for one only. */
  const spoken = new Set<Fingerprinted>();
  /** Every id each card's accounts sent in this run. */
  const sentByCard = new Map<string, Set<string>>();
  const oversized: PluggyAccount[] = [];
  /** Sum of the entries this run brought to each bank account that was read. */
  const entered = new Map<string, number>();
  budget?.hold(closing);
  for (const account of queue) {
    const link = links.get(account.id)!;
    // Invoices (cards), one page of transactions, what is already there and one insert, at the least.
    if (budget && budget.left < (link.card_id ? 4 : 3)) continue;
    const room = budget?.left ?? 0;
    const before = inserted;
    try {
      const target = link.card_id ? { column: "card_id" as const, id: link.card_id } : { column: "account_id" as const, id: link.account_id! };
      const card = link.card_id ? cards.get(link.card_id) : undefined;
      const dateFrom = dateFromOf(account);
      // Only Open Finance connections have invoices; without them the closing day is worked out.
      const bills = link.card_id
        ? await pluggy.bills(account.id).catch((failure) => {
          console.error("pluggy bills", account.id, errorDetail(failure));
          report?.("bills", failure);
          return [] as PluggyBill[];
        })
        : [];
      // A day the owner didn't type follows the official bills, before this run places the purchases.
      const billsDay = card && (card.due_day_source === "bank" || card.due_day_source === "bills") ? billsDueDay(bills, card.due_day) : null;
      if (billsDay !== null) {
        card!.due_day = billsDay;
        if (card!.closing_day_source === "estimate") card!.closing_day = billsDay > 7 ? billsDay - 7 : billsDay + 23;
      }
      const closingDay = card?.closing_day ?? null;
      const dueDay = card?.due_day ?? null;
      const widerFrom = billsFrom(bills, card, dateFrom);
      const fetched = await read(account.id, widerFrom ?? dateFrom);
      if (link.card_id && whole && fetched.length) {
        const sent = sentByCard.get(link.card_id) ?? new Set<string>();
        for (const tx of fetched) sent.add(tx.id);
        sentByCard.set(link.card_id, sent);
      }
      for (const tx of fetched) {
        const currency = tx.currencyCode?.toUpperCase() ?? "";
        const amount = Math.round(Math.abs(tx.amount) * 100);
        if (!tx.amountInAccountCurrency || !/^[A-Z]{3}$/.test(currency) || currency === "BRL" || !amount) continue;
        foreign.push({ user_id: userId, external_id: tx.id, occurred_on: saoPauloDate(tx.date), currency, amount_cents: amount });
      }
      const charged = fetched.filter((tx) => bankFeeOf(tx));
      if (charged.length) {
        // A charge takes money: positive on a card (unless the bank inverts it), negative on an account.
        const sign = account.type === "CREDIT" && !purchasesAreNegative(fetched) ? 1 : -1;
        fees.push(...charged.filter((tx) => tx.amount * sign > 0).map((tx) => ({ external_id: tx.id, kind: bankFeeOf(tx)! })));
      }
      if (link.card_id) {
        cycles.push({
          p_card: link.card_id,
          p_bank_closing: dayOf(account.creditData?.balanceCloseDate),
          p_bank_due: dayOf(account.creditData?.balanceDueDate),
          p_bills: billList(bills, fetched),
          ...(billsDay !== null && { p_due_day: billsDay }),
        });
      }
      // The wider read only links invoices: the window that gets imported stays the same.
      const transactions = widerFrom ? fetched.filter((tx) => tx.date.slice(0, 10) >= dateFrom) : fetched;
      if (!transactions.length) {
        entered.set(account.id, 0);
        done.add(account.id);
        continue;
      }

      const purchasesNegative = account.type === "CREDIT" && purchasesAreNegative(transactions);
      const mapped = transactions
        .map((tx) => mapTransaction(tx, account, { closingDay, dueDay, purchasesNegative, categorize, learned, today }))
        .filter((row) => row !== null);

      const since = marginOf(dateFrom);
      const held = await heldBy(target);
      const there = held.filter((row) => row.occurred_on >= since);
      const known = new Map(there.filter((row) => row.source === "pluggy" && row.external_id).map((row) => [row.external_id!, row]));

      // Later installments charged together may have been paid ahead: the earlier ones can be older
      // than what was just read.
      const installments = held.filter((row) => row.source === "pluggy" && row.installment_number)
        .map((row) => ({ description: row.description, occurred_on: row.occurred_on, installment_number: row.installment_number!, installment_count: row.installment_count ?? null }));
      const late = mapped.filter((row) => (row.installment_number ?? 1) > 1 && !known.has(row.external_id));
      const together = late.filter((row) => late.some((other) => other !== row && other.description === row.description && other.occurred_on === row.occurred_on));
      if (together.length) {
        const { data, error } = await db.from("transactions").select("description, occurred_on, installment_number, installment_count")
          .eq("user_id", userId).eq(target.column, target.id).eq("source", "pluggy").lt("occurred_on", since)
          .in("description", [...new Set(together.map((row) => row.description))]);
        fail(error);
        installments.push(...data ?? []);
      }
      const rows = spreadInstallments(mapped, installments);

      const corrections = new Map<string, string[]>();
      // Invoice payments that had come in as an expense count twice: their old values are kept.
      const paymentFixes: Record<string, unknown>[] = [];
      for (const row of rows) {
        const old = known.get(row.external_id);
        const payment = row.kind === "card_payment" && old?.kind === "expense";
        if (!old || !(payment || row.kind === "transfer" || row.category === "Rendimentos")) continue;
        if ((old.kind === row.kind && old.category === row.category) || !automaticCategories.has(old.category)) continue;
        const key = `${row.kind}\u0000${row.category}`;
        corrections.set(key, [...(corrections.get(key) ?? []), row.external_id]);
        if (payment) {
          paymentFixes.push({
            user_id: userId,
            fix: "card_payment",
            row_id: old.id,
            old: { kind: old.kind, category: old.category },
            new: { kind: row.kind, category: row.category },
          });
        }
      }
      if (paymentFixes.length) fail((await db.from("data_fixes").insert(paymentFixes)).error);
      for (const [key, ids] of corrections) {
        const [kind, category] = key.split("\u0000");
        const { error } = await db.from("transactions").update({ kind, category })
          .eq("user_id", userId).eq(target.column, target.id).eq("source", "pluggy").in("external_id", ids);
        fail(error);
      }

      let fresh = rows.filter((row) => !known.has(row.external_id));
      // Rare: what was charged before the window says whether a new announcement was already paid (early, say)
      // or whether two equal purchases are in play.
      const older = link.card_id && (inDoubt([...there, ...fresh]) || (readAt(account) && maybeCharged(fresh, since)))
        ? await earlierOf(link.card_id, since)
        : [];
      fresh = arrivedInstallments(rows, fresh, there, arrived, older);
      // A reconnected bank sends the same entries under new ids, on every read. What the bank brought
      // before under an id it no longer sends counts as already there; typed and imported entries only
      // on the first read of the account. When another linked connection also feeds this account, its
      // entries are not sent here either: then only what was there before this connection counts.
      if (fresh.length) {
        const first = !readAt(account);
        // A purchase in another currency may be held at the amount of that currency (kept before the
        // converted one was read). When in doubt it is the same purchase: never counted twice.
        const abroad = new Map(transactions.filter((tx) => tx.amountInAccountCurrency && tx.amountInAccountCurrency !== tx.amount)
          .map((tx) => [tx.id, Math.round(Math.abs(tx.amount) * 100)]));
        const otherAmount = (row: (typeof fresh)[number]) =>
          abroad.has(row.external_id) ? Math.sign(row.amount_cents) * abroad.get(row.external_id)! : undefined;
        const own = new Set(fetched.map((tx) => tx.id));
        let before = there.filter((row) => (first || (row.source === "pluggy" && (!shared.has(target.id) || olderThanIt(row))))
          && !(row.external_id && own.has(row.external_id)));
        // The bank may convert the same purchase at another rate under its new id: what was noted in the
        // other currency when it came in still tells it is the same one.
        const notes = await notedAbroad(db, userId, fresh, before, spoken, transactions, otherAmount);
        // The other accounts of this connection that feed this one are asked only when something stored
        // since it was registered looks like a new entry: it may be theirs, still being sent. It costs
        // requests, also when they wait for the next run.
        const looking = new Set(fresh.flatMap((row) => {
          const amount = otherAmount(row);
          return amount === undefined ? [fingerprint(row)] : [fingerprint(row), fingerprint({ ...row, amount_cents: amount })];
        }));
        const alike = (row: Held) => looking.has(fingerprint(row)) || Boolean(row.external_id && notes.has(row.external_id));
        const others = feeding(target.id).filter((other) => other.id !== account.id);
        if (others.length && before.some((row) => row.external_id && !spoken.has(row) && !olderThanIt(row) && alike(row))) {
          const sent = new Set<string>();
          for (const other of others) {
            // From the earlier of the two windows, so the read also serves that account's own turn.
            for (const tx of await read(other.id, [dateFrom, dateFromOf(other)].sort()[0])) sent.add(tx.id);
          }
          before = before.filter((row) => !row.external_id || !sent.has(row.external_id));
        }
        fresh = skipAlreadyThere(fresh, before, spoken, otherAmount, (row) => row.external_id ? notes.get(row.external_id) : undefined);
      }
      const toInsert = fresh
        .map((row) => ({
          ...row,
          user_id: userId,
          [target.column]: target.id,
          category_source: learned(row.description) === row.category ? "rule" : null,
        }));
      for (let i = 0; i < toInsert.length; i += 1000) {
        inserted += await insertNew(db, userId, target, toInsert.slice(i, i + 1000));
      }
      // Another Pluggy account of the same bank account knows these ids, and they count for its installments.
      held.push(...toInsert);
      entered.set(account.id, toInsert.reduce((sum, row) => sum + row.amount_cents, 0));
      done.add(account.id);
    } catch (failure) {
      // Out of requests: this account and the ones after it wait for the next call.
      if (budget?.refused) {
        if (room >= wholeRun && inserted === before) {
          oversized.push(account);
          done.add(account.id);
        }
        continue;
      }
      throw failure instanceof SyncError ? failure : new SyncError(`importar os lançamentos de ${account.marketingName || account.name}`, failure);
    }
  }
  budget?.hold(0);
  // A card fed by two accounts needs both of them read before anything is called gone.
  for (const [cardId, sent] of sentByCard) {
    const feeding = accounts.filter((account) => links.get(account.id)!.card_id === cardId);
    if (feeding.every((account) => done.has(account.id))) arrived.push(...droppedInstallments(holdings.get(cardId) ?? [], sent));
  }

  // The transactions are in. A failure to save balances or the connection's status, or to read its
  // investments, is reported next to the result, but does not undo or fail the import.
  const warnings: string[] = [];
  if (oversized.length) {
    report?.("sync", { name: "conta_grande" });
    // Kept on the account: the warning goes to whoever asked for this run, often nobody.
    const marked = await db.from("pluggy_accounts").update({ history_incomplete: true })
      .eq("user_id", userId).in("pluggy_account_id", oversized.map((account) => account.id));
    if (marked.error) console.error("history incomplete", marked.error.message);
    warnings.push(`Há lançamentos demais em ${oversized.map((account) => account.marketingName || account.name).join(", ")} para importar o histórico de uma vez: só parte entrou. Os novos continuam vindo; o que faltar pode ser importado pelo extrato (OFX ou CSV).`);
  }
  const settled = await db.rpc("settle_sync", {
    p_user: userId,
    p_balances: accounts.map((account) => ({
      pluggy_account_id: account.id,
      card_id: links.get(account.id)!.card_id,
      balance: cents(account.balance),
      limit: cents(account.creditData?.creditLimit),
      available: cents(account.creditData?.availableCreditLimit),
      synced: done.has(account.id),
      ...reserveFields(item, account, links.get(account.id)!, entered.get(account.id) ?? null, new Date().toISOString()),
    })),
    p_cycles: cycles,
    p_arrived: arrived,
    p_fees: fees,
  });
  if (settled.error) {
    console.error("sync settle", itemId, settled.error.message);
    report?.("settle", settled.error);
    warnings.push(`Lançamentos importados, mas falhou ao gravar saldos e faturas: ${errorDetail(settled.error)}`);
  }
  for (const problem of (settled.data as { errors?: unknown[] } | null)?.errors ?? []) {
    console.error("sync settle", itemId, problem);
    report?.("settle", { name: "PostgrestError" });
  }
  if (foreign.length) {
    const saved = await db.from("foreign_charges").upsert(foreign, { onConflict: "user_id,external_id" });
    // Before the migration there is no table: the entries are in all the same.
    if (saved.error && !["42P01", "PGRST205"].includes(saved.error.code ?? "")) {
      console.error("sync foreign", itemId, saved.error.message);
      report?.("settle", saved.error);
    }
  }

  // The connection counts as synced once every account was read since the last time it did.
  const complete = accounts.every((account) => done.has(account.id) || (links.get(account.id)!.synced_at ?? "") > (lastSync ?? ""));
  const now = new Date().toISOString();
  const updated = await db.from("pluggy_items")
    .update({
      ...(complete && { last_synced_at: now }),
      ...(complete && !historyDone && !options.dateFrom && { history_synced_at: now }),
      status: item.status ?? null,
      bank_updated_at: bankDataAt(item),
      execution_status: item.executionStatus ?? null,
      stale_products: staleProducts(item),
      connector_name: bankNameFor(item.connector.name, accounts),
    })
    .eq("item_id", itemId).eq("user_id", userId);
  if (updated.error) {
    console.error("pluggy item status", itemId, updated.error.message);
    report?.("status", updated.error);
    warnings.push(`Lançamentos importados, mas falhou ao gravar o status da conexão: ${errorDetail(updated.error)}`);
  }
  // Listing, saving and marking take up to 11 requests; each movement read is one more. With just 10
  // left they still go, without movements: only a first import with a movement of unknown value needs the
  // eleventh, and leaving them for later could repeat on every sync of a big connection.
  const reads = budget ? Math.min(options.maxMovementReads ?? 6, Math.max(budget.left - 11, Math.min(budget.left - 10, 0))) : options.maxMovementReads;
  const investments = reads !== undefined && reads < 0
    ? { status: "later" as const, imported: 0 }
    : await syncInvestments(db, pluggy, userId, item, { maxMovementReads: reads });
  if (investments.status === "error") {
    report?.("investments", { name: "falha" });
    warnings.push(`Lançamentos importados, mas falhou ao ler os investimentos${investments.error ? `: ${investments.error}` : ""}`);
  }
  // Said on every sync while it lasts: it would otherwise be missing from the portfolio in silence.
  if (investments.held) {
    warnings.push(`${investments.held === 1 ? "1 investimento ficou" : `${investments.held} investimentos ficaram`} fora da soma para não contar em dobro: `
      + "o banco pode estar repetindo o que já está na carteira sem atualização. Nada foi apagado.");
  }
  // Last, so it only takes requests nothing else needed. Never fails the sync: the next one tries again.
  if (!budget || budget.left >= treasuryRequests) {
    await correctTreasuryMoves(db, userId, learned).catch((failure) => {
      console.error("sync treasury", itemId, errorDetail(failure));
      report?.("sync", failure);
    });
  }
  return {
    inserted,
    investments,
    ...(done.size < accounts.length && { partial: true }),
    ...(warnings.length && { warning: warnings.join(" ") }),
  };
}

type Target = { column: string; id: string };

const fingerprint = (row: { occurred_on: string; amount_cents: number; description: string }) =>
  `${row.occurred_on}\u0000${row.amount_cents}\u0000${row.description.trim().replace(/\s+/g, " ").toLowerCase()}`;

/**
 * A connection that lands on an account or card that already has history (the bank was connected
 * before through another item, or its statement was imported): Pluggy gives the new item new
 * transaction ids, so the external id can't tell what is already there. Skips as many rows per
 * (date, amount, description) as the target already holds, so two identical purchases of one day
 * still come in twice when only one was there. `existing` must not include rows whose external id
 * the bank still sends, or an earlier run of the same item would eat its own rows. A row that
 * stood for one entry is added to `used` and skips no other, also for a sibling account.
 * `noteOf` is the amount in another currency, of both sides, tried after every exact match; and
 * `otherAmount` a second amount a row may be held at, tried last.
 */
type Fingerprinted = { occurred_on: string; amount_cents: number; description: string; external_id?: string | null };
export function skipAlreadyThere<T extends Fingerprinted>(fresh: T[], existing: Fingerprinted[], used = new Set<Fingerprinted>(),
  otherAmount: (row: T) => number | undefined = () => undefined, noteOf: (row: Fingerprinted) => string | undefined = () => undefined) {
  const held = new Map<string, Fingerprinted[]>();
  for (const row of existing) {
    if (used.has(row)) continue;
    const key = fingerprint(row);
    const same = held.get(key);
    if (same) same.push(row);
    else held.set(key, [row]);
  }
  const take = (key: string) => {
    const match = held.get(key)?.pop();
    if (match) used.add(match);
    return Boolean(match);
  };
  const left = fresh.filter((row) => !take(fingerprint(row)));
  const noted = existing.filter((row) => noteOf(row));
  return left.filter((row) => {
    const note = noteOf(row);
    const match = note && noted.find((other) => !used.has(other) && noteOf(other) === note && sameEntry(other, row));
    if (!match) return true;
    used.add(match);
    const same = held.get(fingerprint(match));
    same?.splice(same.indexOf(match), 1);
    return false;
  }).filter((row) => {
    const amount = otherAmount(row);
    return amount === undefined || !take(fingerprint({ ...row, amount_cents: amount }));
  });
}

/** Same day, description and direction, whatever the amount. */
const sameEntry = (a: Fingerprinted, b: Fingerprinted) =>
  fingerprint({ ...a, amount_cents: Math.sign(a.amount_cents) }) === fingerprint({ ...b, amount_cents: Math.sign(b.amount_cents) });

/**
 * The amount in another currency of new entries and of the stored ones they may be, by external id.
 * One request, and only when a purchase in another currency would come in beside an entry of the
 * same day and description.
 */
async function notedAbroad<T extends Fingerprinted & { external_id: string }>(db: SupabaseClient, userId: string, fresh: T[], before: Held[],
  used: ReadonlySet<Fingerprinted>, transactions: PluggyTransaction[], otherAmount: (row: T) => number | undefined) {
  const notes = new Map<string, string>();
  for (const tx of transactions) {
    const currency = tx.currencyCode?.toUpperCase() ?? "";
    if (/^[A-Z]{3}$/.test(currency) && currency !== "BRL") notes.set(tx.id, `${currency} ${Math.round(Math.abs(tx.amount) * 100)}`);
  }
  const left = skipAlreadyThere(fresh.filter((row) => notes.has(row.external_id)), before, new Set(used), otherAmount);
  const maybe = before.filter((row) => row.external_id && !used.has(row) && left.some((other) => sameEntry(other, row)));
  if (!maybe.length) return notes;
  const { data, error } = await db.from("foreign_charges").select("external_id, currency, amount_cents")
    .eq("user_id", userId).in("external_id", maybe.map((row) => row.external_id!));
  // Before the migration there is no table: only the amounts tell.
  if (error && !["42P01", "PGRST205"].includes(error.code ?? "")) fail(error);
  for (const row of (data ?? []) as { external_id: string; currency: string; amount_cents: number | string }[]) {
    notes.set(row.external_id, `${row.currency} ${Number(row.amount_cents)}`);
  }
  return notes;
}

type Installment = Fingerprinted & { external_id: string; status: string; installment_number: number | null; installment_count: number | null };
type Slotted = {
  description: string; amount_cents: number; occurred_on: string; status?: string;
  installment_number?: number | null; installment_count?: number | null;
};
/** Cents an installment may differ between what the bank announced and what it charged (rounding). */
const installmentRounding = 5;
const samePurchase = (a: Slotted, b: Slotted) => a.description === b.description && a.installment_count === b.installment_count
  && Math.abs(Number(a.amount_cents) - Number(b.amount_cents)) <= installmentRounding;
const sameSlot = (a: Slotted, b: Slotted) => a.installment_number === b.installment_number && samePurchase(a, b);
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
/** The day the purchase of an installment began: its date, one month back for each installment before it. */
const startOf = (row: Slotted) => {
  const date = new Date(`${row.occurred_on}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - (row.installment_number! - 1));
  return date.getTime() / 86_400_000;
};
/** Days the bank's dates may slide between installments of one purchase (weekends, short months). */
const sameStart = (a: Slotted, b: Slotted) => Math.abs(startOf(a) - startOf(b)) <= 15;

/**
 * Whether a charge and an announced installment of the same number belong to two equal purchases.
 * Only when each is seen on its own: the announced one with another installment charged on its
 * rhythm, the charge with the first installment on its own. Anything less certain counts as one (an
 * early payment looks like an older purchase), so nothing counts twice; a hidden installment comes
 * back when the bank charges it.
 */
function ofAnother(a: Slotted, b: Slotted, known: Slotted[]) {
  if ((a.status === "planned") === (b.status === "planned")) return false;
  const [charge, planned] = a.status === "planned" ? [b, a] : [a, b];
  if (sameStart(charge, planned)) return false;
  const kin = known.filter((row) => row.status !== "planned" && samePurchase(row, planned) && row.installment_number !== planned.installment_number);
  return kin.some((row) => sameStart(row, planned))
    && kin.some((row) => row.installment_number === 1 && sameStart(row, charge) && !sameStart(row, planned));
}

/** An announced installment and a charge of its number that began at another time: one purchase or two? */
function inDoubt(rows: (Slotted & { source?: string })[]) {
  const numbered = rows.filter((row) => row.installment_number && (row.source ?? "pluggy") === "pluggy");
  const charges = numbered.filter((row) => row.status !== "planned");
  return numbered.some((row) => row.status === "planned" && charges.some((charge) => sameSlot(charge, row) && !sameStart(charge, row)));
}

/** A newly announced installment of a purchase that began before `since` may have been charged before it. */
const maybeCharged = (fresh: Slotted[], since: string) =>
  fresh.some((row) => row.status === "planned" && row.installment_number && startOf(row) < dayNumber(since) + 3);

/**
 * The installments the bank announced (planned rows) against what it sends now, so none counts
 * twice. A planned one now charged, under the same id or a new one, is updated instead of added;
 * an announcement of a number already there (the bank still sends it after charging, say) is left
 * out; and a planned row left over beside its charge leaves. Fills `arrived` with the planned rows
 * to update or remove and returns what is still new. `older` are installments from before what was
 * read: they tell equal purchases apart, and one already charged still takes its announcement's place.
 */
export function arrivedInstallments<T extends Installment>(rows: T[], fresh: T[], held: Held[], arrived: Record<string, unknown>[], older: Slotted[] = []) {
  const bank: (Held | T)[] = held.filter((row) => row.source === "pluggy" && row.installment_number);
  const incoming = fresh.filter((row) => row.installment_number);
  // How many equal purchases there are: the most charged, or announced, under one same number.
  const all = [...bank, ...incoming].map((row) => ({ ...row }));
  const copies = (row: Slotted) => Math.max(1, ...all.filter((other) => samePurchase(other, row)).map((other) =>
    all.filter((one) => sameSlot(one, other) && (one.status === "planned") === (other.status === "planned")).length));
  const sent = new Map(rows.map((row) => [row.external_id, row]));
  const planned = () => bank.filter((row): row is Held => row.status === "planned" && "id" in row && Boolean(row.id));
  const settle = (old: Held, row: T) => {
    arrived.push({ id: old.id, external_id: row.external_id, status: row.status, occurred_on: row.occurred_on, amount_cents: row.amount_cents });
    Object.assign(old, { external_id: row.external_id, status: row.status });
  };
  const evidence = [...all, ...older];
  const sameInstallment = (a: Slotted, b: Slotted) => sameSlot(a, b) && !ofAnother(a, b, evidence);
  // Never more entries under a number than there are equal purchases; one proven apart adds to the count.
  const room = (row: Slotted, slot: Slotted[]) => Math.max(copies(row), slot.some((other) => ofAnother(other, row, evidence)) ? 2 : 1);
  const under = (row: Slotted) => bank.filter((other) => sameSlot(other, row));
  // Charged before what was read, after this purchase began: it may be the one announced.
  const paidBefore = (row: Slotted) => older.filter((other) => sameSlot(other, row) && dayNumber(other.occurred_on) >= startOf(row) - 15);
  for (const old of planned()) {
    const row = sent.get(old.external_id!);
    if (row && row.status === "confirmed") settle(old, row);
  }
  const added = new Set<T>();
  // Charges first: an announcement of the same number then finds its place taken.
  for (const row of [...incoming].sort((a, b) => Number(a.status === "planned") - Number(b.status === "planned"))) {
    const waiting = planned().filter((old) => sameInstallment(old, row));
    const quiet = waiting.find((old) => !sent.has(old.external_id!));
    if (quiet) {
      settle(quiet, row);
      continue;
    }
    if (row.status === "planned") {
      const slot = [...under(row), ...paidBefore(row)];
      if (slot.length >= room(row, slot)) continue;
    }
    if (waiting.length && bank.filter((other) => sameInstallment(other, row)).length >= copies(row)) {
      settle(waiting[0], row);
      continue;
    }
    bank.push(row);
    added.add(row);
  }
  for (const old of planned()) {
    const slot = under(old);
    if (slot.some((other) => other.status !== "planned") && slot.length > room(old, slot)) {
      arrived.push({ id: old.id, gone: true });
      bank.splice(bank.indexOf(old), 1);
      held.splice(held.indexOf(old), 1);
    }
  }
  return fresh.filter((row) => !row.installment_number || added.has(row));
}

/**
 * Planned installments the bank stopped sending in a complete read of the card: a purchase
 * cancelled, paid early or charged with another amount. They leave instead of staying in the
 * invoice forever (the closing call keeps the ones the user wrote on).
 */
export function droppedInstallments(held: Held[], sent: ReadonlySet<string>) {
  return held.filter((row) => row.source === "pluggy" && row.status === "planned" && row.id && !sent.has(row.external_id!))
    .map((row) => ({ id: row.id!, gone: true }));
}

/**
 * Inserts rows not imported yet. When a concurrent sync of the same item inserted some of them
 * first, the batch fails on the unique external id; the rows already there are then skipped.
 */
async function insertNew(db: SupabaseClient, userId: string, target: Target, rows: { external_id: string }[]) {
  const first = await db.from("transactions").insert(rows);
  if (!duplicate(first.error)) {
    fail(first.error);
    return rows.length;
  }
  const { data, error } = await db.from("transactions").select("external_id")
    .eq("user_id", userId).eq(target.column, target.id).in("external_id", rows.map((row) => row.external_id));
  fail(error);
  const there = new Set((data ?? []).map(({ external_id }) => external_id as string));
  const rest = rows.filter((row) => !there.has(row.external_id));
  if (!rest.length) return 0;
  const retry = await db.from("transactions").insert(rest);
  fail(retry.error);
  return rest.length;
}

/**
 * Removes transactions Pluggy reported as deleted (webhook transactions/deleted). A bill payment
 * already allocated to an invoice stays: deleting it would undo the user's settlement (and the
 * invoice payment's foreign key refuses it).
 */
export async function deleteTransactions(db: SupabaseClient, userId: string, ids: string[]) {
  if (!ids.length) return { deleted: 0, kept: 0 };
  const { data, error } = await db.from("transactions").select("id")
    .eq("user_id", userId).eq("source", "pluggy").in("external_id", ids);
  fail(error);
  const rows = (data ?? []).map(({ id }) => id as string);
  if (!rows.length) return { deleted: 0, kept: 0 };
  const paid = await db.from("invoice_payments").select("transaction_id").eq("user_id", userId).in("transaction_id", rows);
  fail(paid.error);
  const allocated = new Set((paid.data ?? []).map(({ transaction_id }) => transaction_id as string));
  const removable = rows.filter((id) => !allocated.has(id));
  if (allocated.size) console.warn("pluggy deleted allocated payments, kept", [...allocated]);
  if (removable.length) {
    const removed = await db.from("transactions").delete().eq("user_id", userId).in("id", removable);
    fail(removed.error);
  }
  return { deleted: removable.length, kept: allocated.size };
}

export type ChangedTransactions = { itemId?: string; accountId?: string; transactionIds?: string[] };

/**
 * Webhook transactions/updated: re-reads the changed transactions and updates date, description
 * and amount, keeping what the app decided on import: the category, the sign (expense or credit)
 * and, for installments, the month each one was moved to. A new date also moves a card charge to
 * the invoice of that date.
 */
export async function updateTransactions(db: SupabaseClient, pluggy: Pluggy, userId: string, event: ChangedTransactions) {
  if (!event.itemId || !event.accountId || !event.transactionIds?.length) return 0;
  const ids = event.transactionIds.slice(0, 500);
  const { data: existing, error } = await db.from("transactions")
    .select("id, external_id, card_id, occurred_on, description, amount_cents, installment_count, invoice_month, invoice_month_source, status")
    .eq("user_id", userId).eq("source", "pluggy").in("external_id", ids);
  fail(error);
  type Stored = { id: string; external_id: string; card_id: string | null; occurred_on: string; description: string; amount_cents: number; installment_count: number | null; invoice_month: string | null; invoice_month_source?: string | null; status?: string };
  const stored = new Map(((existing ?? []) as Stored[]).map((row) => [row.external_id, row]));
  if (!stored.size) return 0;

  const cardIds = [...new Set([...stored.values()].map((row) => row.card_id).filter((id): id is string => Boolean(id)))];
  const cards = new Map<string, { closing_day: number | null; due_day: number | null }>();
  if (cardIds.length) {
    const { data, error: cardError } = await db.from("cards").select("id, closing_day, due_day").eq("user_id", userId).in("id", cardIds);
    fail(cardError);
    for (const card of data ?? []) cards.set(card.id, card);
  }

  let updated = 0;
  for (const tx of await pluggy.transactions(event.accountId, { ids })) {
    const old = stored.get(tx.id);
    const cents = accountCents(tx);
    if (!old || !cents) continue;
    const change: Record<string, unknown> = {};
    const description = tx.description.trim() || "Lançamento";
    if (description !== old.description) change.description = description;
    const amount = Math.sign(old.amount_cents) * cents;
    if (amount !== old.amount_cents) change.amount_cents = amount;
    // Installments keep the month they were spread to (see spreadInstallments).
    const date = saoPauloDate(tx.date);
    if (old.status === "planned" && (tx.status !== "PENDING" || date <= saoPauloDate(new Date().toISOString()))) change.status = "confirmed";
    if ((old.installment_count ?? 1) < 2 && date !== old.occurred_on) {
      change.occurred_on = date;
      const card = old.card_id ? cards.get(old.card_id) : undefined;
      // A month set by the official invoice or by the user stays.
      if (card && !old.invoice_month_source) change.invoice_month = invoiceMonthFor(date, card.closing_day, card.due_day) ?? old.invoice_month;
    }
    if (!Object.keys(change).length) continue;
    const saved = await db.from("transactions").update(change).eq("id", old.id).eq("user_id", userId);
    fail(saved.error);
    updated++;
  }
  return updated;
}
