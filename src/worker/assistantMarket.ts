const tickerPattern = /\b[A-Z]{4}\d{1,2}\b/gi;

export function requestedTickers(question: string, recentQuestion?: string) {
  const current = question.match(tickerPattern) ?? [];
  const followUp = recentQuestion && /^(?:e|por que|pq|quanto|qual)\b/i.test(question.trim());
  return [...new Set((current.length ? current : followUp ? recentQuestion.match(tickerPattern) ?? [] : [])
    .filter((value) => !/^IPCA\d/i.test(value)).map((value) => value.toUpperCase()))].slice(0, 3);
}

export function directQuote(question: string, facts: readonly object[]) {
  const words = question.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
  if (!/^(?:qual (?:e )?(?:a cotacao|o preco)(?: d[eo])?|cotacao(?: d[eo])?|preco(?: d[eo])?|quanto (?:vale|custa|esta))\s+[a-z]{4}\d{1,2}(?: hoje)?[.!?]*$/.test(words)) return undefined;
  const [quote] = facts as { symbol?: string; source?: string; asOf?: string; currency?: string; price?: number; status?: string }[];
  if (!quote?.symbol) return undefined;
  if (quote.price === undefined || !quote.asOf || quote.currency !== "BRL")
    return `Não consegui obter uma cotação confirmada para ${quote.symbol}. Fonte consultada: brapi.`;
  const price = quote.price.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const date = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })
    .format(new Date(quote.asOf));
  return `${quote.symbol}: ${price} na cotação de ${date} (horário de Brasília). Fonte: brapi.`;
}

const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;

export function priceRisk(history: unknown) {
  if (!Array.isArray(history)) return undefined;
  const series = new Map<number, number>();
  for (const row of history) {
    const date = number(row?.date);
    const adjusted = number(row?.adjustedClose);
    if (date && date > 0 && date < 4_102_444_800 && adjusted && adjusted > 0) series.set(date, adjusted);
  }
  const points = [...series].sort(([left], [right]) => left - right);
  if (points.length < 10) return undefined;
  let peak = points[0][1];
  let drawdown = 0;
  for (const [, close] of points) {
    peak = Math.max(peak, close);
    drawdown = Math.min(drawdown, close / peak - 1);
  }
  const latest = points.at(-1)!;
  return {
    from: new Date(points[0][0] * 1000).toISOString().slice(0, 10),
    to: new Date(latest[0] * 1000).toISOString().slice(0, 10),
    sessions: points.length,
    adjustedReturnPct: +((latest[1] / points[0][1] - 1) * 100).toFixed(2),
    maxDrawdownPct: +(drawdown * 100).toFixed(2),
  };
}

const marketCache = new Map<string, { expires: number; facts: object }>();

async function brapi(path: string, query: Record<string, string>, token: string | undefined, fetcher: typeof fetch) {
  const url = new URL(path, "https://brapi.dev");
  url.search = new URLSearchParams(query).toString();
  const response = await fetcher(url, {
    ...(token && { headers: { authorization: "Bearer " + token } }),
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  });
  if (!response.ok) throw new Error("Dados indisponíveis");
  return await response.json() as Record<string, unknown>;
}

export async function marketFacts(tickers: readonly string[], token?: string, fetcher = fetch, detailed = false) {
  return Promise.all(tickers.map(async (symbol) => {
    const key = symbol + ":" + detailed + ":" + Boolean(token);
    const cached = marketCache.get(key);
    if (cached && cached.expires > Date.now()) return cached.facts;
    try {
      if (!/^[A-Z]{4}\d{1,2}$/.test(symbol)) return { symbol, status: "ticker inválido" };
      const query = { range: detailed ? "1y" : "3mo", interval: "1d" };
      const payload = await brapi("/api/quote/" + symbol, query, token, fetcher);
      const row = records(payload.results).find((item) => item.symbol === symbol);
      if (!row || typeof row.regularMarketTime !== "string" || !Number.isFinite(Date.parse(row.regularMarketTime))) {
        return { symbol, status: "cotação sem data confirmada", source: "brapi" };
      }
      const facts = {
        symbol, source: "brapi", asOf: row.regularMarketTime, currency: row.currency === "BRL" ? "BRL" : undefined,
        price: number(row.regularMarketPrice), changePct: number(row.regularMarketChangePercent),
        priceEarnings: number(row.priceEarnings), earningsPerShare: number(row.earningsPerShare),
        adjustedHistory: priceRisk(row.historicalDataPrice),
      };
      if (marketCache.size >= 128) marketCache.delete(marketCache.keys().next().value!);
      marketCache.set(key, { expires: Date.now() + 10 * 60_000, facts });
      return facts;
    } catch {
      return { symbol, status: "dados indisponíveis", source: "brapi" };
    }
  }));
}

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((row) => row !== null && typeof row === "object" && !Array.isArray(row)) : [];
const calendarDate = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)
  ? value.slice(0, 10) : undefined;

export async function investmentMarket(question: string, previous: string | undefined, token?: string, fetcher = fetch, watchlist: unknown[] = []) {
  const words = question.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const explicit = requestedTickers(question, previous);
  const watching = /\b(?:lista de acompanhamento|minha lista|ativos que acompanho|watchlist)\b/.test(words);
  const tickers = explicit.length || !watching ? explicit
    : [...new Set(watchlist.filter((item): item is string => typeof item === "string" && /^[A-Z]{4}\d{1,2}$/.test(item)))].slice(0, 3);
  const cnpj = /\bfundos?\b/.test(words)
    ? question.match(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b|\b\d{14}\b/)?.[0].replace(/\D/g, "") : undefined;
  const treasury = /\btesouro\b/.test(words) && /\b(?:taxa|preco|cotac\w*|compar\w*|aport\w*|quanto|rende\w*)\b/.test(words);
  const discovery = !tickers.length && /\bacoes\b/.test(words) && /\b(?:queda|cairam|caindo|baratas)\b/.test(words);
  const jobs: Promise<object[]>[] = [];
  if (tickers.length) jobs.push(marketFacts(tickers, token, fetcher, /\b(?:longo prazo|anual|12 meses|um ano)\b/.test(words)));
  if (tickers.length && /\b(?:fundamentos?|lucro|divida|balanco|caixa|caiu|queda|vale a pena|longo prazo)\b/.test(words)) {
    jobs.push(brapi("/api/v2/stocks/financial-data", { symbols: tickers.join(","), period: "annual", mode: "history",
      startDate: String(new Date().getUTCFullYear() - 3) + "-01-01" }, token, fetcher).then((payload) =>
      records(payload.results).flatMap((row) => {
        if (typeof row.requestedSymbol !== "string" || row.requestedSymbol !== row.symbol || !tickers.includes(row.requestedSymbol)) return [];
        const periods = records(row.data)
          .map((period) => ({
            periodEnd: calendarDate(period.endDate), totalRevenue: number(period.totalRevenue),
            totalDebt: number(period.totalDebt), operatingCashFlow: number(period.operatingCashflow),
            freeCashFlow: number(period.freeCashflow), profitMarginFraction: number(period.profitMargins),
            earningsGrowthFraction: number(period.earningsGrowthAnnual),
          }))
          .filter((period) => period.periodEnd)
          .sort((left, right) => right.periodEnd!.localeCompare(left.periodEnd!)).slice(0, 2);
        return [{ symbol: row.symbol, source: "brapi/CVM", annualFundamentals: periods,
          status: periods.length ? undefined : "períodos contábeis indisponíveis" }];
      })).catch(() => [{ source: "brapi/CVM", status: "fundamentos indisponíveis" }]));
  }
  if (cnpj) jobs.push(brapi("/api/v2/funds/indicators", { cnpjs: cnpj }, token, fetcher).then((payload) => {
    const row = records(payload.funds ?? payload.results).find((item) => String(item.cnpj ?? "").replace(/\D/g, "") === cnpj);
    if (!row) return [{ cnpj, source: "brapi/CVM", status: "fundo sem dados" }];
    const data = row.data && typeof row.data === "object" ? row.data as Record<string, unknown> : row;
    return [{ cnpj, source: "brapi/CVM", asOf: calendarDate(data.asOfDate), navPerShare: number(data.navPerShare),
      return1mFraction: number(data.return1m), return12mFraction: number(data.return12m), totalFeePct: number(data.totalFeePercent) }];
  }).catch(() => [{ cnpj, source: "brapi/CVM", status: "dados indisponíveis" }]));
  const treasuryIndexer = /\bselic\b/.test(words) ? "selic" : /\bipca\b/.test(words) ? "ipca" :
    /\bprefixad\w*\b/.test(words) ? "prefixado" : undefined;
  if (treasury) jobs.push(brapi("/api/v2/treasury/list", { limit: "6", ...(treasuryIndexer && { indexer: treasuryIndexer }) }, token, fetcher).then((payload) =>
    records(payload.results).slice(0, 6).flatMap((row) => {
      if (typeof row.symbol !== "string" || !/^tesouro-[a-z0-9-]+$/.test(row.symbol)) return [];
      return [{ symbol: row.symbol, source: "brapi/Tesouro Direto", asOf: calendarDate(row.baseDate), maturity: calendarDate(row.maturityDate),
        buyPrice: number(row.buyPrice), buyRatePct: number(row.buyRate), rateType: row.indexer === "selic" ? "spread sobre Selic" :
          row.indexer === "ipca" ? "taxa real acima do IPCA" : row.indexer === "prefixado" ? "prefixada" : "confirmar indexador" }];
    })).then((facts) => facts.length ? facts : [{ source: "brapi/Tesouro Direto", status: "títulos indisponíveis" }])
    .catch(() => [{ source: "brapi/Tesouro Direto", status: "dados indisponíveis" }]));
  if (discovery) jobs.push(brapi("/api/quote/list", { type: "stock", sortBy: "change", sortOrder: "asc", limit: "5" }, token, fetcher)
    .then((payload) => {
      const candidates = records(payload.stocks).slice(0, 5).flatMap((row) => {
        const change = number(row.change);
        return typeof row.stock === "string" && /^[A-Z]{4}\d{1,2}$/.test(row.stock) && change !== undefined && change < 0
          ? [{ symbol: row.stock, dailyChangePct: change, close: number(row.close) }] : [];
      });
      return [{ source: "brapi", returnedAt: calendarDate(payload.requestedAt), candidates, screen: "Maiores quedas no dia, apenas triagem para análise" }];
    }).catch(() => [{ source: "brapi", status: "lista de quedas indisponível" }]));
  return (await Promise.all(jobs)).flat();
}
