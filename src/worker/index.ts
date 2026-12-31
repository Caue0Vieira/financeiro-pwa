import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import manifestSource from "../../public/manifest.webmanifest?raw";
import { answer, ChatBodyTooLarge, ChatInputError, quotaExceeded, readChatInput } from "./assistant";
import { categorizeEveryone, categorizePending, type Ai } from "./categorize";
import { manifestFor } from "./manifest";
import { PluggyError, pluggyClient, tokenHeader, validSignature, validToken, type Pluggy } from "./pluggy";
import { deleteTransactions, matchBankData, SyncError, syncItem, updateTransactions } from "./sync";
import { appOwnsItem, canReachPluggy, errorDetail, isDatabaseError, itemRefusalMessage, staleConnections, usableWebhookToken, webhookTokenOf } from "./connections";
import { marketRefreshDue, refreshMarketData } from "./marketData";
import { hashToken, newToken, open as openSecret, seal as sealSecret, validKey } from "./credentials";
import { errorCode, recordProblems, type Problem, type SyncStage } from "./syncErrors";
import { pruneLog, runNotices, saoPauloClock, SubrequestBudget } from "./notifications";
import { generateSummaries } from "./summaries";
import { summaryFrom } from "../summary";
import { shiftMonth } from "../date";
import { potsReadingHour, readPotsOnce } from "./potsReading";
import { knownPushService } from "../notices";
import { sendPush, type VapidKeys } from "./webpush";
import { AccountError, deleteAccountData, inviteLink, isAdmin, normalEmail, nixQuota, passwordMatches } from "./account";
import { readableToken, storedWebhookToken, tokenColumns, webhookUrlFor, writeCredentials } from "./webhookUrl";

/**
 * Server side of the Pluggy (Open Finance) integration. Runs only for /api/* (see
 * cloudflare.config.ts); everything else is served as static assets. Secrets never reach the
 * browser: the app calls these routes with the user's Supabase session token.
 */
export type Env = {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  /** The server's Pluggy application (optional: each user may register their own instead). */
  PLUGGY_CLIENT_ID?: string;
  PLUGGY_CLIENT_SECRET?: string;
  PLUGGY_WEBHOOK_SECRET?: string;
  /** 32 random bytes (hex) sealing each user's own Pluggy client secret (see credentials.ts). */
  PLUGGY_CREDENTIALS_KEY?: string;
  /** Workers AI: classifies what no learned rule or merchant pattern covered. */
  AI?: Ai;
  BRAPI_TOKEN?: string;
  /** Web Push (VAPID): raw P-256 public point and private scalar, base64url. See README. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** E-mails allowed to invite people (comma separated). See README → "Contas e convites". */
  ADMIN_EMAILS?: string;
};

/** VAPID "sub": how a push service reaches whoever sends (Apple requires https: or mailto:). */
const appUrl = "https://financeiro-pwa.cauevieira056.workers.dev";
/** External requests one invocation may make: the free plan allows 50, and redirects count too. */
const invocationLimit = 48;
/** Supabase subrequests the cron's AI categorisation may use after a Pluggy sync. */
const categorizeBudget = 20;
type Context = { waitUntil(promise: Promise<unknown>): void };
/**
 * `server`: the server's Pluggy application, when PLUGGY_CLIENT_ID and _SECRET are set.
 * `budget`: counts every request this invocation makes through `db` and Pluggy.
 */
/** `log` is outside the budget: it records what failed even when the budget is what ran out (two requests are spare). */
type Services = { env: Env; db: SupabaseClient; server: Pluggy | null; budget: SubrequestBudget; log: SupabaseClient };

/** Workers AI pass over the user's uncategorised expenses; never fails the caller. */
const autoCategorize = ({ env, db, budget }: Services, userId: string) =>
  // Without room, the cron's pass gets to them.
  env.AI && budget.left >= 6
    ? categorizePending(db, env.AI, userId).catch((error) => {
      console.error("ai categorize", userId, error);
      return 0;
    })
    : Promise.resolve(0);

/** Runs a sync of one connection and keeps what failed in it, whether or not it got to the end. */
async function recorded<T>(
  { log }: Services, userId: string, itemId: string, stage: SyncStage,
  run: (report: (stage: SyncStage, failure: unknown) => void) => Promise<T>,
) {
  const problems: Problem[] = [];
  const report = (at: SyncStage, failure: unknown) => problems.push({ stage: at, code: errorCode(failure) });
  try {
    return await run(report);
  } catch (failure) {
    report(stage, failure);
    throw failure;
  } finally {
    await recordProblems(log, userId, itemId, problems);
  }
}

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

async function signedInAccount({ db }: Pick<Services, "db">, request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (!token) throw new HttpError(401, "Entre na sua conta para continuar.");
  const { data, error } = await db.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Sessão expirada. Entre novamente.");
  return { id: data.user.id, email: data.user.email };
}

const signedInUser = async (services: Pick<Services, "db">, request: Request) =>
  (await signedInAccount(services, request)).id;

type CredentialsRow = { user_id: string; client_id: string; client_secret: string; webhook_id: string | null };
type OwnApp = { clientId: string; webhookId: string | null; pluggy: Pluggy };

const credentialsKey = (env: Env) => {
  const key = env.PLUGGY_CREDENTIALS_KEY;
  if (!validKey(key)) throw new HttpError(503, "Aplicação própria da Pluggy ainda não configurada no servidor.");
  return key;
};

async function ownAppFrom(env: Env, row: CredentialsRow, request?: typeof fetch): Promise<OwnApp> {
  const secret = await openSecret(row.client_secret, credentialsKey(env), row.user_id);
  return { clientId: row.client_id, webhookId: row.webhook_id, pluggy: pluggyClient(row.client_id, secret, request) };
}

/** The user's own Pluggy application (Perfil → Open Finance), or null when they have none. */
async function ownApp({ env, db, budget }: Services, userId: string) {
  const { data, error } = await db.from("pluggy_credentials")
    .select("user_id, client_id, client_secret, webhook_id").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data ? ownAppFrom(env, data as CredentialsRow, budget.fetch) : null;
}

function serverApp({ server }: Services) {
  if (!server) throw new HttpError(409, "Cadastre a sua aplicação da Pluggy nesta tela para conectar bancos.");
  return server;
}

/** The application a stored connection was made with. */
async function appFor(services: Services, userId: string, own: boolean) {
  if (!own) return serverApp(services);
  const app = await ownApp(services, userId);
  if (!app) throw new HttpError(409, "A aplicação da Pluggy desta conexão foi removida. Cadastre-a de novo.");
  return app.pluggy;
}

/**
 * New connections always use the user's own application, kept in the database. The server's app
 * (PLUGGY_CLIENT_ID) only serves connections made with it before, until their owner moves it to
 * the database in Perfil → Open Finance; then those secrets can be removed from Cloudflare.
 */
async function newConnectionApp(services: Services, userId: string) {
  const app = await ownApp(services, userId);
  if (!app) throw new HttpError(409, "Cadastre a sua aplicação da Pluggy nesta tela para conectar bancos.");
  return { pluggy: app.pluggy, own: true };
}

async function ownedItem({ db }: Services, userId: string, itemId: unknown) {
  if (typeof itemId !== "string" || !itemId) throw new HttpError(400, "Conexão inválida.");
  const { data, error } = await db.from("pluggy_items").select("item_id, own_app").eq("item_id", itemId).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Conexão não encontrada.");
  return { itemId, own: Boolean(data.own_app) };
}

const body = async (request: Request) => (await request.json().catch(() => ({}))) as Record<string, unknown>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Stores an item and imports it. Two origins: Pluggy Connect in the app (the item carries this
 * user's clientUserId) or a connection made in the Pluggy Dashboard, as Meu Pluggy requires
 * (no clientUserId; the id is pasted in the app). The item is looked up in the user's own
 * Pluggy application when they registered one, else in the server's; Pluggy only returns items
 * of that application, and an item already linked to another user is refused below.
 */
async function registerItem(services: Services, request: Request, context: Context) {
  const userId = await signedInUser(services, request);
  const { itemId } = await body(request);
  if (typeof itemId !== "string" || !uuid.test(itemId.trim())) throw new HttpError(400, "ID de conexão inválido.");
  const id = itemId.trim();
  const { data: existing, error } = await services.db.from("pluggy_items").select("user_id, own_app").eq("item_id", id).maybeSingle();
  if (error) throw error;
  if (existing && existing.user_id !== userId) throw new HttpError(403, "Esta conexão não pertence à sua conta.");
  const { pluggy, own } = existing
    ? { pluggy: await appFor(services, userId, Boolean(existing.own_app)), own: Boolean(existing.own_app) }
    : await newConnectionApp(services, userId);
  const item = await pluggy.item(id).catch((failure) => {
    const refusal = failure instanceof PluggyError ? itemRefusalMessage(failure.status) : null;
    if (refusal) throw new HttpError(404, refusal);
    throw failure;
  });
  if (item.clientUserId && item.clientUserId !== userId) throw new HttpError(403, "Esta conexão não pertence à sua conta.");
  if (!existing) {
    const saved = await services.db.from("pluggy_items").insert({
      user_id: userId, item_id: item.id, connector_name: item.connector.name, status: item.status ?? null, own_app: own,
    });
    if (saved.error) throw saved.error;
  }
  const result = await recorded(services, userId, item.id, "sync",
    (report) => syncItem(services.db, pluggy, userId, item.id, { budget: services.budget, report }));
  context.waitUntil(afterSync(services, userId, result.inserted));
  return json(result);
}

/** GET /api/pluggy/app: whether the user registered their own Pluggy application. */
async function appStatus(services: Services, request: Request) {
  const userId = await signedInUser(services, request);
  const { data, error } = await services.db.from("pluggy_credentials")
    .select("*").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  // Only a copy that still matches the hash can be shown: a stale one counts as none.
  const urlStored = Boolean(await readableToken(data, services.env.PLUGGY_CREDENTIALS_KEY ?? "", userId));
  return json({
    // Only the client id and two booleans leave: neither the sealed values nor the hash.
    own: data ? { clientId: data.client_id, webhook: Boolean(data.webhook_id), urlStored } : null,
    serverApp: Boolean(services.server),
    available: validKey(services.env.PLUGGY_CREDENTIALS_KEY),
  });
}

async function ownAppConnections({ db }: Services, userId: string) {
  const { count, error } = await db.from("pluggy_items").select("item_id", { count: "exact", head: true })
    .eq("user_id", userId).eq("own_app", true);
  if (error) throw error;
  return count ?? 0;
}

/**
 * PUT /api/pluggy/app: checks the client id and secret with Pluggy, creates this app's webhook
 * there (custom header with a fresh token, stored as a hash and sealed) and saves the sealed secret.
 * Saving again with the same client id rotates the secret and the webhook token.
 */
async function saveApp(services: Services, request: Request) {
  const userId = await signedInUser(services, request);
  const key = credentialsKey(services.env);
  const { clientId, clientSecret } = await body(request);
  const id = typeof clientId === "string" ? clientId.trim() : "";
  const secret = typeof clientSecret === "string" ? clientSecret.trim() : "";
  if (!uuid.test(id)) throw new HttpError(400, "O Client ID tem o formato 00000000-0000-0000-0000-000000000000.");
  if (secret.length < 8 || secret.length > 256 || /\s/.test(secret)) throw new HttpError(400, "Client Secret inválido.");
  const { data: taken, error } = await services.db.from("pluggy_credentials").select("user_id").eq("client_id", id).neq("user_id", userId).limit(1);
  if (error) throw error;
  if (taken?.length) throw new HttpError(409, "Esta aplicação da Pluggy já está cadastrada em outra conta.");
  // A failed read must stop the save: taken for a first registration, it would replace the token
  // the user pasted and skip the check below.
  const current = await services.db.from("pluggy_credentials")
    .select("user_id, client_id, client_secret, webhook_id").eq("user_id", userId).maybeSingle();
  if (current.error) throw current.error;
  const previous = current.data as CredentialsRow | null;
  if (previous && previous.client_id !== id && (await ownAppConnections(services, userId)) > 0) {
    throw new HttpError(409, "Desconecte os bancos da aplicação atual antes de trocar de aplicação.");
  }

  const pluggy = pluggyClient(id, secret, services.budget.fetch);
  await pluggy.verify().catch((failure) => {
    if (failure instanceof PluggyError) throw new HttpError(400, "A Pluggy não aceitou esse Client ID e Client Secret.");
    throw failure;
  });
  const token = newToken();
  const webhookUrl = `${new URL(request.url).origin}/api/pluggy/webhook`;
  const webhookId = await pluggy.createWebhook(webhookUrl, { "X-Webhook-Token": token }).catch((failure) => {
    console.error("pluggy own webhook", failure);
    return null;
  });
  // Pluggy refuses POST /webhooks with an API key (Passport apps): then the token made here goes
  // nowhere, and replacing the stored one would kill the URL the user pasted in the Passport.
  const keepToken = !webhookId && previous?.client_id === id;
  // An existing row is updated: an upsert without the hash (token kept) is refused by the column's
  // not-null before the conflict is even seen.
  const saved = await writeCredentials({
    user_id: userId,
    client_id: id,
    client_secret: await sealSecret(secret, key, userId),
    ...(!keepToken && await tokenColumns(token, key, userId)),
    webhook_id: keepToken ? previous.webhook_id : webhookId,
    updated_at: new Date().toISOString(),
  }, (row) => previous
    ? services.db.from("pluggy_credentials").update(row).eq("user_id", userId)
    : services.db.from("pluggy_credentials").upsert(row));
  if (saved.error) throw saved.error;
  // Moving from the server's app (the PLUGGY_CLIENT_ID secret) to the same app kept in the
  // database: this user's connections made with it now use the stored credentials.
  if (id === services.env.PLUGGY_CLIENT_ID?.trim()) {
    const moved = await services.db.from("pluggy_items").update({ own_app: true }).eq("user_id", userId).eq("own_app", false);
    if (moved.error) throw moved.error;
  }
  // The old webhook now carries a token nobody accepts; remove it when Pluggy lets us.
  if (!keepToken && previous?.webhook_id) {
    const old = await ownAppFrom(services.env, previous).catch(() => null);
    await old?.pluggy.deleteWebhook(previous.webhook_id).catch(() => undefined);
  }
  // Already saved: a failed read here only hides the eye until the screen reads the status again.
  const urlStored = Boolean(await storedWebhookToken(services.db, userId, key).catch(() => null));
  return json({ own: { clientId: id, webhook: Boolean(webhookId), urlStored } });
}

/**
 * POST /api/pluggy/app/webhook-token: a new secret for a webhook created outside the app (the
 * Passport's "Adicionar webhook" only takes a URL). Returns that URL; the previous one stops working.
 */
async function newWebhookUrl(services: Services, request: Request) {
  const userId = await signedInUser(services, request);
  const key = credentialsKey(services.env);
  if (!(await ownApp(services, userId))) throw new HttpError(409, "Salve a sua aplicação da Pluggy antes de gerar o webhook.");
  const token = newToken();
  const columns = await tokenColumns(token, key, userId);
  const { error } = await writeCredentials(
    { ...columns, updated_at: new Date().toISOString() },
    (row) => services.db.from("pluggy_credentials").update(row).eq("user_id", userId),
  );
  if (error) throw error;
  return json({ url: webhookUrlFor(new URL(request.url).origin, token) });
}

/**
 * GET /api/pluggy/app/webhook-url: the stored URL, to the signed-in owner only, when they ask to
 * see or copy it. It never changes the token.
 */
async function showWebhookUrl(services: Services, request: Request) {
  const userId = await signedInUser(services, request);
  const token = await storedWebhookToken(services.db, userId, credentialsKey(services.env));
  if (!token) throw new HttpError(404, "Não há URL guardada. Gere uma nova.");
  return json({ url: webhookUrlFor(new URL(request.url).origin, token) });
}

/** DELETE /api/pluggy/app: only once no connection depends on the application. */
async function removeApp(services: Services, request: Request) {
  const userId = await signedInUser(services, request);
  if ((await ownAppConnections(services, userId)) > 0) {
    throw new HttpError(409, "Desconecte os bancos desta aplicação antes de removê-la.");
  }
  const app = await ownApp(services, userId).catch(() => null);
  if (app?.webhookId) await app.pluggy.deleteWebhook(app.webhookId).catch(() => undefined);
  const { error } = await services.db.from("pluggy_credentials").delete().eq("user_id", userId);
  if (error) throw error;
  return json({ ok: true });
}

/**
 * "Sincronizar", one connection per request: asks the bank for fresh data (arrives by webhook)
 * and imports what Pluggy has now. The app calls it for each connection in turn, because one
 * invocation on the Workers free plan can't make enough subrequests for several banks (above all
 * on the first, 12-month import).
 */
async function syncOne(services: Services, request: Request, context: Context, itemId: string) {
  const userId = await signedInUser(services, request);
  const pluggy = await appFor(services, userId, (await ownedItem(services, userId, itemId)).own);
  // The app calls again while the sync is partial: don't ask for what is already coming or just came.
  const item = await pluggy.item(itemId).catch(() => null);
  const fresh = item?.status === "UPDATING" || Date.now() - Date.parse(item?.lastUpdatedAt ?? "") < 10 * 60_000;
  // Meu Pluggy items refuse PATCH (they follow the original connection's daily sync); ignore.
  if (!fresh) await pluggy.refreshItem(itemId).catch(() => undefined);
  const result = await recorded(services, userId, itemId, "sync",
    (report) => syncItem(services.db, pluggy, userId, itemId, { budget: services.budget, report }));
  context.waitUntil(afterSync(services, userId, result.inserted));
  return json(result);
}

/** Older app versions: syncs only the connection updated longest ago. */
async function syncStalest(services: Services, request: Request, context: Context) {
  const userId = await signedInUser(services, request);
  const { data, error } = await services.db.from("pluggy_items").select("item_id, own_app").eq("user_id", userId)
    .order("last_synced_at", { ascending: true, nullsFirst: true }).limit(1);
  if (error) throw error;
  const stalest = data?.[0];
  if (!stalest) return json({ inserted: 0 });
  const pluggy = await appFor(services, userId, Boolean(stalest.own_app));
  const result = await recorded(services, userId, stalest.item_id as string, "sync",
    (report) => syncItem(services.db, pluggy, userId, stalest.item_id as string, { budget: services.budget, report }));
  context.waitUntil(afterSync(services, userId, result.inserted));
  return json(result);
}

/** After a CSV/OFX import in the app: classifies what arrived without a category and matches it. */
async function categorize(services: Services, request: Request) {
  const userId = await signedInUser(services, request);
  await matchBankData(services.db, userId);
  return json({ categorized: await autoCategorize(services, userId) });
}

async function removeItem(services: Services, request: Request, itemId: string) {
  const userId = await signedInUser(services, request);
  const { own } = await ownedItem(services, userId, itemId);
  // A connection of the server's app, with that app gone, can't be reached at Pluggy any more:
  // it is only forgotten here (the owner can still delete it in the Pluggy dashboard).
  if (canReachPluggy(own, Boolean(services.server))) {
    const pluggy = await appFor(services, userId, own);
    await pluggy.deleteItem(itemId).catch((error) => {
      if (!(error instanceof PluggyError && error.status === 404)) throw error;
    });
  }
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

/** The application of a stored connection (for the cron's retries, which have no webhook source). */
async function itemApp(services: Services, userId: string, itemId: string) {
  const { data, error } = await services.db.from("pluggy_items").select("own_app")
    .eq("item_id", itemId).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Conexão não encontrada");
  return appFor(services, userId, Boolean(data.own_app));
}

/**
 * What a webhook event changes; throws on failure (the caller queues or logs it). `app` gives the
 * Pluggy application of the connection, only fetched by the events that call Pluggy.
 */
async function handleEvent(services: Services, userId: string, event: WebhookEvent, app: () => Promise<Pluggy>) {
  const { db } = services;
  const check = ({ error }: { error: { message: string } | null }) => {
    if (error) throw new Error(error.message);
  };
  switch (event.event) {
    case "item/deleted":
      check(await db.from("pluggy_items").delete().eq("item_id", event.itemId!).eq("user_id", userId));
      break;
    case "item/error":
    case "item/waiting_user_action":
    case "item/waiting_user_input":
      check(await db.from("pluggy_items").update({ status: event.event.slice(5).toUpperCase() })
        .eq("item_id", event.itemId!).eq("user_id", userId));
      break;
    case "transactions/deleted":
      await deleteTransactions(db, userId, event.transactionIds ?? []);
      break;
    case "transactions/updated":
      await updateTransactions(db, await app(), userId, event);
      break;
    case "item/created":
    case "item/updated":
    case "transactions/created":
      // Fewer investment movement reads than a user-started sync: the webhook shares one invocation with the AI pass and the push.
      const { inserted } = await recorded(services, userId, event.itemId!, "webhook",
        async (report) => syncItem(db, await app(), userId, event.itemId!, { maxMovementReads: 3, budget: services.budget, report }));
      if (inserted) await autoCategorize(services, userId);
      await notifyLargeExpenses(services, userId);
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

/**
 * Which application sent a webhook. The server's app proves it with PLUGGY_WEBHOOK_SECRET (HMAC
 * signature or custom header token); a user's own app with the token made for it, looked
 * up by its hash, sent as the same header or as `?t=` in the URL (webhooks made in the Pluggy
 * Passport, outside the app). Null when neither matches.
 */
async function webhookSource({ env, db }: Services, request: Request, raw: string) {
  const header = request.headers.get(tokenHeader);
  const secret = env.PLUGGY_WEBHOOK_SECRET ?? "";
  if (validToken(header, secret) || (await validSignature(request.headers.get("x-pluggy-signature"), raw, secret))) {
    return { own: false as const };
  }
  const token = usableWebhookToken(webhookTokenOf(header, request.url));
  if (!token) return null;
  const { data, error } = await db.from("pluggy_credentials")
    .select("user_id, client_id, client_secret, webhook_id").eq("webhook_token_hash", await hashToken(token)).maybeSingle();
  if (error) throw error;
  return data ? { own: true as const, row: data as CredentialsRow } : null;
}

async function webhook(services: Services, request: Request, context: Context) {
  const raw = await request.text();
  const source = await webhookSource(services, request, raw);
  if (!source) return json({ error: "unauthorized" }, 401);
  let event: WebhookEvent & { clientId?: string };
  try {
    event = JSON.parse(raw);
  } catch {
    return json({ error: "invalid body" }, 400);
  }
  if (!event || typeof event.event !== "string") return json({ error: "invalid body" }, 400);
  if (source.own && event.clientId && event.clientId !== source.row.client_id) return json({ error: "unauthorized" }, 401);
  if (!event.itemId) return json({ ok: true });
  const { data: owner, error } = await services.db.from("pluggy_items").select("user_id, own_app").eq("item_id", event.itemId).maybeSingle();
  if (error) throw error;
  // An app may only speak for its own connections: the server's for own_app = false, a user's
  // app only for that user's own_app = true. Checked before the event id is recorded, so a copy
  // of the event from another webhook (e.g. the old dashboard one) doesn't hide the real one.
  const sameApp = appOwnsItem(source.own ? { own: true, userId: source.row.user_id } : { own: false }, owner);
  if (!owner || !sameApp) return json({ ok: true, ignored: true });
  const userId = owner.user_id as string;
  if (event.eventId) {
    const seen = await services.db.from("pluggy_events").insert({ event_id: event.eventId });
    if (seen.error?.code === "23505") return json({ ok: true, duplicate: true });
    if (seen.error) throw seen.error;
  }
  const app = async () => (source.own ? (await ownAppFrom(services.env, source.row, services.budget.fetch)).pluggy : serverApp(services));

  // Pluggy expects a 2xx within 10 s: answer now, work after the response. Pluggy won't resend
  // after the 2xx, so a failed update or delete goes to the cron's retry queue.
  context.waitUntil((async () => {
    try {
      await handleEvent(services, userId, event, app);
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
      const event = row.payload as WebhookEvent;
      await handleEvent(services, row.user_id, event, () => itemApp(services, row.user_id, event.itemId!));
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
async function syncStalestItem(services: Services, afterBank: () => Promise<void>) {
  await retryEvents(services).catch((failure) => console.error("pluggy retry", failure));
  // Rows that can never be synced (server app gone) are left out by the query itself, so they
  // don't occupy the window; one whose credentials are unreadable fails before any Pluggy call
  // and the loop moves on to the next, so it doesn't hold up everybody else's backup.
  const candidates = await staleConnections(services.db, Boolean(services.server));
  for (const { item_id, user_id, own_app } of candidates) {
    const pluggy = await appFor(services, user_id, Boolean(own_app))
      .catch((failure) => console.error("pluggy scheduled sync app", item_id, failure));
    if (!pluggy) continue;
    await recorded(services, user_id, item_id, "cron",
      (report) => syncItem(services.db, pluggy, user_id, item_id, { budget: services.budget, report }))
      .catch((failure) => console.error("pluggy scheduled sync", item_id, failure));
    break;
  }
  await afterBank();
  // Also covers CSV/OFX imports and anything a previous pass missed. Its own budget, because the
  // sync above already spent part of this invocation's subrequests; users left over wait an hour.
  if (services.env.AI) {
    const budget = new SubrequestBudget(Math.min(categorizeBudget, services.budget.left), services.budget.fetch);
    await categorizeEveryone(database(services.env, budget.fetch), services.env.AI, budget)
      .catch((failure) => console.error("ai scheduled categorize", failure));
  }
}

/**
 * Service-role client; `fetcher` lets a caller count its subrequests. A counted client doesn't
 * retry: a read refused for lack of room would only wait seconds to be refused again.
 */
const database = (env: Env, fetcher?: typeof fetch) =>
  createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(fetcher && { global: { fetch: fetcher }, db: { retry: false } }),
  });

/**
 * CDI, Selic, IPCA and Treasury prices the investment yields are worked out from. A refresh of
 * fresh data costs two queries; the very first load about fourteen, so it gets a budget of its own
 * and stops there instead of eating into the sync that runs in the same invocation.
 */
const marketBudget = 14;
const refreshMarket = async (env: Env, invocation: SubrequestBudget) => {
  const room = Math.min(marketBudget, invocation.left);
  if (room < 2) return;
  const budget = new SubrequestBudget(room, invocation.fetch);
  await refreshMarketData(database(env, budget.fetch), budget.fetch);
};

/** After a sync the app is waiting for: the AI pass over what arrived, then the market data. One at a time, they share the invocation's limit. */
async function afterSync(services: Services, userId: string, inserted: number) {
  if (inserted) await autoCategorize(services, userId);
  await refreshMarket(services.env, services.budget);
}

function servicesFor(env: Env, budget = new SubrequestBudget(invocationLimit)): Services {
  return {
    env,
    budget,
    db: database(env, budget.fetch),
    log: database(env),
    server: serverConfigured(env) ? pluggyClient(env.PLUGGY_CLIENT_ID!, env.PLUGGY_CLIENT_SECRET!, budget.fetch) : null,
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
async function notifyLargeExpenses({ env, budget: invocation }: Services, userId: string) {
  // Ten: who is subscribed, the purchases, what was sent, the pushes, what is logged after and the list.
  const budget = new SubrequestBudget(Math.min(10, invocation.left), invocation.fetch);
  await runNotices(database(env, budget.fetch), budget, vapidKeys(env), { userId, kinds: ["large_expense"] })
    .then((result) => result.list?.())
    .catch((error) => console.error("push after webhook", userId, error));
}

/** The most filling the lists takes: who has one, the queries of every kind and one write. */
const listCost = 18;
/** São Paulo hours in which, with nobody to push to, the lists go before the bank sync (see scheduledWork). */
const listHours = [9, 19];

/**
 * Hourly cron. One invocation on the free plan has about 50 subrequests, not enough for a bank
 * sync, the AI pass and the notices together, so they take turns: odd hours (São Paulo) send the
 * notices, even hours sync Pluggy. With no device subscribed the notices cost one query and the
 * sync runs too; without Pluggy configured the notices run every hour.
 */
async function scheduledWork(env: Env, now: Date) {
  const pluggyReady = configured(env);
  const { hour, date } = saoPauloClock(now);
  // Temporary (see potsReading.ts): takes one run for itself, once.
  if (pluggyReady && potsReadingHour(hour)) {
    const services = servicesFor(env);
    const ran = await readPotsOnce(services.db, env.ADMIN_EMAILS, (userId, own) => appFor(services, userId, own))
      .catch((error) => {
        console.error("pots reading", error instanceof Error ? error.name : "UnknownError");
        return false;
      });
    if (ran) return;
  }
  const keys = vapidKeys(env);
  // Everything this run requests counts against the same limit. Four go outside this count and are left free:
  // that reading's check above and up to three writes to sync_errors (two retries and the hour's sync).
  const invocation = new SubrequestBudget(invocationLimit - 4);
  // Whether this run already spent its subrequests on summaries or notices.
  let busy = false;
  // With nobody to push to, the lists wait for the bank sync and take only what it left. A sync can
  // use it all, so twice a day they go first; it then makes do with the rest and goes on next hour.
  let list: (() => Promise<void>) | undefined;
  const fillLists = async () => {
    if (!list || invocation.left < listCost) return;
    const fill = list;
    list = undefined;
    await fill().catch((error) => console.error("notice list", error));
  };
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && (hour % 2 === 1 || !pluggyReady)) {
    const budget = new SubrequestBudget(45, invocation.fetch);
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
    const result = await runNotices(db, budget, keys, { now })
      .catch((error) => {
        console.error("scheduled push", error);
        return { idle: false, list: undefined };
      });
    list = result.list;
    busy ||= !result.idle;
    if (hour === 21 && !result.idle) await pruneLog(db, now);
  }
  if (listHours.includes(hour)) await fillLists();
  // Market data on odd hours only (even hours go to the bank sync), with or without Pluggy; user-triggered syncs refresh it too.
  if (marketRefreshDue(hour, env)) await refreshMarket(env, invocation);
  if (pluggyReady && !busy) await syncStalestItem(servicesFor(env, invocation), fillLists);
  else await fillLists();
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

/**
 * GET /api/account: whether the user may invite. POST /api/account/invite: invite link for an
 * e-mail (admins only). DELETE /api/account: deletes the account after checking the password.
 */
async function account(env: Env, request: Request, pathname: string) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: "Contas ainda não configuradas no servidor." }, 503);
  try {
    const db = database(env);
    const user = await signedInAccount({ db }, request);
    const admin = isAdmin(user.email, env.ADMIN_EMAILS);
    if (pathname === "/api/account" && request.method === "GET") return json({ admin });
    if (pathname === "/api/account/invite" && request.method === "POST") {
      if (!admin) throw new HttpError(403, "Só quem administra o app pode convidar pessoas.");
      const email = normalEmail((await body(request)).email);
      if (!email) throw new HttpError(400, "Digite um e-mail válido.");
      return json(await inviteLink(db, email, new URL(request.url).origin));
    }
    if (pathname === "/api/account" && request.method === "DELETE") {
      const { password } = await body(request);
      if (!user.email || !(await passwordMatches(database(env), user.email, typeof password === "string" ? password : ""))) {
        throw new HttpError(403, "Senha incorreta.");
      }
      await removePluggyConnections(env, db, user.id);
      await deleteAccountData(db, user.id);
      return json({ ok: true });
    }
    return json({ error: "not found" }, 404);
  } catch (error) {
    if (error instanceof HttpError || error instanceof AccountError) return json({ error: error.message }, error.status);
    console.error(pathname, error);
    return json({ error: "Não foi possível concluir. Tente de novo." }, 502);
  }
}

/**
 * Before deleting an account: asks Pluggy to drop its connections and the user's webhook, so the
 * bank data stops flowing. Best effort and capped (free plan subrequests); the rows cascade.
 */
async function removePluggyConnections(env: Env, db: SupabaseClient, userId: string) {
  if (!configured(env)) return;
  const services = { ...servicesFor(env), db };
  const { data } = await db.from("pluggy_items").select("item_id, own_app").eq("user_id", userId).limit(10);
  for (const item of data ?? []) {
    const pluggy = await appFor(services, userId, Boolean(item.own_app)).catch(() => null);
    await pluggy?.deleteItem(item.item_id as string).catch(() => undefined);
  }
  const app = await ownApp(services, userId).catch(() => null);
  if (app?.webhookId) await app.pluggy.deleteWebhook(app.webhookId).catch(() => undefined);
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
      body: "É assim que os avisos do Cintila vão aparecer neste aparelho.",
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
    const userId = await signedInUser({ db: auth }, request);
    const input = await readChatInput(request);
    // Fails closed: without a readable quota one account could spend everyone's Workers AI allowance.
    const quota = await nixQuota(auth, userId, saoPauloClock(new Date()).date);
    if (quota === "unavailable") {
      return json({ error: "Não deu para conferir as perguntas do Nix de hoje. Tente de novo em alguns minutos; a simulação continua funcionando." }, 503);
    }
    if (quota === "exceeded") {
      return json({ error: "Você já usou as perguntas do Nix de hoje. Volte amanhã; a simulação continua funcionando." }, 429);
    }
    return await answer(env.AI, input, {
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

const serverConfigured = (env: Env) => Boolean(env.PLUGGY_CLIENT_ID && env.PLUGGY_CLIENT_SECRET);
/** Open Finance works with the server's Pluggy app, with users' own apps, or both. */
const configured = (env: Env) =>
  Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && (serverConfigured(env) || validKey(env.PLUGGY_CREDENTIALS_KEY)));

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
    if (pathname === "/api/account" || pathname === "/api/account/invite") return await account(env, request, pathname);
    if (!configured(env)) {
      return json({ error: "Open Finance ainda não configurado no servidor." }, 503);
    }
    try {
      const services = servicesFor(env);
      const itemRoute = pathname.match(/^\/api\/pluggy\/items\/([^/]+)$/);
      const itemSyncRoute = pathname.match(/^\/api\/pluggy\/items\/([^/]+)\/sync$/);
      if (request.method === "POST" && pathname === "/api/pluggy/webhook") return await webhook(services, request, context);
      if (pathname === "/api/pluggy/app") {
        if (request.method === "GET") return await appStatus(services, request);
        if (request.method === "PUT") return await saveApp(services, request);
        if (request.method === "DELETE") return await removeApp(services, request);
      }
      if (request.method === "POST" && pathname === "/api/pluggy/app/webhook-token") return await newWebhookUrl(services, request);
      if (request.method === "GET" && pathname === "/api/pluggy/app/webhook-url") return await showWebhookUrl(services, request);
      if (request.method === "POST" && pathname === "/api/pluggy/items") return await registerItem(services, request, context);
      if (request.method === "POST" && itemSyncRoute) return await syncOne(services, request, context, decodeURIComponent(itemSyncRoute[1]));
      if (request.method === "POST" && pathname === "/api/pluggy/sync") return await syncStalest(services, request, context);
      if (request.method === "POST" && pathname === "/api/categorize") return await categorize(services, request);
      if (request.method === "DELETE" && itemRoute) return await removeItem(services, request, decodeURIComponent(itemRoute[1]));
      return json({ error: "not found" }, 404);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error(pathname, error);
      const generic = "Não foi possível concluir. Tente de novo.";
      const message = error instanceof SyncError || error instanceof PluggyError
        ? error.message
        : isDatabaseError(error) ? `${generic} (Detalhe: ${errorDetail(error)})` : generic;
      return json({ error: message }, 502);
    }
  },
};
