import type { SupabaseClient } from "@supabase/supabase-js";
import type { PastEntry } from "../detected";

const columns = "occurred_on, description, amount_cents, kind, category, source, account_id, card_id, installment_count, recurring_rule_id";
const page = 1000;
/** A year of a very busy account; older rows are the first left out. */
const pages = 10;

const sources: Record<string, PastEntry["source"]> = { csv: "statement", ofx: "statement", recurring: "recurrence", settlement: "invoice" };

/**
 * The confirmed entries since `since`, newest first, for the detected bills and the reference
 * budget. Card settlements (manual payments of an invoice) are left out.
 */
export async function loadPastEntries(db: SupabaseClient, since: string, until: string): Promise<PastEntry[]> {
  const read = (from: number, count?: "exact") => db.from("transactions").select(columns, count ? { count } : undefined)
    .eq("status", "confirmed").neq("source", "settlement").gte("occurred_on", since).lte("occurred_on", until)
    .order("occurred_on", { ascending: false }).order("id", { ascending: false }).range(from, from + page - 1);
  const first = await read(0, "exact");
  if (first.error) throw first.error;
  const total = Math.min(first.count ?? 0, pages * page);
  const rest = await Promise.all(Array.from({ length: Math.max(0, Math.ceil(total / page) - 1) }, (_, index) => read((index + 1) * page)));
  return [first, ...rest].flatMap(({ data, error }) => {
    if (error) throw error;
    return (data ?? []) as any[];
  }).map((row) => ({
    date: row.occurred_on,
    description: row.description,
    amount: Number(row.amount_cents),
    kind: row.kind,
    category: row.category,
    source: sources[row.source] ?? row.source,
    accountId: row.account_id ?? undefined,
    cardId: row.card_id ?? undefined,
    installmentCount: row.installment_count ?? undefined,
    recurrenceId: row.recurring_rule_id ?? undefined,
  }));
}
