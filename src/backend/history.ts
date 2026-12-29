import type { SupabaseClient } from "@supabase/supabase-js";
import type { PastEntry } from "../detected";

const columns = "occurred_on, description, amount_cents, kind, category, source, account_id, card_id, installment_count, recurring_rule_id";
const page = 1000;
/** A year of a very busy account; older rows are the first left out. */
const most = 10 * page;

const sources: Record<string, PastEntry["source"]> = { csv: "statement", ofx: "statement", recurring: "recurrence", settlement: "invoice" };

/**
 * The confirmed entries since `since`, newest first, for the detected bills and the reference
 * budget. Card settlements (manual payments of an invoice) are left out. The server may answer
 * fewer rows than asked (its own cap), so the next pages follow what actually came; a read that
 * ends short fails instead of passing for the whole history, and one cut at the limit leaves the
 * month it was cut in out.
 */
export async function loadPastEntries(db: SupabaseClient, since: string, until: string): Promise<PastEntry[]> {
  const read = (from: number, count?: "exact") => db.from("transactions").select(columns, count ? { count } : undefined)
    .eq("status", "confirmed").neq("source", "settlement").gte("occurred_on", since).lte("occurred_on", until)
    .order("occurred_on", { ascending: false }).order("id", { ascending: false }).range(from, from + page - 1);
  const rowsOf = ({ data, error }: Awaited<ReturnType<typeof read>>) => {
    if (error) throw error;
    return (data ?? []) as any[];
  };
  const first = await read(0, "exact");
  let rows = rowsOf(first);
  const size = rows.length;
  let cut = false;
  if (typeof first.count === "number") {
    const total = Math.min(first.count, most);
    cut = first.count > most;
    if (size && size < total) {
      const rest = await Promise.all(Array.from({ length: Math.ceil(total / size) - 1 }, (_, index) => read((index + 1) * size)));
      rows = rows.concat(rest.flatMap(rowsOf));
    }
    if (rows.length < total) throw new Error("history cut short");
  } else {
    for (let last = rows; last.length && rows.length < most; rows = rows.concat(last)) last = rowsOf(await read(rows.length));
    cut = rows.length >= most;
  }
  rows = rows.slice(0, most);
  if (cut) {
    const oldest = String(rows[rows.length - 1].occurred_on).slice(0, 7);
    rows = rows.filter((row) => String(row.occurred_on).slice(0, 7) > oldest);
  }
  return rows.map((row) => ({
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
