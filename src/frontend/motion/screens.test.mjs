import assert from "node:assert/strict";
import test from "node:test";
import { redirected, springAt } from "./screens.ts";

test("a mola sai de onde o dedo soltou e assenta na tela escolhida", () => {
  assert.equal(springAt(0, 0.4, 1, 0), 0.4);
  assert.ok(Math.abs(springAt(0.45, 0.4, 1, 0) - 1) < 0.001);
  assert.ok(Math.abs(springAt(0.45, 0.4, 0, 0)) < 0.001);
  assert.ok(springAt(0.03, 0.4, 1, 4) > springAt(0.03, 0.4, 1, 0), "soltar com impulso anda mais");
});

test("trocar de destino no meio não move o que está na tela", () => {
  const inicio = new Map([["home", 0], ["analytics", 1]]);
  const metas = redirected(inicio, 0.4, "goals", 1);
  assert.deepEqual([...metas], [["home", 0], ["analytics", 1], ["goals", 2]]);
  assert.deepEqual([...redirected(metas, 0.6, "home", -1)], [["home", 0], ["analytics", 1]], "voltar usa a tela que já está lá");
  assert.deepEqual([...redirected(metas, 1.5, "profile", 1)], [["analytics", 1], ["goals", 2], ["profile", 3]], "quem já saiu vai embora");
  assert.deepEqual([...redirected(metas, 0.5, "profile", -1)], [["home", 0], ["analytics", 1], ["profile", -1]]);
  assert.deepEqual([...redirected(inicio, 0, "goals", 1)], [["home", 0], ["goals", 1]], "tela que nem apareceu cede o lugar");
  assert.deepEqual([...redirected(inicio, 0, "profile", -1, "analytics")], [["home", 0], ["analytics", 1], ["profile", -1]]);
});
