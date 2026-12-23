import assert from "node:assert/strict";
import { test } from "node:test";
import { forgetDevice, nixHistoryPrefix } from "./signOut.ts";

function memoryStorage(entries) {
  const map = new Map(Object.entries(entries));
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (key) => map.delete(key),
    keys: () => [...map.keys()],
  };
}

const device = (calls, { server } = {}) => ({
  subscription: async () => ({ endpoint: "https://push.example/x", unsubscribe: async () => { calls.push("unsubscribe"); return true; } }),
  removeSubscription: async (endpoint) => { calls.push(`server ${endpoint}`); if (server) await server(); },
});

test("ao sair, o histórico do Nix de todas as contas some do aparelho e o resto fica", async () => {
  const storage = memoryStorage({ [`${nixHistoryPrefix}:conta-a`]: "[]", [`${nixHistoryPrefix}:demo`]: "[]", [nixHistoryPrefix]: "[]", "finance-theme": "dark" });
  await forgetDevice({ storage });
  assert.deepEqual(storage.keys(), ["finance-theme"]);
});

test("ao sair, apaga a inscrição de push no servidor e depois no navegador", async () => {
  const calls = [];
  await forgetDevice(device(calls));
  assert.deepEqual(calls, ["server https://push.example/x", "unsubscribe"]);
});

test("sem rede, o sair termina e o navegador cancela a inscrição mesmo assim", async () => {
  const calls = [];
  await forgetDevice(device(calls, { server: async () => { throw new TypeError("Failed to fetch"); } }));
  assert.deepEqual(calls, ["server https://push.example/x", "unsubscribe"]);
});

test("servidor que não responde não prende o sair", async () => {
  const calls = [];
  const started = Date.now();
  await forgetDevice({ ...device(calls, { server: () => new Promise(() => {}) }), timeoutMs: 50 });
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(calls, ["server https://push.example/x", "unsubscribe"]);
});

test("aparelho sem push nem localStorage: nada quebra", async () => {
  await forgetDevice({ storage: null, subscription: async () => null });
  await forgetDevice({ storage: { get length() { throw new Error("blocked"); } } });
});
