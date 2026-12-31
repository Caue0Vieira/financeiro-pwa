import type { Analysis, Flow, MonthlyReturn, Valuation as InvestmentValuation } from './investments/analysis.ts';
import type { Position } from './investments/position.ts';

export type EntryKind = 'income' | 'expense' | 'transfer' | 'card_payment' | 'investment' | 'saving' | 'refund' | 'uncategorized';
export type EntryStatus = 'planned' | 'confirmed';
export type Source = 'manual' | 'statement' | 'invoice' | 'installment' | 'recurrence' | 'pluggy';

export interface Entry {
  /** A planned bill the bank shows a payment that may be it: still to pay, only said. Positive cents. */
  maybePaid?: { date: string; amount: number };
  id: string;
  date: string;
  description: string;
  amount: number;
  kind: EntryKind;
  category: string;
  status: EntryStatus;
  source: Source;
  accountId?: string;
  cardId?: string;
  recurrenceId?: string;
  installmentNumber?: number;
  installmentCount?: number;
  invoiceMonth?: string;
  allocatedAmount?: number;
  /** Official bill the bank put this purchase in (column transactions.bill_id); same value as CardBill.id. */
  billId?: string;
  /** Interest, IOF, late fee or bank fee, when the bank says so (column transactions.bank_fee). */
  bankFee?: BankFeeKind;
  /** Free tags the user gave the entry. */
  tags?: string[];
  /** An installment the bank has not sent yet, worked out from "n of N": show it as expected; it is in no total. */
  projected?: boolean;
}

export interface Account {
  id: string;
  name: string;
  /** The bank has more entries than one import takes: part of the past is missing (old months' totals are low). */
  historyIncomplete?: boolean;
  /** Balance the bank reports through Open Finance (sum of its linked accounts); cents. */
  balance?: number;
  /** When that balance was last synced (ISO timestamp). */
  balanceSyncedAt?: string;
  /**
   * Money the bank keeps set aside (savings pots), outside `balance`; cents. Absent while the bank
   * told no value. `counted` is what net worth adds: less than `cents` when the balance or the
   * investments already hold it. `at`: when the bank last told the value.
   */
  reserve?: { cents: number; counted: number; at?: string; stale?: boolean };
}
export interface Card {
  id: string;
  name: string;
  /** The bank has more entries than one import takes: part of the past is missing (old months' totals are low). */
  historyIncomplete?: boolean;
  dueDay: number | null;
  /**
   * Who wrote dueDay (column cards.due_day_source). 'bills': the Worker changed it by one day to the
   * day of the official bills; rpc undo_card_due_day(p_card) brings the previous one back.
   */
  dueDaySource?: 'bank' | 'bills' | 'user' | null;
  /** Day the invoice closes; repeats every month like dueDay. */
  closingDay: number | null;
  /** Where closingDay came from (column cards.closing_day_source). 'estimate': ask the user to confirm it once. */
  closingDaySource?: ClosingDaySource | null;
  /** Card model of the bank (e.g. 'prime'); missing means the standard card. */
  design?: string;
  accountId?: string;
  archived?: boolean;
  /** From Open Finance (cents): total limit, what is still available and the open invoice balance. */
  creditLimit?: number;
  availableLimit?: number;
  billBalance?: number;
  /** Linked to a live Open Finance connection, so those numbers keep moving. */
  connected?: boolean;
  /** Connected cards only: false while the bank has sent no official invoice. Say the bank doesn't inform it; never show a zero as spending. */
  sendsBills?: boolean;
  limitsUpdatedAt?: string;
}
/**
 * bank: sent by the institution; bills: worked out from the official bills; payments: from the amounts
 * paid; estimate: a guess from the due day; user: typed or confirmed by the user (never overwritten).
 * The app confirms an estimate with rpc confirm_card_closing_day(p_card, p_closing_day).
 */
export type ClosingDaySource = 'bank' | 'bills' | 'payments' | 'estimate' | 'user';
export interface Investment {
  id: string;
  /**
   * Day the bank stopped informing it without showing a redemption; `value` is the last one it sent.
   * Only a position with this can be confirmed as redeemed (actions `confirmInvestmentRedeemed`, undo
   * with `undoInvestmentRedeemed`).
   */
  bankSilentSince?: string | null;
  /** An operation of this asset could not be saved: its movements don't add up to an average. */
  historyGap?: boolean;
  institution: string;
  name: string;
  contributed: number;
  value: number;
  /** Before taxes (`value` is what is left after them), when Open Finance reports it. */
  grossValue?: number;
  updatedOn: string;
  assetClass?: InvestmentClass | null;
  assetCode?: string | null;
  maturesOn?: string | null;
  liquidityDays?: number | null;
  /** "pluggy": imported and kept up to date from Open Finance, nothing to type. */
  source?: "manual" | "pluggy";
  /** How it yields: indexer (cdi, selic, ipca, prefixed) and its rate in % (110 = 110% of the CDI). */
  indexer?: string | null;
  ratePct?: number | null;
  issuedOn?: string | null;
  quantity?: number | null;
  /** Pluggy's type (EQUITY, ETF, FIXED_INCOME…): tells which assets have a price per unit. */
  pluggyType?: string | null;
  /** Cents the bank itself says were applied. */
  bankCost?: number | null;
  /** What it cost and its purchases and sales, for what came from Open Finance (src/investments/position.ts). */
  position?: Position;
  /** Worked out by the app (src/investments/analysis.ts); `value` already is today's estimate when `analysis.estimated`. */
  analysis?: Analysis;
}
export type InvestmentClass = "stock" | "fund" | "fixed_income" | "other";
export interface InvestmentMovement {
  id: string;
  investmentId: string;
  date: string;
  kind: "contribution" | "withdrawal" | "distribution";
  amount: number;
  /** "pluggy": brought by Open Finance, not typed (and not deleted by hand). */
  source?: "manual" | "pluggy";
}
export interface InvestmentPlan {
  objective: string;
  horizonMonths: number;
  risk: "low" | "medium" | "high";
  allocation: Record<Exclude<InvestmentClass, "other">, number>;
  watchlist: string[];
}
export interface Recurrence {
  id: string;
  description: string;
  amount: number;
  kind: 'income' | 'expense';
  category: string;
  startMonth: string;
  day: number;
  endMonth?: string;
  /** Card the charge goes on; each month's charge then joins that card's invoice. Expenses only. */
  cardId?: string;
  /** Recorded as received/paid on its day, without confirming by hand (salary, automatic debit). Not for card charges. */
  autoRecord?: boolean;
  /**
   * Found in the bank's history, not typed (src/detected.ts): nothing is stored for it, it can't be
   * edited or ended, only dismissed ("Não é conta fixa") by `key`.
   */
  detected?: {
    key: string;
    cadence: 'monthly' | 'yearly';
    /** The value changes from month to month: `amount` is an estimate while not paid. */
    variable: boolean;
    /** Newest first. */
    recent: { date: string; amount: number }[];
  };
}
/** Where the month's budget came from when the user didn't set it for that month (src/budget.ts). */
export type BudgetSource = { kind: 'carried'; month: string } | { kind: 'estimate'; months: number }
  /** The user took the limit out (saved as zero) in this month or an earlier one. */
  | { kind: 'removed'; month: string }
  /** A month already gone with no value of its own, though one existed: what it showed isn't kept. */
  | { kind: 'unrecorded' };
/** A bill found at the bank counted once with a typed one, although the names don't say they are the same. */
export interface SameBill {
  /** The detected bill's key: "separada:<key>" remembers that they are two. */
  key: string;
  name: string;
  amount: number;
  ruleId: string;
  ruleName: string;
  income: boolean;
  subscription: boolean;
}
export interface Invoice {
  cardId: string;
  month: string;
  closingDate: string | null;
  dueDate: string | null;
  /** True when this month's dates were edited and differ from the card's days. */
  adjusted: boolean;
  total: number;
  paid: number;
  /**
   * The bank's own bill of this card and month, when it sends one: show its total, due date and minimum
   * as the bank's number; without it, `total` is worked out from the purchases and may still change.
   * Left to pay = (bill?.total ?? total) - paid; paid, open or overdue follows from that and the due date.
   */
  bill?: CardBill | null;
  /** Only when the bank charges more than the purchases: the most the server accepts to link to this invoice. */
  linkLimit?: number;
  /** Same case: what the payments already linked to this invoice still have free. */
  spare?: { paymentId: string; amount: number }[];
  /** Installments of this month not sent yet (cents): show beside the invoice as expected, never add to total or what is to pay. */
  projected?: number;
}
export interface Coverage { month: string; from: string; to: string }

/**
 * A bank entry recognised as the payment of a card invoice, or as the charge of a recurring bill or
 * income (table bank_matches, written by the server). 'applied' already counts; 'suggested' waits for
 * the user; 'rejected' was undone or dismissed and is never proposed again by itself.
 * rpc accept_bank_match(p_id): "Sim, é" on a suggestion, "Está certo" on an applied one, or "Era esse
 * mesmo" on a rejected one. rpc reject_bank_match(p_id): "Não é" or "Desfazer".
 * A recurrence match replaces the "lança sozinho" entry: only the bank's entry remains.
 */
export interface BankMatch {
  id: string;
  kind: 'invoice_payment' | 'recurrence';
  status: 'applied' | 'suggested' | 'rejected';
  /** The bank entry; embed transactions(occurred_on, description, amount_cents) to show it. */
  transactionId: string;
  /** invoice_payment: the card of the invoice (column card_id). */
  cardId?: string;
  /** recurrence: the rule (column recurring_rule_id). */
  recurrenceId?: string;
  /** YYYY-MM: the invoice month, or the month of the recurring charge (column month). */
  month: string;
  /** Which rule found it (column reason). */
  reason: BankMatchReason;
  /** Set when the user said it is right (column confirmed_at). */
  confirmedAt?: string | null;
  createdAt: string;
}

/**
 * learned: same text the user confirmed before; name: the description names the recurring bill;
 * amount: same value on close dates. total: pays the whole bill; near: close to the bill's value.
 */
export type BankMatchReason = 'learned' | 'name' | 'amount' | 'total' | 'near';

/**
 * Charges of the bank (F3): from card_bills.finance_charges and from
 * transactions.bank_fee. In a yearly total never count both for the same bill: when a bill informs its
 * charges, ignore bankFee on the entries with that billId.
 */
export type BankFeeKind = 'interest' | 'iof' | 'late_fee' | 'fee' | 'other';

/**
 * Official invoice sent by the bank (table card_bills, F1). Cents. Columns: id, card_id, month (a date,
 * first of the month), due_on, closing_on, total_cents, minimum_cents, finance_charges, paid_cents.
 * The open invoice usually has none until it closes. With two bills in one month, show the latest due.
 */
export interface CardBill {
  /** The bank's bill id. */
  id: string;
  cardId: string;
  /** YYYY-MM of the due date: the app's invoice month. */
  month: string;
  dueDate: string;
  closingDate?: string | null;
  total: number;
  minimumPayment?: number | null;
  /** [] = the bank says there are none (show zero); null = the bank doesn't inform (never show zero). */
  financeCharges: { kind: BankFeeKind; amount: number }[] | null;
  /** Paid towards this bill, as the next bill reports it; null while the bank didn't say. */
  paid?: number | null;
}

export interface Profile { name: string; avatarUrl?: string }
export interface Session { id: string; email: string }
export interface SavingsTarget { id: string; name: string; amount: number; saved: number }
export interface Valuation { date: string; value: number }
export type AnalysisPeriod = 'week' | 'month' | 'year';
export interface SpendingAnalysis {
  range: { start: string; end: string };
  total: number;
  previous: number;
  points: { date: string; amount: number }[];
  categories: { name: string; amount: number }[];
  /** Spending per tag in the period (an entry with two tags counts in both). */
  tags: { name: string; amount: number }[];
}

/** Advanced search; every field is optional and they all have to match. */
export interface EntrySearch {
  /** Description, category or tag. */
  text?: string;
  status?: EntryStatus;
  /** Value range in cents, whatever the sign. */
  min?: number;
  max?: number;
  from?: string;
  to?: string;
  /** "card:<id>" or "account:<id>". */
  source?: string;
  category?: string;
  tag?: string;
}

/** Net worth stored at the end of a day; cents. */
/** `reserved`: money set aside at the banks; absent on days the app didn't know it. */
export interface NetWorthPoint { date: string; accounts: number; investments: number; cards: number; reserved?: number }
/** What one bank connection had set aside on the day it started counting. */
export interface ReserveArrival { date: string; value: number }
export interface Dashboard {
  month: string;
  profile: Profile;
  received: number;
  expectedIncome: number;
  expenses: number;
  toPay: number;
  projectedSurplus: number;
  goal: number;
  budget: number;
  budgetSource?: BudgetSource;
  /** Detected bills and incomes the user said are not ones (to bring back). */
  dismissedBills?: { key: string; name: string; income: boolean }[];
  /**
   * Merchant keys of the subscriptions found at the bank that the bills count, so the subscriptions
   * screen lists the same ones. Absent when the detection failed.
   */
  countedSubscriptions?: string[];
  /** Typed and found bills counted once by value and day; said on the screen. */
  together?: SameBill[];
  targets: SavingsTarget[];
  valuations: Valuation[];
  saved: number;
  cashIn: number;
  cashOut: number;
  invested: number;
  /** One point per day since the app started to store them (src/netWorth.ts), oldest first. */
  netWorthHistory: NetWorthPoint[];
  /** One per connection still in the account that told a value. */
  reserveArrivals?: ReserveArrival[];
  recent: Entry[];
  upcoming: Entry[];
  /** This month's installments of purchases split in parts (card invoice or account), planned or confirmed. */
  installments: Entry[];
  trend: { month: string; income: number; expenses: number }[];
  categories: { name: string; amount: number }[];
  accounts: Account[];
  cards: Card[];
  investments: Investment[];
  /** Positions confirmed as redeemed that can still be undone (7 days). */
  redeemedInvestments?: { id: string; name: string; redeemedOn: string }[];
  recurrences: Recurrence[];
  invoices: Invoice[];
  /** This month's installments the bank has not sent yet (current month or later). Not in `installments` nor in any total. */
  projectedInstallments?: Entry[];
  coverage: Coverage[];
  /** Spending limit per category (same every month); notices at 80% and 100%. */
  categoryBudgets: CategoryBudget[];
  /** Last month's summary while it wasn't dismissed (card on the home screen). */
  summary?: MonthlySummary | null;
  /** Parts that could not be read: show them as failed, never as empty, and don't total them. */
  failedParts?: DashboardPart[];
}
export type DashboardPart = 'invoices' | 'bills' | 'matches' | 'recurrences' | 'banks' | 'detected' | 'budget';

export interface MonthlySummaryNumbers {
  income: number;
  expenses: number;
  balance: number;
  /** Up to 3 categories that grew the most against the month before. */
  growth: { category: string; amount: number; previous: number }[];
  /** Monthly savings goal; goalMet is null when there was none. */
  goal: number;
  goalMet: boolean | null;
  largest: { description: string; amount: number; date: string } | null;
}
export interface MonthlySummary extends MonthlySummaryNumbers {
  /** YYYY-MM of the summarised month. */
  month: string;
  /** Comment written by Workers AI (or by the app), without numbers. */
  text: string;
  dismissed: boolean;
}
export interface Summaries {
  /** Newest first. */
  list(): Promise<MonthlySummary[]>;
  dismiss(month: string): Promise<void>;
  /** Creates last month's summary now if it doesn't exist (otherwise returns it). */
  generate(): Promise<MonthlySummary | null>;
}

export interface CategoryBudget { category: string; amount: number }

export type Action =
  | { type: 'saveEntry'; entry: Omit<Entry, 'id' | 'source'> & { id?: string }; proposalId?: string }
  | { type: 'deleteEntry'; id: string; plannedExpenseOnly?: boolean; expected?: Pick<Entry, 'date' | 'description' | 'amount'> }
  | { type: 'saveAccount'; account: Omit<Account, 'id'> & { id?: string } }
  | { type: 'saveCard'; card: Pick<Card, 'name' | 'dueDay' | 'closingDay'> & { id?: string; bank?: string; design?: string | null } }
  | { type: 'archiveCard'; id: string }
  | { type: 'saveInvestment'; investment: Omit<Investment, 'id'> & { id?: string } }
  | { type: 'deleteInvestment'; id: string }
  /** "I already redeemed it": the position leaves the portfolio; fails if it has no `bankSilentSince`. */
  | { type: 'confirmInvestmentRedeemed'; id: string }
  /** Brings back a position just confirmed (up to 7 days), with the value it had. */
  | { type: 'undoInvestmentRedeemed'; id: string }
  | { type: 'saveInvestmentMovement'; movement: InvestmentMovement }
  | { type: 'deleteInvestmentMovement'; id: string }
  | { type: 'saveInvestmentPlan'; plan: InvestmentPlan }
  | { type: 'saveRecurrence'; recurrence: Omit<Recurrence, 'id'> & { id?: string }; effectiveMonth?: string; proposalId?: string }
  | { type: 'endRecurrence'; id: string; endMonth: string; expected?: Pick<Recurrence, 'description' | 'amount' | 'startMonth' | 'endMonth'> }
  | { type: 'addInstallments'; cardId: string; description: string; category: string; total: number; count: number; firstMonth: string; proposalId?: string }
  | { type: 'savePlannedInstallments'; entries: Pick<Entry, 'id' | 'date' | 'description' | 'amount' | 'category'>[] }
  | { type: 'saveGoal'; month: string; amount: number }
  | { type: 'saveBudget'; month: string; amount: number }
  | { type: 'saveTarget'; target: Pick<SavingsTarget, 'name' | 'amount'> & { id?: string }; expected?: Pick<SavingsTarget, 'name' | 'amount'> }
  | { type: 'deleteTarget'; id: string }
  | { type: 'contributeTarget'; id: string; amount: number }
  | { type: 'settleInvoice'; paymentId: string; cardId: string; month: string; amount: number }
  /** Both dates null restores the card's usual days for that month. */
  | { type: 'saveInvoiceDates'; cardId: string; month: string; closingDate: string | null; dueDate: string | null }
  /** Amount 0 removes the category's limit. */
  | { type: 'saveCategoryBudget'; category: string; amount: number };

export interface ImportRow {
  date: string;
  description: string;
  amount: number;
  kind: EntryKind;
  category: string;
  externalId?: string;
  installmentNumber?: number;
  installmentCount?: number;
  matchId?: string;
}
export interface ImportPayload {
  type: 'statement' | 'invoice';
  accountId?: string;
  cardId?: string;
  month?: string;
  fileHash: string;
  from?: string;
  to?: string;
  rows: ImportRow[];
}
export interface ImportResult { inserted: number; linked: number; skipped: number }

export interface FinanceService {
  session(): Promise<Session | null>;
  onSessionChange(listener: (session: Session | null) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  dashboard(month: string): Promise<Dashboard>;
  /** Only the invoices due in `month`, for the reminders that cross the month boundary. */
  invoices(month: string): Promise<Invoice[]>;
  analysis(date: string, period: AnalysisPeriod): Promise<SpendingAnalysis>;
  history(month: string, offset: number, limit: number): Promise<Entry[]>;
  /** Every recorded entry dated from `from` to `to` (inclusive), for exports. */
  entries(from: string, to: string): Promise<Entry[]>;
  /** Entries in any month matching the filters, newest first (up to `limit`). */
  search(filters: EntrySearch, limit?: number): Promise<Entry[]>;
  /** Tags already used, for suggestions. */
  tags(): Promise<string[]>;
  expenseRecurrences(month: string): Promise<Recurrence[]>;
  investmentMovements(from: string, to: string): Promise<InvestmentMovement[]>;
  investmentPlan(): Promise<InvestmentPlan | null>;
  /** Return of the imported portfolio month by month against the CDI. */
  investmentPerformance(): Promise<MonthlyReturn[]>;
  /** Every valuation and movement of each investment, to tell what it yielded from what was applied. */
  investmentHistory(): Promise<{ valuations: InvestmentValuation[]; flows: Flow[] }>;
  mutate(action: Action): Promise<void>;
  confirmImport(payload: ImportPayload): Promise<ImportResult>;
  /** Without `name` the stored one stays. `signal` cancels a write that took too long. */
  saveProfile(name: string | undefined, avatar?: File | null, signal?: AbortSignal): Promise<void>;
  changePassword(current: string, next: string): Promise<void>;
  /** Open Finance through Pluggy; only with a real account (absent in the demo). */
  bankConnections?: BankConnections;
  /** Financial assistant (Workers AI); the demo answers locally. */
  assistant?: Assistant;
  /** Web Push on this user's devices; the demo keeps the subscription in memory. */
  push?: PushNotifications;
  /** Monthly summaries (generated by the Worker on the 1st; computed locally in the demo). */
  summaries?: Summaries;
  /** Recurring charges found in the history (src/subscriptions.ts) and the user's decisions. */
  subscriptions?: SubscriptionDetector;
  /** Answers about charges the app asked about. */
  charges?: ChargeStore;
  /** Photos and PDFs attached to entries (private storage in the real account). */
  receipts?: Receipts;
  /** The list behind the home screen's bell; works without notices turned on in the device. */
  notices?: Notices;
  /** Invites and account deletion; only with a real account. */
  account?: AccountAdmin;
  /** Sends a password reset e-mail (needs SMTP set up in Supabase). */
  requestPasswordReset?(email: string): Promise<void>;
  /** Set when the page was opened from an invite or reset link: the user must choose a password. */
  pendingPassword?(): PasswordSetup | null;
  /** Saves the password chosen after an invite or reset link. */
  setNewPassword?(password: string): Promise<void>;
  /** Message for an invite or reset link that expired or failed, once. */
  authLinkError?(): string | null;
}

export type PasswordSetup = 'invite' | 'recovery';
export interface AccountAdmin {
  /** Whether this user may invite people (ADMIN_EMAILS on the Worker). */
  isAdmin(): Promise<boolean>;
  /** One-time link for the e-mail: an invite, or a password reset when the account exists. */
  invite(email: string): Promise<{ link: string; kind: PasswordSetup }>;
  /** Deletes the account and every record, file and bank connection; checks the password first. */
  remove(password: string): Promise<void>;
}

export interface Receipt {
  id: string;
  name: string;
  contentType: string;
  /** Bytes after the photo was reduced. */
  size: number;
  /** Short-lived link to open the file. */
  url: string;
  thumbnailUrl?: string;
  createdAt: string;
}
export interface Receipts {
  list(entryId: string): Promise<Receipt[]>;
  /** Reduces a photo before uploading it; PDFs go as they are (up to 5 MB). */
  add(entryId: string, file: File): Promise<Receipt>;
  remove(id: string): Promise<void>;
}

export type SubscriptionStatus = 'confirmed' | 'ignored' | 'cancelled';
export interface DetectedSubscription {
  /** Normalised merchant; decisions are stored by it. */
  key: string;
  name: string;
  cadence: 'monthly' | 'yearly';
  /** Latest charge and the one before it (positive cents). */
  amount: number;
  previousAmount?: number;
  /** Latest minus previous when it changed by 3% or more; 0 otherwise. */
  priceChange: number;
  monthlyCost: number;
  yearlyCost: number;
  lastDate: string;
  nextDate: string;
  /** Charges in the series. */
  charges: number;
  /** The last of them, newest first: what the detection is based on. */
  recent?: { date: string; amount: number }[];
  /** Started in the last two months and not reviewed yet. */
  isNew: boolean;
  status: SubscriptionStatus | 'suggested';
  /** Yearly plan paid in installments on the card (e.g. Duo Gourmet in 12x). */
  installments?: { count: number; amount: number };
  /** Cancelled, but charged again after the user marked it. */
  chargedAfterCancel?: boolean;
}
export interface SubscriptionDetector {
  list(): Promise<DetectedSubscription[]>;
  /** null forgets the decision (back to suggested). */
  decide(key: string, status: SubscriptionStatus | null): Promise<void>;
}

/** 'ok': "Está certo", don't ask about this kind again; 'unknown': "Não reconheço". */
export type ChargeAnswer = 'ok' | 'unknown';
/** A purchase the bank charged in another currency (table foreign_charges), as the app links it to its entry. */
export interface ForeignCharge {
  entryId: string;
  /** ISO code, e.g. USD. */
  currency: string;
  /** Cents of that currency. */
  amount: number;
}
/** What "Cobrança estranha" keeps and reads besides the entries. */
export interface ChargeStore {
  /** saves: false while the database has no place for the answers yet (migration not applied). */
  load(): Promise<{ answers: [string, ChargeAnswer][]; foreign: ForeignCharge[]; saves: boolean }>;
  /** null forgets the answer. */
  answer(key: string, answer: ChargeAnswer | null): Promise<void>;
}

/** Which notices a device receives; defaults and parsing in src/notices.ts. */
export interface PushPreferences {
  /** Bill (not on a card) due tomorrow. */
  billDue: boolean;
  /** Card invoice closing in 2 days. */
  invoiceClosing: boolean;
  /** Expense from Open Finance at or above largeExpenseMin. */
  largeExpense: boolean;
  /** Cents. */
  largeExpenseMin: number;
  /** A category (or the month) passed 80% and 100% of its limit. */
  budget: boolean;
  /** Last month's summary is ready (day 1). */
  monthlySummary: boolean;
  /** A bank connection asks for a new authorization or stopped updating. */
  bankStopped: boolean;
  /** A new subscription was found or one got more expensive. */
  subscriptions: boolean;
  /**
   * An investment matures within 7 days. On unless turned off. Not the former `investmentMaturity`: the app
   * saved that one as off without being asked, so a stored value of it is ignored.
   */
  maturityNotice: boolean;
  /** "Dia de aporte": first Monday of the month, for accounts with an open investment. On unless turned off. */
  contributionDay: boolean;
}
export interface PushSubscriptionKeys { endpoint: string; p256dh: string; auth: string }
export interface PushNotifications {
  /** VAPID public key (base64url); null when the server can't send (demo or keys not set). */
  publicKey(): Promise<string | null>;
  /** Preferences saved for this device's endpoint, or null when it isn't subscribed. */
  preferences(endpoint: string, signal?: AbortSignal): Promise<PushPreferences | null>;
  save(subscription: PushSubscriptionKeys, preferences: PushPreferences, signal?: AbortSignal): Promise<void>;
  /** Changes the preferences of a saved subscription; never creates one. */
  update(endpoint: string, preferences: PushPreferences, signal?: AbortSignal): Promise<void>;
  remove(endpoint: string, signal?: AbortSignal): Promise<void>;
  /** Sends a test notification to this device. */
  test(endpoint: string): Promise<void>;
}

/** One notice of the list behind the bell. The server writes the text; the app only marks it read. */
export interface AppNotice {
  id: string;
  /** Several rows shown as one notice (src/backend/noticeGroups.ts): all of them, `id` being the newest. */
  ids?: string[];
  kind: import('./notices.ts').NoticeKind;
  title: string;
  body: string;
  /** Where it leads, as the push sends it (`/?abrir=commitments&cartao=…&mes=…`): open it with FinanceApp's openLink. */
  url: string;
  /** When it entered the list (ISO timestamp). */
  createdAt: string;
  read: boolean;
}
export interface Notices {
  /** Newest first, 30 rows at a time; "ver mais" passes the `next` of the last page, absent at the end. Empty while the server has no list. */
  list(after?: string): Promise<{ items: AppNotice[]; next?: string }>;
  /** For the bell's badge: ask after the panel is on screen, never as part of opening the app. */
  unread(): Promise<number>;
  markRead(ids: string[]): Promise<void>;
  markAllRead(): Promise<void>;
}

export interface AssistantTurn { role: 'user' | 'assistant'; content: string }
export interface Assistant {
  /**
   * Asks about the account. `context` carries the numbers the app computed (summary and
   * simulation); `onText` receives the answer as it arrives. Resolves with the whole answer.
   */
  ask(question: string, context: string, history: AssistantTurn[], onText: (text: string) => void,
    options?: { proposal?: boolean; marketSymbols?: string[] }): Promise<string>;
}

export interface BankConnection {
  itemId: string; bank: string; status: string | null; lastSyncedAt: string | null;
  /** Whether the connection brings investments, or must be reconnected once to bring them. */
  investments?: "synced" | "none" | "reconnect" | "error" | null;
  /** Made with the user's own Pluggy application (else the server's). */
  ownApp: boolean;
  /** When the bank last sent data; lastSyncedAt is only when the app read it (column bank_updated_at). */
  bankUpdatedAt?: string | null;
  /** Day of the newest entry this connection has from its bank. */
  lastEntryOn?: string | null;
  /** Pluggy executionStatus, e.g. SUCCESS or PARTIAL_SUCCESS (column execution_status). */
  executionStatus?: string | null;
  /** Products the last bank update did not bring (column stale_products). */
  staleProducts?: BankProduct[];
  /** Newest failure of a sync (table sync_errors); it still matters while newer than lastSyncedAt. */
  lastProblem?: { at: string; stage: string; code: string } | null;
}
export type BankProduct = 'accounts' | 'creditCards' | 'transactions' | 'investments';
/** The user's own Pluggy application, needed because Meu Pluggy only accepts the holder's accounts. */
export interface PluggyApp {
  clientId: string;
  /** Whether the Worker created the webhook in that app. */
  webhook: boolean;
  /** Whether the webhook URL can be shown again (a sealed copy of its token is kept). */
  urlStored: boolean;
}
export interface PluggyAppStatus {
  own: PluggyApp | null;
  /** Whether the server has its own Pluggy app (used when the user registered none). */
  serverApp: boolean;
  /** Whether the server can store users' own apps (PLUGGY_CREDENTIALS_KEY set). */
  available: boolean;
}
export interface BankConnections {
  app(): Promise<PluggyAppStatus>;
  /** Checks the credentials with Pluggy and creates the webhook there; the secret stays on the server. */
  saveApp(clientId: string, clientSecret: string): Promise<PluggyApp>;
  removeApp(): Promise<void>;
  /** A new secret URL for a webhook created in the Pluggy Passport; the previous one stops working. */
  webhookUrl(): Promise<string>;
  /** The stored URL, fetched only when the owner asks to see or copy it. */
  storedWebhookUrl(): Promise<string>;
  list(): Promise<BankConnection[]>;
  /** Stores a connection created in the Pluggy Passport and imports its transactions. */
  register(itemId: string): Promise<{ inserted: number; warning?: string; partial?: boolean }>;
  /** `partial`: the connection did not fit in one Worker run; call again to continue. */
  sync(): Promise<{ inserted: number; warning?: string; partial?: boolean }>;
  remove(itemId: string): Promise<void>;
}
