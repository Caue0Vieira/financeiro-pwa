import assert from "node:assert/strict";
import { test } from "node:test";
import { investmentMarket, priceRisk } from "./assistantMarket.ts";

test("market tool selection sends only validated identifiers to the provider", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push(String(url));
    assert.equal(init.redirect, "error");
    return Response.json({ results: [{
      symbol: "VALE3", currency: "BRL", regularMarketPrice: 50, regularMarketTime: "2026-12-03T20:00:00Z",
      historicalDataPrice: [],
    }] });
  };
  assert.deepEqual(await investmentMarket("Quanto tem na minha conta?", undefined, "test", fetcher), []);
  const [quote] = await investmentMarket("Quanto está VALE3? Meu saldo privado é 12345.", undefined, "test", fetcher);
  assert.equal(quote.price, 50);
  assert.equal(quote.asOf, "2026-12-03T20:00:00Z");
  assert.deepEqual(calls, ["https://brapi.dev/api/quote/VALE3?range=3mo&interval=1d"]);
});

test("adjusted quotes use ordered distinct dates and measure drawdown from the running peak", () => {
  const rows = [100, 110, 120, 90, 92, 95, 100, 103, 105, 110].map((adjustedClose, index) =>
    ({ date: 1750000000 + index * 86400, adjustedClose, close: 999 }));
  const risk = priceRisk([...rows].reverse());
  assert.equal(risk.adjustedReturnPct, 10);
  assert.equal(risk.maxDrawdownPct, -25);
  assert.equal(risk.sessions, 10);
  assert.equal(priceRisk(rows.slice(0, 3)), undefined);
});

test("unavailable providers produce a data gap and fund and treasury requests are independent", async () => {
  const [fund, treasury] = await investmentMarket("compare fundo 42.730.834/0001-00 com taxa Tesouro Selic", undefined, undefined,
    async () => new Response("", { status: 403 }));
  assert.match(fund.status, /indisponíveis/);
  assert.equal(fund.cnpj, "42730834000100");
  assert.equal(treasury.source, "brapi/Tesouro Direto");
});
