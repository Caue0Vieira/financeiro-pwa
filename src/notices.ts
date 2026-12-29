import type { DetectedSubscription, PushPreferences } from './contracts.ts';
import { addDays, dateInMonth, dayInSaoPaulo, invoiceDates, shiftMonth } from './date.ts';
import { chargeDate } from './recurring.ts';
import { fold } from './search.ts';

/**
 * Push notices: what each kind means, when it is due and the text it shows. Pure functions
 * shared by the Worker (which sends them from the cron) and the tests; no I/O here.
 */

export type NoticeKind = 'bill_due' | 'invoice_closing' | 'large_expense' | 'budget' | 'monthly_summary' | 'subscription' | 'investment_maturity' | 'investment_silent' | 'bank_stopped' | 'contribution_day';
/** Kinds each device turns on and off. "Dia de aporte" is chosen once for the account. */
type DeviceKind = Exclude<NoticeKind, 'contribution_day'>;

export const defaultPreferences: PushPreferences = {
  billDue: true,
  invoiceClosing: true,
  largeExpense: true,
  largeExpenseMin: 50000,
  budget: true,
  monthlySummary: true,
  subscriptions: true,
  bankStopped: true,
  investmentMaturity: false,
};

/** Fills what a stored (or older) preferences object lacks; ignores anything unexpected. */
export function normalizePreferences(value: unknown): PushPreferences {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const flag = (key: keyof PushPreferences) =>
    typeof raw[key] === 'boolean' ? (raw[key] as boolean) : (defaultPreferences[key] as boolean);
  const min = Math.round(Number(raw.largeExpenseMin));
  return {
    billDue: flag('billDue'),
    invoiceClosing: flag('invoiceClosing'),
    largeExpense: flag('largeExpense'),
    largeExpenseMin: min >= 100 && min <= 100_000_000 ? min : defaultPreferences.largeExpenseMin,
    budget: flag('budget'),
    monthlySummary: flag('monthlySummary'),
    subscriptions: flag('subscriptions'),
    bankStopped: flag('bankStopped'),
    investmentMaturity: flag('investmentMaturity'),
  };
}

/** The preference switch of each kind. */
export const preferenceOf: Record<DeviceKind, keyof PushPreferences> = {
  bill_due: 'billDue',
  invoice_closing: 'invoiceClosing',
  large_expense: 'largeExpense',
  budget: 'budget',
  monthly_summary: 'monthlySummary',
  subscription: 'subscriptions',
  investment_maturity: 'investmentMaturity',
  // Same switch as a stopped bank: it is the bank that stopped informing.
  investment_silent: 'bankStopped',
  bank_stopped: 'bankStopped',
};

/** Hours (São Paulo) each kind may be sent; outside them it waits for the next run. */
const sendingHours: Record<NoticeKind, [number, number]> = {
  bill_due: [9, 21],
  invoice_closing: [9, 21],
  large_expense: [7, 22],
  budget: [8, 22],
  monthly_summary: [9, 21],
  subscription: [9, 21],
  investment_maturity: [9, 21],
  investment_silent: [9, 21],
  bank_stopped: [9, 21],
  contribution_day: [9, 21],
};
export const dueKinds = (hour: number) =>
  (Object.keys(sendingHours) as NoticeKind[]).filter((kind) => hour >= sendingHours[kind][0] && hour <= sendingHours[kind][1]);

/** One thing to tell the user. `ref` identifies it in notification_log so it is sent once. */
export interface NoticeItem {
  kind: NoticeKind;
  ref: string;
  label: string;
  /** Cents, positive. */
  amount: number;
  date?: string;
  /** budget: spent and limit; 80 or 100. */
  limit?: number;
  level?: 80 | 100;
  /** invoice_closing: which invoice, so the notice can open it. */
  bill?: { cardId: string; month: string };
}

/** What the service worker shows. `url` opens the right screen (see FinanceApp). */
interface PushMessage { title: string; body: string; url: string; tag: string }
export interface Notice extends PushMessage { kind: NoticeKind; refs: string[] }

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const money = (cents: number) => currency.format(cents / 100);
const dayMonth = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const list = (items: string[]) => new Intl.ListFormat('pt-BR').format(items);

// Whatever follows `abrir` is extra: an app that doesn't know it still opens the screen. The column
// notices.url accepts only these forms (migration 20261230110000).
const screenUrl = (page: string) => `/?abrir=${page}`;
const invoiceUrl = ({ cardId, month }: { cardId: string; month: string }) => `${screenUrl('commitments')}&cartao=${cardId}&mes=${month}`;
const summariesUrl = `${screenUrl('analytics')}&aba=resumos`;

/**
 * What a link asks for beyond its screen: one card's invoice, or the monthly summaries. A card that is
 * gone (or a link from before these existed) gives nothing, so the screen itself opens.
 */
export function linkTarget(
  href: string,
  cards: { id: string; archived?: boolean }[],
): { bill: { cardId: string; month: string }; summaries?: undefined } | { summaries: true; bill?: undefined } | undefined {
  let params: URLSearchParams;
  try {
    params = new URL(href, 'https://app.invalid').searchParams;
  } catch {
    return undefined;
  }
  const page = params.get('abrir');
  if (page === 'analytics' && params.get('aba') === 'resumos') return { summaries: true };
  const cardId = params.get('cartao');
  const month = params.get('mes') ?? '';
  if (page !== 'commitments' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return undefined;
  return cards.some((card) => card.id === cardId && !card.archived) ? { bill: { cardId: cardId!, month } } : undefined;
}

/** Bills (planned, not on a card) and recurring bills due tomorrow that were not recorded yet. */
export function billsDueTomorrow(
  today: string,
  planned: { id: string; description: string; amount: number; date: string }[],
  rules: { id: string; description: string; amount: number; day: number; startMonth: string; endMonth?: string }[],
  recorded: Set<string>,
): NoticeItem[] {
  const tomorrow = addDays(today, 1);
  const month = tomorrow.slice(0, 7);
  const items: NoticeItem[] = planned
    .filter((entry) => entry.date === tomorrow && entry.amount < 0)
    .map((entry) => ({ kind: 'bill_due', ref: entry.id, label: entry.description, amount: -entry.amount, date: tomorrow }));
  for (const rule of rules) {
    if (rule.amount >= 0 || chargeDate(rule, month) !== tomorrow || recorded.has(`${rule.id}:${month}`)) continue;
    items.push({ kind: 'bill_due', ref: `${rule.id}:${tomorrow}`, label: rule.description, amount: -rule.amount, date: tomorrow });
  }
  return items;
}

/** Card invoices that close in exactly two days (by the card's days or that month's adjustment). */
export function invoicesClosing(
  today: string,
  cards: { id: string; name: string; closingDay: number | null; dueDay: number | null; archived?: boolean; billBalance?: number }[],
  overrides: { cardId: string; month: string; closingDate: string | null; dueDate: string | null }[],
): NoticeItem[] {
  const target = addDays(today, 2);
  const items: NoticeItem[] = [];
  for (const card of cards) {
    if (card.archived || card.closingDay === null) continue;
    // The invoice that closes on `target` is due that month or the next.
    for (const month of [target.slice(0, 7), shiftMonth(target.slice(0, 7), 1)]) {
      const override = overrides.find((item) => item.cardId === card.id && item.month === month);
      const { closingDate } = invoiceDates(month, card.closingDay, card.dueDay, override);
      if (closingDate !== target) continue;
      items.push({
        kind: 'invoice_closing', ref: `${card.id}:${target}`, label: card.name,
        amount: Math.max(0, card.billBalance ?? 0), date: target, bill: { cardId: card.id, month },
      });
      break;
    }
  }
  return items;
}

/** Expenses that came from Open Finance at or above the minimum (cents). */
export function largeExpenses(rows: { id: string; description: string; amount: number; date: string }[], min: number): NoticeItem[] {
  return rows
    .filter((row) => -row.amount >= min)
    .map((row) => ({ kind: 'large_expense', ref: row.id, label: row.description, amount: -row.amount, date: row.date }));
}

/** Categories (and the month's overall budget) at 80% or more of their limit. */
export function budgetAlerts(
  month: string,
  spending: { category: string; spent: number }[],
  limits: { category: string; amount: number }[],
  monthlyBudget = 0,
): NoticeItem[] {
  const spent = new Map<string, number>();
  for (const row of spending) spent.set(fold(row.category), (spent.get(fold(row.category)) ?? 0) + row.spent);
  const checks = limits.map(({ category, amount }) => ({ key: category, label: category, limit: amount, spent: spent.get(fold(category)) ?? 0 }));
  if (monthlyBudget > 0) {
    const total = [...spent.values()].reduce((sum, value) => sum + value, 0);
    checks.push({ key: 'mes', label: 'Orçamento do mês', limit: monthlyBudget, spent: total });
  }
  const items: NoticeItem[] = [];
  for (const check of checks) {
    if (check.limit <= 0 || check.spent < check.limit * 0.8) continue;
    for (const level of check.spent >= check.limit ? [80, 100] as const : [80] as const) {
      items.push({
        kind: 'budget', ref: `${fold(check.key)}:${month}:${level}`, label: check.label,
        amount: check.spent, limit: check.limit, level,
      });
    }
  }
  return items;
}

const hours = 3_600_000;
/** Statuses only the user can solve: the bank waits for a new authorization, password or code. */
const waitsForUser = new Set(['LOGIN_ERROR', 'WAITING_USER_INPUT', 'WAITING_USER_ACTION']);

/**
 * Bank connections that stopped: told at once when they wait for the user, after a day when the bank
 * fails on its own (Pluggy retries those), and after two days without a sync whatever the status says.
 * `ref` carries when it began, so each occurrence is told once.
 */
export function stoppedBanks(
  connections: { itemId: string; bank: string; status: string | null; problemSince: string | null; lastSyncedAt: string | null }[],
  now: Date,
): NoticeItem[] {
  const olderThan = (instant: string | null, limit: number) => instant !== null && now.getTime() - Date.parse(instant) >= limit;
  const items: NoticeItem[] = [];
  for (const { itemId, bank, status, problemSince, lastSyncedAt } of connections) {
    const item = { kind: 'bank_stopped' as const, label: bank, amount: 0 };
    if (problemSince && waitsForUser.has(status ?? '')) items.push({ ...item, ref: `acesso:${itemId}:${problemSince}` });
    else if (status === 'OUTDATED' && olderThan(problemSince, 24 * hours)) {
      items.push({ ...item, ref: `parado:${itemId}:${problemSince}`, date: dayInSaoPaulo(problemSince!) });
    } else if (olderThan(lastSyncedAt, 48 * hours)) {
      items.push({ ...item, ref: `parado:${itemId}:${lastSyncedAt}`, date: dayInSaoPaulo(lastSyncedAt!) });
    }
  }
  return items;
}

/** Days after its date the reminder may still go out, when the cron missed it. */
const contributionGrace = 2;

/** The reminder's date in a month ("YYYY-MM"): the chosen day, or the first Monday. */
export function contributionDate(month: string, day: number | null) {
  if (day) return dateInMonth(month, day);
  const first = `${month}-01`;
  return addDays(first, (8 - new Date(`${first}T00:00:00Z`).getUTCDay()) % 7);
}

/**
 * "Dia de aporte" to tell today, if any. `ref` is the month of the date, so each month is told once.
 * A date before `since` (when the rule was chosen) is not told.
 */
export function contributionItem(today: string, reminder: { day: number | null; note: string; since: string }): NoticeItem | undefined {
  // Last month too: a day 31 missed is still told on the 1st.
  for (const month of [today.slice(0, 7), shiftMonth(today.slice(0, 7), -1)]) {
    const date = contributionDate(month, reminder.day);
    if (date <= today && today <= addDays(date, contributionGrace) && date >= reminder.since) {
      return { kind: 'contribution_day', ref: month, label: reminder.note, amount: 0, date };
    }
  }
  return undefined;
}

/** Whether a device with these preferences wants the item. */
export function wants(preferences: PushPreferences, item: NoticeItem) {
  // Only loaded for accounts that turned it on.
  if (item.kind !== 'contribution_day' && !preferences[preferenceOf[item.kind]]) return false;
  return item.kind !== 'large_expense' || item.amount >= preferences.largeExpenseMin;
}

/**
 * Groups the items into the notifications to show, one per kind (a category at 100% hides its
 * 80% one but both refs are logged). Several bills due tomorrow become a single notification.
 */
export function composeNotices(items: NoticeItem[]): Notice[] {
  const notices: Notice[] = [];
  const byKind = (kind: NoticeKind) => items.filter((item) => item.kind === kind);

  // Shows on the locked screen: no balance, no amount and nothing the person wrote.
  const contributions = byKind('contribution_day');
  if (contributions.length) {
    notices.push({
      kind: 'contribution_day', refs: contributions.map(({ ref }) => ref), tag: 'dia-de-aporte', url: screenUrl('investments'),
      title: 'Dia de aporte',
      body: 'Chegou o dia que você separou para investir. Toque para abrir Investimentos.',
    });
  }

  const bills = byKind('bill_due');
  if (bills.length) {
    const total = bills.reduce((sum, item) => sum + item.amount, 0);
    notices.push({
      kind: 'bill_due', refs: bills.map(({ ref }) => ref), tag: 'contas-amanha', url: screenUrl('commitments'),
      title: bills.length === 1 ? 'Conta vence amanhã' : `${bills.length} contas vencem amanhã`,
      body: bills.length === 1
        ? `${bills[0].label}: ${money(total)}.`
        : `${list(bills.slice(0, 3).map(({ label }) => label))}${bills.length > 3 ? ' e outras' : ''}: ${money(total)} no total.`,
    });
  }

  const banks = byKind('bank_stopped');
  if (banks.length) {
    const [first] = banks;
    const names = list([...new Set(banks.map(({ label }) => label))]);
    const access = first.ref.startsWith('acesso:');
    notices.push({
      kind: 'bank_stopped', refs: banks.map(({ ref }) => ref), tag: 'banco-parado', url: screenUrl('connections'),
      title: banks.length > 1 ? `${banks.length} bancos pararam de atualizar`
        : access ? `${first.label} precisa de nova autorização` : `${first.label} parou de atualizar`,
      body: banks.length > 1 ? `${names}. Veja o que fazer em Open Finance.`
        : access ? 'Atualize a conexão no Pluggy Passport e toque em Sincronizar.'
          : `Sem dados novos desde ${dayMonth(first.date!)}. Veja o que fazer em Open Finance.`,
    });
  }

  const silent = byKind('investment_silent');
  if (silent.length) {
    notices.push({
      kind: 'investment_silent', refs: silent.map(({ ref }) => ref), tag: 'investimento-sem-informacao', url: screenUrl('investments'),
      title: silent.length === 1 ? 'O banco parou de informar um investimento' : `O banco parou de informar ${silent.length} investimentos`,
      body: 'Mantivemos o último valor. Confira se houve resgate.',
    });
  }

  const invoices = byKind('invoice_closing');
  if (invoices.length) {
    const [first] = invoices;
    const amount = first.amount > 0 ? ` Até agora: ${money(first.amount)}.` : '';
    notices.push({
      kind: 'invoice_closing', refs: invoices.map(({ ref }) => ref), tag: 'fatura-fechando',
      url: invoices.length === 1 && first.bill ? invoiceUrl(first.bill) : screenUrl('commitments'),
      title: invoices.length === 1 ? 'Fatura fecha em 2 dias' : `${invoices.length} faturas fecham em 2 dias`,
      body: invoices.length === 1
        ? `A fatura do ${first.label} fecha em ${dayMonth(first.date!)}.${amount}`
        : `${list(invoices.map(({ label }) => label))} fecham em ${dayMonth(first.date!)}.`,
    });
  }

  const maturities = byKind('investment_maturity');
  if (maturities.length) {
    notices.push({
      kind: 'investment_maturity', refs: maturities.map(({ ref }) => ref),
      tag: 'investimento-vencendo', url: screenUrl('investments'),
      title: maturities.length === 1 ? 'Investimento perto do vencimento' : 'Investimentos perto do vencimento',
      body: maturities.length === 1 ? 'Confira o prazo na sua carteira.' :
        `${maturities.length} posições vencem nos próximos sete dias.`,
    });
  }

  const expenses = byKind('large_expense');
  if (expenses.length) {
    const [first] = expenses;
    notices.push({
      kind: 'large_expense', refs: expenses.map(({ ref }) => ref), tag: 'gasto-alto', url: screenUrl('activity'),
      title: expenses.length === 1 ? `Gasto de ${money(first.amount)}` : `${expenses.length} gastos altos`,
      body: expenses.length === 1
        ? `${first.label}, em ${dayMonth(first.date!)}.`
        : `${list(expenses.slice(0, 3).map(({ label, amount }) => `${label} (${money(amount)})`))}${expenses.length > 3 ? ' e outros' : ''}.`,
    });
  }

  const budgets = byKind('budget');
  // Highest level per limit; the lower one only adds its ref.
  const shown = budgets.filter((item) => !(item.level === 80 && budgets.some((other) => other.label === item.label && other.level === 100)));
  if (shown.length) {
    const [first] = shown;
    const over = shown.filter(({ level }) => level === 100);
    notices.push({
      kind: 'budget', refs: budgets.map(({ ref }) => ref), tag: 'orcamento', url: screenUrl('analytics'),
      title: shown.length === 1
        ? first.level === 100 ? `${first.label}: limite ultrapassado` : `${first.label}: 80% do limite`
        : over.length
          ? `${over.length} ${over.length === 1 ? 'limite ultrapassado' : 'limites ultrapassados'}`
          : `${shown.length} limites chegaram a 80%`,
      body: shown.length === 1
        ? `${money(first.amount)} de ${money(first.limit!)} no mês.`
        : list(shown.map(({ label, amount, limit }) => `${label} ${Math.round((amount / limit!) * 100)}%`)) + '.',
    });
  }
  const summaries = byKind('monthly_summary');
  if (summaries.length) {
    const [latest] = summaries;
    notices.push({
      kind: 'monthly_summary', refs: summaries.map(({ ref }) => ref), tag: 'resumo-mensal', url: summariesUrl,
      title: `Seu resumo de ${latest.label} chegou`,
      body: 'Veja entradas, saídas, o que mais cresceu e se a meta foi batida.',
    });
  }
  const subscriptions = byKind('subscription');
  if (subscriptions.length) {
    const fresh = subscriptions.filter(({ ref }) => ref.startsWith('nova:'));
    const pricier = subscriptions.filter(({ ref }) => ref.startsWith('preco:'));
    const [first] = subscriptions;
    let title: string;
    let body: string;
    if (subscriptions.length > 1) {
      if (!pricier.length) title = `${fresh.length} assinaturas novas`;
      else if (!fresh.length) title = `${pricier.length} assinaturas mais caras`;
      else title = 'Mudanças nas assinaturas';
      body = `${list(subscriptions.slice(0, 3).map(({ label }) => label))}. Confira em Assinaturas.`;
    } else if (fresh.length) {
      title = `Nova assinatura: ${first.label}`;
      body = `Cobrança de ${money(first.amount)}. Confirme ou ignore em Assinaturas.`;
    } else {
      title = `${first.label} ficou mais cara`;
      body = `De ${money(first.limit!)} para ${money(first.amount)}.`;
    }
    notices.push({ kind: 'subscription', refs: subscriptions.map(({ ref }) => ref), tag: 'assinaturas', url: screenUrl('subscriptions'), title, body });
  }
  return notices;
}

/**
 * The choices the list behind the bell goes by: the one place that decides what turning a notice off
 * means. `devices` are the choices of each subscribed phone or browser, `last` the last one saved in the
 * account. Off only stops the notice on that device, so the list keeps every kind and just the amount
 * that makes an expense large follows the choices.
 * If off should also take it out of the list, no migration is needed: return `saved` (a kind leaves when
 * every device turned it off) or `[last ?? defaultPreferences]` (the last change counts for the account).
 */
export function listChoices(devices: PushPreferences[], last?: PushPreferences): PushPreferences[] {
  const saved = devices.length ? devices : [last ?? defaultPreferences];
  return [{
    billDue: true,
    invoiceClosing: true,
    largeExpense: true,
    largeExpenseMin: Math.min(...saved.map(({ largeExpenseMin }) => largeExpenseMin)),
    budget: true,
    monthlySummary: true,
    subscriptions: true,
    bankStopped: true,
    investmentMaturity: true,
  }];
}

/** A row of the list behind the bell. Without a title it is never shown: it only stops the notice from coming back. */
export interface ListedNotice { kind: NoticeKind; ref: string; title: string | null; body: string | null; url: string | null }

/** By code points (as the database counts), never cutting a character in half. */
const clip = (text: string, max: number) => Array.from(text).slice(0, max).join('');

/**
 * One entry per item, so each is listed once whatever else arrives with it. Same texts as the push,
 * except where "amanhã" or "em 2 dias" would be wrong when read days later.
 */
export function listedNotices(items: NoticeItem[]): ListedNotice[] {
  return items.map((item) => {
    const key = { kind: item.kind, ref: clip(item.ref, 200) };
    // A category already at 100% doesn't also list its 80%.
    if (item.level === 80 && items.some((other) => other.kind === item.kind && other.label === item.label && other.level === 100)) {
      return { ...key, title: null, body: null, url: null };
    }
    let [{ title, body, url }] = composeNotices([item]);
    if (item.kind === 'bill_due') [title, body] = ['Conta a vencer', `${item.label}: ${money(item.amount)}, vence em ${dayMonth(item.date!)}.`];
    if (item.kind === 'invoice_closing') title = 'Fatura fechando';
    if (item.kind === 'investment_maturity') body = `Vence em ${dayMonth(item.date!)}. ${body}`;
    // Inside the app (behind the sign-in) the person's own plan can be shown.
    if (item.kind === 'contribution_day' && item.label) body = `Seu plano: ${item.label}`;
    return { ...key, title: clip(title, 200), body: clip(body, 500), url };
  });
}

/** New subscriptions not reviewed yet and price increases charged in the last 10 days. */
export function subscriptionItems(list: DetectedSubscription[], today: string): NoticeItem[] {
  const items: NoticeItem[] = [];
  for (const item of list) {
    if (item.status === 'ignored' || item.status === 'cancelled') continue;
    if (item.isNew) items.push({ kind: 'subscription', ref: `nova:${item.key}`, label: item.name, amount: item.amount });
    else if (item.priceChange > 0 && item.lastDate >= addDays(today, -10)) {
      items.push({ kind: 'subscription', ref: `preco:${item.key}:${item.lastDate}`, label: item.name, amount: item.amount, limit: item.previousAmount });
    }
  }
  return items;
}

/** Push services browsers use; the Worker only posts to these (no arbitrary URLs). */
export function knownPushService(endpoint: string) {
  try {
    const { protocol, hostname } = new URL(endpoint);
    return protocol === 'https:' && /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/.test(hostname);
  } catch {
    return false;
  }
}
