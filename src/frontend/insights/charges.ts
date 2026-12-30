import type { ChargeAnswer, ForeignCharge, Card, Entry } from "../../contracts.ts";
import { addDays } from "../../date.ts";
import { billKey } from "../../detected.ts";
import { merchantKey } from "../../subscriptions.ts";
import { descriptionKey } from "../../worker/categorize.ts";
import { isPurchase } from "./purchases.ts";
import { storeOf } from "./stores.ts";

/**
 * "Cobrança estranha": a question, never an accusation. The cuts lean to letting a doubtful one pass
 * rather than asking every day.
 */
export const cuts = {
  /** Only charges this recent are asked about. */
  days: 30,
  /** Under this, two equal charges on a day are everyday life (cents). */
  repeatedFrom: 2000,
  /** A first purchase in a shop is high from this value (cents)… */
  newStoreFrom: 30000,
  /** …and from this many times the usual purchase of the 90 days before it. */
  newStoreTimes: 5,
  /** Those 90 days need this many purchases, and the card must be older than them. */
  historyDays: 90,
  historyPurchases: 20,
  /** A refund of the same value this soon after answers the question. */
  refundDays: 30,
  /** Never more cards than this waiting for an answer at once. */
  most: 5,
};

export type ChargeCase = {
  /** This occurrence: where "Não reconheço" is kept. */
  id: string;
  /** What "Está certo" teaches, so the same kind of charge is not asked again. */
  teach: string;
  kind: "repeated" | "newStore" | "foreign";
  entries: Entry[];
  foreign?: ForeignCharge;
  /** The person said they don't recognise it. */
  unknown: boolean;
};

/** The shop of a description; the whole text when nothing in it names one. */
const shop = (description: string) => storeOf(description)?.key ?? (descriptionKey(description) || description.toLowerCase());

const middle = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

/** "2/10" in the text: which installment it is, when the bank doesn't say so apart. */
const partOf = (description: string) => description.match(/\d{1,2}\s?\/\s?\d{1,2}/)?.[0];

export function strangeCharges({ entries, foreign = [], known = new Set<string>(), bills = new Set<string>(), answers = new Map<string, ChargeAnswer>(), cards = [], today }: {
  /** Everything the app has of the last year. */
  entries: Entry[];
  foreign?: ForeignCharge[];
  /** Merchant keys of subscriptions and fixed bills the app already knows. */
  known?: ReadonlySet<string>;
  /** Payees of the fixed bills found at the bank (billPayees). */
  bills?: ReadonlySet<string>;
  answers?: ReadonlyMap<string, ChargeAnswer>;
  cards?: Card[];
  today: string;
}): { cases: ChargeCase[]; shortHistory: boolean } {
  const since = addDays(today, -(cuts.days - 1));
  // By id: the same entry listed twice is one charge.
  const rows = [...new Map(entries.map((entry) => [entry.id, entry])).values()].filter((entry) => entry.status === "confirmed" && !entry.projected)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const sourceOf = (entry: Entry) => entry.cardId ?? entry.accountId ?? "";
  const refunds = rows.filter((entry) => entry.kind === "refund" || (entry.kind === "income" && /estorno|reembolso/i.test(entry.description)));
  const refunded = (entry: Entry) => refunds.some((refund) => sourceOf(refund) === sourceOf(entry) && refund.amount === -entry.amount
    && refund.date >= entry.date && refund.date <= addDays(entry.date, cuts.refundDays));
  // A recent charge the bank sent, paid at once and not given back.
  const open = (entry: Entry) => entry.source === "pluggy" && entry.kind === "expense" && entry.amount < 0 && (entry.installmentCount ?? 1) <= 1
    && !entry.bankFee && entry.date >= since && entry.date <= today && !refunded(entry);
  // Shopping, not a bill nor money sent to someone.
  const shopping = (entry: Entry) => isPurchase(entry) && entry.category !== "Transferências";
  // A bill or subscription the app already expects.
  const recognised = (entry: Entry) => Boolean(entry.recurrenceId) || known.has(merchantKey(entry.description)) || bills.has(billKey(entry.description));
  // New shop and other currency: only about what the app doesn't already expect.
  const candidates = rows.filter((entry) => open(entry) && shopping(entry) && !recognised(entry));

  const found: ChargeCase[] = [];
  const taken = new Set<string>();
  const add = (kind: ChargeCase["kind"], teach: string, list: Entry[], extra?: ForeignCharge) => {
    if (list.some((entry) => taken.has(entry.id))) return;
    for (const entry of list) taken.add(entry.id);
    if (answers.get(teach) === "ok") return;
    const id = `${kind}:${list[0].id}`;
    found.push({ id, teach, kind, entries: list, unknown: answers.get(id) === "unknown", ...(extra && { foreign: extra }) });
  };

  // Same shop, same value, same day, on the same card or account. A bill the app recognises is asked
  // about too: it was expected once, not twice.
  const equal = new Map<string, Entry[]>();
  for (const entry of rows) {
    if (entry.source !== "pluggy" || entry.kind !== "expense" || (entry.installmentCount ?? 1) > 1) continue;
    const key = `${sourceOf(entry)}|${shop(entry.description)}|${entry.amount}|${entry.date}`;
    equal.set(key, [...(equal.get(key) ?? []), entry]);
  }
  const groups = [...equal.values()].filter((list) => list.length > 1);
  for (const list of groups) {
    const [first] = list;
    const store = shop(first.description);
    // Different installments of one purchase, paid together.
    if (new Set(list.map((entry) => partOf(entry.description))).size > 1) continue;
    // A bill only when the text names who was paid: two slips of one value may be of two companies.
    if (!list.every(open) || !(list.every(shopping) || (billKey(first.description) && list.some(recognised)))) continue;
    // Fares, parking and rides come in equal pairs all the time.
    if (-first.amount < cuts.repeatedFrom || first.category === "Transporte") continue;
    // It already happened before: that is this shop's habit. Not when that time was refunded or not recognised.
    if (groups.some((other) => other[0].date < first.date && other[0].amount === first.amount && shop(other[0].description) === store
      && !other.some(refunded) && answers.get(`repeated:${other[0].id}`) !== "unknown")) continue;
    add("repeated", `repeated:${store}:${-first.amount}`, list);
  }

  const seenBefore = (entry: Entry) => {
    const store = shop(entry.description);
    const merchant = merchantKey(entry.description);
    // "New" only when neither the whole name nor its first words ever showed up.
    return rows.some((other) => other.date < entry.date
      && (shop(other.description) === store || (merchant !== "" && merchantKey(other.description) === merchant)));
  };

  // First purchase ever in a shop, in another currency.
  const abroad = new Map(foreign.map((item) => [item.entryId, item]));
  for (const entry of candidates) {
    const extra = abroad.get(entry.id);
    if (extra && !seenBefore(entry)) add("foreign", `foreign:${shop(entry.description)}`, [entry], extra);
  }

  // First purchase in a shop, far above the usual.
  let shortHistory = false;
  for (const entry of candidates) {
    if (!entry.cardId || -entry.amount < cuts.newStoreFrom || entry.category === "Moradia" || seenBefore(entry)) continue;
    const from = addDays(entry.date, -cuts.historyDays);
    const usual = rows.filter((other) => other.date >= from && other.date < entry.date && other.kind === "expense" && other.amount < 0 && isPurchase(other));
    const old = !cards.find((card) => card.id === entry.cardId)?.historyIncomplete
      && rows.some((other) => other.cardId === entry.cardId && other.date <= from);
    if (!old || usual.length < cuts.historyPurchases) {
      shortHistory = true;
      continue;
    }
    if (-entry.amount < cuts.newStoreTimes * middle(usual.map((other) => -other.amount))) continue;
    add("newStore", `store:${shop(entry.description)}`, [entry]);
  }

  const newest = found.sort((a, b) => b.entries[0].date.localeCompare(a.entries[0].date) || a.id.localeCompare(b.id));
  // Only the ones waiting for an answer take a place; the ones not recognised stay where they are.
  let waiting = 0;
  const cases = newest.filter((item) => item.unknown || ++waiting <= cuts.most);
  return { cases, shortHistory };
}
