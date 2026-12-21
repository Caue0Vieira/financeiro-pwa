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

async function latestFetch(db: SupabaseClient, table: "market_rates" | "treasury_prices") {
  const { data, error } = await db.from(table).select("fetched_at").order("fetched_at", { ascending: false }).limit(1);
  fail(error);
  const at = (data as { fetched_at: string }[] | null)?.[0]?.fetched_at;
  return at ? Date.parse(at) : 0;
}

/** CDI, Selic and IPCA: everything since 2021 the first time, the last 20 days after that (it also picks up corrections). */
export async function refreshMarketRates(db: SupabaseClient, fetcher: typeof fetch = fetch, now = new Date()) {
  const last = await latestFetch(db, "market_rates");
  if (now.getTime() - last < freshHours * hour) return 0;
  const from = last === 0 ? `${firstYear}-01-01` : daysBefore(now, 20);
  const fetchedAt = now.toISOString();
  const results = await Promise.all(series.map(async ([name, code]) => {
    try {
      const response = await fetcher(`${bcb}.${code}/dados?formato=json&dataInicial=${brDate(from)}&dataFinal=${brDate(now.toISOString().slice(0, 10))}`);
      if (!response.ok) throw new Error(`BCB ${response.status}`);
      const body = (await response.json()) as { data: string; valor: string }[];
      return body.map(({ data, valor }) => ({ series: name, ref_date: isoFromBr(data), value: Number(valor), fetched_at: fetchedAt }))
        .filter((row) => Number.isFinite(row.value));
    } catch (failure) {
      console.error("market rates", name, failure);
      return [];
    }
  }));
  const rows = results.flat();
  for (let i = 0; i < rows.length; i += 1000) {
    fail((await db.from("market_rates").upsert(rows.slice(i, i + 1000), { onConflict: "series,ref_date" })).error);
  }
  return rows.length;
}

/**
 * The Treasury's file (newest day first, ~15 MB with every day since 2002) is read only at its
 * beginning: the stream is cut after the first few days.
 */
export async function refreshTreasuryPrices(db: SupabaseClient, fetcher: typeof fetch = fetch, now = new Date()) {
  if (now.getTime() - (await latestFetch(db, "treasury_prices")) < 12 * hour) return 0;
  const response = await fetcher(treasuryCsvUrl, { headers: { "user-agent": "Mozilla/5.0 (financeiro-pwa)" } });
  if (!response.ok || !response.body) throw new Error(`Tesouro ${response.status}`);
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
  return rows.length;
}

/** Both refreshes; a failure of one is logged and does not stop the caller or the other. */
export async function refreshMarketData(db: SupabaseClient, fetcher: typeof fetch = fetch, now = new Date()) {
  await refreshMarketRates(db, fetcher, now).catch((failure) => console.error("market rates", failure));
  await refreshTreasuryPrices(db, fetcher, now).catch((failure) => console.error("treasury prices", failure));
}
