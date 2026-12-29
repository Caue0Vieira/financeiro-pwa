/**
 * What both "Ritmo do mês" and "Onde vai por loja" count as money already spent: confirmed
 * expenses and their refunds, up to today. Transfers, card bill payments, savings, investments and
 * what is only planned stay out, so nothing counts twice and nothing is a forecast.
 */
import type { Entry } from "../../contracts.ts";

export type SpentEntry = Pick<Entry, "date" | "description" | "amount" | "kind" | "status">;

export const spentUntil = <E extends SpentEntry>(entries: E[], today: string) =>
  entries.filter((entry) => (entry.kind === "expense" || entry.kind === "refund") && entry.status === "confirmed" && entry.date <= today);
