/**
 * Fixed bills, fixed incomes and subscriptions found in the bank's history, projected into a month
 * as recurrences nobody typed. Computed when the panel is read: nothing is stored, only the user's
 * "it is not one" (table subscription_decisions). The rules throughout, in this order: saying paid
 * what isn't is the worst, so paid takes strong proof and anything less is only "maybe paid"; a
 * weak pattern is left out; and the same bill is not forecast twice.
 */
import type { DetectedSubscription, Entry, Recurrence, SameBill, SubscriptionStatus } from './contracts.ts';
import { addDays, dateInMonth, shiftMonth } from './date.ts';
import { billClass, isBillNotSubscription, isCarrier, isTransfer, isUtility, sameClass } from './household.ts';
import { chargeInvoiceMonth, type CardDays } from './recurring.ts';
import { detectSubscriptions, merchantKey } from './subscriptions.ts';
import { descriptionKey } from './worker/categorize.ts';

/** A confirmed entry of the history: what the detection reads. */
export type PastEntry = Pick<Entry, 'date' | 'description' | 'amount' | 'kind' | 'category' | 'accountId' | 'cardId' |
  'installmentCount' | 'source' | 'recurrenceId'>;

/** `receipts`: the ones added up in a doubtful income's hint. */
type Charge = { date: string; amount: number; receipts?: Charge[] };

const receiptsOf = (charge: Charge) => charge.receipts ?? [charge];

/** Money that may have come in is all of it: the doubtful receipts of a month add up in one hint. */
function addReceipt(hints: Map<string, Charge>, key: string, charge: Charge) {
  const held = hints.get(key);
  hints.set(key, held ? { date: held.date > charge.date ? held.date : charge.date, amount: held.amount + charge.amount,
    receipts: [...receiptsOf(held), ...receiptsOf(charge)] } : charge);
}

/** The hint without the receipts `drop` takes out; nothing when none is left. */
function without(hint: Charge, drop: (one: Charge) => boolean) {
  const left = new Map<string, Charge>();
  for (const one of receiptsOf(hint)) if (!drop(one)) addReceipt(left, '', one);
  return left.get('');
}

/**
 * What a planned entry still adds when the bank shows money that may be it. Income adds only what is
 * missing, so a month never promises more than may come in. A bill (negative) stays whole.
 */
const stillDue = (amount: number, received = 0) => amount > 0 ? Math.max(0, amount - received) : amount;

export interface Series {
  /** What "it is not one" is remembered by; one of two parts of a payee has its own. */
  key: string;
  /** The payee, shared by its parts. */
  payee: string;
  /** Unique in the list (one payee can have two series). */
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
  /** Paid to a person (Pix, transfer). */
  person?: boolean;
  /** Month each charge pays for. */
  months: Map<string, Charge>;
  /** Month → a charge that may pay it: not proof enough, the bill stays to pay. */
  maybe: Map<string, Charge>;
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

interface Traits { household: boolean; salary: boolean; person: boolean; known: boolean; utility: boolean }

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
  const near = (days: number) => members.filter((charge) => dayGap(dayOfMonth(charge.date), day) <= days).length;
  // Paid late for some months and back on the day: one charge every month still says it is a bill.
  const oneAMonth = members.length >= 4 && new Set(members.map((charge) => charge.date.slice(0, 7))).size === members.length;
  // Only for what is known to be a bill: any monthly purchase would pass otherwise.
  if (near(5) < 0.7 * members.length && !(oneAMonth && traits.known && !variable && near(12) === members.length)) return null;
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
    maybe: new Map<string, Charge>(),
    lastDate: members[members.length - 1].date,
    members,
  };
}

type Part = NonNullable<ReturnType<typeof seriesOf>> & { tag: string };

/** Charges of clearly different values (two bills at the same company). */
function byValue(charges: Charge[]) {
  const sorted = [...charges].sort((a, b) => a.amount - b.amount);
  const groups: Charge[][] = [];
  for (const charge of sorted) {
    const group = groups[groups.length - 1];
    if (group && charge.amount <= 1.15 * group[group.length - 1].amount) group.push(charge);
    else groups.push([charge]);
  }
  return groups.map((group) => group.sort((a, b) => a.date.localeCompare(b.date)));
}

/** Two charges almost every month: the first and the second are two bills, however alike. */
function byOrder(charges: Charge[]) {
  const months = new Map<string, Charge[]>();
  for (const charge of charges) {
    const month = charge.date.slice(0, 7);
    months.set(month, [...months.get(month) ?? [], charge]);
  }
  const pairs = [...months.values()].filter((list) => list.length === 2);
  if (pairs.length < 3 || [...months.values()].some((list) => list.length > 2)) return [];
  const [one, two] = [0, 1].map((index) => typicalDay(pairs.map((pair) => pair[index])));
  const groups: Charge[][] = [[], []];
  for (const list of months.values()) {
    list.forEach((charge, index) => {
      const day = dayOfMonth(charge.date);
      groups[list.length === 2 ? index : dayGap(day, one) <= dayGap(day, two) ? 0 : 1].push(charge);
    });
  }
  return groups;
}

/** One payee can be two bills: two fixed days (salary advance and the rest) or two values side by side. */
function partsOf(charges: Charge[], traits: Traits): Part[] {
  if (!charges.length) return [];
  const first = typicalDay(charges);
  const near = charges.filter((charge) => dayGap(dayOfMonth(charge.date), first) <= 5);
  const rest = charges.filter((charge) => !near.includes(charge));
  if (rest.length >= 3) {
    const [one, other] = [near, rest].map((group) => seriesOf(group, traits));
    if (one && other) return [one, other].map((part) => ({ ...part, tag: `d${part.day}` }));
  }
  const whole = seriesOf(charges, traits);
  if (whole) return [{ ...whole, tag: '' }];
  const apart = byValue(charges).map((group) => seriesOf(group, traits)).filter((part) => part !== null);
  // Both running in the same months, or it is one bill that changed price.
  const together = apart.filter((part) => apart.some((other) => other !== part
    && [...part.months.keys()].filter((month) => other.months.has(month)).length >= 2));
  if (together.length) return together.map((part) => ({ ...part, tag: `v${part.amount}` }));
  const ordered = byOrder(charges).map((group) => seriesOf(group, traits));
  return ordered.length && ordered.every((part) => part !== null)
    ? ordered.map((part, index) => ({ ...part!, tag: `n${index + 1}` })) : [];
}

/**
 * Which charge pays which month. Paid takes strong proof: a value in the usual range, a new value
 * that came a second month, or a utility's only charge of the month near its day. Any other charge
 * of the payee is only "maybe", and the bill stays to pay.
 */
function settle(parts: Part[], charges: Charge[], utility: boolean, income: boolean) {
  const used = new Set(parts.flatMap((part) => part.members));
  const close = (a: number, b: number, share: number) => Math.abs(a - b) <= share * b;
  for (const part of parts) {
    if (utility) continue;
    const sorted = [...part.months.keys()].sort();
    const latest = sorted[sorted.length - 1];
    const charge = part.months.get(latest)!;
    const previous = sorted.slice(-4, -1).map((month) => part.months.get(month)!.amount);
    if (!previous.length || close(charge.amount, median(previous), 0.15) || close(charge.amount, previous[previous.length - 1], 0.03)) continue;
    part.months.delete(latest);
    part.maybe.set(latest, charge);
  }
  for (const charge of charges.filter((item) => !used.has(item))) {
    const open = parts.map((part) => ({ part, month: payingMonth(charge.date, part.day) }))
      .filter(({ part, month }) => !part.months.has(month) && month > [...part.months.keys()].sort()[0]
        && days(dateInMonth(month, part.day), charge.date) <= 20
        && charge.amount >= 0.5 * part.amount && charge.amount <= 3 * part.amount)
      .sort((a, b) => dayGap(dayOfMonth(charge.date), a.part.day) - dayGap(dayOfMonth(charge.date), b.part.day));
    if (!open.length) continue;
    const { part, month } = open[0];
    const before = part.months.get(shiftMonth(month, -1)) ?? part.maybe.get(shiftMonth(month, -1));
    const only = parts.length === 1 && charges.filter((other) => payingMonth(other.date, part.day) === month).length === 1;
    const proof = (before && close(charge.amount, before.amount, 0.03))
      || (utility && only && dayGap(dayOfMonth(charge.date), part.day) <= 5);
    const held = part.maybe.get(month);
    // Of two doubtful bills, the one closest to the usual value is shown; receipts add up.
    if (proof) part.months.set(month, charge);
    else if (income) addReceipt(part.maybe, month, charge);
    else if (!held || Math.abs(charge.amount - part.amount) < Math.abs(held.amount - part.amount)) part.maybe.set(month, charge);
    if (charge.date > part.lastDate) part.lastDate = charge.date;
  }
  for (const part of parts) {
    if (part.variable) continue;
    const [before, latest] = [...part.months.keys()].sort().slice(-2).map((month) => part.months.get(month)!.amount);
    // Twice in a row is the new price.
    if (latest !== undefined && close(latest, before, 0.03)) part.amount = latest;
  }
}

/** Money that left one of the user's accounts and arrived in another. */
function ownTransfers(history: PastEntry[], text: (description: string) => string) {
  const moved = /\b(pix|ted|doc|transferencia)\b/;
  const arrivals = new Map<string, PastEntry[]>();
  for (const entry of history) {
    if (!entry.accountId || entry.amount <= 0) continue;
    const key = `${entry.amount}:${entry.date}`;
    const list = arrivals.get(key);
    if (list) list.push(entry);
    else arrivals.set(key, [entry]);
  }
  const own = new Set<PastEntry>();
  for (const out of history) {
    if (!out.accountId || out.amount >= 0) continue;
    for (const offset of [0, 1, -1]) {
      const back = arrivals.get(`${-out.amount}:${addDays(out.date, offset)}`)?.find((entry) => entry.accountId !== out.accountId
        && !own.has(entry) && (moved.test(text(entry.description)) || moved.test(text(out.description))));
      if (!back) continue;
      own.add(out);
      own.add(back);
      break;
    }
  }
  return own;
}

/** Words that say which bill it is, not how it was paid. */
const generic = new Set([...noise, 'assinatura', 'mensalidade', 'plano', 'servicos', 'servico', 'brasil', 'mensal', 'cartao',
  'deposito', 'lancamento', 'compras', 'fatura', 'parcela', 'casa', 'apartamento', 'seguro', 'taxa']);
const words = (text: string) => descriptionKey(text).split(' ').filter((word) => word.length >= 4 && !generic.has(word));
const vague = new Set(['', 'transferencias', 'sem categoria', 'outros', 'receitas']);

type Known = Pick<Recurrence, 'description' | 'amount' | 'kind' | 'category' | 'day'>;
type Found = { name: string; kind: Known['kind']; amount: number; day: number; category: string; person?: boolean };

const sharesWord = (typed: Known, found: Found) => {
  const mine = words(typed.description);
  return words(found.name).some((word) => mine.includes(word));
};
const offBy = (typed: Known, found: Found) => Math.abs(Math.abs(typed.amount) - found.amount) / Math.max(1, Math.abs(typed.amount));
const classOf = (found: Found) => billClass(found.name) ?? (found.category === 'Salário' ? 'salario' : undefined);

/**
 * Whether a typed bill and one found at the bank are to be counted once. 'same': the names say so.
 * 'maybe': only kind, value or day suggest it (said on the screen). Neither means it is paid: that
 * is `proves`. Names that say different kinds of bill are never the same.
 */
export function sameBill(typed: Known, found: Found): 'same' | 'maybe' | null {
  if (typed.kind !== found.kind) return null;
  const mine = billClass(typed.description);
  const theirs = classOf(found);
  if (mine && theirs && !sameClass(mine, theirs)) return null;
  const utility = isUtility(mine ?? theirs);
  const ratio = found.amount / Math.max(1, Math.abs(typed.amount));
  // Much dearer or cheaper under the same name is another charge (an extra fee, a second plan).
  const near = utility ? ratio >= 0.4 && ratio <= 2.5 : ratio >= 0.7 && ratio <= 1.45;
  // Pay comes in parts, or net of a typed gross: the word "salário" doesn't say which one, the value does.
  if (mine === 'salario' && theirs === 'salario') return ratio >= 0.4 && ratio <= 2.5 ? 'same' : null;
  if (sharesWord(typed, found)) return near ? 'same' : null;
  if (mine && theirs) return !near ? null : utility ? 'same' : 'maybe';
  const off = offBy(typed, found);
  const apart = dayGap(typed.day, found.day);
  // Salary comes under the employer's name.
  if (mine === 'salario') return off <= 0.3 && apart <= 5 ? 'maybe' : null;
  // The bills of the house are not paid to a person.
  if (isUtility(mine) && found.person) return null;
  if ((mine === 'internet' || mine === 'telefone') && isCarrier(found.name)) return off <= 0.25 && apart <= 7 ? 'maybe' : null;
  // The bank says which bill it is and the typed one says nothing: only nearly the same value and day.
  if (!mine && theirs) return off <= 0.03 && apart <= 5 ? 'maybe' : null;
  // Rent, fees and tuition are raised once a year and the typed value stays behind.
  if ((mine === 'aluguel' || mine === 'condominio' || mine === 'escola') && off <= 0.2 && apart <= 5) return 'maybe';
  return off <= 0.1 && apart <= 7 ? 'maybe' : null;
}

/** Strong proof that this charge of a found bill is the typed one being paid. */
function proves(rule: Recurrence, item: Series, charge: Charge, alone: boolean) {
  const mine = billClass(rule.description);
  const ratio = charge.amount / Math.max(1, Math.abs(rule.amount));
  const usual = ratio >= 0.85 && ratio <= 1.15;
  if (usual && (sharesWord(rule, item) || mine === 'salario')) return true;
  const theirs = classOf(item);
  return isUtility(mine) && theirs === mine && alone && dayGap(dayOfMonth(charge.date), rule.day) <= 7 && ratio >= 0.5 && ratio <= 3;
}

/**
 * Each typed bill takes at most one of the found ones (the closest); a salary takes all its parts.
 * One the bank already ties to its own payee takes none.
 */
function matchTyped(rules: Recurrence[], series: Series[], decisions: Map<string, SubscriptionStatus>, linked: ReadonlySet<string>) {
  const free = rules.filter((rule) => !linked.has(rule.id));
  const pairs = series.filter((item) => decisions.get(`separada:${item.key}`) !== 'confirmed')
    .flatMap((item) => free.flatMap((rule) => {
      const level = sameBill(rule, item);
      if (!level) return [];
      const rank = sharesWord(rule, item) ? 0 : level === 'same' ? 1 : 2;
      return [{ item, rule, level, rank }];
    }))
    .sort((a, b) => a.rank - b.rank || offBy(a.rule, a.item) - offBy(b.rule, b.item) || dayGap(a.rule.day, a.item.day) - dayGap(b.rule.day, b.item.day));
  const matched = new Map<string, { rule: Recurrence; level: 'same' | 'maybe' }>();
  const used = new Set<string>();
  for (const { item, rule, level } of pairs) {
    if (matched.has(item.id) || used.has(rule.id)) continue;
    matched.set(item.id, { rule, level });
    used.add(rule.id);
    if (item.category !== 'Salário') continue;
    for (const part of series) if (part.payee === item.payee && !matched.has(part.id)) matched.set(part.id, { rule, level });
  }
  return matched;
}

/** Typed bills the bank has already tied to a payment. */
export const linkedRules = (history: PastEntry[]) =>
  new Set(history.flatMap((entry) => entry.recurrenceId ? [entry.recurrenceId] : []));

/** The decision that leaves this one out: the whole payee, or this part of it. */
function ignoredBy(item: Series, decisions: Map<string, SubscriptionStatus>) {
  if (decisions.get(item.payee) === 'ignored') return item.payee;
  if (decisions.get(item.key) === 'ignored') return item.key;
  for (const [key, status] of decisions) {
    if (status !== 'ignored' || !key.startsWith(`${item.payee}#`) || key[item.payee.length + 1] === 'n') continue;
    const value = Number(key.slice(item.payee.length + 2));
    if (key[item.payee.length + 1] === 'd' ? dayGap(value, item.day) <= 5 : Math.abs(item.amount - value) <= 0.15 * value) return key;
  }
  return undefined;
}

/** The newest day the bank sent anything on each account or card: a silent bank stops nothing. */
function lastSeen(history: PastEntry[]) {
  const seen = new Map<string, string>();
  for (const entry of history) {
    // Only what the bank brought: an entry typed today says nothing about the bank.
    if (!fromBank.has(entry.source)) continue;
    const source = entry.accountId ?? entry.cardId ?? '';
    if ((seen.get(source) ?? '') < entry.date) seen.set(source, entry.date);
  }
  return seen;
}

/** The same description is read many times: normalise each one once. */
function reader(read: (description: string) => string) {
  const known = new Map<string, string>();
  return (description: string) => {
    let value = known.get(description);
    if (value === undefined) known.set(description, value = read(description));
    return value;
  };
}

function fixedSeries(
  history: PastEntry[],
  /** Merchant keys of the subscriptions, and payees ("out:name") of the typed bills. */
  taken: { merchants: ReadonlySet<string>; payees: ReadonlySet<string> },
  today: string,
): Series[] {
  const text = reader(descriptionKey);
  const payeeOf = reader(billKey);
  const merchantOf = reader(merchantKey);
  const own = ownTransfers(history, text);
  const seen = lastSeen(history);
  const payees = new Map<string, PastEntry[]>();
  for (const entry of history) {
    if (!fromBank.has(entry.source) || own.has(entry) || (entry.installmentCount ?? 1) > 1) continue;
    const kind = entry.amount < 0 ? 'out' : 'in';
    if (!(kind === 'out' ? entry.kind === 'expense' || entry.kind === 'uncategorized' : entry.kind === 'income' || entry.kind === 'uncategorized')) continue;
    const category = text(entry.category);
    // A bill the bank put under "Assinaturas" is still a bill: it must be listed somewhere.
    if (neverCategory.has(category) && !(category === 'assinaturas' && isBillNotSubscription(entry.description))) continue;
    if (neverBill.test(text(entry.description))) continue;
    if (shopping.has(category) && !billClass(entry.description)) continue;
    const payee = payeeOf(entry.description);
    if (payee.length < 3 || taken.payees.has(`${kind}:${payee}`)) continue;
    if (!isTransfer(entry.description) && taken.merchants.has(merchantOf(entry.description))) continue;
    const key = `fixa:${kind}:${payee}`;
    const list = payees.get(key);
    if (list) list.push(entry);
    else payees.set(key, [entry]);
  }

  const found: Series[] = [];
  for (const [payee, all] of payees) {
    all.sort((a, b) => a.date.localeCompare(b.date));
    const latest = all[all.length - 1];
    const entries = all.filter((entry) => entry.date >= addDays(latest.date, -200));
    // Bought from often: a store, not a bill.
    if (entries.length > 2 * new Set(entries.map((entry) => entry.date.slice(0, 7))).size + 1) continue;
    const category = text(latest.category);
    const salary = latest.amount > 0 && (billClass(latest.description) === 'salario' || category === 'salario');
    const kindOfBill = billClass(latest.description);
    const household = latest.amount < 0 && (Boolean(kindOfBill && kindOfBill !== 'salario') || category === 'moradia');
    const person = !salary && !household && (isTransfer(latest.description) || category === 'transferencias');
    const known = Boolean(kindOfBill) || category === 'moradia';
    const utility = latest.amount < 0 && isUtility(kindOfBill);
    const charges = entries.map((entry) => ({ date: entry.date, amount: Math.abs(entry.amount) }));
    const traits = { household, salary, person, known, utility };
    let parts = partsOf(charges, traits);
    // Odd charges this month don't undo a bill seen until last month: it would vanish unpaid.
    // One more of the usual value on another day is not odd: it says the pattern was chance.
    if (!parts.length) {
      const current = charges.filter((charge) => charge.date.slice(0, 7) === today.slice(0, 7));
      const earlier = partsOf(charges.filter((charge) => !current.includes(charge)), traits);
      const odd = (charge: Charge) => earlier.every((part) => Math.abs(charge.amount - part.amount) > 0.1 * part.amount);
      if (current.length > 1 || current.some(odd)) parts = earlier;
    }
    settle(parts, charges, utility, latest.amount > 0);

    parts.forEach((item) => {
      const source = latest.accountId ?? latest.cardId ?? '';
      const newest = addDays(seen.get(source) ?? today, 3);
      const asOf = newest < today ? newest : today;
      const next = shiftMonth([...item.months.keys(), ...item.maybe.keys()].sort().at(-1)!, 1);
      // Stopped: the next one is well overdue (or nothing for a long time, whatever the bank did).
      if (asOf > addDays(dateInMonth(next, item.day), 20) || days(item.lastDate, today) > 100) return;
      const key = item.tag ? `${payee}#${item.tag}` : payee;
      found.push({
        key,
        payee,
        id: key,
        name: billName(latest.description),
        kind: latest.amount < 0 ? 'expense' : 'income',
        category: salary ? 'Salário' : household && ['transferencias', 'sem categoria', 'assinaturas'].includes(category)
          ? 'Moradia' : latest.category,
        cadence: 'monthly',
        day: item.day,
        amount: item.amount,
        variable: item.variable,
        ...(latest.cardId && { cardId: latest.cardId }),
        ...((person || isTransfer(latest.description)) && { person: true }),
        months: item.months,
        maybe: item.maybe,
      });
    });
  }
  return found;
}

/** The detector's subscriptions (yearly plans in installments stay with the installments). */
function subscriptionSeries(byMerchant: Map<string, PastEntry[]>, list: DetectedSubscription[]): Series[] {
  return list.filter((item) => !item.installments && item.status !== 'cancelled').map((item) => {
    const mine = byMerchant.get(item.key) ?? [];
    const charges = mine
      .filter((entry) => [item.amount, item.previousAmount].some((value) => value && Math.abs(-entry.amount - value) <= 0.25 * value))
      .map((entry) => ({ date: entry.date, amount: -entry.amount }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const day = dayOfMonth(item.lastDate);
    const latest = mine.find((entry) => entry.date === item.lastDate);
    return {
      key: item.key,
      payee: item.key,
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
      maybe: new Map<string, Charge>(),
      ...(item.cadence === 'yearly' && { renews: item.nextDate.slice(0, 7) }),
    };
  });
}

export function detectSeries(history: PastEntry[], decisions: Map<string, SubscriptionStatus>, today: string, rules: Pick<Recurrence, 'id' | 'endMonth'>[] = []) {
  const running = new Set(rules.filter((rule) => !rule.endMonth || rule.endMonth >= today.slice(0, 7)).map((rule) => rule.id));
  const mine = history.filter((entry) => entry.date <= today);
  // Entries recognised as a typed bill belong to it, ended or not: ending one must not bring it back.
  const free = mine.filter((entry) => !entry.recurrenceId);
  const linked = mine.filter((entry) => entry.recurrenceId && running.has(entry.recurrenceId));
  // A Pix starts with the same words for everyone: it is only the typed bill's by the whole payee.
  const typed = new Set(linked.filter((entry) => !isTransfer(entry.description)).map((entry) => merchantKey(entry.description)).filter(Boolean));
  const payees = new Set(linked.map((entry) => `${entry.amount < 0 ? 'out' : 'in'}:${billKey(entry.description)}`));

  const merchantOf = reader(merchantKey);
  const groups = new Map<string, [string, number][]>();
  const byMerchant = new Map<string, PastEntry[]>();
  const inCategory = new Set<string>();
  for (const entry of free) {
    if (entry.kind !== 'expense' || entry.amount >= 0) continue;
    const merchant = merchantOf(entry.description);
    const same = byMerchant.get(merchant);
    if (same) same.push(entry);
    else byMerchant.set(merchant, [entry]);
    if (descriptionKey(entry.category) === 'assinaturas') inCategory.add(merchant);
    if ((entry.installmentCount ?? 1) > 1) continue;
    const list = groups.get(entry.description);
    if (list) list.push([entry.date, -entry.amount]);
    else groups.set(entry.description, [[entry.date, -entry.amount]]);
  }
  const subscriptions = detectSubscriptions([...groups].map(([description, charges]) => ({ description, charges })), decisions, today)
    // Outside "Assinaturas", two equal purchases are not one yet: it takes a third.
    .filter((item) => item.status !== 'suggested' || item.cadence === 'yearly' || item.charges >= 3 || inCategory.has(item.key));
  // Whatever the user said about a subscription, it is not offered again as a fixed bill.
  const merchants = new Set([...subscriptions.map((item) => item.key), ...typed]);
  return [
    ...subscriptionSeries(byMerchant, subscriptions.filter((item) => item.status !== 'ignored' && !typed.has(item.key))),
    ...fixedSeries(free, { merchants, payees }, today),
  ];
}

/** What the bank already shows of the typed bills, by "rule:month". */
interface BankShows {
  /** What is still to come when it is proven paid (0: all of it). */
  expected: Map<string, number>;
  /** How much of what `expected` already took out is a receipt the app is asking about. */
  askedPaid: Map<string, number>;
  /** A payment that may be it: it stays to pay. */
  maybe: Map<string, Charge>;
}

function stillToCome(matched: ReturnType<typeof matchTyped>, series: Series[], { expected, askedPaid, maybe }: BankShows, asked: ReadonlySet<string>) {
  const paid = new Map<string, { rule: Recurrence; sum: number; asked: number }>();
  const parts = new Map<string, number>();
  const payees = new Map<string, number>();
  for (const item of series) payees.set(item.payee, (payees.get(item.payee) ?? 0) + 1);
  for (const item of series) {
    const match = matched.get(item.id);
    if (!match) continue;
    const { rule, level } = match;
    parts.set(rule.id, (parts.get(rule.id) ?? 0) + 1);
    const alone = payees.get(item.payee) === 1;
    for (const [month, charge] of [...item.maybe, ...item.months]) {
      const key = `${rule.id}:${month}`;
      const proven = item.months.get(month) === charge && level === 'same';
      // A salary in parts: each one proven by its name, the value by their sum.
      const part = proven && billClass(rule.description) === 'salario' && !alone;
      if (part || (proven && proves(rule, item, charge, alone))) {
        const before = paid.get(key);
        paid.set(key, { rule, sum: (before?.sum ?? 0) + charge.amount,
          asked: (before?.asked ?? 0) + (asked.has(`${charge.date}:${charge.amount}`) ? charge.amount : 0) });
      }
      else if (rule.kind === 'income') addReceipt(maybe, key, charge);
      else if (charge.amount >= 0.5 * Math.abs(rule.amount) && charge.amount <= 3 * Math.abs(rule.amount)) maybe.set(key, charge);
    }
  }
  for (const [key, { rule, sum, asked: questioned }] of paid) {
    const whole = Math.abs(rule.amount);
    if (sum >= 0.85 * whole) expected.set(key, 0);
    else if ((parts.get(rule.id) ?? 0) > 1) expected.set(key, whole - sum);
    if (expected.has(key)) askedPaid.set(key, questioned);
  }
}

/**
 * A single payment that names the typed bill (no history yet): said, never taken as paid. Pay comes
 * in pieces on any day, so every salary receipt no history holds counts against what is expected. A
 * receipt takes from one expected income only. `asked` and `refused`: as in detectedInMonth.
 */
function namedPayments(rules: Recurrence[], series: Series[], entries: MonthEntry[], period: string,
  { expected, maybe }: BankShows, asked: ReadonlySet<string>, refused: ReadonlySet<string>) {
  const held = new Set([...asked, ...series.flatMap((item) => [...item.months.values(), ...item.maybe.values()])
    .flatMap(receiptsOf).map((charge) => `${charge.date}:${charge.amount}`)]);
  const used = new Set<MonthEntry>();
  // The dearest first: it is the one with the most to lose from a receipt that is not its own.
  for (const rule of [...rules].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))) {
    const key = `${rule.id}:${period}`;
    const income = rule.kind === 'income';
    const mine = billClass(rule.description);
    const wages = income && mine === 'salario';
    if (!wages && (expected.has(key) || maybe.has(key))) continue;
    const found = entries.filter((entry) => {
      const amount = Math.abs(entry.amount);
      const theirs = billClass(entry.description) ?? (wages && entry.category === 'Salário' ? 'salario' : undefined);
      return !entry.recurrenceId && fromBank.has(entry.source) && entry.kind === rule.kind && !used.has(entry)
        && !held.has(`${entry.date}:${amount}`) && !refused.has(`${rule.id}:${entry.date}:${amount}`)
        && (mine && theirs ? sameClass(mine, theirs) : words(entry.description).some((word) => words(rule.description).includes(word)))
        && (wages || (amount >= 0.5 * Math.abs(rule.amount) && amount <= 3 * Math.abs(rule.amount)
          && dayGap(dayOfMonth(entry.date), rule.day) <= 10));
    });
    for (const entry of wages ? found : found.slice(0, 1)) {
      if (income) used.add(entry);
      addReceipt(maybe, key, { date: entry.date, amount: Math.abs(entry.amount) });
    }
  }
}

/**
 * The typed bills' planned charges: without what the bank proves paid, and saying what may be.
 * `asked`: "rule:month" with a bank match of its own, which keeps its way of being answered, and the
 * cents of the receipt it is asking about (0 when it asks about none). A bill waits whole for the
 * answer; an income still takes out the other receipts, and none of them twice.
 */
export function withoutPaid(entries: Entry[], { expected, askedPaid, maybe }: BankShows, asked: ReadonlyMap<string, number> = new Map()) {
  return entries.flatMap((entry) => {
    if (entry.status !== 'planned' || entry.source !== 'recurrence' || !entry.recurrenceId) return [entry];
    const key = `${entry.recurrenceId}:${entry.date.slice(0, 7)}`;
    const hint = maybe.get(key);
    const question = asked.get(key);
    const left = expected.get(key);
    if (question !== undefined) {
      const received = Math.max(0, question - (askedPaid.get(key) ?? 0)) + (hint?.amount ?? 0);
      return [{ ...entry, amount: entry.amount > 0 ? stillDue(left ?? entry.amount, received) : entry.amount }];
    }
    const amount = left === undefined ? entry.amount : Math.sign(entry.amount) * left;
    // An income with nothing left stays listed, to say which receipt may be it.
    return amount ? [{ ...entry, amount: stillDue(amount, hint?.amount), ...(hint && { maybePaid: { date: hint.date, amount: hint.amount } }) }] : [];
  });
}

type MonthEntry = Pick<Entry, 'date' | 'description' | 'amount' | 'kind' | 'category' | 'source' | 'recurrenceId' | 'status'>;

export interface DetectedMonth {
  recurrences: Recurrence[];
  /** Still to come in the month. */
  planned: Entry[];
  /** Found, but the user said it is not one. */
  dismissed: { key: string; name: string; income: boolean }[];
  /** Merchant keys of the subscription series the bills count, whatever the month. */
  subscriptions: string[];
  /** Counted once with a typed bill although the names don't tell (said on the screen). */
  together: SameBill[];
  /** "rule:month" of typed bills: still to come when proven paid, and payments that may be them. */
  expected: Map<string, number>;
  /** What `expected` took out that the app is still asking about. */
  askedPaid: Map<string, number>;
  maybe: Map<string, Charge>;
}

/**
 * What the detected series add to `month`: paid ones are only listed (the bank's entry is already
 * in the totals); the ones not seen yet are planned, only from the current month on.
 */
export function detectedInMonth({ series, decisions, rules, linked = new Set(), asked = new Set(), refused = new Set(),
  monthEntries, month, today, cards = new Map() }: {
  series: Series[];
  decisions: Map<string, SubscriptionStatus>;
  rules: Recurrence[];
  /** Typed bills the bank has tied to a payment (linkedRules). */
  linked?: ReadonlySet<string>;
  /** "date:cents" of the receipts a question of the app is about. */
  asked?: ReadonlySet<string>;
  /** "rule:date:cents" of the payments the user said are not that typed bill. */
  refused?: ReadonlySet<string>;
  /** The month's entries already read: a typed one covers what was expected. */
  monthEntries: MonthEntry[];
  month: string;
  today: string;
  cards?: Map<string, CardDays>;
}): DetectedMonth {
  const period = month.slice(0, 7);
  const current = today.slice(0, 7);
  const result: DetectedMonth = { recurrences: [], planned: [], dismissed: [], subscriptions: [], together: [], expected: new Map(), askedPaid: new Map(), maybe: new Map() };
  const typed = monthEntries.filter((entry) => !entry.recurrenceId && (entry.source === 'manual' || entry.source === 'installment')
    && (entry.kind === 'expense' || entry.kind === 'income'));
  const kept = series.filter((item) => {
    const key = ignoredBy(item, decisions);
    if (key && !result.dismissed.some((other) => other.key === key)) {
      result.dismissed.push({ key, name: item.name, income: item.kind === 'income' });
    }
    return !key;
  });
  const running = rules.filter((rule) => !rule.endMonth || rule.endMonth >= period);
  const matched = matchTyped(running, kept, decisions, linked);
  stillToCome(matched, kept, result, asked);
  namedPayments(running, kept, monthEntries, period, result, asked, refused);
  // A receipt being asked about already takes from that question; a refused one is not that bill.
  const spare = (charge: Charge, rule = '') => without(charge, (one) =>
    asked.has(`${one.date}:${one.amount}`) || refused.has(`${rule}:${one.date}:${one.amount}`));
  for (const [key, charge] of result.maybe) {
    const rest = spare(charge, key.split(':')[0]);
    if (rest) result.maybe.set(key, rest);
    else result.maybe.delete(key);
  }
  for (const item of kept) {
    const paid = item.months.get(period);
    const months = [...item.months.keys()].sort();
    const comes = !paid && period >= current && period > months[months.length - 1]
      && (item.cadence === 'monthly' || item.renews === period);
    const match = matched.get(item.id);
    if (match) {
      const { rule, level } = match;
      if (level === 'maybe' && (paid || comes)) {
        result.together.push({
          key: item.key, name: item.name, amount: paid?.amount ?? item.maybe.get(period)?.amount ?? item.amount, ruleId: rule.id, ruleName: rule.description,
          income: item.kind === 'income', subscription: item.category === 'Assinaturas',
        });
      }
      continue;
    }
    if (!item.key.startsWith('fixa:')) result.subscriptions.push(item.key);
    if (!paid && !comes) continue;
    // A typed entry covers it when the names say so, or it is the very same value, day and category.
    if (comes && typed.some((entry) => {
      const known = { description: entry.description, amount: entry.amount, kind: entry.kind as Recurrence['kind'], category: entry.category, day: dayOfMonth(entry.date) };
      return sameBill(known, item) === 'same' || (entry.status === 'planned' && known.kind === item.kind
        && offBy(known, item) <= 0.005 && dayGap(known.day, item.day) <= 3
        && !vague.has(descriptionKey(entry.category)) && descriptionKey(entry.category) === descriptionKey(item.category));
    })) continue;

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
    const doubt = item.maybe.get(period);
    const hint = doubt && spare(doubt);
    result.planned.push({
      ...(hint && { maybePaid: { date: hint.date, amount: hint.amount } }),
      id: `${id}:${period}`,
      date,
      description: item.name,
      amount: stillDue(sign * item.amount, hint?.amount),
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
