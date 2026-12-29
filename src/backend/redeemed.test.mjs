import assert from "node:assert/strict";
import { test } from "node:test";
import { redemptionsOf } from "./redeemed.ts";
import { withAnalysis, noMarketData } from "./investmentData.ts";

const row = (id, redeemed_on, extra) => ({ id, name: `CDB ${id}`, closed: true, redeemed_undo: redeemed_on && { redeemed_on }, ...extra });

test("só volta atrás o que foi marcado como resgatado nos últimos 7 dias", () => {
  const rows = [
    row("hoje", "2026-12-29"),
    row("limite", "2026-12-22"),
    row("velho", "2026-12-21"),
    row("do-banco", null),
    row("reaberto", "2026-12-29", { closed: false }),
  ];
  assert.deepEqual(redemptionsOf(rows, "2026-12-29"), {
    redeemedInvestments: [{ id: "hoje", name: "CDB hoje" }, { id: "limite", name: "CDB limite" }],
  });
  assert.deepEqual(redemptionsOf([row("velho", "2026-12-01")], "2026-12-29"), {});
});

test("posição que o banco parou de informar fica no último valor, sem estimativa por cima", () => {
  const rates = [{ index: "cdi", date: "2026-12-11", value: 0.05 }, { index: "cdi", date: "2026-12-14", value: 0.05 }];
  const held = {
    id: "a", name: "CDB fictício", institution: "Banco Exemplo", source: "pluggy", assetClass: "fixed_income",
    indexer: "cdi", ratePct: 100, value: 500000, contributed: 450000, updatedOn: "2026-12-10",
  };
  const silent = withAnalysis({ ...held, bankSilentSince: "2026-12-12" }, { ...noMarketData(), rates }, "2026-12-29");
  assert.equal(silent.value, 500000);
  assert.equal(silent.analysis.value, 500000);
  assert.equal(silent.analysis.estimated, false);
});
