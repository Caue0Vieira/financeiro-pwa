/** How an investment yields, in words: "110% do CDI", "IPCA + 7,1% a.a.", "Pré 11,8% a.a.". */
const number = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

export function termsLabel(indexer: string | null | undefined, ratePct: number | null | undefined) {
  if (ratePct == null) return null;
  switch (indexer) {
    case "cdi": return ratePct > 20 ? `${number(ratePct)}% do CDI` : `CDI + ${number(ratePct)}% a.a.`;
    case "selic": return ratePct > 0 ? `Selic + ${number(ratePct)}% a.a.` : "Selic";
    case "ipca": return `IPCA + ${number(ratePct)}% a.a.`;
    case "prefixed": return `Pré ${number(ratePct)}% a.a.`;
    default: return null;
  }
}

/** A signed percentage with two decimals: "+1,12%". */
export const signedPercent = (value: number) =>
  `${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" })}%`;
