import type { SupabaseClient } from "@supabase/supabase-js";
import type { PushPreferences } from "../contracts.ts";
import { addDays, shiftMonth } from "../date.ts";
import { chargeDate } from "../recurring.ts";
import {
  billsDueTomorrow, budgetAlerts, composeNotices, contributionItem, dueKinds, invoicesClosing, knownPushService, largeExpenses,
  listChoices, listedNotices, normalizePreferences, preferenceOf, stoppedBanks, subscriptionItems, wants, type Notice, type NoticeItem, type NoticeKind,
} from "../notices.ts";
import { sendPush, type PushResult, type VapidKeys } from "./webpush.ts";
import { monthOnly } from "../summary.ts";
import { detectSubscriptions, lookbackDays, type ChargeGroup } from "../subscriptions.ts";

/**
 * Sends the push notices and keeps the list behind the bell (cron and webhook). Everything is loaded
 * for all users at once, a few queries per kind, so a run stays inside the Workers free plan's 50
 * subrequests; pushes that don't fit wait for the next run because only what was delivered is logged.
 */

class BudgetExceeded extends Error {}

/** Counts subrequests (Supabase and push services) and refuses past the limit. */
export class SubrequestBudget {
  used = 0;
  /** Kept aside for the last writes of a task; see hold(). */
  held = 0;
  /** A request was refused for lack of room. */
  refused = false;
  readonly limit: number;
  private readonly base: typeof fetch;
  /** `base` lets a smaller budget count against the invocation's too. */
  constructor(limit: number, base: typeof fetch = (input, init) => fetch(input, init)) {
    this.limit = limit;
    this.base = base;
  }
  get left() {
    return this.limit - this.held - this.used;
  }
  hold(count: number) {
    this.held = count;
  }
  readonly fetch: typeof fetch = (input, init) => {
    if (this.left <= 0) {
      this.refused = true;
      return Promise.reject(new BudgetExceeded("subrequest budget"));
    }
    this.used++;
    return this.base(input, init);
  };
}

/** Date and hour in São Paulo for an instant. */
export function saoPauloClock(now: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).formatToParts(now).map(({ type, value }) => [type, value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

type SubscriptionRow = {
  id: string; user_id: string; endpoint: string; p256dh: string; auth: string; preferences: unknown;
};
type Device = SubscriptionRow & { prefs: PushPreferences };
export type Delivery = { device: Device; notice: Notice };

const sentKey = (userId: string, kind: string, ref: string) => `${userId}\u0000${kind}\u0000${ref}`;

/** Which notifications each device gets: its user's items not sent yet that it wants. */
function planDeliveries(devices: Device[], items: Map<string, NoticeItem[]>, sent: Set<string>): Delivery[] {
  return devices.flatMap((device) => {
    const pending = (items.get(device.user_id) ?? [])
      .filter((item) => !sent.has(sentKey(device.user_id, item.kind, item.ref)) && wants(device.prefs, item));
    return composeNotices(pending).map((notice) => ({ device, notice }));
  });
}

const fail = (error: { message: string } | null) => {
  if (error) throw new Error(error.message);
};
const first = (month: string) => `${month}-01`;

/** A user and one set of choices: a device's, or one the list goes by. */
type Recipient = { user_id: string; prefs: PushPreferences };
/** Who has a list, and the choices it goes by (listChoices). */
type Reader = { user_id: string; prefs: PushPreferences[] };

async function loadReaders(db: SupabaseClient, userId?: string): Promise<Reader[]> {
  const { data, error } = await db.rpc("notice_audience", userId ? { p_user: userId } : {});
  // Without the migration there is no list; the pushes go on as before.
  if (error) {
    console.error("notice audience", error.message);
    return [];
  }
  return ((data ?? []) as { user_id: string; preferences: unknown[]; last_choice: unknown }[]).map(({ user_id, preferences, last_choice }) => ({
    user_id,
    prefs: listChoices(preferences.map(normalizePreferences), last_choice ? normalizePreferences(last_choice) : undefined),
  }));
}

const recipientsOf = (readers: Reader[]): Recipient[] =>
  readers.flatMap(({ user_id, prefs }) => prefs.map((choice) => ({ user_id, prefs: choice })));

/** Days a purchase may be old and still enter the list: a bank just connected brings a year of them. */
const listedPurchaseDays = 7;

/** Adds what is new to each user's list; what is there stays untouched. Never stops the pushes. */
async function saveList(db: SupabaseClient, readers: Reader[], items: Map<string, NoticeItem[]>, now: Date) {
  const since = addDays(saoPauloClock(now).date, -listedPurchaseDays);
  const rows = readers.flatMap(({ user_id, prefs }) =>
    listedNotices((items.get(user_id) ?? []).filter((item) =>
      (item.kind !== "large_expense" || item.date! >= since) && prefs.some((choice) => wants(choice, item))))
      .map((notice) => ({ user_id, ...notice })));
  if (!rows.length) return;
  const { error } = await db.from("notices").upsert(rows, { ignoreDuplicates: true });
  if (error) console.error("notice list", error.message);
}

/** The items of each kind for these users (only the kinds asked for). */
async function loadItems(db: SupabaseClient, devices: Recipient[], kinds: NoticeKind[], now: Date) {
  const today = saoPauloClock(now).date;
  const month = today.slice(0, 7);
  const items = new Map<string, NoticeItem[]>();
  const add = (userId: string, list: NoticeItem[]) => {
    if (list.length) items.set(userId, [...(items.get(userId) ?? []), ...list]);
  };
  const byUser = <T extends { user_id: string }>(rows: T[] | null) => {
    const groups = new Map<string, T[]>();
    for (const row of rows ?? []) groups.set(row.user_id, [...(groups.get(row.user_id) ?? []), row]);
    return groups;
  };
  const usersWanting = (kind: keyof typeof preferenceOf) =>
    [...new Set(devices.filter(({ prefs }) => prefs[preferenceOf[kind]]).map(({ user_id }) => user_id))];

  // Only in the few days a month it is due: the rest of the time it costs no call.
  const contribution = kinds.includes("contribution_day") ? contributionItem(today) : undefined;
  if (contribution && usersWanting("contribution_day").length) {
    const { data, error } = await db.from("investments").select("user_id")
      .eq("closed", false).gt("value_cents", 0).in("user_id", usersWanting("contribution_day")).limit(1000);
    // Never in the way of the other notices.
    if (error) console.error("contribution notices", error.message);
    for (const userId of new Set((data ?? []).map((row) => row.user_id))) add(userId, [contribution]);
  }

  const maturityUsers = kinds.includes("investment_maturity") ? usersWanting("investment_maturity") : [];
  if (maturityUsers.length) {
    // Redeemed ones stay in the table for their history (closed, or with nothing left): no notice for them.
    const { data: assets } = await db.from("investments").select("id, user_id, matures_on")
      .eq("closed", false).gt("value_cents", 0).in("user_id", maturityUsers).gte("matures_on", today).lte("matures_on", addDays(today, 7))
      .order("matures_on").limit(300);
    for (const [userId, rows] of byUser(assets)) {
      add(userId, rows.map((row) => ({
        kind: "investment_maturity", ref: `${row.id}:${row.matures_on}`, label: "Investimento",
        amount: 0, date: row.matures_on,
      })));
    }
  }

  // From the day after it was marked: the movements that explain a redemption may arrive in the next sync.
  if (kinds.includes("investment_silent") && usersWanting("investment_silent").length) {
    const { data: silent, error } = await db.from("investments").select("id, user_id, bank_silent_since")
      .eq("closed", false).lt("bank_silent_since", today).in("user_id", usersWanting("investment_silent")).limit(300);
    // Never in the way of the other notices.
    if (error) console.error("investment notices", error.message);
    for (const [userId, rows] of byUser(silent)) {
      add(userId, rows.map((row) => ({ kind: "investment_silent", ref: `${row.id}:${row.bank_silent_since}`, label: "Investimento", amount: 0 })));
    }
  }

  if (kinds.includes("bank_stopped") && usersWanting("bank_stopped").length) {
    const { data: connections, error } = await db.from("pluggy_items")
      .select("user_id, item_id, connector_name, status, problem_since, last_synced_at").in("user_id", usersWanting("bank_stopped"));
    // Never in the way of the other notices.
    if (error) console.error("bank notices", error.message);
    for (const [userId, rows] of byUser(connections)) {
      add(userId, stoppedBanks(rows.map((row) => ({
        itemId: row.item_id, bank: row.connector_name, status: row.status, problemSince: row.problem_since, lastSyncedAt: row.last_synced_at,
      })), now));
    }
  }

  if (kinds.includes("bill_due") && usersWanting("bill_due").length) {
    const wanting = usersWanting("bill_due");
    const tomorrow = addDays(today, 1);
    const billMonth = tomorrow.slice(0, 7);
    const [planned, rules] = await Promise.all([
      db.from("transactions").select("id, user_id, description, amount_cents, occurred_on")
        .in("user_id", wanting).eq("status", "planned").eq("occurred_on", tomorrow).is("card_id", null).eq("kind", "expense").limit(200),
      db.from("recurring_rules").select("id, user_id, description, amount_cents, day_of_month, starts_on, ends_on")
        .in("user_id", wanting).is("card_id", null).eq("kind", "expense").lte("starts_on", tomorrow)
        .or(`ends_on.is.null,ends_on.gte.${first(billMonth)}`).limit(500),
    ]);
    fail(planned.error);
    fail(rules.error);
    const candidates = (rules.data ?? []).filter((rule) =>
      chargeDate({ startMonth: rule.starts_on, endMonth: rule.ends_on ?? undefined, day: rule.day_of_month }, billMonth) === tomorrow);
    const recorded = new Set<string>();
    if (candidates.length) {
      const rows = await db.from("transactions").select("recurring_rule_id")
        .in("recurring_rule_id", candidates.map(({ id }) => id))
        .gte("occurred_on", first(billMonth)).lt("occurred_on", first(shiftMonth(billMonth, 1)));
      fail(rows.error);
      for (const row of rows.data ?? []) recorded.add(`${row.recurring_rule_id}:${billMonth}`);
    }
    const plannedByUser = byUser(planned.data);
    const rulesByUser = byUser(candidates);
    for (const userId of wanting) {
      add(userId, billsDueTomorrow(
        today,
        (plannedByUser.get(userId) ?? []).map((row) => ({
          id: row.id, description: row.description, amount: Number(row.amount_cents), date: row.occurred_on,
        })),
        (rulesByUser.get(userId) ?? []).map((rule) => ({
          id: rule.id, description: rule.description, amount: Number(rule.amount_cents), day: rule.day_of_month,
          startMonth: rule.starts_on, endMonth: rule.ends_on ?? undefined,
        })),
        recorded,
      ));
    }
  }

  if (kinds.includes("invoice_closing") && usersWanting("invoice_closing").length) {
    const wanting = usersWanting("invoice_closing");
    const cards = await db.from("cards").select("id, user_id, name, closing_day, due_day, bill_balance_cents")
      .in("user_id", wanting).eq("archived", false).not("closing_day", "is", null);
    fail(cards.error);
    if (cards.data?.length) {
      const target = addDays(today, 2).slice(0, 7);
      const overrides = await db.from("card_invoice_dates").select("card_id, month, closing_on, due_on")
        .in("user_id", wanting).in("month", [first(target), first(shiftMonth(target, 1))]);
      // Without the invoice dates migration the cards' usual days still apply.
      const adjusted = (overrides.error ? [] : overrides.data ?? []).map((row) => ({
        cardId: row.card_id, month: String(row.month).slice(0, 7), closingDate: row.closing_on, dueDate: row.due_on,
      }));
      for (const [userId, rows] of byUser(cards.data)) {
        add(userId, invoicesClosing(today, rows.map((row) => ({
          id: row.id, name: row.name, closingDay: row.closing_day, dueDay: row.due_day,
          billBalance: row.bill_balance_cents == null ? undefined : Number(row.bill_balance_cents),
        })), adjusted));
      }
    }
  }

  if (kinds.includes("large_expense") && usersWanting("large_expense").length) {
    const wanting = usersWanting("large_expense");
    const min = Math.min(...devices.filter(({ prefs }) => prefs.largeExpense).map(({ prefs }) => prefs.largeExpenseMin));
    const rows = await db.from("transactions").select("id, user_id, description, amount_cents, occurred_on")
      .in("user_id", wanting).eq("source", "pluggy").eq("kind", "expense").eq("status", "confirmed").lte("amount_cents", -min)
      .gte("created_at", new Date(now.getTime() - 26 * 3_600_000).toISOString())
      // Newest first, so the old history of a bank just connected doesn't take the room of today's.
      .order("occurred_on", { ascending: false }).order("amount_cents").limit(100);
    fail(rows.error);
    // Largest first, as the message names them.
    for (const [userId, list] of byUser(rows.data?.sort((a, b) => Number(a.amount_cents) - Number(b.amount_cents)) ?? null)) {
      add(userId, largeExpenses(list.map((row) => ({
        id: row.id, description: row.description, amount: Number(row.amount_cents), date: row.occurred_on,
      })), min));
    }
  }

  if (kinds.includes("monthly_summary") && usersWanting("monthly_summary").length) {
    // Summaries of last month created in the last three days (generated on day 1).
    const last = shiftMonth(month, -1);
    const rows = await db.from("monthly_summaries").select("user_id, month")
      .in("user_id", usersWanting("monthly_summary")).eq("month", first(last))
      .gte("created_at", new Date(now.getTime() - 3 * 86_400_000).toISOString());
    fail(rows.error);
    for (const row of rows.data ?? []) {
      add(row.user_id, [{ kind: "monthly_summary", ref: last, label: monthOnly(last), amount: 0 }]);
    }
  }

  if (kinds.includes("subscription") && usersWanting("subscription").length) {
    const wanting = usersWanting("subscription");
    const [charges, decisions] = await Promise.all([
      db.rpc("subscription_charges", { p_since: addDays(today, -lookbackDays), p_users: wanting }),
      db.from("subscription_decisions").select("user_id, merchant_key, status").in("user_id", wanting),
    ]);
    fail(charges.error);
    fail(decisions.error);
    const groupsByUser = byUser(charges.data as (ChargeGroup & { user_id: string })[]);
    const decisionsByUser = byUser(decisions.data);
    for (const userId of wanting) {
      const decided = new Map((decisionsByUser.get(userId) ?? []).map((row) => [row.merchant_key, row.status]));
      add(userId, subscriptionItems(detectSubscriptions(groupsByUser.get(userId) ?? [], decided, today), today));
    }
  }

  if (kinds.includes("budget") && usersWanting("budget").length) {
    const wanting = usersWanting("budget");
    const [limits, monthly] = await Promise.all([
      db.from("category_budgets").select("user_id, category, amount_cents").in("user_id", wanting),
      db.from("monthly_budgets").select("user_id, amount_cents").in("user_id", wanting).eq("month", first(month)),
    ]);
    fail(limits.error);
    fail(monthly.error);
    const limited = [...new Set([...(limits.data ?? []), ...(monthly.data ?? [])].map(({ user_id }) => user_id))];
    if (limited.length) {
      const spending = await db.rpc("notification_spending", { p_month: first(month), p_users: limited });
      fail(spending.error);
      const spentByUser = byUser(spending.data as { user_id: string; category: string; spent: number }[]);
      const limitsByUser = byUser(limits.data);
      for (const userId of limited) {
        add(userId, budgetAlerts(
          month,
          (spentByUser.get(userId) ?? []).map((row) => ({ category: row.category, spent: Number(row.spent) })),
          (limitsByUser.get(userId) ?? []).map((row) => ({ category: row.category, amount: Number(row.amount_cents) })),
          Number(monthly.data?.find((row) => row.user_id === userId)?.amount_cents ?? 0),
        ));
      }
    }
  }
  return items;
}

/** Writes left for after the pushes: the log, gone subscriptions and the last-sent time. */
const reserve = 3;

/**
 * One pass: loads subscriptions and the items of the kinds due at this hour, adds them to the users'
 * lists, sends what wasn't sent and logs it. `userId`/`kinds` narrow it (the webhook asks only for
 * one user's large expenses). `idle` means there is nobody to push to (one subrequest spent), so the
 * caller can do other work first and then call `list` to fill the lists.
 */
export async function runNotices(
  db: SupabaseClient,
  budget: SubrequestBudget,
  keys: VapidKeys | null,
  options: { now?: Date; userId?: string; kinds?: NoticeKind[] } = {},
): Promise<{ idle: boolean; sent: number; gone: number; pending: number; list?: () => Promise<void> }> {
  const now = options.now ?? new Date();
  const { hour } = saoPauloClock(now);
  const kinds = dueKinds(hour).filter((kind) => !options.kinds || options.kinds.includes(kind));
  let query = db.from("push_subscriptions").select("id, user_id, endpoint, p256dh, auth, preferences").limit(500);
  if (options.userId) query = query.eq("user_id", options.userId);
  const subscriptions = await query;
  fail(subscriptions.error);
  // Without the VAPID keys nothing can be sent, but the lists are still filled.
  const devices: Device[] = (keys ? subscriptions.data as SubscriptionRow[] ?? [] : [])
    .filter(({ endpoint }) => knownPushService(endpoint))
    .map((row) => ({ ...row, prefs: normalizePreferences(row.preferences) }));
  const result = { idle: devices.length === 0, sent: 0, gone: 0, pending: 0 };
  if (!kinds.length) return result;
  if (!keys || !devices.length) {
    return {
      ...result,
      async list() {
        const readers = await loadReaders(db, options.userId);
        if (readers.length) await saveList(db, readers, await loadItems(db, recipientsOf(readers), kinds, now), now);
      },
    };
  }

  const users = [...new Set(devices.map(({ user_id }) => user_id))];
  // The webhook asks about one account: its devices' choices are already here, so no call is spent
  // before the push.
  const readers = options.userId
    ? [{ user_id: options.userId, prefs: listChoices(devices.map(({ prefs }) => prefs)) }]
    : await loadReaders(db);
  const [items, log] = await Promise.all([
    loadItems(db, [...devices, ...recipientsOf(readers)], kinds, now),
    db.from("notification_log").select("user_id, kind, ref").in("user_id", users).in("kind", kinds)
      .gte("sent_at", new Date(now.getTime() - 62 * 86_400_000).toISOString()).limit(5000),
  ]);
  fail(log.error);
  // On the cron, before the pushes: whatever happens to them, the list has it.
  if (!options.userId) await saveList(db, readers, items, now);
  const sent = new Set((log.data ?? []).map((row) => sentKey(row.user_id, row.kind, row.ref)));
  const deliveries = planDeliveries(devices, items, sent);

  const delivered = new Map<string, { user_id: string; kind: string; ref: string }>();
  const gone = new Set<string>();
  const reached = new Set<string>();
  for (const { device, notice } of deliveries) {
    if (gone.has(device.id)) continue;
    if (budget.left <= reserve) {
      result.pending++;
      continue;
    }
    const { kind, refs, ...message } = notice;
    let response: PushResult;
    try {
      response = await sendPush(device, message, keys, budget.fetch);
    } catch (error) {
      console.error("push send", device.id, error);
      continue;
    }
    if (response.gone) gone.add(device.id);
    if (!response.ok) {
      if (!response.gone) console.error("push send", device.id, response.status);
      continue;
    }
    result.sent++;
    reached.add(device.id);
    for (const ref of refs) delivered.set(sentKey(device.user_id, kind, ref), { user_id: device.user_id, kind, ref });
  }
  result.gone = gone.size;
  if (delivered.size) {
    const { error } = await db.from("notification_log").upsert([...delivered.values()], { ignoreDuplicates: true });
    if (error) console.error("notification log", error.message);
  }
  if (gone.size) {
    const { error } = await db.from("push_subscriptions").delete().in("id", [...gone]);
    if (error) console.error("push cleanup", error.message);
  }
  if (reached.size) {
    const { error } = await db.from("push_subscriptions").update({ last_sent_at: now.toISOString() }).in("id", [...reached]);
    if (error) console.error("push last sent", error.message);
  }
  // On the webhook the phone comes first; what doesn't fit here, the next cron pass adds to the list.
  if (options.userId) await saveList(db, readers, items, now);
  return result;
}

/** Old log rows are no longer needed to avoid repeats (dates and months have passed). */
export async function pruneLog(db: SupabaseClient, now = new Date()) {
  // The diagnostics' rows stay: they are kept results, and without them the reading in potsReading.ts would run again.
  const { error } = await db.from("notification_log").delete().not("kind", "in", "(diag_invest,diag_faturas,diag_leitura,diag_cofrinho)")
    .lt("sent_at", new Date(now.getTime() - 120 * 86_400_000).toISOString());
  if (error) console.error("notification log prune", error.message);
}
