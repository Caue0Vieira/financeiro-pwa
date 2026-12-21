/** Public rate series the Worker keeps in `market_rates` (Banco Central SGS). */
export type RateRow = { series: "cdi" | "selic" | "ipca"; ref_date: string; value: number | string };

/** Daily CDI and Selic in % per day, by ISO date; IPCA in % per month, by YYYY-MM. */
export type Rates = { cdi: Map<string, number>; selic: Map<string, number>; ipca: Map<string, number> };

export const emptyRates = (): Rates => ({ cdi: new Map(), selic: new Map(), ipca: new Map() });

export function ratesFromRows(rows: readonly RateRow[]): Rates {
  const rates = emptyRates();
  for (const row of rows) {
    const value = Number(row.value);
    if (!Number.isFinite(value)) continue;
    if (row.series === "ipca") rates.ipca.set(row.ref_date.slice(0, 7), value);
    else rates[row.series].set(row.ref_date.slice(0, 10), value);
  }
  return rates;
}
