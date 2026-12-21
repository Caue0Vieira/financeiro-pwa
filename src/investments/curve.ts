/**
 * Fixed income on the curve: how much money grows from an application date to a later date at
 * the contracted rate, using the daily CDI/Selic and monthly IPCA that were actually published.
 * Open Finance reports the contracted rate but not what the asset yielded (the profit fields
 * come back null), so the app works it out here.
 *
 * Ported from Carteirada (MIT): src/renda_fixa.py (marcar_na_curva_por_competencia,
 * calcular_taxa_efetiva_aa, aliquota_ir_regressiva, imposto_no_resgate). See THIRD_PARTY_NOTICES.md.
 */
import { businessDaysBetween, dayNumber, interestDays, isoFromDay } from "./calendar.ts";
import type { Rates } from "./rates.ts";

export type Indexer = "cdi" | "selic" | "ipca" | "prefixed";

export type CurveResult = {
  /** Gross growth of 1 real applied on `from`, up to `to`. */
  factor: number;
  /** Days paid by a published rate, and days that repeated the last known one (the newest, which the Bank publishes the next day). */
  observed: number;
  estimated: number;
};

type Daily = Map<string, number>;

/**
 * Multiplies the day factors of `days`. A day without a published rate repeats the last known
 * one; days before the first known rate take that first one (counted as estimated).
 */
function accrue(series: Daily, days: string[], dayFactor: (percent: number) => number): CurveResult | null {
  if (!series.size) return null;
  const first = [...series.keys()].sort()[0];
  let last = series.get(first)!;
  let factor = 1;
  let observed = 0;
  let estimated = 0;
  for (const day of days) {
    const value = series.get(day);
    if (value === undefined) estimated++;
    else {
      last = value;
      observed++;
    }
    factor *= dayFactor(last);
  }
  return { factor, observed, estimated };
}

/**
 * Growth of 1 from `from` to `to` (ISO dates) at `ratePct`:
 * - cdi: above 20 is a percentage of the CDI (110 = 110% of CDI), otherwise CDI + that spread a.a.;
 * - selic: Selic + spread a.a.;
 * - ipca: monthly IPCA (pro rata by business days) plus the real rate a.a.;
 * - prefixed: the rate a.a. over 252 business days.
 * Returns null when the series that the indexer needs has no data at all.
 */
export function curveFactor(indexer: Indexer, ratePct: number, from: string, to: string, rates: Rates): CurveResult | null {
  if (dayNumber(to) <= dayNumber(from)) return { factor: 1, observed: 0, estimated: 0 };
  const rate = Math.max(0, ratePct);
  if (indexer === "prefixed") {
    const du = businessDaysBetween(from, to);
    return { factor: (1 + rate / 100) ** (du / 252), observed: du, estimated: 0 };
  }
  const days = interestDays(from, to);
  if (indexer === "selic") {
    const spread = (1 + rate / 100) ** (1 / 252);
    return accrue(rates.selic, days, (value) => (1 + value / 100) * spread);
  }
  if (indexer === "cdi") {
    const share = rate > 20 ? rate / 100 : 1;
    const spread = rate > 20 ? 1 : (1 + rate / 100) ** (1 / 252);
    return accrue(rates.cdi, days, (value) => (1 + (value / 100) * share) * spread);
  }
  return ipcaFactor(rate, from, to, rates);
}

/** Months of IPCA enter in proportion to the business days the money was invested in each. */
function ipcaFactor(rate: number, from: string, to: string, rates: Rates): CurveResult | null {
  if (!rates.ipca.size) return null;
  const known = [...rates.ipca.keys()].sort();
  let last = rates.ipca.get(known[0])!;
  let inflation = 1;
  let observed = 0;
  let estimated = 0;
  const start = new Date(dayNumber(from) * 86_400_000);
  let year = start.getUTCFullYear();
  let month = start.getUTCMonth();
  const end = dayNumber(to);
  for (;;) {
    const monthStart = dayNumber(`${year}-${String(month + 1).padStart(2, "0")}-01`);
    if (monthStart > end) break;
    const next = dayNumber(`${month === 11 ? year + 1 : year}-${String(((month + 1) % 12) + 1).padStart(2, "0")}-01`);
    const inMonth = businessDaysBetween(isoFromDay(monthStart - 1), isoFromDay(next - 1));
    const lo = Math.max(monthStart, dayNumber(from));
    const hi = Math.min(next, end);
    const invested = hi > lo ? interestDays(isoFromDay(lo), isoFromDay(hi)).length : 0;
    const value = rates.ipca.get(`${year}-${String(month + 1).padStart(2, "0")}`);
    if (value === undefined) estimated++;
    else {
      last = value;
      observed++;
    }
    if (inMonth && invested) inflation *= (1 + last / 100) ** (invested / inMonth);
    if (month === 11) {
      year++;
      month = 0;
    } else month++;
  }
  return { factor: inflation * (1 + rate / 100) ** (businessDaysBetween(from, to) / 252), observed, estimated };
}

/** CDI accumulated between two dates, as a percentage; null without CDI data. */
export function cdiReturn(from: string, to: string, rates: Rates): number | null {
  const result = accrue(rates.cdi, interestDays(from, to), (value) => 1 + value / 100);
  return result && result.observed > 0 ? (result.factor - 1) * 100 : null;
}

/** Regressive income tax on fixed income by calendar days since the application (Lei 11.033/2004, art. 1º). */
export function incomeTaxRate(days: number) {
  if (days <= 180) return 0.225;
  if (days <= 360) return 0.2;
  if (days <= 720) return 0.175;
  return 0.15;
}

/** IOF on the gain of a redemption before the 30th day, in % of the gain, by day 1 to 29. */
const iofTable = [96, 93, 90, 86, 83, 80, 76, 73, 70, 66, 63, 60, 56, 53, 50, 46, 43, 40, 36, 33, 30, 26, 23, 20, 16, 13, 10, 6, 3];

/** LCI, LCA, LCD, LIG, CRI, CRA, CPR, incentivized debentures and savings are exempt for individuals. */
const exempt = /\b(LCI|LCA|LCD|LIG|CRI|CRA|CPR|POUPAN[CÇ]A|INCENTIVAD[AO]|DEB(\.|ENTURE)?\s*INC(ENT)?)\b/i;
export const isTaxExempt = (...texts: (string | null | undefined)[]) => texts.some((text) => exempt.test(text ?? ""));

/** IOF and income tax that would be withheld redeeming today (IOF first, then IR on what is left). */
export function taxOnRedemption(gain: number, days: number, taxExempt = false) {
  const base = Math.max(0, gain);
  const wholeDays = Math.max(0, Math.floor(days));
  const iofPct = wholeDays >= 1 && wholeDays <= 29 ? iofTable[wholeDays - 1] : wholeDays === 0 ? 100 : 0;
  const iof = (base * iofPct) / 100;
  const irRate = taxExempt ? 0 : incomeTaxRate(wholeDays);
  return { iof, ir: (base - iof) * irRate, irRate };
}
