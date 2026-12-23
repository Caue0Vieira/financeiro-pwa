import assert from "node:assert/strict";
import { test } from "node:test";
import { netWorth, netWorthSeries, pointTotal } from "./netWorth.ts";

const card = (over) => ({ id: "c", name: "Cartão", dueDay: 1, closingDay: 1, connected: true, billBalance: 10000, ...over });

test("adds accounts and investments and takes off what the cards owe", () => {
  assert.deepEqual(netWorth({ accounts: [{ id: "a", name: "A", balance: 50000 }, { id: "b", name: "B", balance: -2000 }], cards: [card()], invested: 100000 }),
    { total: 138000, accounts: 48000, investments: 100000, cards: 10000, leftOut: [] });
});

test("cards without a live connection stay out and are named; archived ones are ignored", () => {
  const value = netWorth({
    accounts: [{ id: "a", name: "A", balance: 50000 }], invested: 0,
    cards: [card({ name: "Parado", connected: false }), card({ name: "Sem valor", billBalance: undefined }), card({ archived: true })],
  });
  assert.equal(value.total, 50000);
  assert.deepEqual(value.leftOut, ["Parado", "Sem valor"]);
});

test("nothing known means no total instead of zero", () => {
  assert.equal(netWorth({ accounts: [{ id: "a", name: "A" }], cards: [card({ connected: false })], invested: 0 }), null);
  assert.equal(netWorth({ accounts: [{ id: "a", name: "A", balance: 0 }], cards: [], invested: 0 }).total, 0);
});

test("the series ends in the value on screen, not in the one stored today", () => {
  const now = netWorth({ accounts: [{ id: "a", name: "A", balance: 700 }], cards: [], invested: 0 });
  const day = (date, accounts) => ({ date, accounts, investments: 0, cards: 0 });
  const series = netWorthSeries([day("2026-12-22", 200), day("2026-12-23", 300), day("2026-11-01", 100)], now, "2026-12-23");
  assert.deepEqual(series.map(({ date }) => date), ["2026-11-01", "2026-12-22", "2026-12-23"]);
  assert.equal(pointTotal(series.at(-1)), 700);
  assert.equal(netWorthSeries([day("2026-11-01", 100)], now, "2026-12-23", "2026-12-01").length, 1);
});
