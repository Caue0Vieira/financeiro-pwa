/**
 * What the app works out by itself about an investment, because Open Finance sends the balance
 * and the contracted rate but not the yield (amountProfit, annualRate and the like are null):
 * today's value moved along the curve or to the Treasury's market price, the result over what
 * was applied, how much of the CDI it yields, and the monthly return of the whole portfolio
 * against the CDI.
 *
 * The monthly return follows the rule of Carteirada (MIT, src/carteira_avancada.py): the return
 * is chained period by period and an application or a redemption never counts as profit. It is
 * measured on the portfolio's own valuations instead of B3 quotes. See THIRD_PARTY_NOTICES.md.
 */
import { dayNumber } from "./calendar.ts";
import { cdiReturn, curveFactor, isTaxExempt, taxOnRedemption, type Indexer } from "./curve.ts";
import type { Rates } from "./rates.ts";
import { isTreasury, treasuryMarketValue, type TreasuryPrice } from "./treasury.ts";

export type AnalysisInput = {
  name: string;
  assetClass?: string | null;
  /** Cents: last reported balance and what was applied. */
  value: number;
  contributed: number;
  updatedOn: string;
  source?: "manual" | "pluggy";
  indexer?: string | null;
  ratePct?: number | null;
  issuedOn?: string | null;
  quantity?: number | null;
  subtype?: string | null;
  maturesOn?: string | null;
  /** Cents in (positive) and out (negative) by date, from the movements: gives the real age of each application. */
  lots?: readonly { date: string; amount: number }[];
};

export type AnalysisContext = { today: string; rates: Rates; treasury: readonly TreasuryPrice[] };

export type Analysis = {
  /** Cents: the reported balance moved up to today when the curve or the market price allows it. */
  value: number;
  basis: "reported" | "curve" | "market";
  /** True when `value` is beyond the last balance the institution reported. */
  estimated: boolean;
  /** Cents and percent over what was applied (needs the amount applied). */
  profit?: number;
  profitPct?: number;
  /** How much of the CDI it yielded since the application, in % (needs the application date). */
  cdiShare?: number;
  /** Cents the contracted rate would give since the application: gross, and after IOF and income tax. */
  curve?: { gross: number; net: number };
  /** Treasury bond price used, when `basis` is "market". */
  market?: { price: number; date: string };
};

const indexers = new Set<string>(["cdi", "selic", "ipca", "prefixed"]);
const knownIndexer = (value: string | null | undefined): value is Indexer => indexers.has(value ?? "");

export function analyzeInvestment(input: AnalysisInput, context: AnalysisContext): Analysis {
  const { today, rates, treasury } = context;
  const imported = input.source === "pluggy";
  const fixedIncome = input.assetClass === "fixed_income";
  const indexer = knownIndexer(input.indexer) && input.ratePct != null ? input.indexer : null;
  let value = input.value;
  let basis: Analysis["basis"] = "reported";
  let market: Analysis["market"];

  if (imported && fixedIncome && input.value > 0) {
    const bond = isTreasury(input.name, input.subtype) && input.quantity
      ? treasuryMarketValue(treasury, {
        name: input.name, indexer: input.indexer, maturesOn: input.maturesOn, quantity: input.quantity,
      }, today)
      : null;
    // A price far from the reported balance means the quantity or the bond is wrong: keep the report.
    const cents = bond ? Math.round(bond.value * 100) : 0;
    if (bond && cents > input.value * 0.5 && cents < input.value * 1.5) {
      value = cents;
      basis = "market";
      market = { price: bond.price, date: bond.priceDate };
    } else if (indexer && dayNumber(input.updatedOn) < dayNumber(today)) {
      const grown = curveFactor(indexer, input.ratePct!, input.updatedOn, today, rates);
      if (grown && grown.observed > 0 && grown.factor > 0) {
        value = Math.round(input.value * grown.factor);
        basis = "curve";
      }
    }
  }

  const analysis: Analysis = { value, basis, estimated: basis !== "reported" && value !== input.value, ...(market && { market }) };
  if (input.contributed > 0) {
    analysis.profit = value - input.contributed;
    analysis.profitPct = (analysis.profit / input.contributed) * 100;
    const lots = input.lots?.some((lot) => lot.amount > 0) ? input.lots : input.issuedOn ? [{ date: input.issuedOn, amount: input.contributed }] : [];
    if (imported && fixedIncome && indexer && lots.length) {
      const dated = lots.filter((lot) => lot.date < today);
      const net = dated.reduce((sum, lot) => sum + lot.amount, 0);
      // Each application grows from its own day: the money of the last lot has not yielded for months.
      const grown = dated.map((lot) => ({ lot, curve: curveFactor(indexer, input.ratePct!, lot.date, today, rates), cdi: cdiReturn(lot.date, today, rates) }));
      if (net > 0 && grown.every(({ curve }) => curve && curve.observed >= 0)) {
        const gross = grown.reduce((sum, { lot, curve }) => sum + lot.amount * curve!.factor, 0);
        const positive = dated.filter((lot) => lot.amount > 0);
        const applied = positive.reduce((sum, lot) => sum + lot.amount, 0);
        const age = positive.reduce((sum, lot) => sum + lot.amount * (dayNumber(today) - dayNumber(lot.date)), 0) / applied;
        const tax = taxOnRedemption(gross - net, age, isTaxExempt(input.name, input.subtype));
        analysis.curve = { gross: Math.round(gross), net: Math.round(gross - tax.iof - tax.ir) };
        // The CDI on the same money, lot by lot; under half a percent of gain the ratio only measures noise.
        if (grown.every(({ cdi }) => cdi !== null)) {
          const cdiGain = grown.reduce((sum, { lot, cdi }) => sum + lot.amount * (cdi! / 100), 0);
          if (cdiGain >= net * 0.005) analysis.cdiShare = ((value - net) / cdiGain) * 100;
        }
      }
    }
  }
  return analysis;
}

export type Valuation = { investmentId: string; date: string; value: number };
export type Flow = { investmentId: string; date: string; kind: "contribution" | "withdrawal" | "distribution"; amount: number };

export type MonthlyReturn = {
  month: string;
  /** Percent in the month for what the portfolio held, and the CDI over the same stretch. */
  returnPct: number;
  cdiPct: number | null;
  /** Chained since the first measured month. */
  accumulatedPct: number;
  cdiAccumulatedPct: number | null;
  /** Measured from `from` to `to` (ISO dates). */
  from: string;
  to: string;
};

/**
 * Month-by-month return of the portfolio against the CDI. Each investment's valuations are taken
 * two by two; the gain between them is what the balance grew beyond the money that came in
 * (Modified Dietz: an application weighs by the days it was there), so applications and
 * redemptions are never profit. The periods of an investment are chained inside the month and the
 * investments are weighed by the balance they started the month with. A period belongs to the
 * month it ends in; a new investment is measured from its second valuation on.
 */
export function monthlyReturns(valuations: readonly Valuation[], flows: readonly Flow[], rates: Rates): MonthlyReturn[] {
  type Slot = { weight: number; factor: number };
  const months = new Map<string, { slots: Map<string, Slot>; from: string; to: string }>();
  const byInvestment = new Map<string, Valuation[]>();
  for (const valuation of valuations) {
    const list = byInvestment.get(valuation.investmentId) ?? [];
    list.push(valuation);
    byInvestment.set(valuation.investmentId, list);
  }
  const flowsOf = new Map<string, Flow[]>();
  for (const flow of flows) flowsOf.set(flow.investmentId, [...(flowsOf.get(flow.investmentId) ?? []), flow]);

  for (const [id, list] of byInvestment) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < list.length; i++) {
      const [start, end] = [list[i - 1], list[i]];
      const length = dayNumber(end.date) - dayNumber(start.date);
      if (length <= 0 || start.value <= 0) continue;
      let net = 0;
      let weighted = 0;
      for (const flow of flowsOf.get(id) ?? []) {
        if (flow.date <= start.date || flow.date > end.date) continue;
        const signed = flow.kind === "contribution" ? flow.amount : -flow.amount;
        net += signed;
        weighted += signed * ((dayNumber(end.date) - dayNumber(flow.date)) / length);
      }
      const base = start.value + weighted;
      const period = base > 0 ? (end.value - start.value - net) / base : null;
      // A jump this large is a missing movement or a reused id, not performance.
      if (period === null || period > 1 || period < -0.9) continue;
      const key = end.date.slice(0, 7);
      const month = months.get(key) ?? { slots: new Map(), from: start.date, to: end.date };
      const slot = month.slots.get(id) ?? { weight: start.value, factor: 1 };
      slot.factor *= 1 + period;
      month.slots.set(id, slot);
      if (start.date < month.from) month.from = start.date;
      if (end.date > month.to) month.to = end.date;
      months.set(key, month);
    }
  }

  let chained = 1;
  let cdiChained: number | null = 1;
  return [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, { slots, from, to }]) => {
    let weight = 0;
    let gain = 0;
    for (const slot of slots.values()) {
      weight += slot.weight;
      gain += slot.weight * (slot.factor - 1);
    }
    const returnPct = weight > 0 ? (gain / weight) * 100 : 0;
    const cdiPct = cdiReturn(from, to, rates);
    chained *= 1 + returnPct / 100;
    cdiChained = cdiPct === null || cdiChained === null ? null : cdiChained * (1 + cdiPct / 100);
    return {
      month, returnPct, cdiPct, from, to,
      accumulatedPct: (chained - 1) * 100,
      cdiAccumulatedPct: cdiChained === null ? null : (cdiChained - 1) * 100,
    };
  });
}
