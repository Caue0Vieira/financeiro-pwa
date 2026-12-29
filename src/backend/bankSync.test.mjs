import assert from "node:assert/strict";
import { test } from "node:test";
import { syncBanks } from "./bankSync.ts";

const banks = [
  { itemId: "a", bank: "Banco A" },
  { itemId: "b", bank: "Banco B" },
  { itemId: "c", bank: "Banco C" },
];
const later = (ms, value) => new Promise((resolve) => setTimeout(resolve, ms, value));

test("os bancos sincronizam juntos, não um depois do outro", async () => {
  let running = 0, most = 0;
  const result = await syncBanks(banks, async () => {
    most = Math.max(most, ++running);
    await later(20);
    running--;
    return { inserted: 2 };
  });
  assert.equal(most, 3);
  assert.deepEqual(result, { inserted: 6 });
});

test("o limite de bancos ao mesmo tempo é respeitado e todos entram", async () => {
  let running = 0, most = 0;
  const seen = [];
  await syncBanks(banks, async (itemId) => {
    most = Math.max(most, ++running);
    await later(5);
    running--;
    seen.push(itemId);
    return { inserted: 0 };
  }, undefined, 2);
  assert.equal(most, 2);
  assert.deepEqual(seen.sort(), ["a", "b", "c"]);
});

test("um banco que falha não derruba os outros, e o erro diz só qual falhou", async () => {
  const done = [];
  await assert.rejects(syncBanks(banks, async (itemId) => {
    if (itemId === "a") throw new Error("banco fora do ar");
    await later(10);
    done.push(itemId);
    return { inserted: 3, ...(itemId === "c" && { warning: "sem investimentos" }) };
  }), { message: "6 lançamento(s) novo(s). Não foi possível sincronizar Banco A: banco fora do ar; Banco C: sem investimentos" });
  assert.deepEqual(done.sort(), ["b", "c"]);
});

test("os avisos saem na ordem das conexões, mesmo que o último responda primeiro", async () => {
  const wait = { a: 20, b: 10, c: 1 };
  const result = await syncBanks(banks, (itemId) => later(wait[itemId], { inserted: 0, warning: `aviso ${itemId}` }));
  assert.equal(result.warning, "Banco A: aviso a Banco B: aviso b Banco C: aviso c");
});

test("o andamento passa por fila, sincronizando e pronto ou falhou, banco a banco", async () => {
  const snapshots = [];
  await syncBanks(banks.slice(0, 2), async (itemId) => {
    await later(itemId === "a" ? 15 : 5);
    if (itemId === "b") throw new Error("x");
    return { inserted: 1 };
  }, (steps) => snapshots.push(steps.map((step) => step.status).join(",")), 1).catch(() => {});
  assert.deepEqual(snapshots, ["waiting,waiting", "syncing,waiting", "done,waiting", "done,syncing", "done,failed"]);
});

test("sem banco conectado não há o que fazer", async () => {
  assert.deepEqual(await syncBanks([], () => assert.fail("não devia chamar")), { inserted: 0 });
});
