import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import manifestSource from "../../public/manifest.webmanifest?raw";
import { answer, ChatBodyTooLarge, ChatInputError, quotaExceeded, readChatInput } from "./assistant";
import { categorizeEveryone, categorizePending, type Ai } from "./categorize";
import { manifestFor } from "./manifest";
import { PluggyError, pluggyClient, tokenHeader, validSignature, validToken, type Pluggy } from "./pluggy";
import { deleteTransactions, syncItem, updateTransactions } from "./sync";
import { pruneLog, runNotices, saoPauloClock, SubrequestBudget } from "./notifications";
import { generateSummaries } from "./summaries";
import { summaryFrom } from "../summary";
import { shiftMonth } from "../date";
import { knownPushService } from "../notices";
import { sendPush, type VapidKeys } from "./webpush";

/**
 * Server side of the Pluggy (Open Finance) integration. Runs only for /api/* (see
 * cloudflare.config.ts); everything else is served as static assets. Secrets never reach the
 * browser: the app calls these routes with the user's Supabase session token.
 */
export type Env = {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  PLUGGY_CLIENT_ID: string;
  PLUGGY_CLIENT_SECRET: string;
  PLUGGY_WEBHOOK_SECRET: string;
  /** Workers AI: classifies what no learned rule or merchant pattern covered. */
  AI?: Ai;
  BRAPI_TOKEN?: string;
  /** Web Push (VAPID): raw P-256 public point and private scalar, base64url. See README. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
};

/** VAPID "sub": how a push service reaches whoever sends (Apple requires https: or mailto:). */
const appUrl = "https://financeiro-pwa.cauevieira056.workers.dev";
/** Supabase subrequests the cron's AI categorisation may use after a Pluggy sync. */
const categorizeBudget = 20;
type Context = { waitUntil(promise: Promise<unknown>): void };
type Services = { env: Env; db: SupabaseClient; pluggy: Pluggy };

/** Workers AI pass over the user's uncategorised expenses; never fails the caller. */
const autoCategorize = ({ env, db }: Services, userId: string) =>
  env.AI
    ? categorizePending(db, env.AI, userId).catch((error) => {
      console.error("ai categorize", userId, error);
      return 0;
    })
    : Promise.resolve(0);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function signedInUser({ db }: Pick<Services, "db">, request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (!token) throw new HttpError(401, "Entre na sua conta para continuar.");
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Sessão expirada. Entre novamente.");
  return data.user.id;
}

async function ownedItem({ db }: Services, userId: string, itemId: unknown) {
  if (typeof itemId !== "string" || !itemId) throw new HttpError(400, "Conexão inválida.");
  const { data, error } = await db.from("pluggy_items").select("item_id").eq("item_id", itemId).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Conexão não encontrada.");
  return itemId;
}

const body = async (request: Request) => (await request.json().catch(() => ({}))) as Record<string, unknown>;

async function connectToken(services: Services, request: Request) {
  const userId = await signedInUser(services, request);
  const { itemId } = await body(request);
  if (itemId !== undefined) await ownedItem(services, userId, itemId);
  return json({ connectToken: await services.pluggy.connectToken(userId, itemId as string | undefined) });
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Stores an item and imports it. Two origins: Pluggy Connect in the app (the item carries this
 * user's clientUserId) or a connection made in the Pluggy Dashboard, as Meu Pluggy requires
 * (no clientUserId; the id is pasted in the app). Pluggy only returns items of this
 * application, and an item already linked to another user is refused below.
 */
async function registerItem(services: Services, request: Request, context: Context) {
  const userId = await signedInUser(services, request);
  const { itemId } = await body(request);
  if (typeof itemId !== "string" || !uuid.test(itemId.trim())) throw new HttpError(400, "ID de conexão inválido.");
  const item = await services.pluggy.item(itemId.trim()).catch((error) => {
    if (error instanceof PluggyError && (error.status === 404 || error.status === 400)) {
      throw new HttpError(404, "Conexão não encontrada na sua aplicação da Pluggy.");
    }
    throw error;
  });
  if (item.clientUserId && item.clientUserId !== userId) throw new HttpError(403, "Esta conexão não pertence à sua conta.");
  const { data: existing, error } = await services.db.from("pluggy_items").select("user_id").eq("item_id", item.id).maybeSingle();
  if (error) throw error;
  if (existing && existing.user_id !== userId) throw new HttpError(403, "Esta conexão não pertence à sua conta.");
  if (!existing) {
    const saved = await services.db.from("pluggy_items")
      .insert({ user_id: userId, item_id: item.id, connector_name: item.connector.name, status: item.status ?? null });
    if (saved.error) throw saved.error;
  }
  const result = await syncItem(services.db, services.pluggy, userId, item.id);
  context.waitUntil(autoCategorize(services, userId));
  return json(result);
}

/**
 * "Sincronizar", one connection per request: asks the bank for fresh data (arrives by webhook)
 * and imports what Pluggy has now. The app calls it for each connection in turn, because one
 * invocation on the Workers free plan can't make enough subrequests for several banks (above all
 * on the first, 12-month import).
 */
async function syncOne(services: Services, request: Request, context: Context, itemId: string) {
  const userId = await signedInUser(services, request);
  await ownedItem(services, userId, itemId);
  // Meu Pluggy items refuse PATCH (they follow the original connection's daily sync); ignore.
  await services.pluggy.refreshItem(itemId).catch(() => undefined);
  const result = await syncItem(services.db, services.pluggy, userId, itemId);
  context.waitUntil(autoCategorize(services, userId));
  return json(result);
}

/** Older app versions: syncs only the connection updated longest ago. */
async function syncStalest(services: Services, request: Request, context: Context) {
  const userId = await signedInUser(services, request);
  const { data, error } = await services.db.from("pluggy_items").select("item_id").eq("user_id", userId)
    .order("last_synced_at", { ascending: true, nullsFirst: true }).limit(1);
  if (error) throw error;
  const itemId = data?.[0]?.item_id as string | undefined;
  if (!itemId) return json({ inserted: 0 });
  const result = await syncItem(services.db, services.pluggy, userId, itemId);
  context.waitUntil(autoCategorize(services, userId));
  return json(result);
}

/** After a CSV/OFX import in the app: classifies what arrived without a category. */
async function categorize(services: Services, request: Request) {
  const userId = await signedInUser(services, request);
  return json({ categorized: await autoCategorize(services, userId) });
}

async function removeItem(services: Services, request: Request, itemId: string) {
  const userId = await signedInUser(services, request);
  await ownedItem(services, userId, itemId);
  await services.pluggy.deleteItem(itemId).catch((error) => {
    if (!(error instanceof PluggyError && error.status === 404)) throw error;
  });
  // Imported transactions stay; only the connection and its account links go.
  const { error } = await services.db.from("pluggy_items").delete().eq("item_id", itemId).eq("user_id", userId);
  if (error) throw error;
  return json({ ok: true });
}

type WebhookEvent = {
  event: string;
  eventId?: string;
  itemId?: string;
  accountId?: string;
  transactionIds?: string[];
};

/** Events the cron's sync doesn't redo by itself, so a failed one is queued and retried. */
const retried = new Set(["transactions/updated", "transactions/deleted"]);
/** A queued event is dropped after this many failed tries. */
const maxAttempts = 5;

/** What a webhook event changes; throws on failure (the caller queues or logs it). */
async function handleEvent(services: Services, userId: string, event: WebhookEvent) {
  const { db } = services;
  const check = ({ error }: { error: { message: string } | null }) => {
    if (error) throw new Error(error.message);
  };
  switch (event.event) {
    case "item/deleted":
      check(await db.from("pluggy_items").delete().eq("item_id", event.itemId!));
      break;
    case "item/error":
    case "item/waiting_user_action":
    case "item/waiting_user_input":
      check(await db.from("pluggy_items").update({ status: event.event.slice(5).toUpperCase() }).eq("item_id", event.itemId!));
      break;
    case "transactions/deleted":
      await deleteTransactions(db, userId, event.transactionIds ?? []);
      break;
    case "transactions/updated":
      await updateTransactions(db, services.pluggy, userId, event);
      break;
    case "item/created":
    case "item/updated":
    case "transactions/created":
      await syncItem(db, services.pluggy, userId, event.itemId!);
      await autoCategorize(services, userId);
      await notifyLargeExpenses(services.env, userId);
      break;
  }
}

/** Keeps a failed event for the cron (retryEvents). Without the table, it is only logged. */
async function queueRetry({ db }: Services, userId: string, event: WebhookEvent) {
  if (!event.eventId || !retried.has(event.event)) return;
  const { error } = await db.from("pluggy_event_retries")
    .upsert({ event_id: event.eventId, user_id: userId, payload: event }, { onConflict: "event_id", ignoreDuplicates: true });
  if (error) console.error("pluggy retry queue", event.eventId, error.message);
}

async function webhook(services: Services, request: Request, context: Context) {
  const raw = await request.text();
  const secret = services.env.PLUGGY_WEBHOOK_SECRET ?? "";
  // Either Pluggy's HMAC signature (signing secret) or the custom header token set in the dashboard.
  const authentic = validToken(request.headers.get(tokenHeader), secret)
    || (await validSignature(request.headers.get("x-pluggy-signature"), raw, secret));
  if (!authentic) return json({ error: "unauthorized" }, 401);
  let event: WebhookEvent;
  try {
    event = JSON.parse(raw) as WebhookEvent;
  } catch {
    return json({ error: "invalid body" }, 400);
  }
  if (!event || typeof event.event !== "string") return json({ error: "invalid body" }, 400);
  if (event.eventId) {
    const seen = await services.db.from("pluggy_events").insert({ event_id: event.eventId });
    if (seen.error?.code === "23505") return json({ ok: true, duplicate: true });
    if (seen.error) throw seen.error;
  }
  // Until the 2xx goes out, a failure must let Pluggy's retry through: forget the event id.
  const forget = async () => {
    if (event.eventId) await services.db.from("pluggy_events").delete().eq("event_id", event.eventId);
  };
  let userId: string;
  try {
    if (!event.itemId) return json({ ok: true });
    const { data: owner, error } = await services.db.from("pluggy_items").select("user_id").eq("item_id", event.itemId).maybeSingle();
    if (error) throw error;
    if (!owner) return json({ ok: true, ignored: true });
    userId = owner.user_id as string;
  } catch (error) {
    await forget().catch(() => undefined);
    throw error;
  }

  // Pluggy expects a 2xx within 10 s: answer now, work after the response. Pluggy won't resend
  // after the 2xx, so a failed update or delete goes to the cron's retry queue.
  context.waitUntil((async () => {
    try {
      await handleEvent(services, userId, event);
    } catch (error) {
      console.error("pluggy webhook", event.event, error);
      await queueRetry(services, userId, event);
    }
    await services.db.from("pluggy_events").delete().lt("received_at", new Date(Date.now() - 30 * 86_400_000).toISOString());
  })().catch((error) => console.error("pluggy webhook", event.event, error)));
  return json({ ok: true });
}

/**
 * Cron: tries again the webhook updates and deletes that failed (oldest first, a few per run to
 * stay within the subrequest limit). Gives up on an event after maxAttempts tries.
 */
async function retryEvents(services: Services, limit = 2) {
  const { db } = services;
  const { data, error } = await db.from("pluggy_event_retries").select("event_id, user_id, payload, attempts")
    .order("created_at", { ascending: true }).limit(limit);
  if (error) {
    console.error("pluggy retry queue", error.message);
    return;
  }
  for (const row of data ?? []) {
    try {
      await handleEvent(services, row.user_id, row.payload as WebhookEvent);
      await db.from("pluggy_event_retries").delete().eq("event_id", row.event_id);
    } catch (failure) {
      const attempts = (row.attempts ?? 0) + 1;
      console.error("pluggy retry", row.event_id, attempts, failure);
      if (attempts >= maxAttempts) await db.from("pluggy_event_retries").delete().eq("event_id", row.event_id);
      else await db.from("pluggy_event_retries").update({ attempts, created_at: new Date().toISOString() }).eq("event_id", row.event_id);
    }
  }
}

/**
 * Cron backup for the webhook (hourly, see cloudflare.config.ts): imports what Pluggy already has
 * for the connection synced longest ago, so purchases arrive even if a notification is lost. One
 * connection per run keeps it within the free plan's subrequest limit; every connection still
 * comes around every few hours.
 */
async function syncStalestItem(services: Services) {
  await retryEvents(services).catch((failure) => console.error("pluggy retry", failure));
  const { data, error } = await services.db.from("pluggy_items").select("item_id, user_id")
    .order("last_synced_at", { ascending: true, nullsFirst: true }).limit(1);
  if (error) throw error;
  for (const { item_id, user_id } of data ?? []) {
    await syncItem(services.db, services.pluggy, user_id, item_id)
      .catch((failure) => console.error("pluggy scheduled sync", item_id, failure));
  }
  // Also covers CSV/OFX imports and anything a previous pass missed. Its own budget, because the
  // sync above already spent part of this invocation's subrequests; users left over wait an hour.
  if (services.env.AI) {
    const budget = new SubrequestBudget(categorizeBudget);
    await categorizeEveryone(database(services.env, budget.fetch), services.env.AI, budget)
      .catch((failure) => console.error("ai scheduled categorize", failure));
  }
}

/** Service-role client; `fetcher` lets a caller count its subrequests. */
const database = (env: Env, fetcher?: typeof fetch) =>
  createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(fetcher && { global: { fetch: fetcher } }),
  });

function servicesFor(env: Env): Services {
  return {
    env,
    db: database(env),
    pluggy: pluggyClient(env.PLUGGY_CLIENT_ID, env.PLUGGY_CLIENT_SECRET),
  };
}

const vapidKeys = (env: Env): VapidKeys | null =>
  env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
    ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: appUrl }
    : null;
const pushConfigured = (env: Env) => Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && vapidKeys(env));

/**
 * Right after a webhook import: tells the user about large purchases at once instead of waiting
 * for the cron. Few subrequests, since the sync already spent most of this invocation's.
 */
async function notifyLargeExpenses(env: Env, userId: string) {
  const keys = vapidKeys(env);
  if (!keys) return;
  const budget = new SubrequestBudget(8);
  await runNotices(database(env, budget.fetch), budget, keys, { userId, kinds: ["large_expense"] })
    .catch((error) => console.error("push after webhook", userId, error));
}

/**
 * Hourly cron. One invocation on the free plan has about 50 subrequests, not enough for a bank
 * sync, the AI pass and the notices together, so they take turns: odd hours (São Paulo) send the
 * notices, even hours sync Pluggy. With no device subscribed the notices cost one query and the
 * sync runs too; without Pluggy configured the notices run every hour.
 */
async function scheduledWork(env: Env, now: Date) {
  const pluggyReady = configured(env);
  const keys = vapidKeys(env);
  const { hour, date } = saoPauloClock(now);
  // Whether this run already spent its subrequests on summaries or notices.
  let busy = false;
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && (hour % 2 === 1 || !pluggyReady)) {
    const budget = new SubrequestBudget(45);
    const db = database(env, budget.fetch);
    // Day 1 (with days 2 and 3 to catch up): last month's summary; only missing ones are created.
    if (Number(date.slice(8, 10)) <= 3 && hour >= 9) {
      const created = await generateSummaries(db, env.AI, shiftMonth(date.slice(0, 7), -1))
        .catch((error) => {
          console.error("scheduled summaries", error);
          return [];
        });
      busy ||= created.length > 0;
    }
    if (keys) {
      const result = await runNotices(db, budget, keys, { now })
        .catch((error) => {
          console.error("scheduled push", error);
          return { idle: false };
        });
      busy ||= !result.idle;
      if (hour === 21 && !result.idle) await pruneLog(db, now);
    }
  }
  if (pluggyReady && !busy) await syncStalestItem(servicesFor(env));
}

/**
 * POST /api/summary: last month's summary for the signed-in user, created now when missing (the
 * cron makes it on day 1; this covers the first month and a failed run).
 */
async function summaryNow(env: Env, request: Request) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: "Resumo ainda não configurado no servidor." }, 503);
  try {
    const db = database(env);
    const userId = await signedInUser({ db }, request);
    const month = shiftMonth(saoPauloClock(new Date()).date.slice(0, 7), -1);
    await generateSummaries(db, env.AI, month, userId);
    const { data, error } = await db.from("monthly_summaries").select("month, numbers, text, dismissed_at")
      .eq("user_id", userId).eq("month", `${month}-01`).maybeSingle();
    if (error) throw error;
    return json({ summary: data ? summaryFrom(data) : null });
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error("/api/summary", error);
    return json({ error: "Não foi possível gerar o resumo. Tente de novo." }, 502);
  }
}

const pushUnavailable = () => json({ error: "Notificações ainda não configuradas no servidor." }, 503);

/** GET /api/push/key: the VAPID public key the browser subscribes with (not a secret). */
function pushKey(env: Env) {
  const keys = vapidKeys(env);
  return keys ? json({ publicKey: keys.publicKey }) : pushUnavailable();
}

/** POST /api/push/test: sends a sample notification to one of the user's own devices. */
async function pushTest(env: Env, request: Request) {
  const keys = vapidKeys(env);
  if (!keys || !pushConfigured(env)) return pushUnavailable();
  try {
    const db = database(env);
    const userId = await signedInUser({ db }, request);
    const { endpoint } = await body(request);
    if (typeof endpoint !== "string" || !knownPushService(endpoint)) throw new HttpError(400, "Aparelho inválido.");
    const { data, error } = await db.from("push_subscriptions").select("endpoint, p256dh, auth")
      .eq("user_id", userId).eq("endpoint", endpoint).maybeSingle();
    if (error) throw error;
    if (!data) throw new HttpError(404, "Ative as notificações neste aparelho primeiro.");
    const result = await sendPush(data, {
      title: "Notificações ativadas",
      body: "É assim que os avisos do Nítido vão aparecer neste aparelho.",
      url: "/?abrir=profile",
      tag: "teste",
    }, keys, fetch, 600);
    if (result.gone) {
      await db.from("push_subscriptions").delete().eq("user_id", userId).eq("endpoint", endpoint);
      throw new HttpError(410, "Este aparelho cancelou a inscrição. Ative as notificações de novo.");
    }
    if (!result.ok) throw new HttpError(502, "O serviço de notificações recusou o envio. Tente de novo.");
    return json({ ok: true });
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error("/api/push/test", error);
    return json({ error: "Não foi possível enviar o teste. Tente de novo." }, 502);
  }
}

/** Assistant question: checks the session and streams the Workers AI answer as plain text. */
async function chat(env: Env, request: Request) {
  if (request.method !== "POST") return json({ error: "not found" }, 404);
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.AI) {
    return json({ error: "Assistente ainda não configurado no servidor." }, 503);
  }
  try {
    const auth = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await signedInUser({ db: auth }, request);
    return await answer(env.AI, await readChatInput(request), {
      marketToken: env.BRAPI_TOKEN,
      metrics: (sample) => console.info("nix.chat", sample),
    });
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    if (error instanceof ChatBodyTooLarge) return json({ error: error.message }, 413);
    if (error instanceof ChatInputError) return json({ error: error.message }, 400);
    if (quotaExceeded(error)) return json({ error: "O Nix já respondeu o máximo de hoje. Volta amanhã; a simulação continua funcionando." }, 429);
    console.error("/api/chat", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "O Nix não respondeu. Tente de novo." }, 502);
  }
}

const configured = (env: Env) =>
  Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && env.PLUGGY_CLIENT_ID && env.PLUGGY_CLIENT_SECRET);

export default {
  async scheduled(controller: { scheduledTime: number }, env: Env, context: Context) {
    context.waitUntil(scheduledWork(env, new Date(controller.scheduledTime))
      .catch((error) => console.error("scheduled", error)));
  },

  async fetch(request: Request, env: Env, context: Context): Promise<Response> {
    const { pathname } = new URL(request.url);
    // Needs no secrets, so it works before the Pluggy setup is done.
    if (pathname === "/manifest.webmanifest") {
      return new Response(manifestFor(manifestSource, request.headers.get("cookie")), {
        headers: {
          "content-type": "application/manifest+json; charset=utf-8",
          "cache-control": "no-cache",
          vary: "Cookie",
        },
      });
    }
    // The assistant needs only Supabase (to check the session) and Workers AI, not Pluggy.
    if (pathname === "/api/chat") return await chat(env, request);
    // Push needs Supabase and the VAPID keys, not Pluggy.
    if (pathname === "/api/push/key" && request.method === "GET") return pushKey(env);
    if (pathname === "/api/push/test" && request.method === "POST") return await pushTest(env, request);
    if (pathname === "/api/summary" && request.method === "POST") return await summaryNow(env, request);
    if (!configured(env)) {
      return json({ error: "Open Finance ainda não configurado no servidor." }, 503);
    }
    try {
      const services = servicesFor(env);
      const itemRoute = pathname.match(/^\/api\/pluggy\/items\/([^/]+)$/);
      const itemSyncRoute = pathname.match(/^\/api\/pluggy\/items\/([^/]+)\/sync$/);
      if (request.method === "POST" && pathname === "/api/pluggy/webhook") return await webhook(services, request, context);
      if (request.method === "POST" && pathname === "/api/pluggy/connect-token") return await connectToken(services, request);
      if (request.method === "POST" && pathname === "/api/pluggy/items") return await registerItem(services, request, context);
      if (request.method === "POST" && itemSyncRoute) return await syncOne(services, request, context, decodeURIComponent(itemSyncRoute[1]));
      if (request.method === "POST" && pathname === "/api/pluggy/sync") return await syncStalest(services, request, context);
      if (request.method === "POST" && pathname === "/api/categorize") return await categorize(services, request);
      if (request.method === "DELETE" && itemRoute) return await removeItem(services, request, decodeURIComponent(itemRoute[1]));
      return json({ error: "not found" }, 404);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error(pathname, error);
      const message = error instanceof PluggyError ? error.message : "Não foi possível concluir. Tente de novo.";
      return json({ error: message }, 502);
    }
  },
};
