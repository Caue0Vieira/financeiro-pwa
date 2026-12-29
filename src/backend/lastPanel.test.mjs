import assert from "node:assert/strict";
import { test } from "node:test";
import { forgetLastPanel, lastPanelKey, readLastPanel, saveLastPanel } from "./lastPanel.ts";
import { readStoredSession, sessionKeyFor } from "./storedSession.ts";
import { updatedAtLabel } from "../frontend/updatedAt.ts";

function memoryStorage(entries = {}) {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    text: () => [...map.values()].join(" "),
  };
}

const panel = { month: "2026-12", profile: { name: "Pessoa Fictícia", avatarUrl: "https://example.test/foto?token=x" }, toPay: 12345 };

test("o painel guardado volta para a mesma conta, sem o endereço assinado da foto", () => {
  const store = memoryStorage();
  saveLastPanel(store, "conta-a", panel, 1000);
  assert.deepEqual(readLastPanel(store, "conta-a"), { at: 1000, data: { month: "2026-12", profile: { name: "Pessoa Fictícia" }, toPay: 12345 } });
});

test("troca de conta: a outra não lê, e o painel da primeira é apagado", () => {
  const store = memoryStorage();
  saveLastPanel(store, "conta-a", panel);
  assert.equal(readLastPanel(store, "conta-b"), null);
  assert.equal(store.getItem(lastPanelKey), null);
  assert.equal(readLastPanel(store, "conta-a"), null);
});

test("ao sair não sobra nenhum dado do painel no aparelho", () => {
  const store = memoryStorage({ "finance-theme": "dark" });
  saveLastPanel(store, "conta-a", panel);
  forgetLastPanel(store);
  assert.doesNotMatch(store.text(), /Fictícia|12345|conta-a/);
  assert.equal(store.getItem("finance-theme"), "dark");
});

test("painel de outra versão do app ou estragado é apagado, não mostrado", () => {
  for (const raw of [JSON.stringify({ version: "antiga", owner: "conta-a", at: 1, data: panel }), "{", "null", "[]"]) {
    const store = memoryStorage({ [lastPanelKey]: raw });
    assert.equal(readLastPanel(store, "conta-a"), null);
  }
});

test("armazenamento cheio apaga o painel antigo e não quebra; bloqueado também não", () => {
  const store = memoryStorage();
  saveLastPanel(store, "conta-a", panel);
  const full = { ...store, setItem: () => { throw new Error("QuotaExceededError"); } };
  saveLastPanel(full, "conta-a", panel);
  assert.equal(store.getItem(lastPanelKey), null);
  const blocked = { getItem: () => { throw new Error(); }, setItem: () => { throw new Error(); }, removeItem: () => { throw new Error(); } };
  saveLastPanel(blocked, "conta-a", panel);
  assert.equal(readLastPanel(blocked, "conta-a"), null);
  assert.equal(readLastPanel(null, "conta-a"), null);
});

test("quem está no aparelho é lido sem rede, mesmo com o acesso vencido", () => {
  const key = sessionKeyFor("https://exemplo.supabase.co");
  assert.equal(key, "sb-exemplo-auth-token");
  const store = memoryStorage({ [key]: JSON.stringify({
    access_token: "x", expires_at: 1, user: { id: "conta-a", email: "ficticio@example.test" } }) });
  assert.deepEqual(readStoredSession(store, key), { id: "conta-a", email: "ficticio@example.test" });
  store.removeItem(key);
  assert.equal(readStoredSession(store, key), null);
  assert.equal(readStoredSession(memoryStorage({ [key]: "{" }), key), null);
  assert.equal(readStoredSession(null, key), null);
});

test("'atualizado às' mostra só a hora no mesmo dia e a data nos outros", () => {
  const noon = Date.parse("2026-12-29T15:00:00Z");
  assert.equal(updatedAtLabel(noon, noon + 3_600_000), "às 12:00");
  assert.equal(updatedAtLabel(noon - 86_400_000, noon), "em 28/12 às 12:00");
});
