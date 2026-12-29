import assert from "node:assert/strict";
import { test } from "node:test";
import { staleLabel } from "./totals.ts";

const money = (cents) => `R$ ${cents / 100}`;
const date = (day) => day;
const held = (extra) => ({ source: "pluggy", value: 1000, updatedOn: "2026-12-20", ...extra });

test("o total diz quanto é antigo e de quando é o valor mais velho", () => {
  assert.equal(staleLabel([
    held({ bankSilentSince: "2026-12-22" }),
    held({ bankSilentSince: "2026-12-28", updatedOn: "2026-12-10", value: 500 }),
    held(),
  ], money, date), "R$ 15 sem atualização desde 2026-12-10");
});

test("sem posição parada não há aviso", () => {
  assert.equal(staleLabel([held(), held({ source: "manual", bankSilentSince: null })], money, date), "");
});
