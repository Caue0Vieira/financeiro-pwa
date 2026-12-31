import assert from "node:assert/strict";
import { test } from "node:test";
import { lastPanelKey, forgetLastPanel, saveLastPanel } from "./lastPanel.ts";
import { watchWrites } from "./writes.ts";
import { heldUpdates } from "../update.ts";

const names = {
  mutate: null, confirmImport: null, saveProfile: null,
  bankConnections: ["sync", "register", "remove"],
  summaries: ["dismiss", "generate"],
  subscriptions: ["decide"],
  receipts: ["add", "remove"],
  bankNumbers: ["acceptMatch", "rejectMatch", "confirmClosingDay", "syncBank"],
};

/** A service whose every write records its name, and a read that must be left alone. */
function fake(log, fails = false) {
  const write = (name) => async (...args) => {
    log.push([name, ...args]);
    if (fails) throw new Error("caiu no meio");
    return name;
  };
  const service = { dashboard: async () => "painel" };
  for (const [key, methods] of Object.entries(names)) {
    service[key] = methods ? Object.fromEntries(methods.map((method) => [method, write(`${key}.${method}`)])) : write(key);
  }
  return service;
}
const each = (service) => Object.entries(names).flatMap(([key, methods]) =>
  methods ? methods.map((method) => [`${key}.${method}`, service[key][method]]) : [[key, service[key]]]);

test("toda gravação avisa antes e depois, repassando argumentos e resposta", async () => {
  const log = [];
  const watched = watchWrites(fake(log), () => log.push("gravou"));
  for (const [name, write] of each(watched)) {
    log.length = 0;
    assert.equal(await write(name, 2), name);
    assert.deepEqual(log, ["gravou", [name, name, 2], "gravou"], name);
  }
  log.length = 0;
  assert.equal(await watched.dashboard(), "painel");
  assert.deepEqual(log, []);
});

test("avisa também quando a gravação falha no meio", async () => {
  let warned = 0;
  const watched = watchWrites(fake([], true), () => warned++);
  for (const [name, write] of each(watched)) {
    warned = 0;
    await assert.rejects(write(), /caiu no meio/, name);
    assert.equal(warned, 2, name);
  }
});

test("gravar com outro mês na tela apaga o painel guardado", async () => {
  const map = new Map();
  const store = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
  saveLastPanel(store, "conta-a", { month: "2026-12", profile: { name: "Pessoa Fictícia" } });
  const watched = watchWrites(fake([]), () => forgetLastPanel(store));
  await watched.mutate({ type: "entry" });
  assert.equal(store.getItem(lastPanelKey), null);
});

test("cada conta recebe sua própria cópia do que guarda sobre cobranças", () => {
  const service = { ...fake([]), charges: { load: async () => null, answer: async () => {} } };
  const watched = watchWrites(service, () => {});
  assert.notEqual(watched.charges, service.charges);
  assert.notEqual(watchWrites(service, () => {}).charges, watched.charges);
  assert.equal(watched.charges.load, service.charges.load);
});

test("uma gravação segura a atualização do app até terminar, mesmo quando falha", async () => {
  for (const fails of [false, true]) {
    let finish;
    const service = { ...fake([]), mutate: () => new Promise((resolve, reject) => { finish = fails ? () => reject(new Error("caiu")) : resolve; }) };
    const before = heldUpdates();
    const saving = watchWrites(service, () => {}).mutate().catch(() => {});
    assert.equal(heldUpdates(), before + 1);
    finish();
    await saving;
    assert.equal(heldUpdates(), before);
  }
});
