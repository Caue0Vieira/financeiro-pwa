import type { CategoryBudget } from "../../contracts.ts";
import { fold } from "../../search.ts";
import type { InvoiceAlert } from "../invoiceAlerts.ts";

export type Attention<Q> =
  | { kind: "question"; question: Q }
  | { kind: "invoice"; alert: InvoiceAlert }
  | { kind: "limit"; category: string; spent: number; limit: number };

/**
 * "Pede atenção" of the weekly review, three at the most and in this order: a bill to confirm, an
 * invoice close to its due date and a limit already passed. (Strange charges join with their screen.)
 */
export function attention<Q>({ question, invoices, budgets, categories }: {
  question?: Q;
  invoices: InvoiceAlert[];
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
    ...over,
  ].slice(0, 3);
}
