import type { BankFeeKind } from "../contracts.ts";
import { dateInMonth, dayInSaoPaulo, invoiceMonthOf, shiftMonth } from "../date.ts";
import type { PluggyBill } from "./pluggy.ts";

/** Pure mapping of Pluggy accounts and transactions to app rows. No I/O, so it is unit tested. */

export type PluggyAccount = {
  id: string;
  type: "BANK" | "CREDIT";
  subtype?: string;
  name: string;
  marketingName?: string | null;
  number?: string | null;
  /** BANK: available to spend. CREDIT: open balance of the current invoice (used limit). */
  balance?: number | null;
  /** Account holder's name; Pix to or from it is a transfer between the user's own accounts. */
  owner?: string | null;
  /** BANK: what else the bank says about the account. `balance` doesn't count the reservations. */
  bankData?: {
    hasReservedBalance?: boolean | null;
    reservedBalances?: unknown[] | null;
  } | null;
  creditData?: {
    balanceCloseDate?: string | null;
    balanceDueDate?: string | null;
    creditLimit?: number | null;
    availableCreditLimit?: number | null;
  } | null;
};

export type PluggyTransaction = {
  id: string;
  date: string;
  description: string;
  amount: number;
  /** Currency of `amount`. */
  currencyCode?: string | null;
  /** Value in the account's currency; only sent when the purchase was in another one. */
  amountInAccountCurrency?: number | null;
  type?: "DEBIT" | "CREDIT";
  status?: "PENDING" | "POSTED";
  category?: string | null;
  /** Open Finance operation, e.g. PAGAMENTO_FATURA. */
  operationType?: string | null;
  creditCardMetadata?: {
    installmentNumber?: number | null;
    totalInstallments?: number | null;
    /** Official invoice the purchase belongs to (Open Finance only). */
    billId?: string | null;
    purchaseDate?: string | null;
  } | null;
};

export type TransactionRow = {
  occurred_on: string;
  description: string;
  amount_cents: number;
  kind: "income" | "expense" | "card_payment" | "investment" | "refund" | "transfer";
  category: string;
  /** "planned": an installment the bank already announces for a later day. */
  status: "confirmed" | "planned";
  source: "pluggy";
  external_id: string;
  installment_number: number | null;
  installment_count: number | null;
  invoice_month: string | null;
};

/** Pluggy dates are UTC instants; the app keeps the calendar day in Brazil. */
export function saoPauloDate(iso: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : dayInSaoPaulo(iso);
}

/**
 * First day of the month whose invoice a purchase falls into (the month the invoice is due),
 * matching invoiceDates() in src/date.ts: closes before the due day → due the same month.
 */
export function invoiceMonthFor(date: string, closingDay: number | null, dueDay: number | null) {
  const month = invoiceMonthOf(date, closingDay, dueDay);
  return month && `${month}-01`;
}

/** Banks as the app names them (src/frontend/components/BankIcon.tsx), found in account names. */
const knownBanks: [RegExp, string][] = [
  [/\binter\b/i, "Banco Inter"],
  [/\bnu(bank)?\b|nu pagamentos/i, "Nubank"],
  [/\bita[uú]\b/i, "Itaú"],
  [/santander/i, "Santander"],
  [/banco do brasil|\bbb\b|ourocard/i, "Banco do Brasil"],
  [/bradesco/i, "Bradesco"],
  [/\bcaixa\b/i, "Caixa"],
  [/\bc6\b/i, "C6 Bank"],
  [/\bbtg\b/i, "BTG Pactual"],
  [/sicoob/i, "Sicoob"],
  [/sicredi/i, "Sicredi"],
  [/\bneon\b/i, "Neon"],
  [/mercado ?pago/i, "Mercado Pago"],
];

/**
 * The bank behind an item. Meu Pluggy connections report the connector as "MeuPluggy", so the
 * bank is recognised from the accounts' names instead (e.g. "Inter Prime" → Banco Inter).
 */
export function bankNameFor(connectorName: string, accounts: readonly Pick<PluggyAccount, "name" | "marketingName">[]) {
  if (!/meu\s*pluggy/i.test(connectorName)) return connectorName;
  for (const account of accounts) {
    const text = `${account.marketingName ?? ""} ${account.name}`;
    const bank = knownBanks.find(([pattern]) => pattern.test(text))?.[1];
    if (bank) return bank;
  }
  return "Meu Pluggy";
}

/**
 * A calendar date the bank sends (due or closing date). Midnight UTC is how a plain date is written,
 * so it keeps that day instead of moving to the previous one in São Paulo.
 */
export const calendarDay = (iso: string) => (/T00:00:00(\.0+)?Z?$/.test(iso) ? iso.slice(0, 10) : saoPauloDate(iso));

export const dayOf = (iso?: string | null) => (iso ? Number(calendarDay(iso).slice(8, 10)) || null : null);

const isCardPayment = (tx: PluggyTransaction) =>
  tx.operationType === "PAGAMENTO_FATURA" ||
  /credit card payment/i.test(tx.category ?? "") ||
  /pagamento\s+(de\s+)?fatura|pgto\.?\s*fatura|fatura\s+(do\s+)?cart/i.test(tx.description);

/**
 * A credit on the card that pays the invoice. On the card side banks name it only "PAGAMENTO ON
 * LINE", "PAGTO DEBITO AUTOMATICO" or "PAGAMENTO RECEBIDO", without the word fatura; a refund
 * carries the merchant's name ("ESTORNO …", "ALIEXPRESS …") instead.
 */
const isCardSidePayment = (tx: PluggyTransaction) =>
  isCardPayment(tx) || /^\s*(pagamento|pagto|pgto)\b/i.test(tx.description);

/**
 * Pluggy documents card purchases as positive amounts, but some connectors (the sandbox among
 * them) send them negative. Decide per account from the charges themselves, ignoring payments.
 */
export function purchasesAreNegative(transactions: readonly PluggyTransaction[]) {
  let negative = 0;
  let positive = 0;
  for (const tx of transactions) {
    if (isCardSidePayment(tx) || tx.amount === 0) continue;
    if (tx.amount < 0) negative++;
    else positive++;
  }
  return negative > positive;
}

const pluggyCategories: [RegExp, string][] = [
  [/groceries|supermarket/i, "Mercado"],
  [/eating out|restaurant|food delivery|bakery|coffee/i, "Alimentação"],
  [/taxi|ride|transport|gas station|fuel|parking|toll|vehicle|airport|airline/i, "Transporte"],
  [/pharmac|health|hospital|clinic|dentist|medical|wellness/i, "Saúde"],
  [/rent|housing|utilities|electricity|water|internet|telecom|mobile|condominium/i, "Moradia"],
  [/streaming|digital services|software|subscription/i, "Assinaturas"],
  [/shopping|clothing|electronics|department store|online/i, "Compras"],
  [/leisure|entertainment|ticket|travel|accommodation|hotel|games|sport/i, "Lazer"],
  [/education|school|course|books/i, "Educação"],
  [/salary|wage/i, "Salário"],
  [/investment|savings|pension/i, "Investimentos"],
  [/\btax(es)?\b|\bfees?\b|\binterest\b/i, "Tarifas e impostos"],
  [/\btransfer|\b(pix|ted|doc)\b/i, "Transferências"],
];

function category(tx: PluggyTransaction, categorize: (description: string) => string, income: boolean) {
  const fromDescription = categorize(tx.description);
  if (fromDescription) return fromDescription;
  const fromPluggy = pluggyCategories.find(([pattern]) => pattern.test(tx.category ?? ""))?.[1];
  return fromPluggy ?? (income ? "Receitas" : "Sem categoria");
}

const plain = (text: string) =>
  text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();

/** Money moved into or out of a savings pot of the same bank (Mercado Pago "Cofrinho", Nubank "Caixinha"…). */
const isReserve = (tx: PluggyTransaction) =>
  /\b(dinheiro|valor) (reservado|retirado|guardado|resgatado)\b|\b(cofrinho|caixinha|porquinho)s?\b/.test(plain(tx.description));

/** Transfer between the user's own accounts: Pluggy says so, or the other party is the account holder. */
function isOwnTransfer(tx: PluggyTransaction, owner: string | null | undefined) {
  if (/same person transfer|transfer - internal/i.test(tx.category ?? "")) return true;
  const holder = plain(owner ?? "");
  return holder.split(" ").length >= 2 && ` ${plain(tx.description)} `.includes(` ${holder} `);
}

const isYield = (tx: Pick<PluggyTransaction, "category" | "description">) =>
  /proceeds interests|dividends/i.test(tx.category ?? "") || /^rendimentos?\b/.test(plain(tx.description));

// Matched against plain(): no accents, digits or punctuation ("Tesouro IPCA+" is "tesouro ipca").
const treasury = /\btesouro ?(direto|selic|ipca|prefixado|pre|igp|renda|educa|reserva)\b|\b(debito|credito) online td\b|\btd\b.*\b(selic|ipca|prefixado|igp)\b|\b(aplicacao|resgate|vencimento)( de| do| no| em)? (td|tesouro)\b/;
const treasuryCharge = /\b(taxa|tarifa|custodia|iof|imposto|darf|gru|nacional)\b/;
// "com juros semestrais" is part of a bond's name; any other "juros" is the interest it paid.
const treasuryInterest = /\bcupom\b|(?<!\bcom )\bjuros\b/;

/**
 * A Tesouro Direto purchase or redemption: the money stays with the user. Banks write "Td" or
 * "Tesouro" with the bond; a merchant with only one of those words in its name is not one. Fees and
 * taxes charged for it are spending, and the interest a bond pays is income.
 */
export function isTreasuryMove(tx: Pick<PluggyTransaction, "description" | "amount" | "category">) {
  const text = plain(tx.description);
  if (!treasury.test(text)) return false;
  if (tx.amount > 0 && /\b(resgate|vencimento|venda)\b/.test(text)) return true;
  return !treasuryCharge.test(text) && !(tx.amount > 0 && (isYield(tx) || treasuryInterest.test(text)));
}

/** Cents of the account's currency: in another currency, `amount` is in that one and this is what left the account. */
export const accountCents = (tx: Pick<PluggyTransaction, "amount" | "amountInAccountCurrency">) =>
  Math.round(Math.abs(tx.amountInAccountCurrency || tx.amount) * 100);

/**
 * One Pluggy transaction as an app row, or null when it must not be imported: a pending bank
 * transaction, a future pending charge that is not an installment, or a card-side bill payment (the
 * bank side records it). Purchases of the open card invoice arrive PENDING and keep their id once
 * posted, so they are imported; installments the bank sends ahead come in as planned.
 */
export function mapTransaction(
  tx: PluggyTransaction,
  account: Pick<PluggyAccount, "type"> & { owner?: string | null },
  context: {
    closingDay: number | null;
    dueDay: number | null;
    purchasesNegative: boolean;
    categorize: (description: string) => string;
    /** The category the user taught for this description, when there is one. */
    learned?: (description: string) => string | undefined;
    /** São Paulo calendar day; card transactions after it are future installments. */
    today?: string;
  },
): TransactionRow | null {
  if (!tx.amount) return null;
  let ahead = false;
  if (tx.status === "PENDING") {
    if (account.type !== "CREDIT") return null;
    ahead = saoPauloDate(tx.date) > (context.today ?? saoPauloDate(new Date().toISOString()));
    if (ahead && (tx.creditCardMetadata?.totalInstallments ?? 1) < 2) return null;
  }
  const cents = accountCents(tx);
  if (!cents) return null;
  const occurredOn = saoPauloDate(tx.date);
  const base = {
    occurred_on: occurredOn,
    description: tx.description.trim() || "Lançamento",
    status: ahead ? "planned" as const : "confirmed" as const,
    source: "pluggy" as const,
    external_id: tx.id,
    installment_number: tx.creditCardMetadata?.installmentNumber ?? null,
    installment_count: tx.creditCardMetadata?.totalInstallments ?? null,
    invoice_month: null as string | null,
  };

  if (account.type === "CREDIT") {
    const charge = context.purchasesNegative ? tx.amount < 0 : tx.amount > 0;
    if (!charge && isCardSidePayment(tx)) return null;
    return {
      ...base,
      amount_cents: charge ? -cents : cents,
      kind: charge ? "expense" : "refund",
      category: charge ? category(tx, context.categorize, false) : "Estorno",
      invoice_month: invoiceMonthFor(occurredOn, context.closingDay, context.dueDay),
    };
  }

  const income = tx.amount > 0;
  if (!income && isCardPayment(tx)) {
    return { ...base, amount_cents: -cents, kind: "card_payment", category: "Cartão" };
  }
  const amount_cents = income ? cents : -cents;
  // Neither income nor expense: the money stays with the user.
  if (isReserve(tx)) return { ...base, amount_cents, kind: "transfer", category: "Cofrinho" };
  if (isOwnTransfer(tx, account.owner)) return { ...base, amount_cents, kind: "transfer", category: "Transferências" };
  if (isTreasuryMove(tx) && (context.learned?.(tx.description) ?? "Investimentos") === "Investimentos") {
    return { ...base, amount_cents, kind: "investment", category: "Investimentos" };
  }
  if (income && isYield(tx)) return { ...base, amount_cents, kind: "income", category: "Rendimentos" };
  const name = category(tx, context.categorize, income);
  return {
    ...base,
    amount_cents,
    kind: income ? "income" : name === "Investimentos" ? "investment" : "expense",
    category: name,
  };
}

/** Operations the bank itself classifies as a charge of its own. */
const feeOperations = new Set(["TARIFA", "PACOTE_TARIFA_SERVICOS", "TARIFA_SERVICOS_AVULSOS", "ENCARGOS_JUROS_CHEQUE_ESPECIAL"]);

/** Interest, IOF, late fee or bank fee: only when the bank says it is a charge; the text only tells which. */
export function bankFeeOf(tx: Pick<PluggyTransaction, "operationType" | "description">): BankFeeKind | null {
  if (!feeOperations.has(tx.operationType ?? "")) return null;
  const text = plain(tx.description);
  if (/\biof\b/.test(text)) return "iof";
  if (/\bmulta\b/.test(text)) return "late_fee";
  if (tx.operationType === "ENCARGOS_JUROS_CHEQUE_ESPECIAL" || /\b(juros|encargos?|rotativo|mora)\b/.test(text)) return "interest";
  return "fee";
}

const chargeKinds: Record<string, BankFeeKind> = {
  LATE_PAYMENT_REMUNERATIVE_INTEREST: "interest",
  LATE_PAYMENT_INTEREST: "interest",
  LATE_PAYMENT_FEE: "late_fee",
  IOF: "iof",
};

/** OTHER lines may be a balance or a total of lines already listed, not a charge (Pluggy warns about it). */
function chargeKind(charge: { type?: string; additionalInfo?: string | null }): BankFeeKind | null {
  const known = chargeKinds[charge.type ?? ""];
  if (known) return known;
  const text = plain(charge.additionalInfo ?? "");
  if (/\b(saldo|divida|total|parcelamento|financiado)\b/.test(text)) return null;
  return /\b(tarifa|anuidade|taxa|seguro)\b/.test(text) ? "fee" : "other";
}

const daysAfter = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The due day the last three official bills agree on, when it is one day off the card's. A bank
 * postpones a date that falls on a day off and never brings it forward, so a later day only counts
 * when at least two of those bills could have been due the day before (Monday to Friday).
 * Null: keep the card's day.
 */
export function billsDueDay(bills: readonly PluggyBill[], current: number | null) {
  const dues = [...new Set(bills.map((bill) => calendarDay(bill.dueDate)))].sort().slice(-3);
  if (current === null || dues.length < 3) return null;
  const day = Number(dues[0].slice(8));
  if (Math.abs(day - current) !== 1 || dues.some((due) => Number(due.slice(8)) !== day)) return null;
  const workday = (date: string) => new Date(date).getUTCDay() % 6 !== 0;
  return day < current || dues.filter((due) => workday(daysAfter(due, -1))).length >= 2 ? day : null;
}

/** A longer gap than this between two due dates means a bill is missing from the list. */
const maxBillGapDays = 45;

/**
 * The bank's bills as they are stored (cents). Pluggy lists the payments that settle a bill on the
 * next one (docs.pluggy.ai, Credit Card Bills), where payments made ahead of that next one also go,
 * so they are told apart by date: what was paid towards a bill is what was paid after it closed and
 * up to the next closing. A stored amount is never cleared, so it is only said when it can't be
 * wrong: the total, when the payments cover it, or a part of it when nothing was paid ahead of the
 * bill (its total might already be net of that). Otherwise null, the bank didn't say: never zero,
 * never more than the total.
 */
export function officialBills(bills: readonly PluggyBill[]) {
  const cents = (value: number | null | undefined) => (typeof value === "number" ? Math.round(value * 100) : null);
  const dated = bills.map((bill) => {
    const due = calendarDay(bill.dueDate);
    const closing = bill.billClosingDate ? calendarDay(bill.billClosingDate) : null;
    return { bill, due, closing, from: closing ?? daysAfter(due, -10), total: cents(bill.totalAmount) };
  }).sort((a, b) => a.due.localeCompare(b.due));
  const payments = new Map<string, { date: string; cents: number }>();
  for (const { bill } of dated) {
    for (const payment of bill.payments ?? []) {
      if (!payment.paymentDate || !payment.amount) continue;
      const date = calendarDay(payment.paymentDate);
      payments.set(payment.id ?? `${date}:${payment.amount}`, { date, cents: Math.abs(cents(payment.amount)!) });
    }
  }
  const paidBetween = (after: string, until: string) => [...payments.values()]
    .reduce((sum, payment) => (payment.date > after && payment.date <= until ? sum + payment.cents : sum), 0);
  const follows = (earlier: { due: string }, later: { due: string }) => later.due <= daysAfter(earlier.due, maxBillGapDays);
  // Paid before the bill closed and not taken by the ones before it.
  let ahead = 0;
  return dated.map(({ bill, due, closing, from, total }, index) => {
    const previous = dated[index - 1];
    const next = dated[index + 1];
    ahead = previous && follows(previous, { due })
      ? Math.max(0, ahead + paidBetween(previous.from, from) - (previous.total ?? 0))
      // The first one, or the one after a gap: any payment before it closed may be for it.
      : paidBetween(previous ? daysAfter(previous.due, 25) : "", from);
    const since = paidBetween(from, next && follows({ due }, next) ? next.from : daysAfter(due, 25));
    return {
      id: bill.id,
      due,
      closing,
      total,
      minimum: cents(bill.minimumPaymentAmount),
      charges: Array.isArray(bill.financeCharges)
        ? bill.financeCharges.flatMap((charge) => {
          const kind = chargeKind(charge);
          const amount = cents(charge.amount);
          return kind && amount ? [{ kind, amount }] : [];
        })
        : null,
      paid: total === null || total <= 0 || !since ? null : since >= total ? total : ahead ? null : since,
    };
  });
}

const monthsAfter = (date: string, months: number) => dateInMonth(shiftMonth(date.slice(0, 7), months), Number(date.slice(8, 10)));

/**
 * Some cards send every installment of a purchase at once, all on the purchase date (Duo Gourmet
 * in 12x came as 12 rows on 05/11), so they would all land in one invoice. Installments of the
 * same purchase on the same day move to their own month: number n goes n - 1 months later, also when
 * only some of them arrived.
 * Purchases whose installments already come one per month are left as they are, and so are the
 * ones paid ahead (charged together later, an earlier one being on another day): the bank charges
 * those in the current invoice. `stored` are installments imported before.
 */
export function spreadInstallments<T extends Pick<TransactionRow, "occurred_on" | "description" | "installment_number" | "installment_count" | "invoice_month">>(
  rows: T[],
  stored: readonly Pick<TransactionRow, "occurred_on" | "description" | "installment_number" | "installment_count">[] = [],
): T[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    if ((row.installment_count ?? 1) < 2 || !row.installment_number) continue;
    const key = `${row.description}\u0000${row.installment_count}\u0000${row.occurred_on}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const moved = new Map<T, T>();
  for (const group of groups.values()) {
    if (new Set(group.map((row) => row.installment_number)).size < 2) continue;
    const [{ description, installment_count, occurred_on }] = group;
    const first = Math.min(...group.map((row) => row.installment_number!));
    // An earlier one that isn't where spreading this purchase would have put it.
    const paidAhead = [...stored, ...rows].some((other) => other.description === description && other.installment_count === installment_count
      && other.installment_number! < first && other.occurred_on !== monthsAfter(occurred_on, other.installment_number! - 1));
    if (paidAhead) continue;
    for (const row of group) {
      const months = row.installment_number! - 1;
      if (!months) continue;
      moved.set(row, {
        ...row,
        occurred_on: monthsAfter(row.occurred_on, months),
        invoice_month: row.invoice_month && `${shiftMonth(row.invoice_month.slice(0, 7), months)}-01`,
      });
    }
  }
  return rows.map((row) => moved.get(row) ?? row);
}
