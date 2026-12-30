import type { SupabaseClient } from "@supabase/supabase-js";
import { isAdmin } from "./account.ts";
import { PluggyError, type Pluggy } from "./pluggy.ts";

/**
 * Temporary, one-off and read-only: what Pluggy says each of the owner's connections collects and
 * is allowed to collect. Four GETs per connection, no change there or in the app. Writes only
 * statuses, HTTP codes, product and permission names, dates and counts to notification_log (kind
 * "diag_leitura"), which no signed-in user can read: never ids, names, amounts or answers. Runs at
 * most once, from the cron: a start row is written before anything else, so a failure never repeats
 * it. Remove this file and its call once the result was read.
 */
const kind = "diag_leitura";
/** With every request refused and retried once (401), three connections still fit in one invocation. */
const maxConnections = 3;

/** Enum-like values only (UPDATED, INVESTMENTS_ALL, INV_001...): anything else is not echoed. */
const word = (value: unknown) => (value == null || value === "" ? "-" : typeof value === "string" && /^[A-Z][A-Z0-9_]{1,39}$/.test(value) ? value : "OUTRO");
/** An error or warning's code: one of those, or three digits. */
const code = (value: unknown) => (typeof value === "string" && /^\d{3}$/.test(value) ? value : word(value));
const words = (values: unknown) => (Array.isArray(values) ? values.map(word).sort().join(",") || "nenhum" : "-");
/** To the minute, UTC. */
const moment = (value: unknown) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ? value.slice(0, 16) : "-");
const yesNo = (value: unknown) => (value === true ? "sim" : value === false ? "nao" : "-");
const tally = (values: string[]) => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].map(([value, count]) => `${value}=${count}`).sort().join(",") || "-";
};
/** The HTTP code, or the kind of error when there was no answer: never its message. */
const problem = (failure: unknown) => (failure instanceof PluggyError ? String(failure.status) : failure instanceof Error && /^[A-Za-z]{2,40}$/.test(failure.name) ? failure.name : "erro");

/** The connector of the connections that only mirror another one: the bank's own list doesn't come with them. */
const mirrorConnector = 200;

/** What is read of each answer; everything in them is optional, since this is here to find out what comes. */
const reads: [string, (pluggy: Pluggy, itemId: string) => Promise<string>][] = [
  ["item", async (pluggy, itemId) => {
    const item = await pluggy.item(itemId);
    const detail = Object.entries(item.statusDetail ?? {}).map(([product, state]) =>
      `${/^[a-zA-Z]{2,40}$/.test(product) ? product : "OUTRO"}:${yesNo(state?.isUpdated)}:${moment(state?.lastUpdatedAt)}:${(state?.warnings ?? []).map((warning) => code(warning?.code)).join(",") || "-"}`);
    return `status=${word(item.status)} execucao=${word(item.executionStatus)} erro=${code(item.error?.code)} espelho=${yesNo(item.connector?.id === mirrorConnector)}`
      + ` atualizou=${moment(item.lastUpdatedAt)} permissaoAte=${moment(item.consentExpiresAt)} recursosLidos=${moment(item.resourcesCollectedAt)}`
      + ` pendente=${yesNo(item.hasResourcesPendingAuthorization)} produtos=${words(item.products)} detalhe=${detail.join(";") || "-"}`;
  }],
  ["recursos", async (pluggy, itemId) => {
    const { results, total } = await pluggy.resources(itemId);
    return `total=${Number(total ?? results.length)} ${tally(results.map((resource) => `${word(resource.type)}:${word(resource.status)}`))}`;
  }],
  ["permissoes", async (pluggy, itemId) => {
    const { results } = await pluggy.consents(itemId);
    return [`total=${results.length}`, ...results.slice(0, 5).map((consent) =>
      `[criada=${moment(consent.createdAt)} vence=${moment(consent.expiresAt)} revogada=${moment(consent.revokedAt)}`
      + ` produtos=${words(consent.products)} permitidos=${words(consent.openFinancePermissionsGranted)}]`)].join(" ");
  }],
  ["investimentos", async (pluggy, itemId) => {
    const list = await pluggy.investments(itemId);
    return `total=${list.length} comSaldo=${list.filter((investment) => Number(investment.balance ?? investment.amount) > 0).length} ${tally(list.map((investment) => word(investment.status)))}`;
  }],
];

/** notification_log.ref holds up to 200 characters: longer lines are split, and all numbered in order. */
function chunks(lines: string[], after: number) {
  const pieces = lines.flatMap((line) => line.match(/.{1,180}/g) ?? []);
  return pieces.map((piece, index) => `${String(after + index + 1).padStart(3, "0")} ${piece}`);
}

/**
 * Reads the owner's connections once (ADMIN_EMAILS). Returns true when it ran, so the cron spends
 * that invocation's subrequests only on it; the bank sync and the notices go on the next hour.
 */
export async function readConnectionsOnce(
  db: SupabaseClient,
  adminEmails: string | undefined,
  appFor: (userId: string, own: boolean) => Promise<Pluggy>,
) {
  if (!adminEmails) return false;
  const done = await db.from("notification_log").select("ref", { count: "exact", head: true }).eq("kind", kind);
  if (done.error || done.count) return false;
  const users = await db.auth.admin.listUsers({ page: 1, perPage: 100 });
  if (users.error) return false;
  const owner = users.data.users.find((user) => isAdmin(user.email, adminEmails));
  if (!owner) return false;
  const items = await db.from("pluggy_items").select("item_id, own_app").eq("user_id", owner.id).order("created_at").limit(maxConnections);
  if (items.error || !items.data.length) return false;
  const row = (ref: string) => ({ user_id: owner.id, kind, ref });
  // Written first: without it nothing is read and the cron follows its normal schedule.
  const started = await db.from("notification_log").insert(row("000 inicio"));
  if (started.error) return false;
  let written = 0;
  for (const [index, item] of items.data.entries()) {
    const tag = `conexao${index + 1}`;
    const lines: string[] = [];
    try {
      const pluggy = await appFor(owner.id, Boolean(item.own_app));
      // One at a time: they share the API key the first one gets.
      for (const [name, read] of reads) {
        lines.push(await read(pluggy, item.item_id as string)
          .then((text) => `${tag} ${name} http=200 ${text}`)
          .catch((failure) => `${tag} ${name} falha=${problem(failure)}`));
      }
    } catch (failure) {
      lines.push(`${tag} acesso falha=${problem(failure)}`);
    }
    // Saved after each connection: if the invocation is cut, what was read stays.
    const rows = chunks(lines, written);
    written += rows.length;
    const saved = await db.from("notification_log").insert(rows.map(row));
    if (saved.error) console.error("connections reading", saved.error.code);
  }
  return true;
}
