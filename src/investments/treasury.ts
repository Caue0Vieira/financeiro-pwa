/**
 * Tesouro Direto marked to market: what the bond is worth if sold today, from the public price
 * the Treasury publishes every business day (Tesouro Transparente, no key). On the curve it is
 * what the bond pays if held to maturity; to market it can be lower or higher. The portfolio uses
 * the market value because that is the money that exists today.
 *
 * Ported from Carteirada (MIT): src/tesouro.py (_tipo, achar_titulo, valor_a_mercado, gravar_csv).
 * See THIRD_PARTY_NOTICES.md.
 */

export const treasuryCsvUrl =
  "https://www.tesourotransparente.gov.br/ckan/dataset/df56aa42-484a-4a59-8184-7676580c81e3/resource/" +
  "796d2059-14e9-44e3-80c9-2d9e30b405c1/download/PrecoTaxaTesouroDireto.csv";

export type TreasuryPrice = {
  bond: string;
  matures_on: string;
  ref_date: string;
  buy_pu: number | null;
  sell_pu: number | null;
  sell_rate: number | null;
};

const decimal = (text: string | undefined) => {
  const value = (text ?? "").trim();
  if (!value) return null;
  const parsed = Number(value.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
};
const isoFromBr = (text: string) => {
  const [day, month, year] = text.trim().split("/");
  return year && month && day ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}` : "";
};

/**
 * Rows of the Treasury's CSV (newest day first, `;` separated, decimal comma). The file has every
 * day since 2002 and weighs ~15 MB, so the Worker reads only its beginning: `text` may end in the
 * middle of a line (that last line is dropped), and `days` keeps only the newest dates.
 */
export function parseTreasuryCsv(text: string, days = 2): TreasuryPrice[] {
  const lines = text.split(/\r?\n/);
  const header = lines.shift()?.split(";").map((name) => name.trim().toLowerCase()) ?? [];
  const at = (name: string) => header.indexOf(name);
  const columns = {
    bond: at("tipo titulo"), matures: at("data vencimento"), base: at("data base"),
    buyRate: at("taxa compra manha"), sellRate: at("taxa venda manha"), buyPu: at("pu compra manha"), sellPu: at("pu venda manha"),
  };
  if (Object.values(columns).some((index) => index < 0)) return [];
  if (!/\r?\n$/.test(text)) lines.pop();
  const rows: TreasuryPrice[] = [];
  const dates = new Set<string>();
  for (const line of lines) {
    const cells = line.split(";");
    if (cells.length < header.length) continue;
    const refDate = isoFromBr(cells[columns.base]);
    const maturesOn = isoFromBr(cells[columns.matures]);
    const bond = cells[columns.bond].trim();
    if (!bond || !refDate || !maturesOn) continue;
    dates.add(refDate);
    if (dates.size > days) break;
    rows.push({
      bond, matures_on: maturesOn, ref_date: refDate,
      buy_pu: decimal(cells[columns.buyPu]), sell_pu: decimal(cells[columns.sellPu]), sell_rate: decimal(cells[columns.sellRate]),
    });
  }
  return rows;
}

const ipca = "Tesouro IPCA+";
const ipcaCoupons = "Tesouro IPCA+ com Juros Semestrais";
const prefixed = "Tesouro Prefixado";
const prefixedCoupons = "Tesouro Prefixado com Juros Semestrais";

/** Bond family from the name the institution reports. Without "juros semestrais" it is the Principal one (the usual for individuals). */
function bondFamily(name: string, indexer: string | null | undefined) {
  const text = name.toUpperCase();
  const coupons = text.includes("SEMESTR") || text.includes("NTN-F") || (text.includes("NTN-B") && !text.includes("PRINCIPAL"));
  if (text.includes("RENDA+") || text.includes("APOSENTADORIA")) return "Tesouro Renda+ Aposentadoria Extra";
  if (text.includes("EDUCA")) return "Tesouro Educa+";
  if (text.includes("IGPM") || text.includes("IGP-M")) return "Tesouro IGPM+ com Juros Semestrais";
  if (text.includes("SELIC") || indexer === "selic") return "Tesouro Selic";
  if (text.includes("IPCA") || indexer === "ipca") return coupons ? ipcaCoupons : ipca;
  if (text.includes("PREFIX") || text.includes("LTN") || coupons || indexer === "prefixed") return coupons ? prefixedCoupons : prefixed;
  return null;
}

export const isTreasury = (name: string, subtype?: string | null) =>
  subtype === "TREASURY" || name.toUpperCase().includes("TESOURO");

/** The Treasury bond (family and maturity) behind an investment, or null when it can't be told. */
export function findBond(prices: readonly TreasuryPrice[], name: string, indexer: string | null | undefined, maturesOn: string | null | undefined) {
  const family = bondFamily(name, indexer);
  if (!family) return null;
  const maturities = [...new Set(prices.filter((price) => price.bond === family).map((price) => price.matures_on))];
  const due = maturesOn?.slice(0, 10) ?? "";
  if (maturities.includes(due)) return { bond: family, matures_on: due };
  // Only the year in the name ("Tesouro IPCA+ 2035") or an approximate maturity: valid when one bond has that year.
  const year = /^\d{4}-\d{2}-\d{2}$/.test(due) ? due.slice(0, 4) : /\b(20\d{2})\b/.exec(name)?.[1] ?? "";
  const sameYear = maturities.filter((date) => date.slice(0, 4) === year);
  return sameYear.length === 1 ? { bond: family, matures_on: sameYear[0] } : null;
}

/** Latest sell price (what the Treasury pays on an early redemption) of a bond on or before `day`. */
export function latestSellPrice(prices: readonly TreasuryPrice[], bond: { bond: string; matures_on: string }, day: string) {
  let best: TreasuryPrice | null = null;
  for (const price of prices) {
    if (price.bond !== bond.bond || price.matures_on !== bond.matures_on || !price.sell_pu || price.sell_pu <= 0) continue;
    if (price.ref_date <= day && (!best || price.ref_date > best.ref_date)) best = price;
  }
  return best;
}

/** Market value of `quantity` bonds today (in reais), or null when there is no price for them. */
export function treasuryMarketValue(
  prices: readonly TreasuryPrice[],
  holding: { name: string; indexer?: string | null; maturesOn?: string | null; quantity: number },
  today: string,
) {
  const bond = findBond(prices, holding.name, holding.indexer, holding.maturesOn);
  if (!bond || !(holding.quantity > 0) || (holding.maturesOn && holding.maturesOn.slice(0, 10) <= today)) return null;
  const price = latestSellPrice(prices, bond, today);
  return price ? { value: holding.quantity * price.sell_pu!, price: price.sell_pu!, priceDate: price.ref_date, rate: price.sell_rate, bond } : null;
}
