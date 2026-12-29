import type { SupabaseClient } from "@supabase/supabase-js";
import type { Investment } from "../contracts";
import { analyzeInvestment, monthlyReturns, type Flow, type MonthlyReturn, type Valuation } from "../investments/analysis.ts";
import { emptyRates, ratesFromRows, type RateRow, type Rates } from "../investments/rates.ts";
import type { TreasuryPrice } from "../investments/treasury.ts";
import { deviceStore } from "./lastPanel.ts";

/** CDI, Selic, IPCA and the Treasury's prices (public tables the Worker keeps fresh). */
export type MarketData = { rates: Rates; treasury: TreasuryPrice[] };
export const noMarketData = (): MarketData => ({ rates: emptyRates(), treasury: [] });

const fail = (error: { message: string } | null) => {
  if (error) throw new Error(error.message);
};
const pageSize = 1000;

/** Reads every row past the API's limit of 1000 per request; the query needs a stable order. */
export async function allRows<T>(read: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const rows: T[] = [];
  for (let page = 0; page < 20; page++) {
    const { data, error } = await read(page * pageSize, page * pageSize + pageSize - 1);
    fail(error);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < pageSize) break;
  }
  return rows;
}

let cached: { db: SupabaseClient; since: string; at: number; data: MarketData } | undefined;
const cacheMs = 10 * 60_000;
/** Also kept on the device between openings: the public series change once a day. */
export const ratesKey = "cintila-cotacoes";
const deviceMs = 6 * 3_600_000;
/** Older than this, rates kept on the device no longer stand in for a read that failed. */
const reserveMs = 24 * 3_600_000;
// Grows on each sign-out: a read still on its way must not write the rates back.
let forgotten = 0;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Kept = { since: string; at: number; rates: RateRow[]; treasury: TreasuryPrice[] };

const marketFrom = ({ rates, treasury }: Pick<Kept, "rates" | "treasury">): MarketData => ({
  rates: ratesFromRows(rates),
  treasury: treasury.map((row) => ({ ...row, buy_pu: row.buy_pu == null ? null : Number(row.buy_pu),
    sell_pu: row.sell_pu == null ? null : Number(row.sell_pu), sell_rate: row.sell_rate == null ? null : Number(row.sell_rate) })),
});

function readKept(store: Store | null): Kept | null {
  try {
    const kept = JSON.parse(store?.getItem(ratesKey) ?? "null") as Kept | null;
    return kept && typeof kept.since === "string" && Array.isArray(kept.rates) && Array.isArray(kept.treasury) ? kept : null;
  } catch {
    return null;
  }
}

/** On sign-out. The series are public, but where they start tells about the person's portfolio. */
export function forgetMarketData(store: Store | null = deviceStore()) {
  forgotten++;
  cached = undefined;
  try {
    store?.removeItem(ratesKey);
  } catch {
    // Storage blocked: nothing was kept.
  }
}

/** From which date the rates kept on this device start, to ask for them ahead of the portfolio. */
export const keptRatesSince = (store: Store | null = deviceStore()) => readKept(store)?.since;

/**
 * The rates from `since` on and the latest Treasury prices. Kept for ten minutes in memory,
 * because the dashboard is read on every month change, and for six hours on the device; when the
 * read fails, the ones kept stand in for up to a day. Before the migration exists the tables are missing:
 * there is simply nothing to work out from, and the reported balances are shown as they are.
 */
export async function loadMarketData(db: SupabaseClient, since: string, store: Store | null = deviceStore(), now = Date.now()): Promise<MarketData> {
  if (cached && cached.db === db && cached.since <= since && now - cached.at < cacheMs) return cached.data;
  const kept = readKept(store);
  const covers = kept && kept.since <= since ? kept : null;
  if (covers && now - covers.at < deviceMs) {
    cached = { db, since: covers.since, at: now, data: marketFrom(covers) };
    return cached.data;
  }
  const asked = forgotten;
  try {
    const [rates, treasury] = await Promise.all([
      allRows<RateRow>((from, to) => db.from("market_rates").select("series, ref_date, value")
        .gte("ref_date", since).order("ref_date").range(from, to)),
      allRows<TreasuryPrice>((from, to) => db.from("treasury_prices")
        .select("bond, matures_on, ref_date, buy_pu, sell_pu, sell_rate").order("ref_date").range(from, to)),
    ]);
    const data = marketFrom({ rates, treasury });
    if (asked !== forgotten) return data;
    cached = { db, since, at: now, data };
    try {
      // Empty tables are not worth keeping: the next read may already have them.
      if (rates.length) store?.setItem(ratesKey, JSON.stringify({ since, at: now, rates, treasury } satisfies Kept));
    } catch {
      // Full or blocked storage: the next opening reads them again.
    }
    return data;
  } catch {
    return covers && now - covers.at <= reserveMs ? marketFrom(covers) : noMarketData();
  }
}

/** An `investments` row (as the dashboard function returns it) in the shape the app uses. */
export function investmentFromRow(x: any): Investment {
  return {
    id: x.id,
    name: x.name,
    institution: x.institution ?? "",
    contributed: Number(x.contributed_cents),
    value: Number(x.value_cents),
    ...(x.gross_cents != null && { grossValue: Number(x.gross_cents) }),
    updatedOn: x.as_of,
    assetClass: x.asset_class ?? undefined,
    assetCode: x.asset_code ?? undefined,
    maturesOn: x.matures_on ?? undefined,
    liquidityDays: x.liquidity_days ?? undefined,
    // Before the investments_pluggy migration these columns don't exist: everything is hand-typed.
    source: x.source === "pluggy" ? "pluggy" : "manual",
    ...(x.indexer && { indexer: x.indexer }),
    ...(x.rate_pct != null && { ratePct: Number(x.rate_pct) }),
    ...(x.issued_on && { issuedOn: x.issued_on }),
    ...(x.quantity != null && { quantity: Number(x.quantity) }),
  };
}

/** The investment with what the app works out by itself; `value` becomes today's estimate. */
export function withAnalysis(investment: Investment, market: MarketData, today: string, lots?: Lots): Investment {
  const analysis = analyzeInvestment({
    name: investment.name, assetClass: investment.assetClass, value: investment.value, grossValue: investment.grossValue, contributed: investment.contributed,
    updatedOn: investment.updatedOn, source: investment.source, indexer: investment.indexer, ratePct: investment.ratePct,
    issuedOn: investment.issuedOn, quantity: investment.quantity, maturesOn: investment.maturesOn, lots,
  }, { today, rates: market.rates, treasury: market.treasury });
  return { ...investment, value: analysis.value, analysis };
}

/** Applications (positive) and redemptions (negative) of an investment, by date. */
export type Lots = { date: string; amount: number }[];

/**
 * The money in and out of each imported investment, from its movements (applications,
 * redemptions and paid-out income). Empty before the migration or when nothing was imported.
 */
export async function loadLots(db: SupabaseClient): Promise<Map<string, Lots>> {
  const lots = new Map<string, Lots>();
  try {
    const rows = await allRows<{ investment_id: string; occurred_on: string; kind: string; amount_cents: number | string }>((from, to) =>
      db.from("investment_movements").select("investment_id, occurred_on, kind, amount_cents").eq("source", "pluggy").order("occurred_on").range(from, to));
    for (const row of rows) {
      const list = lots.get(row.investment_id) ?? [];
      list.push({ date: row.occurred_on, amount: (row.kind === "contribution" ? 1 : -1) * Number(row.amount_cents) });
      lots.set(row.investment_id, list);
    }
  } catch {
    lots.clear();
  }
  return lots;
}

/** Earliest date the rates are needed from, for the imported fixed income. */
export function ratesNeededSince(investments: readonly Pick<Investment, "issuedOn" | "updatedOn" | "source">[], today: string) {
  const dates = investments.filter((item) => item.source === "pluggy").map((item) => item.issuedOn ?? item.updatedOn);
  return [today.slice(0, 4) + "-01-01", ...dates].reduce((a, b) => (a < b ? a : b));
}

/**
 * Month-by-month return of what was imported from Open Finance (its valuations and movements are
 * reliable; hand-typed ones are not, so they stay out), against the CDI.
 */
export async function loadPerformance(db: SupabaseClient): Promise<MonthlyReturn[]> {
  try {
    return await performanceOf(db);
  } catch {
    // Before the investments_pluggy migration `source` doesn't exist: nothing was imported, so no return to show.
    return [];
  }
}

async function performanceOf(db: SupabaseClient): Promise<MonthlyReturn[]> {
  const { data, error } = await db.from("investments").select("id").eq("source", "pluggy");
  fail(error);
  const ids = ((data ?? []) as { id: string }[]).map(({ id }) => id);
  if (!ids.length) return [];
  const [valuations, movements] = await Promise.all([
    allRows<ValuationRow>((from, to) => db.from("investment_valuations")
      .select("investment_id, snapshot_on, value_cents, gross_cents").in("investment_id", ids).order("snapshot_on").range(from, to)),
    allRows<FlowRow>((from, to) => db.from("investment_movements")
      .select("investment_id, occurred_on, kind, amount_cents").in("investment_id", ids).order("occurred_on").range(from, to)),
  ]);
  if (valuations.length < 2) return [];
  const since = valuations.reduce((first, row) => (row.snapshot_on < first ? row.snapshot_on : first), valuations[0].snapshot_on);
  const market = await loadMarketData(db, since);
  return monthlyReturns(valuations.map(valuationFromRow), movements.map(flowFromRow), market.rates);
}

type ValuationRow = { investment_id: string; snapshot_on: string; value_cents: number | string; gross_cents?: number | string | null };
type FlowRow = { investment_id: string; occurred_on: string; kind: Flow["kind"]; amount_cents: number | string };
const valuationFromRow = (row: ValuationRow): Valuation => ({
  investmentId: row.investment_id, date: row.snapshot_on, value: Number(row.value_cents),
  ...(row.gross_cents != null && { gross: Number(row.gross_cents) }),
});
const flowFromRow = (row: FlowRow): Flow => ({ investmentId: row.investment_id, date: row.occurred_on, kind: row.kind, amount: Number(row.amount_cents) });

/** Valuations and movements of every investment, imported or hand-typed (see periodGain). */
export async function loadHistory(db: SupabaseClient): Promise<{ valuations: Valuation[]; flows: Flow[] }> {
  const [valuations, movements] = await Promise.all([
    allRows<ValuationRow>((from, to) => db.from("investment_valuations")
      .select("investment_id, snapshot_on, value_cents").order("snapshot_on").order("investment_id").range(from, to)),
    allRows<FlowRow>((from, to) => db.from("investment_movements")
      .select("investment_id, occurred_on, kind, amount_cents").order("occurred_on").order("id").range(from, to)),
  ]);
  return { valuations: valuations.map(valuationFromRow), flows: movements.map(flowFromRow) };
}
