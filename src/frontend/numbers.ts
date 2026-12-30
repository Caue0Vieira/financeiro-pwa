/**
 * What the screens say about numbers recognised from the bank: paid bills, the "was it paid?"
 * question and how old or incomplete the bank data is. Pure: no React, no database.
 */
import type { BankProduct, DashboardPart, Invoice, Recurrence } from '../contracts';
import type { PanelBank, PanelDashboard, PanelMatch } from '../backend/panel';
import { dateInMonth } from '../date.ts';
import { recurringGroups } from './commitments.ts';
import { invoiceAmounts } from './invoiceAmounts.ts';

export const oldAfterHours = 48;
const zone = 'America/Sao_Paulo';

const monthShort = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const monthLong = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
/** "05 de dez" for an AAAA-MM-DD date. */
export const shortDay = (date: string) => `${date.slice(8, 10)} de ${monthShort[Number(date.slice(5, 7)) - 1]}`;

const dayIn = (instant: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);

/** "hoje às 14h", "ontem às 9h05", "em 26 de dez às 14h". */
export function bankMoment(iso: string, now = new Date()) {
  const instant = new Date(iso);
  const day = dayIn(instant);
  const [hour, minute] = new Intl.DateTimeFormat('pt-BR', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(instant).split(':');
  const time = `${Number(hour)}h${minute === '00' ? '' : minute}`;
  if (day === dayIn(now)) return `hoje às ${time}`;
  if (day === dayIn(new Date(now.getTime() - 86_400_000))) return `ontem às ${time}`;
  return `em ${shortDay(day)} às ${time}`;
}

/** Days a bank may go without an entry before the date of its last update stops being said. */
const quietDays = 2;

/**
 * Pluggy may date a connection today while the bank has sent nothing new. With no entry for days
 * before that date, what can be said is when the last one is from: returns that day, or null.
 */
export function quietSince(bank: { bankUpdatedAt?: string | null; lastEntryOn?: string | null } | null | undefined, now = new Date()) {
  const last = bank?.lastEntryOn;
  if (!last) return null;
  const said = dayIn(bank.bankUpdatedAt ? new Date(bank.bankUpdatedAt) : now);
  return (Date.parse(said) - Date.parse(last)) / 86_400_000 > quietDays ? last : null;
}
export const lastEntryText = (day: string) => `Último lançamento do banco em ${shortDay(day)}`;

/**
 * What dates a bank balance, in the order the Bancos screen uses: the bank's own data, and only
 * without any, the day the app read it (said as such).
 */
export function balanceDated(bank: { bankUpdatedAt?: string | null; lastEntryOn?: string | null } | undefined, readAt?: string, now = new Date()) {
  const quiet = quietSince(bank, now);
  if (quiet) return `último lançamento do banco em ${quiet}`;
  if (bank?.bankUpdatedAt) return `banco atualizou em ${dayIn(new Date(bank.bankUpdatedAt))}`;
  return readAt ? `lido pelo app em ${dayIn(new Date(readAt))}, sem data do banco` : '';
}

/** The connection that waited longest for its bank, when it is 48 h or more. */
export function oldBank(banks: PanelBank[] | undefined, now = new Date()) {
  const dated = (banks ?? []).filter((bank) => bank.bankUpdatedAt)
    .sort((a, b) => a.bankUpdatedAt!.localeCompare(b.bankUpdatedAt!));
  const oldest = dated[0];
  if (!oldest) return null;
  const age = now.getTime() - new Date(oldest.bankUpdatedAt!).getTime();
  if (age < oldAfterHours * 3_600_000) return null;
  return {
    name: oldest.name,
    at: oldest.bankUpdatedAt!,
    days: Math.floor(age / 86_400_000),
    only: (banks ?? []).length === 1,
  };
}

export function oldBankText(old: NonNullable<ReturnType<typeof oldBank>>) {
  const who = old.only ? 'O banco' : old.name;
  return `${who} atualizou em ${shortDay(dayIn(new Date(old.at)))}, há ${old.days} dias. Os números podem estar atrasados.`;
}

const missingNames: Record<BankProduct, { what: string; plural: boolean }> = {
  accounts: { what: 'a conta', plural: false },
  creditCards: { what: 'o cartão', plural: false },
  transactions: { what: 'os lançamentos', plural: true },
  investments: { what: 'os investimentos', plural: true },
};

/** One line, no codes: the technical detail stays on the server side. */
export const failedSyncText = "A última sincronização teve uma falha. Parte pode estar atrasada.";

/** "Faltou o cartão", "Faltaram os lançamentos", "Faltaram a conta e o cartão". */
export function missingText(products: BankProduct[]) {
  const names = products.map((product) => missingNames[product]).filter(Boolean);
  if (!names.length) return '';
  const list = names.map(({ what }) => what);
  const joined = list.length > 1 ? `${list.slice(0, -1).join(', ')} e ${list.at(-1)}` : list[0];
  return `${names.length > 1 || names[0].plural ? 'Faltaram' : 'Faltou'} ${joined}`;
}

/** Banks whose last update came in part. */
export const partialBanks = (banks: PanelBank[] | undefined) => (banks ?? []).filter((bank) => bank.stale.length);

export const failed = (data: Pick<PanelDashboard, 'failedParts'>, part: DashboardPart) => Boolean(data.failedParts?.includes(part));

/** What stands in for the invoices when they did not load: never an empty or a partial list. */
export const invoicesNotLoaded = 'não carregaram agora; não dá para saber quanto falta nem o que foi pago';

/** What is still missing (or unconfirmed) on the invoice a match pays; undefined when it is not at hand. */
export function matchLeft(data: PanelDashboard, match: PanelMatch) {
  if (match.kind !== 'invoice_payment' || match.month !== data.month) return undefined;
  const invoice = data.invoices.find((item) => item.cardId === match.cardId && item.month === match.month);
  if (!invoice) return undefined;
  const { left, unconfirmed } = invoiceAmounts(invoice);
  return left + unconfirmed;
}

/** Title of the receipt: an invoice is only called paid when nothing is missing. */
export function receiptTitle(data: PanelDashboard, match: PanelMatch) {
  const name = matchName(data, match);
  if (match.kind !== 'invoice_payment') return `${name}: ${isIncomeMatch(data, match) ? 'recebido' : 'pago'}`;
  const left = matchLeft(data, match);
  return left === undefined ? `Pagamento da ${name}` : left ? `${name}: paga em parte` : `${name} está paga`;
}

/** Why the app linked this entry, in one line. */
export function whyText(match: PanelMatch) {
  if (match.confirmedAt) {
    return match.kind === 'recurrence'
      ? 'Você confirmou. Nas próximas vezes a Cintila reconhece sozinha.'
      : 'Você confirmou.';
  }
  return {
    learned: 'Mesmo texto de um pagamento que você já confirmou.',
    name: 'O nome bate com a conta e o valor é parecido.',
    amount: 'Mesmo valor, perto do vencimento.',
    total: 'Mesmo valor da fatura.',
    near: 'Valor perto do da fatura.',
  }[match.reason];
}

const ruleOf = (data: PanelDashboard, match: PanelMatch) => data.recurrences.find((rule) => rule.id === match.recurrenceId);
const cardOf = (data: PanelDashboard, match: { cardId?: string }) => data.cards.find((card) => card.id === match.cardId);

/** The name of what the match pays: the bill, the income or the card invoice. */
export function matchName(data: PanelDashboard, match: PanelMatch) {
  if (match.kind === 'invoice_payment') return `Fatura ${cardOf(data, match)?.name ?? 'do cartão'}`;
  return ruleOf(data, match)?.description ?? 'Conta fixa';
}

export const isIncomeMatch = (data: PanelDashboard, match: PanelMatch) => ruleOf(data, match)?.kind === 'income';

export function questionTitle(data: PanelDashboard, match: PanelMatch) {
  const what = /\bpix\b/i.test(match.entry.description) ? 'Este Pix' : 'Este lançamento';
  const month = match.month === data.month ? '' : ` de ${monthLong[Number(match.month.slice(5)) - 1]}`;
  if (match.kind === 'invoice_payment') return `${what} pagou a fatura ${cardOf(data, match)?.name ?? 'do cartão'}${month}?`;
  return `${what} é de ${matchName(data, match)}${month}?`;
}

/** "27 de dez · Banco Inter". */
export function entryDetail(data: PanelDashboard, match: PanelMatch) {
  const bank = data.accounts.find((account) => account.id === match.entry.accountId)?.name;
  return [shortDay(match.entry.date), bank].filter(Boolean).join(' · ');
}

/**
 * Suggestions waiting for the user, the month on screen first and then the newest. `hidden` holds
 * the ones just answered and not sent yet.
 */
export function questions(data: PanelDashboard, hidden: ReadonlySet<string> = new Set()) {
  if (failed(data, 'matches')) return [];
  return (data.matches ?? [])
    .filter((match) => match.status === 'suggested' && !hidden.has(match.id))
    // A rule or card that is gone has nothing left to confirm.
    .filter((match) => (match.kind === 'recurrence' ? ruleOf(data, match) : cardOf(data, match)))
    .sort((a, b) => Number(b.month === data.month) - Number(a.month === data.month)
      || b.month.localeCompare(a.month) || b.createdAt.localeCompare(a.createdAt));
}

/** The match of one bill in the month on screen, by status. */
export function matchFor(data: PanelDashboard, target: { ruleId: string } | { cardId: string }, status: PanelMatch['status']) {
  return (data.matches ?? []).find((match) => match.status === status && match.month === data.month
    && ('ruleId' in target ? match.recurrenceId === target.ruleId : match.cardId === target.cardId));
}

export interface PaidBill {
  key: string;
  name: string;
  /** Positive cents. */
  amount: number;
  date?: string;
  match?: PanelMatch;
  rule?: Recurrence;
  invoice?: Invoice;
  /** An invoice with something still missing: it is not said to be paid. */
  partial?: boolean;
}

/** Fixed bills, subscriptions and card invoices already paid in the month on screen. */
export function paidBills(data: PanelDashboard): PaidBill[] {
  const { fixed, subscriptions } = recurringGroups(data, data.month);
  const rules = [...fixed, ...subscriptions]
    // A charge on a card is paid with its invoice, listed below.
    .filter(({ rule, pending, started }) => started && !pending && !rule.cardId)
    .map(({ rule }) => {
      const match = matchFor(data, { ruleId: rule.id }, 'applied');
      return {
        key: `rule:${rule.id}`,
        name: rule.description,
        amount: Math.abs(match?.entry.amount ?? rule.amount),
        date: match?.entry.date ?? dateInMonth(data.month, rule.day),
        match,
        rule,
      };
    });
  const invoices = failed(data, 'invoices') ? [] : data.invoices.filter((invoice) => invoiceAmounts(invoice).paid > 0).map((invoice) => {
    const match = matchFor(data, { cardId: invoice.cardId }, 'applied');
    return {
      key: `invoice:${invoice.cardId}`,
      name: `Fatura ${data.cards.find((card) => card.id === invoice.cardId)?.name ?? 'do cartão'}`,
      amount: invoiceAmounts(invoice).paid,
      date: match?.entry.date,
      match,
      invoice,
      partial: invoiceAmounts(invoice).left + invoiceAmounts(invoice).unconfirmed > 0,
    };
  });
  return [...rules, ...invoices].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
}

/** What of the month's totals is in doubt, said where a total shows; empty when nothing is. */
export function totalDoubts(data: Pick<PanelDashboard, "upcoming" | "together">, { income = false } = {}) {
  const maybe = data.upcoming.filter((entry) => entry.maybePaid && entry.kind === "expense").length;
  const coming = income ? data.upcoming.filter((entry) => entry.maybePaid && entry.kind === "income").length : 0;
  const once = (data.together ?? []).filter((pair) => !pair.income).length;
  return [
    maybe && (maybe === 1 ? "Inclui 1 conta talvez já paga." : `Inclui ${maybe} contas talvez já pagas.`),
    coming && (coming === 1 ? "1 receita talvez já recebida: entra só o que falta." : `${coming} receitas talvez já recebidas: entra só o que falta.`),
    once && (once === 1 ? "1 conta somada uma vez: parece a mesma do banco." : `${once} contas somadas uma vez: parecem as mesmas do banco.`),
  ].filter(Boolean).join(" ");
}

/** How many bills of the month the app found paid in the bank's entries, without being asked. */
export const paidByItself = (data: PanelDashboard) =>
  (data.matches ?? []).filter((match) => match.status === 'applied' && match.month === data.month && !isIncomeMatch(data, match)
    && !matchLeft(data, match)).length;

/** "A pagar" never looks complete while a part of it could not be read. */
export function toPayNow(data: PanelDashboard) {
  const invoicesMissing = failed(data, 'invoices');
  // Either way some bill of the month may not be counted.
  const billsMissing = failed(data, 'recurrences') || failed(data, 'detected');
  // The server's toPay already counts what is left of each invoice, the bank's payment included.
  const left = data.invoices.reduce((sum, invoice) => sum + invoiceAmounts(invoice).left, 0);
  const missing = [invoicesMissing && 'as faturas', billsMissing && 'as contas fixas'].filter(Boolean).join(' e ');
  return {
    title: missing ? `A pagar, sem ${missing}` : 'A pagar no mês',
    value: data.toPay - (invoicesMissing ? left : 0),
    incomplete: Boolean(missing),
  };
}
