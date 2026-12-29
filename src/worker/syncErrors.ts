import type { SupabaseClient } from "@supabase/supabase-js";
import { isDatabaseError } from "./connections.ts";
import { PluggyError } from "./pluggy.ts";

/**
 * Keeps what failed in a sync where the app can show it (table sync_errors). Only a stage and a
 * short code: never the error's message, which may carry names or values.
 */
export type SyncStage = "sync" | "webhook" | "cron" | "bills" | "settle" | "investments" | "status";
export type Problem = { stage: SyncStage; code: string };

export function errorCode(failure: unknown): string {
  // What a sync step wraps says more than the wrapper.
  const error = (failure as { cause?: unknown } | null)?.cause ?? failure;
  const { status, name, message } = (error ?? {}) as { status?: unknown; name?: unknown; message?: unknown };
  if (error instanceof PluggyError) return `pluggy_${error.status}`;
  if (typeof message === "string" && message.includes("subrequest budget")) return "limite";
  if (isDatabaseError(error)) return "banco";
  if (typeof status === "number") return `http_${status}`;
  return (typeof name === "string" && name.replace(/[^A-Za-z0-9_]/g, "").slice(0, 40)) || "desconhecido";
}

/** One request for everything that failed; never fails the caller. */
export async function recordProblems(db: SupabaseClient, userId: string, itemId: string, problems: Problem[]) {
  if (!problems.length) return;
  try {
    const { error } = await db.from("sync_errors").insert(problems.map((problem) => ({ user_id: userId, item_id: itemId, ...problem })));
    if (error) console.error("sync errors", error.message);
  } catch (failure) {
    console.error("sync errors", failure);
  }
}
