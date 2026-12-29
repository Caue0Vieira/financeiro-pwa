/**
 * Onde vai por loja: the month's spending ranked by store, with how each one moved. Stores come
 * from the bank's description (no paid merchant data). Calculation only; the screen waits for
 * Design. Feed it `FinanceService.entries` from `storesFrom(month)` to the end of `month`.
 */
import { dateInMonth, shiftMonth } from "../../date.ts";
import { descriptionKey } from "../../worker/categorize.ts";
import { spentUntil, type SpentEntry } from "./spent.ts";

export const storesFrom = (month: string) => `${shiftMonth(month, -1)}-01`;

/**
 * Chains whose descriptions carry a different suffix each time (restaurant, trip, order). Each
 * one is a single company: unlike the icons' list, which also groups competitors.
 */
const chains: [string, RegExp][] = [
  ["iFood", /\bifood\b/],
  ["Uber", /\buber\b/],
  ["99", /^99( |app|pop)/],
  ["Rappi", /\brappi\b/],
  ["Mercado Livre", /\bmercado ?livre\b/],
  ["Shopee", /\bshopee\b/],
  ["Shein", /\bshein\b/],
  ["AliExpress", /\baliexpress\b/],
  ["Amazon", /\b(amazon|amzn)\b/],
  ["Netflix", /\bnetflix\b/],
  ["Spotify", /\bspotify\b/],
];

/** Words a bank puts in front of the name when the payment was not on a card. */
const paymentWords = /^((pix|ted|doc|qr|code|enviado|enviada|transferencia|boleto|pagamento|pagto|compra|no|debito|credito|de|para)( |$))+/;

/** Companies that only carry the payment: whoever sold comes after them. */
const carriers = /^(mercado ?pago|pag ?seguro|pag ?bank|paypal|pic ?pay|ebanx|recarga ?pay|infinite ?pay|pagar ?me)( |$)/;
/** Also words of real names, so they only count as a carrier when the bank marks them with "*". */
const markedCarriers = /^\s*(stone|ton|hotmart|htm)\s*\*/i;
/** Card descriptor words that name no one; the ones in `suffixes` only at the end of a name. */
const fillers = new Set([
  "cp", "pg", "pag", "pagto", "pagamento", "ec", "mp", "pp", "paypal", "ebanx", "dm", "iz", "pix",
  "debito", "credito", "www", "parc", "parcela", "assinatura", "mensalidade", "plano", "pagseguro", "stripe", "cielo",
  "getnet", "sumup",
]);
const suffixes = new Set(["com", "br", "net", "ltda", "sa", "me", "eireli", "int", "internacional"]);
/** They don't tell two stores apart, but stay in the name shown. */
const joiners = new Set(["da", "de", "do", "das", "dos"]);

/** The store of a description, or null when nothing in it names one. */
export function storeOf(description: string): { key: string; name: string } | null {
  // "99" is a name made of digits, which the normalisation drops.
  const chain = chains.find(([, match]) => match.test(descriptionKey(description)) || match.test(description.trim().toLowerCase()));
  if (chain) return { key: chain[0].toLowerCase(), name: chain[0] };
  // Every word counts: two stores kept apart are better than two different ones added together.
  const words = descriptionKey(description.replace(markedCarriers, ""))
    .replace(paymentWords, "").replace(carriers, "").replace(paymentWords, "")
    .split(" ").filter((word) => word && !fillers.has(word));
  while (words.length && (suffixes.has(words.at(-1)!) || joiners.has(words.at(-1)!))) words.pop();
  // "Compra" in front is the bank talking; after another word it belongs to the name ("Boa Compra").
  while (words.length && (joiners.has(words[0]) || words[0] === "compra" || words[0] === "compras")) words.shift();
  const key = words.filter((word) => !joiners.has(word)).join(" ");
  const name = words.map((word) => joiners.has(word) ? word : word[0].toUpperCase() + word.slice(1)).join(" ");
  return key ? { key, name } : null;
}

/** Changes smaller than this share of the earlier amount are "the same". */
const steady = 0.05;

export type Store = {
  key: string;
  name: string;
  /** Cents spent, after refunds. */
  total: number;
  /** Purchases, not counting refunds. */
  count: number;
  previous: number;
  change: "up" | "down" | "same" | "new";
};

export type Stores = {
  month: string;
  /** Biggest first. */
  stores: Store[];
  /** Spent in the month where no store could be told, in cents. */
  unnamed: number;
  /** The earlier month is counted up to this day: the same one, while the month is still running. */
  comparedUntil: string;
};

export function spendingByStore(entries: SpentEntry[], month: string, today: string): Stores {
  const before = shiftMonth(month, -1);
  const running = today.startsWith(month) && today < dateInMonth(month, 31);
  const comparedUntil = dateInMonth(before, running ? Number(today.slice(8)) : 31);

  const totals = new Map<string, { name: string; total: number; count: number; previous: number }>();
  let unnamed = 0;
  for (const entry of spentUntil(entries, today)) {
    const current = entry.date.startsWith(month);
    if (!current && !(entry.date.startsWith(before) && entry.date <= comparedUntil)) continue;
    const store = storeOf(entry.description);
    if (!store) {
      if (current) unnamed -= entry.amount;
      continue;
    }
    const sum = totals.get(store.key) ?? { name: store.name, total: 0, count: 0, previous: 0 };
    if (current) {
      sum.total -= entry.amount;
      if (entry.kind === "expense") sum.count++;
    } else sum.previous -= entry.amount;
    totals.set(store.key, sum);
  }

  const stores = [...totals]
    .filter(([, sum]) => sum.total > 0)
    .map(([key, { name, total, count, previous }]): Store => ({
      key, name, total, count, previous,
      change: previous <= 0 ? "new" : Math.abs(total - previous) <= previous * steady ? "same" : total > previous ? "up" : "down",
    }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "pt-BR"));
  return { month, stores, unnamed: Math.max(0, unnamed), comparedUntil };
}
