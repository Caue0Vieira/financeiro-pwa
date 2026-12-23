import assert from "node:assert/strict";
import test from "node:test";
import { springAt } from "./screens.ts";

test("a mola sai de onde o dedo soltou e assenta na tela escolhida", () => {
  assert.equal(springAt(0, 0.4, 1, 0), 0.4);
  assert.ok(Math.abs(springAt(0.45, 0.4, 1, 0) - 1) < 0.001);
  assert.ok(Math.abs(springAt(0.45, 0.4, 0, 0)) < 0.001);
  assert.ok(springAt(0.03, 0.4, 1, 4) > springAt(0.03, 0.4, 1, 0), "soltar com impulso anda mais");
});
