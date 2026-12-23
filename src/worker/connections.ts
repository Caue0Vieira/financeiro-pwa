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
