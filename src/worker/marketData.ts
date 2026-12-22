import type { SupabaseClient } from "@supabase/supabase-js";
import { parseTreasuryCsv, treasuryCsvUrl } from "../investments/treasury.ts";

/**
 * Public data the investment yields are worked out from, kept in tables every user can read
 * (`market_rates`, `treasury_prices`): the daily CDI and Selic and the monthly IPCA from the
 * Banco Central (SGS, no key), and the Treasury's prices of the day. Refreshed by the cron and by
 * a sync; a refresh costs about one query when the data is fresh.
 */

const bcb = "https://api.bcb.gov.br/dados/serie/bcdata.sgs";
/** SGS 12: CDI in % per day. SGS 11: Selic in % per day. SGS 433: IPCA in % per month. */
const series = [["cdi", 12], ["selic", 11], ["ipca", 433]] as const;
const firstYear = 2021;
const freshHours = 6;
const hour = 3_600_000;

const fail = (error: { message: string } | null) => {
  if (error) throw new Error(error.message);
};
const brDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const isoFromBr = (text: string) => `${text.slice(6, 10)}-${text.slice(3, 5)}-${text.slice(0, 2)}`;
const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);

/**
 * Last attempt and real outcome of each refresh, one row per source in `market_refresh_log` (only the
 * service role reads or writes it). The Worker's errors otherwise only reach console.error, which
 * nobody can read without a Cloudflare login. Never throws: a missing table must not stop the refresh.
 */
async function recordAttempt(db: SupabaseClient, source: "market_rates" | "treasury_prices", ok: boolean, rows: number, detail: string, now: Date) {
  try {
    const { error } = await db.from("market_refresh_log")
      .upsert({ source, attempted_at: now.toISOString(), ok, rows, detail: detail.slice(0, 600) }, { onConflict: "source" });
    if (error) console.error("market refresh log", error.message);
  } catch (failure) {
    console.error("market refresh log", failure);
  }
}

const describe = (failure: unknown) => (failure instanceof Error ? `${failure.name}: ${failure.message}` : String(failure));

async function latestFetch(db: SupabaseClient, table: "market_rates" | "treasury_prices", seriesName?: string) {
  const query = db.from(table).select("fetched_at");
  const { data, error } = await (seriesName ? query.eq("series", seriesName) : query).order("fetched_at", { ascending: false }).limit(1);
  fail(error);
  const at = (data as { fetched_at: string }[] | null)?.[0]?.fetched_at;
  return at ? Date.parse(at) : 0;
}

/**
 * CDI, Selic and IPCA: everything since 2021 the first time a series is loaded, the last 20 days
 * after that (it also picks up corrections). Each series is judged and saved on its own, in one
 * statement, so a series that failed the first time is backfilled on a later run and a saved one
 * is never half of its history.
 */
export async function refreshMarketRates(db: SupabaseClient, fetcher: typeof fetch = fetch, now = new Date()) {
  // Anything fresh at all: the usual case costs this one query (a series that failed waits for the next window).
  if (now.getTime() - (await latestFetch(db, "market_rates")) < freshHours * hour) {
    await recordAttempt(db, "market_rates", true, 0, "fresh: nothing to fetch", now);
    return 0;
  }
  const fetchedAt = now.toISOString();
  const errors: string[] = [];
  const counts = await Promise.all(series.map(async ([name, code]) => {
    try {
      const last = await latestFetch(db, "market_rates", name);
      if (now.getTime() - last < freshHours * hour) return 0;
      const from = last === 0 ? `${firstYear}-01-01` : daysBefore(now, 20);
      const url = `${bcb}.${code}/dados?formato=json&dataInicial=${brDate(from)}&dataFinal=${brDate(now.toISOString().slice(0, 10))}`;
      const response = await fetcher(url).catch((failure) => {
        throw new Error(`${describe(failure)} (GET ${url})`);
      });
      // The BCB answers 404 "Value(s) not found" when the window has no new value (IPCA comes out once a month): not an error.
      if (response.status === 404 && /not found/i.test(await response.clone().text())) return 0;
      if (!response.ok) throw new Error(`BCB ${response.status} (GET ${url})`);
      const body = (await response.json()) as { data: string; valor: string }[];
      const rows = body.map(({ data, valor }) => ({ series: name, ref_date: isoFromBr(data), value: Number(valor), fetched_at: fetchedAt }))
        .filter((row) => Number.isFinite(row.value));
      if (!rows.length) return 0;
      fail((await db.from("market_rates").upsert(rows, { onConflict: "series,ref_date" })).error);
      return rows.length;
    } catch (failure) {
      console.error("market rates", name, failure);
      errors.push(`${name}: ${describe(failure)}`);
      return 0;
    }
  }));
  const total = counts.reduce((sum, count) => sum + count, 0);
  await recordAttempt(db, "market_rates", errors.length === 0, total, errors.join(" | ") || "ok", now);
  return total;
}

/**
 * The Treasury's file (newest day first, ~15 MB with every day since 2002) is read only at its
 * beginning: the stream is cut after the first few days.
 */
export async function refreshTreasuryPrices(db: SupabaseClient, fetcher: typeof fetch = fetch, now = new Date()) {
  if (now.getTime() - (await latestFetch(db, "treasury_prices")) < 12 * hour) {
    await recordAttempt(db, "treasury_prices", true, 0, "fresh: nothing to fetch", now);
    return 0;
  }
  const response = await fetcher(treasuryCsvUrl, { headers: { "user-agent": "Mozilla/5.0 (financeiro-pwa)" } }).catch((failure) => {
    throw new Error(`${describe(failure)} (GET ${treasuryCsvUrl})`);
  });
  if (!response.ok || !response.body) throw new Error(`Tesouro ${response.status} (GET ${treasuryCsvUrl})`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let text = "";
  try {
    while (text.length < 60_000) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const fetchedAt = now.toISOString();
  const rows = parseTreasuryCsv(text, 3).map((row) => ({ ...row, fetched_at: fetchedAt }));
  if (!rows.length) throw new Error("arquivo do Tesouro sem preços");
  fail((await db.from("treasury_prices").upsert(rows, { onConflict: "bond,matures_on,ref_date" })).error);
  fail((await db.from("treasury_prices").delete().lt("ref_date", daysBefore(now, 20))).error);
  await recordAttempt(db, "treasury_prices", true, rows.length, "ok", now);
  return rows.length;
}

/** Both refreshes; a failure of one is logged and does not stop the caller or the other. */
export async function refreshMarketData(db: SupabaseClient, fetcher: typeof fetch = fetch, now = new Date()) {
  await refreshMarketRates(db, fetcher, now).catch(async (failure) => {
    console.error("market rates", failure);
    await recordAttempt(db, "market_rates", false, 0, describe(failure), now);
  });
  await refreshTreasuryPrices(db, fetcher, now).catch(async (failure) => {
    console.error("treasury prices", failure);
    await recordAttempt(db, "treasury_prices", false, 0, describe(failure), now);
  });
}

/**
 * Whether the hourly cron refreshes the market data now: on odd São Paulo hours (even ones go to
 * the bank sync) whenever the database is reachable. Public data, so it does not depend on Pluggy
 * being configured.
 */
export const marketRefreshDue = (hour: number, env: { SUPABASE_URL?: string; SUPABASE_SERVICE_ROLE_KEY?: string }) =>
  hour % 2 === 1 && Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
