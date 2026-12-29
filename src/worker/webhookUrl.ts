/**
 * The webhook URL of a user's own Pluggy application. The hash of its token is what checks every
 * call; a sealed copy (same key as the client secret) lets the signed-in owner see the URL again.
 * Every function takes the user id of the session, never one from the request. Never log the token.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { hashToken, open, seal } from "./credentials.ts";

/** Binds the sealed token to its owner and keeps it from being mistaken for the sealed client secret. */
const context = (userId: string) => `webhook:${userId}`;

export const webhookUrlFor = (origin: string, token: string) => `${origin}/api/pluggy/webhook?t=${token}`;

export async function tokenColumns(token: string, keyHex: string, userId: string) {
  return { webhook_token_hash: await hashToken(token), webhook_token_sealed: await seal(token, keyHex, context(userId)) };
}

type Result = { error: { code?: string; message?: string } | null };

/**
 * Writes a pluggy_credentials row, also before migration 20261229160000 is applied: then the sealed
 * copy is left out and the URL is shown only once, as before.
 */
export async function writeCredentials<Row extends Record<string, unknown>>(row: Row, write: (row: Record<string, unknown>) => PromiseLike<Result>) {
  const result = await write(row);
  const { code, message } = result.error ?? {};
  if (!((code === "PGRST204" || code === "42703") && message?.includes("webhook_token_sealed"))) return result;
  const { webhook_token_sealed: _sealed, ...rest } = row;
  return write(rest);
}

type Stored = { webhook_token_sealed?: string | null; webhook_token_hash?: string | null };

/** The token of a row's sealed copy, only while it matches the hash that checks the calls. */
export async function readableToken(row: Stored | null, keyHex: string, userId: string) {
  if (!row?.webhook_token_sealed) return null;
  const token = await open(row.webhook_token_sealed, keyHex, context(userId)).catch(() => null);
  return token && (await hashToken(token)) === row.webhook_token_hash ? token : null;
}

/**
 * The owner's stored token, or null when there is none to show: only the hash is kept (made before
 * the sealed copy existed) or the copy no longer matches the hash. Reading never changes it.
 */
export async function storedWebhookToken(db: SupabaseClient, userId: string, keyHex: string) {
  const { data, error } = await db.from("pluggy_credentials").select("*").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return readableToken(data, keyHex, userId);
}
