import type { CategoryBudget } from "../../contracts.ts";
import { fold } from "../../search.ts";
import type { InvoiceAlert } from "../invoiceAlerts.ts";

export type Attention<Q> =
  | { kind: "question"; question: Q }
  | { kind: "invoice"; alert: InvoiceAlert }
  | { kind: "charges"; count: number }
  | { kind: "limit"; category: string; spent: number; limit: number };

/**
 * "Pede atenção" of the weekly review, three at the most and in this order: a bill to confirm, an
 * invoice close to its due date, a charge to check and a limit already passed.
 */
export function attention<Q>({ question, invoices, charges = 0, budgets, categories }: {
  question?: Q;
  invoices: InvoiceAlert[];
  /** Cases of "Cobrança estranha" still open. */
  charges?: number;
  budgets: CategoryBudget[];
  categories: { name: string; amount: number }[];
}): Attention<Q>[] {
  const over = budgets.flatMap((budget) => {
    const spent = categories.filter(({ name }) => fold(name) === fold(budget.category)).reduce((sum, { amount }) => sum + amount, 0);
    return spent > budget.amount ? [{ kind: "limit" as const, category: budget.category, spent, limit: budget.amount }] : [];
  });
  return [
    ...(question ? [{ kind: "question" as const, question }] : []),
    ...invoices.map((alert) => ({ kind: "invoice" as const, alert })),
    ...(charges ? [{ kind: "charges" as const, count: charges }] : []),
    ...over,
  ].slice(0, 3);
}
