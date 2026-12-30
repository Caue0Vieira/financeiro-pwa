import type { Card, CategoryBudget, Entry, EntryKind, FinanceService, Investment, InvestmentPlan, Invoice, Recurrence, SavingsTarget } from "../contracts";
import type { PanelService } from "../backend/panel";

export type Page =
  | "home"
  | "activity"
  | "analytics"
  | "cards"
  | "commitments"
  | "commitment-detail"
  | "bill"
  | "review"
  | "stores"
  | "charges"
  | "installments"
  | "investments"
  | "networth"
  | "goals"
  | "import"
  | "connections"
  | "profile"
  | SettingsPage
  | "assistant"
  | "more"
  | "subscriptions"
  | "notifications";
/** Screens opened from Perfil. */
export type SettingsPage =
  | "settings-personal"
  | "settings-security"
  | "settings-delete"
  | "settings-invite"
  | "settings-appearance"
  | "settings-alerts"
  | "settings-export"
  | "settings-help"
  | "settings-guide"
  | "settings-problems";
export type EditModal =
  | { type: "entry"; item?: Entry; kind?: EntryKind }
  | { type: "investment"; item?: Investment }
  | { type: "investment-movement"; item?: never }
  | { type: "investment-plan"; item?: InvestmentPlan }
  | { type: "recurrence"; item?: Recurrence }
  | { type: "detected"; item: Recurrence }
  | { type: "settle"; item: Invoice }
  | { type: "invoice-dates"; item: Invoice }
  | { type: "target"; item?: SavingsTarget; name?: string }
  | { type: "contribution"; item: SavingsTarget }
  | { type: "card"; item?: Card; standalone?: boolean }
  | { type: "card-picker" }
  | { type: "commitment"; mode?: CommitmentMode }
  | { type: "budget"; item?: never }
  | { type: "goal"; item?: never }
  | { type: "category-budget"; item?: CategoryBudget };

/** Kind of commitment opened on its own screen from "Contas a pagar". */
export type CommitmentView = "fixed" | "subscriptions" | "installments" | "invoices" | "oneOff" | "income";

export type CommitmentMode = "monthly" | "subscription" | "installments" | "once";

export type OpenEditor = (modal: EditModal) => void;

export type FinanceCommands = Pick<FinanceService, "notices"> & Pick<
  FinanceService,
  "history" | "entries" | "search" | "tags" | "expenseRecurrences" | "investmentMovements" | "investmentPlan" | "investmentPerformance" | "investmentHistory" | "mutate" | "confirmImport" | "saveProfile" | "changePassword" | "dashboard" | "invoices" | "analysis" | "bankConnections" | "assistant" | "push" | "summaries" | "subscriptions" | "charges" | "receipts" | "account"
> & Pick<PanelService, "bankNumbers"> & { refresh: () => Promise<void>; assistantHistoryScope: string };
