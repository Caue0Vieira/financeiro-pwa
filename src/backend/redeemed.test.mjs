import assert from "node:assert/strict";
import { test } from "node:test";
import { investmentFromRow, noMarketData, redeemedRecently, withAnalysis } from "./investmentData.ts";

const row = (id, extra) => ({ id, name: id, closed: true, redeemed_undo: { redeemed_on: "2026-12-29" }, ...extra });

test("só o resgate confirmado nos últimos 7 dias pode voltar", () => {
  assert.deepEqual(redeemedRecently([
    row("hoje"),
    row("no-limite", { redeemed_undo: { redeemed_on: "2026-12-22" } }),
    row("velho", { redeemed_undo: { redeemed_on: "2026-12-21" } }),
    row("zerado-pelo-banco", { redeemed_undo: null }),
    row("aberto", { closed: false }),
  ], "2026-12-29").map(({ id }) => id), ["hoje", "no-limite"]);
});

test("posição que o banco parou de informar mostra o último valor, sem render na curva", () => {
  const position = { id: "1", name: "CDB fictício", institution: "Banco", contributed: 100000, value: 110000,
    updatedOn: "2026-01-05", source: "pluggy", indexer: "cdi", ratePct: 100, assetClass: "fixed_income" };
  const market = { ...noMarketData() };
  market.rates = { ...market.rates, cdi: new Map(Array.from({ length: 300 }, (_, i) => [new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10), 0.05])) };
  assert.ok(withAnalysis(position, market, "2026-09-01").value > 110000, "sem a marca, rende pela curva");
  assert.equal(withAnalysis({ ...position, bankSilentSince: "2026-02-01" }, market, "2026-09-01").value, 110000);
});

test("posição parada do Tesouro não muda com o preço do dia, com ou sem quantidade", () => {
  const bond = { id: "2", name: "Tesouro Selic 2029", institution: "Banco", contributed: 100000, value: 110000,
    updatedOn: "2026-01-05", source: "pluggy", indexer: "selic", ratePct: 100, assetClass: "fixed_income", maturesOn: "2029-03-01", quantity: 1 };
  const market = { ...noMarketData(), treasury: [{ bond: "Tesouro Selic", matures_on: "2029-03-01", ref_date: "2026-08-31", sell_pu: 1200, sell_rate: 0 }] };
  assert.equal(withAnalysis(bond, market, "2026-09-01").value, 120000, "sem a marca, segue o preço do Tesouro");
  const silent = { ...bond, bankSilentSince: "2026-02-01" };
  assert.equal(withAnalysis(silent, market, "2026-09-01").value, 110000);
  // The recovery leaves the quantity empty.
  const empty = investmentFromRow({ id: "3", name: bond.name, contributed_cents: 100000, value_cents: 110000, as_of: "2026-01-05",
    source: "pluggy", asset_class: "fixed_income", matures_on: "2029-03-01", quantity: null });
  assert.equal("quantity" in empty, false);
  assert.equal(withAnalysis(empty, market, "2026-09-01").value, 110000);
});
