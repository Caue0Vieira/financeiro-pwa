import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Whether the Worker holds credentials for a stored connection: its owner's own Pluggy
 * application (own_app = true) or, for older connections, the server's app (PLUGGY_CLIENT_ID).
 * Connections made with the server's app, once those secrets are gone, can't be reached at all.
 */
export const canReachPluggy = (ownApp: boolean, serverApp: boolean) => ownApp || serverApp;

/**
 * The connections the hourly cron may sync, the ones synced longest ago first. Without the
 * server's app, rows with own_app = false are left out: they can never be synced, and being the
 * oldest they would otherwise fill the whole window and starve every usable connection.
 */
export async function staleConnections(db: SupabaseClient, serverApp: boolean, limit = 3) {
  let query = db.from("pluggy_items").select("item_id, user_id, own_app");
  if (!serverApp) query = query.eq("own_app", true);
  const { data, error } = await query.order("last_synced_at", { ascending: true, nullsFirst: true }).limit(limit);
  if (error) throw error;
  return (data ?? []) as { item_id: string; user_id: string; own_app: boolean | null }[];
}

/**
 * The shared token of a webhook call: the X-Webhook-Token header, or `?t=` in the URL. A webhook
 * created outside the app (the Pluggy Passport form only asks for a URL) can't be told to send a
 * header, so its secret rides in the URL the app shows once in Configuração.
 */
export const webhookTokenOf = (header: string | null, url: string) => header ?? new URL(url).searchParams.get("t");

/** A webhook token is at least 32 characters; anything shorter (or missing) is refused before any lookup. */
export const usableWebhookToken = (token: string | null) => (token && token.trim().length >= 32 ? token.trim() : null);

/**
 * Whether the application that authenticated a webhook call may speak for this item: the server's
 * app only for connections with own_app = false, a user's own app only for that user's own_app = true
 * connections. A token of one user never moves another user's connection.
 */
export const appOwnsItem = (
  source: { own: false } | { own: true; userId: string },
  owner: { user_id: string; own_app: boolean | null } | null,
) => Boolean(owner) && (source.own ? owner!.own_app === true && owner!.user_id === source.userId : owner!.own_app !== true);

/**
 * What to tell the user when Pluggy refuses `GET /items/{id}` (400, 401, 403 or 404): with a Passport
 * application the usual cause is a connection that is not marked in "Conexões na API". Other statuses
 * (rate limit, Pluggy down) are not a refusal of this item and keep their own message.
 */
export const itemRefusalMessage = (status: number) =>
  [400, 401, 403, 404].includes(status)
    ? "Essa conexão não está liberada para esta aplicação no Passport. Em Acesso via API, marque-a em Conexões na API e tente de novo."
    : null;

/** A failure reported by Supabase (a query that came back with an error), kept apart from other exceptions. */
export class DatabaseError extends Error {
  override readonly name = "DatabaseError";
}

/**
 * Whether an error came from Supabase: our `DatabaseError` or the PostgREST error object itself
 * (`code`, `message`, `details`, `hint`), which the routes throw as it is.
 */
export const isDatabaseError = (error: unknown) =>
  error instanceof DatabaseError
  || (typeof error === "object" && error !== null && ((error as { name?: unknown }).name === "PostgrestError"
    || (typeof (error as { code?: unknown }).code === "string" && typeof (error as { message?: unknown }).message === "string"
      && ("details" in error || "hint" in error))));

/**
 * A short, one-line piece of an error's message, cut at 120 characters. Only `SyncError` messages and
 * database errors are shown to the user with it (see the Worker's error handler); any other unexpected
 * error gets the generic message. This does not filter secrets: it relies on those two kinds of message
 * not containing any (our own step names and Supabase's text about the query).
 */
export const errorDetail = (error: unknown) =>
  (error instanceof Error ? error.message
    : typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string" ? (error as { message: string }).message
      : String(error)).replace(/\s+/g, " ").trim().slice(0, 120);
