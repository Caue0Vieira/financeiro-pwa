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
  /** Cents before taxes (`value` is net of them), when the institution reports it. */
  grossValue?: number | null;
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
  /** How much of the CDI it yielded since the application, in %, both before taxes (needs the application date). */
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
  let gross = input.grossValue ?? input.value;
  let basis: Analysis["basis"] = "reported";
  let market: Analysis["market"];
  // A title that matured stopped yielding that day.
  const until = input.maturesOn && input.maturesOn < today ? input.maturesOn : today;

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
      gross = cents;
      basis = "market";
      market = { price: bond.price, date: bond.priceDate };
    } else if (indexer && dayNumber(input.updatedOn) < dayNumber(until)) {
      const grown = curveFactor(indexer, input.ratePct!, input.updatedOn, until, rates);
      if (grown && grown.observed > 0 && grown.factor > 0) {
        value = Math.round(input.value * grown.factor);
        gross = Math.round(gross * grown.factor);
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
      const dated = lots.filter((lot) => lot.date < until);
      const net = dated.reduce((sum, lot) => sum + lot.amount, 0);
      // Each application grows from its own day: the money of the last lot has not yielded for months.
      const grown = dated.map((lot) => ({ lot, curve: curveFactor(indexer, input.ratePct!, lot.date, until, rates), cdi: cdiReturn(lot.date, until, rates) }));
      if (net > 0 && grown.every(({ curve }) => curve && curve.observed >= 0)) {
        const contracted = grown.reduce((sum, { lot, curve }) => sum + lot.amount * curve!.factor, 0);
        const positive = dated.filter((lot) => lot.amount > 0);
        const applied = positive.reduce((sum, lot) => sum + lot.amount, 0);
        const age = positive.reduce((sum, lot) => sum + lot.amount * (dayNumber(until) - dayNumber(lot.date)), 0) / applied;
        const tax = taxOnRedemption(contracted - net, age, isTaxExempt(input.name, input.subtype));
        analysis.curve = { gross: Math.round(contracted), net: Math.round(contracted - tax.iof - tax.ir) };
        // The CDI on the same money, lot by lot; under half a percent of gain the ratio only measures noise.
        if (grown.every(({ cdi }) => cdi !== null)) {
          const cdiGain = grown.reduce((sum, { lot, cdi }) => sum + lot.amount * (cdi! / 100), 0);
          if (cdiGain >= net * 0.005) analysis.cdiShare = ((gross - net) / cdiGain) * 100;
        }
      }
    }
  }
  return analysis;
}

/** `value` is net of taxes and `gross` is before them (missing in what was typed by hand and in old valuations). */
export type Valuation = {
  investmentId: string; date: string; value: number; gross?: number;
  /** Fixed income, whose balance can't jump by itself. */
  fixed?: boolean;
};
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

function groupBy<T extends { investmentId: string }>(items: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(item.investmentId);
    if (list) list.push(item);
    else groups.set(item.investmentId, [item]);
  }
  return groups;
}
const signedAmount = (flow: Flow) => (flow.kind === "contribution" ? flow.amount : -flow.amount);

type Stretch = { start: Valuation; end: Valuation; flows: Flow[] };

const total = (flows: readonly Flow[]) => flows.reduce((sum, flow) => sum + signedAmount(flow), 0);
/** How far the balance moved beyond what the money in and out explains. */
const residual = ({ start, end, flows }: Stretch) => end.value - start.value - total(flows);
/** Days a bank may date an application or redemption away from the balance that shows it, and more
 * when the balance didn't move at all where the movement is dated. */
const settlementDays = 5;
const lateDays = 31;

/** The money that went in or out (not dividends or interest), and whether the balance ignored it. */
function traded({ start, end, flows }: Stretch) {
  const moved = flows.filter(({ kind }) => kind !== "distribution");
  const exposed = start.value + moved.reduce((sum, flow) => sum + Math.max(0, signedAmount(flow)), 0);
  const unreflected = Math.abs(total(moved)) >= start.value * 0.05
    && Math.abs(end.value - start.value) <= exposed * (end.fixed ? 0.005 : 0.001);
  return { exposed, unreflected };
}

/**
 * The valuations of one investment two by two, each with the money that moved in between. When
 * the movement is dated before or after the balance shows it, it goes to the nearby stretch whose
 * balance moved by that amount; a stretch whose balance ignored it is read together with the next.
 */
function stretchesOf(valuations: readonly Valuation[], flows: readonly Flow[]) {
  const sorted = [...valuations].sort((a, b) => a.date.localeCompare(b.date));
  const stretches: Stretch[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const [start, end] = [sorted[i - 1], sorted[i]];
    if (end.date <= start.date || start.value <= 0) continue;
    stretches.push({ start, end, flows: flows.filter(({ date }) => date > start.date && date <= end.date) });
  }
  const days = new Map<string, Flow[]>();
  for (const flow of flows) {
    if (flow.kind === "distribution") continue;
    const key = flow.date + flow.kind;
    days.set(key, [...(days.get(key) ?? []), flow]);
  }
  for (const moved of days.values()) {
    const { date } = moved[0];
    const amount = total(moved);
    const slack = Math.abs(amount) * 0.25;
    const source = stretches.find(({ start, end }) => date > start.date && date <= end.date);
    // Stays where it is when the balance there accounts for it, or wouldn't add up without it.
    if (source && (Math.abs(residual(source)) <= slack || Math.abs(residual(source) + amount) > slack)) continue;
    const window = source && traded(source).unreflected ? lateDays : settlementDays;
    const day = dayNumber(date);
    const off = (stretch: Stretch) => Math.abs(residual(stretch) - amount);
    const [target] = stretches
      .filter((stretch) => stretch !== source
        && day >= dayNumber(stretch.start.date) - window && day <= dayNumber(stretch.end.date) + window
        // A share's price swings look like small trades: only a large one is moved there.
        && Math.abs(amount) >= stretch.start.value * (stretch.end.fixed ? 0.02 : 0.1) && off(stretch) <= slack)
      // On a tie the closest date, and the later balance: the bank shows a movement after it happens.
      .sort((a, b) => off(a) - off(b) || Math.abs(dayNumber(a.end.date) - day) - Math.abs(dayNumber(b.end.date) - day)
        || b.end.date.localeCompare(a.end.date));
    if (!target) continue;
    if (source) source.flows = source.flows.filter((flow) => !moved.includes(flow));
    target.flows.push(...moved.map((flow) => ({ ...flow, date: target.end.date })));
  }
  // The bank may catch up in a later balance. With none, the stretch stays alone and is left out.
  return stretches.reduce<Stretch[]>((joined, stretch) => {
    const last = joined.at(-1);
    if (last && last.end.date === stretch.start.date && traded(last).unreflected) {
      joined[joined.length - 1] = { start: last.start, end: stretch.end, flows: [...last.flows, ...stretch.flows] };
    } else joined.push(stretch);
    return joined;
  }, []);
}

/** A change that can't be told apart from money that moved: neither gain nor loss is read from it. */
function unsure(stretch: Stretch) {
  const { start, end } = stretch;
  const { exposed, unreflected } = traded(stretch);
  // Money moved and the balance stayed put: the bank has not put it in the balance.
  if (unreflected) return true;
  // Fixed income doesn't move this much on its own (10%, plus 1.5% a month): money is missing.
  // Shares and funds do, so their balance is taken as it comes.
  const months = (dayNumber(end.date) - dayNumber(start.date)) / 30;
  return Boolean(end.fixed) && Math.abs(residual(stretch)) > exposed * (0.1 + 0.015 * months);
}

export type PeriodGain = {
  /** Cents the portfolio yielded, and the net money that came in over the same stretch (not part of the gain). */
  gain: number;
  cashIn: number;
  /** Percent over what was invested, an application weighing by the days it was there; missing when nothing was. */
  gainPct?: number;
  /** The investments the result comes from; the others had nothing that could be measured. */
  included: string[];
};

/** How many investments the result leaves out, when they hold more than 10% of the money; otherwise 0. */
export function leftOut(investments: readonly { id: string; value: number }[], gain: PeriodGain) {
  const out = investments.filter(({ id, value }) => value > 0 && !gain.included.includes(id));
  const sum = (items: readonly { value: number }[]) => items.reduce((total, { value }) => total + value, 0);
  return sum(out) > sum(investments) * 0.1 ? out.length : 0;
}

/**
 * What the portfolio yielded since `from` (ISO date, "" for everything), after taxes: how much each
 * balance grew beyond the money that came in. Measured investment by investment, so neither an
 * application nor an asset that shows up midway (a bank just connected) counts as profit. A stretch
 * between two valuations belongs to the day it ends on. A stretch that can't be explained is left
 * out; when nothing else is left the answer is "unsure", and no result should be shown in its place.
 * Null when no investment has two valuations.
 */
export function periodGain(valuations: readonly Valuation[], flows: readonly Flow[], from: string): PeriodGain | "unsure" | null {
  const flowsOf = groupBy(flows);
  let gain = 0;
  let cashIn = 0;
  let base = 0;
  let measured = false;
  let doubted = false;
  const included: string[] = [];
  for (const [id, list] of groupBy(valuations)) {
    const counted: Flow[] = [];
    let first: Valuation | undefined;
    let last: Valuation | undefined;
    for (const stretch of stretchesOf(list, flowsOf.get(id) ?? [])) {
      const { start, end, flows: inside } = stretch;
      if (end.date < from) continue;
      if (unsure(stretch)) {
        doubted = true;
        continue;
      }
      const net = total(inside);
      const grown = residual(stretch);
      const exposed = start.value + inside.reduce((sum, flow) => sum + Math.max(0, signedAmount(flow)), 0);
      // A jump this large is a missing movement or a reused id, not performance (same rule as monthlyReturns).
      if (grown > exposed || grown < -0.9 * exposed) continue;
      gain += grown;
      cashIn += net;
      counted.push(...inside);
      first ??= start;
      last = end;
    }
    if (!first || !last) continue;
    measured = true;
    included.push(id);
    const end = dayNumber(last.date);
    const length = end - dayNumber(first.date);
    base += first.value + counted.reduce((sum, flow) => sum + signedAmount(flow) * ((end - dayNumber(flow.date)) / length), 0);
  }
  if (!measured) return doubted ? "unsure" : null;
  return { gain, cashIn, included, ...(base > 0 && { gainPct: (gain / base) * 100 }) };
}

/**
 * Month-by-month return of the portfolio against the CDI. Each investment's valuations are taken
 * two by two; the gain between them is what the balance grew beyond the money that came in
 * (Modified Dietz: an application weighs by the days it was there), so applications and
 * redemptions are never profit. The periods of an investment are chained inside the month and the
 * investments are weighed by the balance they started the month with. A period belongs to the
 * month it ends in; a new investment is measured from its second valuation on. The CDI is before
 * taxes, so the gross balances are compared when both ends have them; a stretch with money going out
 * uses the net ones, because redemptions are recorded net of the tax withheld.
 */
export function monthlyReturns(valuations: readonly Valuation[], flows: readonly Flow[], rates: Rates): MonthlyReturn[] {
  type Slot = { weight: number; factor: number };
  const months = new Map<string, { slots: Map<string, Slot>; from: string; to: string }>();
  const byInvestment = groupBy(valuations);
  const flowsOf = groupBy(flows);

  for (const [id, list] of byInvestment) {
    for (const stretch of stretchesOf(list, flowsOf.get(id) ?? [])) {
      if (unsure(stretch)) continue;
      const { start, end } = stretch;
      const length = dayNumber(end.date) - dayNumber(start.date);
      let net = 0;
      let weighted = 0;
      let moneyOut = false;
      for (const flow of stretch.flows) {
        const signed = signedAmount(flow);
        moneyOut ||= signed < 0;
        net += signed;
        weighted += signed * ((dayNumber(end.date) - dayNumber(flow.date)) / length);
      }
      const beforeTaxes = !moneyOut && start.gross !== undefined && end.gross !== undefined;
      const [opening, closing] = beforeTaxes ? [start.gross!, end.gross!] : [start.value, end.value];
      const base = opening + weighted;
      const period = base > 0 ? (closing - opening - net) / base : null;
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
