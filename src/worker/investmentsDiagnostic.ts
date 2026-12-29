import type { SupabaseClient } from "@supabase/supabase-js";
import { isAdmin } from "./account.ts";
import type { PluggyInvestment, PluggyInvestmentTransaction } from "./investments.ts";
import { saoPauloDate } from "./mapping.ts";
import type { Pluggy, PluggyItem } from "./pluggy.ts";

/**
 * Temporary, one-off and read-only: finds out what each connection says about the owner's
 * investments (why positions were closed). Writes only statuses, yes/no flags, counts and age
 * ranges to notification_log (kind "diag_invest"), which no signed-in user can read: no amounts,
 * names, ids or dates. Runs at most once, from the cron (a start row is written before anything
 * else, so a failure never repeats it); delete those rows to run it again.
 */
const kind = "diag_invest";
/**
 * Movement reads per run. The invocation has 50 requests for everything: each connection takes up
 * to 7 on its own, the rest of the run about 6.
 */
const maxReads = (connections: number) => Math.max(0, Math.min(30, 40 - 7 * connections));

/** Enum-like values only (ACTIVE, TOTAL_WITHDRAWAL, BUY...): anything else is not echoed. */
const word = (value: string | null | undefined) => (!value ? "-" : /^[A-Z_]{2,40}$/.test(value) ? value : "OUTRO");
const positive = (value: number | null | undefined) => (typeof value !== "number" ? "vazio" : value > 0 ? "sim" : "nao");
const problem = (failure: unknown) =>
  String((failure as { status?: number }).status ?? (failure instanceof Error ? failure.name : "erro"));

/** How long ago, in ranges: never the date itself. */
function age(date: string | null | undefined, today: string) {
  if (!date || !/^\d{4}-\d{2}-\d{2}/.test(date)) return "-";
  const days = (Date.parse(today) - Date.parse(date.slice(0, 10))) / 86_400_000;
  return days <= 2 ? "ate2d" : days <= 7 ? "ate7d" : days <= 30 ? "ate30d" : days <= 90 ? "ate90d" : "mais90d";
}

function movementSummary(movements: PluggyInvestmentTransaction[], today: string) {
  const dates = movements.map((movement) => movement.date?.slice(0, 10) ?? "").sort();
  // Compared as text: a long history must fit in the free plan's CPU time.
  const since = new Date(Date.parse(today) - 30 * 86_400_000).toISOString().slice(0, 10);
  const counts = new Map<string, number>();
  for (const movement of movements) {
    if ((movement.date?.slice(0, 10) ?? "") < since) continue;
    const key = word(movement.type);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const recent = [...counts].map(([key, count]) => `${key}=${count}`).sort().join(",") || "-";
  return `movimentos=${movements.length} ultimo=${age(dates.at(-1), today)} em30dias=${recent}`;
}

type Stored = { external_id: string; closed: boolean; id: string };

function investmentLine(tag: string, investment: PluggyInvestment, inApp: string, hadValue: string, today: string) {
  return `${tag} noApp=${inApp} tinhaValor=${hadValue}`
    + ` status=${word(investment.status)} tipo=${word(investment.type)}/${word(investment.subtype)}`
    + ` saldo>0=${positive(investment.balance)} bruto>0=${positive(investment.amount)} qtd>0=${positive(investment.quantity)}`
    + ` aplicado>0=${positive(investment.amountOriginal)} dataDoSaldo=${age(investment.date, today)}`;
}

function itemLine(tag: string, item: PluggyItem, today: string) {
  const products = (item.products ?? []).map(word).join(",") || "-";
  const detail = Object.entries(item.statusDetail ?? {})
    .map(([product, state]) => `${product.replace(/[^a-zA-Z]/g, "")}=${state?.isUpdated === false ? "nao" : state ? "sim" : "-"}`).join(",");
  return `${tag} status=${word(item.status)} execucao=${word(item.executionStatus)} bancoAtualizou=${age(item.lastUpdatedAt, today)}`
    + ` produtos ${products} detalhe ${detail || "-"}`;
}

/** notification_log.ref holds up to 200 characters: longer lines are split and numbered in order. */
export function chunks(lines: string[], after = 0) {
  const rows: string[] = [];
  for (const line of lines) {
    for (let at = 0; at < line.length || at === 0; at += 180) {
      rows.push(`${String(after + rows.length + 1).padStart(3, "0")} ${line.slice(at, at + 180)}`);
    }
  }
  return rows;
}

/**
 * Runs the diagnostic once for the owner (ADMIN_EMAILS). Returns true when it ran, so the cron
 * spends that invocation's subrequests only on it.
 */
export async function investmentsDiagnostic(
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
  const items = await db.from("pluggy_items").select("item_id, own_app").eq("user_id", owner.id).order("created_at").limit(5);
  if (items.error) return false;
  const row = (ref: string) => ({ user_id: owner.id, kind, ref });
  // Written first: without it the diagnostic doesn't run and the cron follows its normal schedule.
  const started = await db.from("notification_log").insert(row("000 inicio"));
  if (started.error) {
    console.error("investments diagnostic start", started.error.message);
    return false;
  }
  // Saved after each connection: if the invocation is cut, what was read stays.
  let written = 0;
  const save = async (lines: string[]) => {
    const rows = chunks(lines, written);
    written += rows.length;
    const saved = await db.from("notification_log").insert(rows.map(row));
    if (saved.error) console.error("investments diagnostic", saved.error.message);
  };
  const today = saoPauloDate(new Date().toISOString());
  let reads = 0;
  const lines = [`diagnostico conexoes=${items.data.length}`];
  for (const [index, item] of items.data.entries()) {
    const bank = `banco${index + 1}`;
    try {
      const pluggy = await appFor(owner.id, Boolean(item.own_app));
      const [remote, list, stored] = await Promise.all([
        pluggy.item(item.item_id as string),
        pluggy.investments(item.item_id as string).catch(problem),
        db.from("investments").select("id, external_id, closed").eq("user_id", owner.id).eq("pluggy_item_id", item.item_id),
      ]);
      // A failed query is said so: it must not read as "new" or "never had value".
      const known = new Map(((stored.data ?? []) as Stored[]).map((entry) => [entry.external_id, entry]));
      const closed = [...known.values()].filter((entry) => entry.closed).map((entry) => entry.id);
      const valued = closed.length
        ? await db.from("investment_valuations").select("investment_id").eq("user_id", owner.id).in("investment_id", closed)
          .gt("value_cents", 0).order("snapshot_on", { ascending: false }).limit(1000)
        : { data: [], error: null };
      const hadValue = new Set((valued.data ?? []).map((entry) => entry.investment_id as string));
      const inApp = (entry?: Stored) => (stored.error ? "erro" : !entry ? "novo" : entry.closed ? "encerrado" : "aberto");
      const had = (entry?: Stored) => (stored.error || valued.error ? "erro" : !entry?.closed ? "-" : hadValue.has(entry.id) ? "sim" : "nao");
      lines.push(itemLine(bank, remote, today));
      if (typeof list === "string") {
        lines.push(`${bank} investimentos erro=${list} noApp=${stored.error ? "erro" : known.size}`);
      } else {
        const sent = new Set(list.map((investment) => investment.id));
        lines.push(stored.error ? `${bank} enviados=${list.length} noApp=erro`
          : `${bank} enviados=${list.length} noApp=${known.size} noAppSemEnvio=${[...known.keys()].filter((id) => !sent.has(id)).length}`);
        // The ones in question first, within this bank's share of the reads (what it leaves passes on).
        const asked = (investment: PluggyInvestment) => Number(Boolean(known.get(investment.id)?.closed) || investment.status === "TOTAL_WITHDRAWAL");
        const share = reads + Math.ceil((maxReads(items.data.length) - reads) / (items.data.length - index));
        for (const [at, investment] of [...list].sort((a, b) => asked(b) - asked(a)).entries()) {
          const entry = known.get(investment.id);
          const tag = `${bank} inv${at + 1}`;
          let movements = "movimentos=naoLido";
          if (reads < share) {
            reads++;
            movements = await pluggy.investmentTransactions(investment.id)
              .then((found) => movementSummary(found, today))
              .catch((failure) => `movimentos erro=${problem(failure)}`);
          }
          lines.push(`${investmentLine(tag, investment, inApp(entry), had(entry), today)} ${movements}`);
        }
      }
    } catch (failure) {
      lines.push(`${bank} erro=${problem(failure)}`);
    }
    await save(lines.splice(0));
  }
  if (lines.length) await save(lines);
  return true;
}
