/**
 * Fixed bills, fixed incomes and subscriptions found in the bank's history, projected into a month
 * as recurrences nobody typed. Computed when the panel is read: nothing is stored, only the user's
 * "it is not one" (table subscription_decisions). The rule throughout: a weak pattern is left out,
 * and in doubt whether it is the same as a typed bill, it is (never counted twice).
 */
import type { DetectedSubscription, Entry, Recurrence, SubscriptionStatus } from './contracts.ts';
import { addDays, dateInMonth, shiftMonth } from './date.ts';
import { billClass } from './household.ts';
import { chargeInvoiceMonth, type CardDays } from './recurring.ts';
import { detectSubscriptions, merchantKey } from './subscriptions.ts';
import { descriptionKey } from './worker/categorize.ts';

/** A confirmed entry of the history: what the detection reads. */
export type PastEntry = Pick<Entry, 'date' | 'description' | 'amount' | 'kind' | 'category' | 'accountId' | 'cardId' |
  'installmentCount' | 'source' | 'recurrenceId'>;

type Charge = { date: string; amount: number };

export interface Series {
  /** What "it is not one" is remembered by. */
  key: string;
  /** Unique in the list (one payer can pay twice a month). */
  id: string;
  name: string;
  kind: 'income' | 'expense';
  category: string;
  cadence: 'monthly' | 'yearly';
  day: number;
  /** Positive cents expected next. */
  amount: number;
  variable: boolean;
  cardId?: string;
  /** Month each charge pays for. */
  months: Map<string, Charge>;
  /** Yearly only: the month it renews. */
  renews?: string;
}

/** Sources the bank (or its statement) brought: typed entries never make a pattern. */
const fromBank = new Set<Entry['source']>(['pluggy', 'statement', 'invoice']);
/** Money that only changes place, card bills, yields and one-off credits. */
const neverBill = /\b(fatura|aplicacao|aplicado|resgate|resgatado|investimento|tesouro|cdb|rdb|poupanca|cofrinho|caixinha|porquinho|saque|estorno|reembolso|iof|juros|rendimentos?|parc|parcela)\b/;
const neverCategory = new Set(['investimentos', 'rendimentos', 'estorno', 'cartao', 'cofrinho', 'assinaturas']);
/** Where one buys often; a regular purchase there is not a bill unless the description says which. */
const shopping = new Set(['mercado', 'alimentacao', 'compras', 'lazer', 'transporte']);
/** Words that don't tell who is paid or who pays. */
const noise = new Set([
  'pix', 'ted', 'doc', 'qr', 'code', 'enviado', 'enviada', 'recebido', 'recebida', 'transferencia', 'boleto', 'pagamento',
  'pagamentos', 'pagto', 'compra', 'no', 'na', 'em', 'debito', 'credito', 'de', 'do', 'da', 'das', 'dos', 'para', 'pelo',
  'pela', 'por', 'efetuado', 'efetuada', 'automatico', 'conta', 'ref', 'referente', 'competencia', 'mes', 'ltda', 'sa',
  'me', 'eireli', 'com', 'br', 'www', 'agencia', 'bco', 'banco', 'jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago',
  'set', 'out', 'nov', 'dez', 'janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro',
  'outubro', 'novembro', 'dezembro',
]);

/** Who a payment is to or from; empty when the description names nobody. */
export const billKey = (description: string) =>
  descriptionKey(description).split(' ').filter((word) => word.length > 1 && !noise.has(word)).slice(0, 6).join(' ').slice(0, 90).trim();

function billName(description: string) {
  const words = description.split(/[\s*\-–|/]+/).filter((word) => {
    const plain = descriptionKey(word);
    return plain.length > 1 && !noise.has(plain) && !/\d{3}/.test(word);
  }).slice(0, 4);
  const text = words.join(' ') || description.trim().slice(0, 40);
  if (text !== text.toUpperCase()) return text;
  return text.toLocaleLowerCase('pt-BR').replace(/(^|\s)(\S)/g, (_, space: string, letter: string) => space + letter.toLocaleUpperCase('pt-BR'));
}

const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const dayOfMonth = (date: string) => Number(date.slice(8, 10));
const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
/** Distance between two days of the month, around the month's end. */
const dayGap = (a: number, b: number) => Math.min(Math.abs(a - b), 31 - Math.abs(a - b));

export function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : Math.round((sorted[half - 1] + sorted[half]) / 2);
}

/** The day of the month most charges are close to. */
function typicalDay(charges: Charge[]) {
  let best = dayOfMonth(charges[charges.length - 1].date);
  let most = 0;
  for (let index = charges.length - 1; index >= 0; index--) {
    const day = dayOfMonth(charges[index].date);
    const near = charges.filter((charge) => dayGap(dayOfMonth(charge.date), day) <= 5).length;
    if (near > most) { most = near; best = day; }
  }
  const offsets = charges.map((charge) => dayOfMonth(charge.date) - best)
    .map((offset) => offset > 15 ? offset - 31 : offset < -15 ? offset + 31 : offset)
    .filter((offset) => Math.abs(offset) <= 5);
  return ((best - 1 + Math.round(median(offsets)) + 31) % 31) + 1;
}

/** The month a charge pays for: from 10 days before the expected day until the next one's turn. */
function payingMonth(date: string, day: number) {
  for (let ahead = 1; ahead >= -1; ahead--) {
    const month = shiftMonth(date.slice(0, 7), ahead);
    if (date >= addDays(dateInMonth(month, day), -10)) return month;
  }
  return shiftMonth(date.slice(0, 7), -1);
}

function byMonth(charges: Charge[], day: number) {
  const months = new Map<string, Charge>();
  for (const charge of charges) {
    const month = payingMonth(charge.date, day);
    const before = shiftMonth(month, -1);
    // Two in the same turn: the earlier one was last month's, paid late.
    if (months.has(month) && !months.has(before)) months.set(before, months.get(month)!);
    months.set(month, charge);
  }
  return months;
}

interface Traits { household: boolean; salary: boolean; person: boolean }

/** A monthly series among one payee's charges (oldest first), or null when the pattern is weak. */
function seriesOf(charges: Charge[], traits: Traits) {
  if (charges.length < 3) return null;
  const amounts = charges.map((charge) => charge.amount);
  const last = amounts.slice(-3);
  // Three equal ones in a row are the new price, whatever came before.
  const settled = Math.max(...last) - Math.min(...last) <= 0.05 * median(last);
  const center = median(settled ? last : amounts);
  const within = (share: number) => (charge: Charge) => Math.abs(charge.amount - center) <= share * center;
  const stable = charges.filter(within(0.10)).length >= 0.75 * charges.length;
  let members = charges.filter(within(0.25));
  let variable = false;
  if (!stable) {
    if (!traits.household && !traits.salary) return null;
    members = charges.filter((charge) => charge.amount >= 0.6 * center && charge.amount <= 1.6 * center);
    if (members.length < 0.8 * charges.length) return null;
    variable = true;
  }
  if (members.length < 3) return null;
  const day = typicalDay(members);
  if (members.filter((charge) => dayGap(dayOfMonth(charge.date), day) <= 5).length < 0.7 * members.length) return null;
  const months = byMonth(members, day);
  const sorted = [...months.keys()].sort();
  let first = sorted.length - 1;
  // One month without a charge is allowed; two end the series.
  while (first > 0 && monthIndex(sorted[first]) - monthIndex(sorted[first - 1]) <= 2) first--;
  const run = sorted.slice(first);
  const span = monthIndex(run[run.length - 1]) - monthIndex(run[0]) + 1;
  const needed = variable || traits.person ? 4 : 3;
  if (run.length < needed || run.length < 0.75 * span) return null;
  if (members.filter((charge) => payingMonth(charge.date, day) >= run[0]).length > run.length + 1) return null;
  const recent = members.slice(-3).map((charge) => charge.amount);
  return {
    day,
    variable,
    amount: variable ? median(recent) : members.findLast(within(0.10))!.amount,
    months: new Map(run.map((month) => [month, months.get(month)!])),
    lastDate: members[members.length - 1].date,
  };
}

/** Money that left one of the user's accounts and arrived in another. */
function ownTransfers(history: PastEntry[]) {
  const moved = /\b(pix|ted|doc|transferencia)\b/;
  const byAmount = new Map<number, PastEntry[]>();
  for (const entry of history) {
    if (!entry.accountId) continue;
    const list = byAmount.get(Math.abs(entry.amount));
    if (list) list.push(entry);
    else byAmount.set(Math.abs(entry.amount), [entry]);
  }
  const own = new Set<PastEntry>();
  for (const list of byAmount.values()) {
    for (const out of list) {
      if (out.amount >= 0) continue;
      const back = list.find((entry) => entry.amount > 0 && entry.accountId !== out.accountId && !own.has(entry)
        && Math.abs(days(out.date, entry.date)) <= 1
        && (moved.test(descriptionKey(entry.description)) || moved.test(descriptionKey(out.description))));
      if (back) { own.add(out); own.add(back); }
    }
  }
  return own;
}

/** Words that say which bill it is, not how it was paid. */
const generic = new Set([...noise, 'assinatura', 'mensalidade', 'plano', 'servicos', 'servico', 'brasil', 'mensal', 'cartao',
  'deposito', 'lancamento', 'compras', 'fatura', 'parcela']);
const words = (text: string) => descriptionKey(text).split(' ').filter((word) => word.length >= 4 && !generic.has(word));

type Known = Pick<Recurrence, 'description' | 'amount' | 'kind' | 'category' | 'day'>;

/** Whether a typed bill (or planned entry) and a detected one are the same. In doubt, they are. */
export function sameBill(typed: Known, found: { name: string; kind: Known['kind']; amount: number; day: number; category: string }) {
  if (typed.kind !== found.kind) return false;
  const mine = words(typed.description);
  if (words(found.name).some((word) => mine.includes(word))) return true;
  const classOf = billClass(typed.description);
  const off = Math.abs(Math.abs(typed.amount) - found.amount) / Math.max(1, Math.abs(typed.amount));
  const apart = dayGap(typed.day, found.day);
  // Salary comes under the employer's name; the others say what they are on both sides.
  if (classOf === 'salario') return billClass(found.name) === 'salario' || (off <= 0.3 && apart <= 5);
  if (classOf && classOf === billClass(found.name)) return true;
  if (off <= 0.03 && apart <= 7) return true;
  const category = descriptionKey(typed.category);
  return category === descriptionKey(found.category) && !['transferencias', 'sem categoria', 'outros', 'receitas'].includes(category)
    && off <= 0.15 && apart <= 5;
}

/** The newest day the bank sent anything on each account or card: a silent bank stops nothing. */
function lastSeen(history: PastEntry[]) {
  const seen = new Map<string, string>();
  for (const entry of history) {
    const source = entry.accountId ?? entry.cardId ?? '';
    if ((seen.get(source) ?? '') < entry.date) seen.set(source, entry.date);
  }
  return seen;
}

function fixedSeries(history: PastEntry[], taken: ReadonlySet<string>, today: string): Series[] {
  const own = ownTransfers(history);
  const seen = lastSeen(history);
  const payees = new Map<string, PastEntry[]>();
  for (const entry of history) {
    if (!fromBank.has(entry.source) || own.has(entry) || (entry.installmentCount ?? 1) > 1) continue;
    const kind = entry.amount < 0 ? 'out' : 'in';
    if (!(kind === 'out' ? entry.kind === 'expense' || entry.kind === 'uncategorized' : entry.kind === 'income' || entry.kind === 'uncategorized')) continue;
    const category = descriptionKey(entry.category);
    if (neverCategory.has(category) || neverBill.test(descriptionKey(entry.description))) continue;
    if (shopping.has(category) && !billClass(entry.description)) continue;
    const payee = billKey(entry.description);
    if (payee.length < 3 || taken.has(merchantKey(entry.description))) continue;
    const key = `fixa:${kind}:${payee}`;
    const list = payees.get(key);
    if (list) list.push(entry);
    else payees.set(key, [entry]);
  }

  const found: Series[] = [];
  for (const [key, all] of payees) {
    all.sort((a, b) => a.date.localeCompare(b.date));
    const latest = all[all.length - 1];
    const entries = all.filter((entry) => entry.date >= addDays(latest.date, -200));
    // Bought from often: a store, not a bill.
    if (entries.length > 2 * new Set(entries.map((entry) => entry.date.slice(0, 7))).size + 1) continue;
    const salary = latest.amount > 0 && (billClass(latest.description) === 'salario' || descriptionKey(latest.category) === 'salario');
    const kindOfBill = billClass(latest.description);
    const household = latest.amount < 0 && (Boolean(kindOfBill && kindOfBill !== 'salario') || descriptionKey(latest.category) === 'moradia');
    const person = !salary && !household
      && (/^(pix|ted|doc|transferencia)\b/.test(descriptionKey(latest.description)) || descriptionKey(latest.category) === 'transferencias');
    const traits = { household, salary, person };
    const charges = entries.map((entry) => ({ date: entry.date, amount: Math.abs(entry.amount) }));

    // Two fixed days a month (salary advance and the rest) are two series.
    const first = typicalDay(charges);
    const near = charges.filter((charge) => dayGap(dayOfMonth(charge.date), first) <= 5);
    const rest = charges.filter((charge) => !near.includes(charge));
    const split = rest.length >= 3 && [near, rest].map((part) => seriesOf(part, traits));
    const series = split && split.every(Boolean) ? split : [seriesOf(charges, traits)];

    series.forEach((item, index) => {
      if (!item) return;
      const source = latest.accountId ?? latest.cardId ?? '';
      const newest = addDays(seen.get(source) ?? today, 3);
      const asOf = newest < today ? newest : today;
      const next = shiftMonth([...item.months.keys()].sort().at(-1)!, 1);
      // Stopped: the next one is well overdue (or nothing for a long time, whatever the bank did).
      if (asOf > addDays(dateInMonth(next, item.day), 20) || days(item.lastDate, today) > 100) return;
      found.push({
        key,
        id: index ? `${key}#${index + 1}` : key,
        name: billName(latest.description),
        kind: latest.amount < 0 ? 'expense' : 'income',
        category: salary ? 'Salário' : household && ['transferencias', 'sem categoria'].includes(descriptionKey(latest.category))
          ? 'Moradia' : latest.category,
        cadence: 'monthly',
        day: item.day,
        amount: item.amount,
        variable: item.variable,
        ...(latest.cardId && { cardId: latest.cardId }),
        months: item.months,
      });
    });
  }
  return found;
}

/** The detector's subscriptions (yearly plans in installments stay with the installments). */
function subscriptionSeries(history: PastEntry[], list: DetectedSubscription[]): Series[] {
  return list.filter((item) => !item.installments && item.status !== 'cancelled').map((item) => {
    const charges = history
      .filter((entry) => entry.kind === 'expense' && entry.amount < 0 && merchantKey(entry.description) === item.key
        && Math.abs(-entry.amount - item.amount) <= 0.25 * item.amount)
      .map((entry) => ({ date: entry.date, amount: -entry.amount }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const day = dayOfMonth(item.lastDate);
    const latest = history.filter((entry) => merchantKey(entry.description) === item.key && entry.date === item.lastDate)[0];
    return {
      key: item.key,
      id: item.key,
      name: item.name,
      kind: 'expense' as const,
      category: 'Assinaturas',
      cadence: item.cadence,
      day,
      amount: item.amount,
      variable: false,
      ...(latest?.cardId && { cardId: latest.cardId }),
      months: byMonth(charges.length ? charges : [{ date: item.lastDate, amount: item.amount }], day),
      ...(item.cadence === 'yearly' && { renews: item.nextDate.slice(0, 7) }),
    };
  });
}

export function detectSeries(history: PastEntry[], decisions: Map<string, SubscriptionStatus>, today: string, rules: Pick<Recurrence, 'id' | 'endMonth'>[] = []) {
  const running = new Set(rules.filter((rule) => !rule.endMonth || rule.endMonth >= today.slice(0, 7)).map((rule) => rule.id));
  const mine = history.filter((entry) => entry.date <= today);
  // Entries recognised as a typed bill belong to it, ended or not: ending one must not bring it back.
  const free = mine.filter((entry) => !entry.recurrenceId);
  const typed = new Set(mine.filter((entry) => entry.recurrenceId && running.has(entry.recurrenceId))
    .map((entry) => merchantKey(entry.description)).filter(Boolean));

  const groups = new Map<string, [string, number][]>();
  for (const entry of free) {
    if (entry.kind !== 'expense' || entry.amount >= 0 || (entry.installmentCount ?? 1) > 1) continue;
    const list = groups.get(entry.description);
    if (list) list.push([entry.date, -entry.amount]);
    else groups.set(entry.description, [[entry.date, -entry.amount]]);
  }
  const subscriptions = detectSubscriptions([...groups].map(([description, charges]) => ({ description, charges })), decisions, today);
  // Whatever the user said about a subscription, it is not offered again as a fixed bill.
  const taken = new Set([...subscriptions.map((item) => item.key), ...typed]);
  return [
    ...subscriptionSeries(free, subscriptions.filter((item) => item.status !== 'ignored' && !typed.has(item.key))),
    ...fixedSeries(free, taken, today),
  ];
}

export interface DetectedMonth {
  recurrences: Recurrence[];
  /** Still to come in the month. */
  planned: Entry[];
  /** Found, but the user said it is not one. */
  dismissed: { key: string; name: string; income: boolean }[];
  /** Merchant keys of the subscription series, whatever the month. */
  subscriptions: string[];
}

/**
 * What the detected series add to `month`: paid ones are only listed (the bank's entry is already
 * in the totals); the ones not seen yet are planned, only from the current month on.
 */
export function detectedInMonth({ series, decisions, rules, monthEntries, month, today, cards = new Map() }: {
  series: Series[];
  decisions: Map<string, SubscriptionStatus>;
  rules: Recurrence[];
  /** The month's entries already read: a typed one covers what was expected. */
  monthEntries: Pick<Entry, 'date' | 'description' | 'amount' | 'kind' | 'category' | 'source' | 'recurrenceId'>[];
  month: string;
  today: string;
  cards?: Map<string, CardDays>;
}): DetectedMonth {
  const period = month.slice(0, 7);
  const current = today.slice(0, 7);
  const result: DetectedMonth = {
    recurrences: [], planned: [], dismissed: [],
    subscriptions: series.filter((item) => !item.key.startsWith('fixa:')).map((item) => item.key),
  };
  const typed = monthEntries.filter((entry) => !entry.recurrenceId && (entry.source === 'manual' || entry.source === 'installment')
    && (entry.kind === 'expense' || entry.kind === 'income'));
  for (const item of series) {
    if (decisions.get(item.key) === 'ignored') {
      if (!result.dismissed.some(({ key }) => key === item.key)) {
        result.dismissed.push({ key: item.key, name: item.name, income: item.kind === 'income' });
      }
      continue;
    }
    if (rules.some((rule) => (!rule.endMonth || rule.endMonth >= period) && sameBill(rule, item))) continue;
    const paid = item.months.get(period);
    const months = [...item.months.keys()].sort();
    const comes = !paid && period >= current && period > months[months.length - 1]
      && (item.cadence === 'monthly' || item.renews === period);
    if (!paid && !comes) continue;
    if (comes && typed.some((entry) => sameBill(
      { description: entry.description, amount: entry.amount, kind: entry.kind as Recurrence['kind'], category: entry.category, day: dayOfMonth(entry.date) }, item))) continue;

    const id = `detected:${item.id}`;
    const sign = item.kind === 'expense' ? -1 : 1;
    result.recurrences.push({
      id,
      description: item.name,
      amount: sign * (paid?.amount ?? item.amount),
      kind: item.kind,
      category: item.category,
      startMonth: item.cadence === 'yearly' ? period : months[0],
      day: paid?.date.startsWith(period) ? dayOfMonth(paid.date) : item.day,
      ...(item.cardId && { cardId: item.cardId }),
      detected: {
        key: item.key,
        cadence: item.cadence,
        variable: item.variable,
        recent: months.slice(-3).reverse().map((m) => item.months.get(m)!),
      },
    });
    if (!comes) continue;
    const date = dateInMonth(period, item.day);
    result.planned.push({
      id: `${id}:${period}`,
      date,
      description: item.name,
      amount: sign * item.amount,
      kind: item.kind,
      category: item.category,
      status: 'planned',
      source: 'recurrence',
      recurrenceId: id,
      ...(item.cardId && { cardId: item.cardId, invoiceMonth: chargeInvoiceMonth(date, cards.get(item.cardId)) }),
    });
  }
  return result;
}

export const isDetectedId = (id?: string) => Boolean(id?.startsWith('detected:'));
