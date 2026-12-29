import type { Investment, InvestmentMovement, Valuation as PortfolioValuation } from "../contracts";
import { addDays } from "../date.ts";
import { isBusinessDay, dayNumber, isoFromDay } from "../investments/calendar.ts";
import { curveFactor, type Indexer } from "../investments/curve.ts";
import { monthlyReturns, type Flow, type Valuation } from "../investments/analysis.ts";
import { emptyRates, type Rates } from "../investments/rates.ts";
import type { TreasuryPrice } from "../investments/treasury.ts";
import { withAnalysis, type MarketData } from "./investmentData.ts";
import type { PositionMovement } from "../investments/position.ts";

/**
 * Fictional investments as if Open Finance had brought them (nothing typed): positions, their
 * valuations since the application, the movements, and the CDI/IPCA/Treasury data the app works
 * the yield out from. Same code path as a real account (withAnalysis, monthlyReturns).
 */
type Seed = {
  id: string; name: string; institution: string; assetClass: NonNullable<Investment["assetClass"]>; assetCode?: string;
  indexer?: Indexer; ratePct?: number; quantity?: number; maturesOn?: string; contributions: [daysAgo: number, cents: number][];
  /** Variable income: average daily drift and swing; fixed income follows its curve. */
  drift?: number; swing?: number; subtype?: string;
  /** Pluggy's type, and the units of each application (with them there is a price per unit). */
  pluggyType?: string; units?: number[];
};

const seeds: Seed[] = [
  { id: "cdb-inter", name: "CDB Inter 110% do CDI", institution: "Banco Inter", assetClass: "fixed_income", indexer: "cdi", ratePct: 110,
    maturesOn: "2028-03-01", contributions: [[230, 800_000], [90, 400_000]] },
  { id: "lci-nu", name: "LCI Nubank prefixada", institution: "Nubank", assetClass: "fixed_income", indexer: "prefixed", ratePct: 11.8,
    maturesOn: "2027-09-15", contributions: [[170, 600_000]] },
  { id: "tesouro-ipca", name: "Tesouro IPCA+ 2035", institution: "Banco Inter", assetClass: "fixed_income", indexer: "ipca", ratePct: 7.1,
    quantity: 1.8, maturesOn: "2035-05-15", subtype: "TREASURY", contributions: [[200, 500_000]] },
  { id: "petr4", name: "Petrobras PN", institution: "Corretora Pontal", assetClass: "stock", assetCode: "PETR4", quantity: 120,
    contributions: [[210, 900_000], [60, 600_000]], drift: 0.0011, swing: 0.007, pluggyType: "EQUITY", units: [70, 50] },
  { id: "xplg11", name: "XP Log FII", institution: "Corretora Pontal", assetClass: "fund", assetCode: "XPLG11", quantity: 40,
    contributions: [[150, 400_000]], drift: 0.0006, swing: 0.004, pluggyType: "EQUITY", units: [40] },
  { id: "fundo-multi", name: "Fundo Multimercado Alfa", institution: "Banco Inter", assetClass: "fund",
    contributions: [[120, 300_000]], drift: 0.0005, swing: 0.003 },
];

/** CDI at ~14.9% a.a. on every business day up to yesterday (the Central Bank publishes a day late), IPCA at 0.38% a month. */
function rates(today: string): Rates {
  const result = emptyRates();
  for (let day = dayNumber(today) - 420; day < dayNumber(today); day++) {
    if (!isBusinessDay(day)) continue;
    result.cdi.set(isoFromDay(day), 0.0551);
    result.selic.set(isoFromDay(day), 0.0551);
  }
  for (let day = dayNumber(today) - 450; day <= dayNumber(today); day += 28) result.ipca.set(isoFromDay(day).slice(0, 7), 0.38);
  return result;
}

export function demoPortfolio(today: string) {
  const market: MarketData = { rates: rates(today), treasury: [] };
  const valuations = new Map<string, PortfolioValuation[]>();
  const series: Valuation[] = [];
  const flows: Flow[] = [];
  const movements: InvestmentMovement[] = [];
  const operations = new Map<string, PositionMovement[]>();
  const reported: Investment[] = seeds.map((seed) => {
    const contributions = seed.contributions.map(([ago, cents]) => ({ date: addDays(today, -ago), cents })).sort((a, b) => a.date.localeCompare(b.date));
    const updatedOn = addDays(today, -4);
    const issuedOn = contributions[0].date;
    let value = 0;
    let previous = issuedOn;
    let prior = addDays(issuedOn, -1);
    const points: PortfolioValuation[] = [];
    for (let date = issuedOn, step = 0; date <= updatedOn; date = addDays(date, 3), step++) {
      if (date > issuedOn) {
        value *= seed.indexer ? curveFactor(seed.indexer, seed.ratePct!, previous, date, market.rates)?.factor ?? 1
          : 1 + seed.drift! + Math.sin(step * 1.7 + seed.contributions[0][1] / 1e5) * seed.swing!;
      }
      // An application lands on the first valuation on or after its day.
      for (const contribution of contributions) if (contribution.date > prior && contribution.date <= date) value += contribution.cents;
      prior = date;
      previous = date;
      points.push({ date, value: Math.round(value) });
      series.push({ investmentId: seed.id, date, value: Math.round(value) });
    }
    valuations.set(seed.id, points);
    for (const [index, contribution] of contributions.entries()) {
      flows.push({ investmentId: seed.id, date: contribution.date, kind: "contribution", amount: contribution.cents });
      movements.push({ id: `${seed.id}-${index}`, investmentId: seed.id, date: contribution.date, kind: "contribution", amount: contribution.cents, source: "pluggy" });
      const units = seed.units?.[index];
      operations.set(seed.id, [...(operations.get(seed.id) ?? []), {
        date: contribution.date, kind: "contribution", type: "BUY", amount: contribution.cents, gross: contribution.cents,
        ...(units && { quantity: units, unitPrice: contribution.cents / units / 100 }),
      }]);
    }
    return {
      id: seed.id, name: seed.name, institution: seed.institution, assetClass: seed.assetClass, assetCode: seed.assetCode,
      contributed: contributions.reduce((sum, { cents }) => sum + cents, 0), value: points.at(-1)!.value, updatedOn,
      maturesOn: seed.maturesOn, source: "pluggy" as const, indexer: seed.indexer ?? null, ratePct: seed.ratePct ?? null,
      issuedOn, quantity: seed.quantity ?? null, pluggyType: seed.pluggyType ?? null,
    };
  });
  // The Treasury's price of the day, a little above the last balance reported.
  const bond = reported.find((item) => item.id === "tesouro-ipca")!;
  const treasury: TreasuryPrice[] = [{
    bond: "Tesouro IPCA+", matures_on: "2035-05-15", ref_date: addDays(today, -1), buy_pu: null,
    sell_pu: Math.round((bond.value * 1.003) / bond.quantity!) / 100, sell_rate: 7.54,
  }];
  const full: MarketData = { ...market, treasury };
  return {
    investments: reported.map((item) => withAnalysis(item, full, today, operations.get(item.id))),
    valuations,
    movements,
    performance: () => monthlyReturns(series, flows, full.rates),
    market: full,
  };
}
