import assert from "node:assert/strict";
import { test } from "node:test";
import { rememberedFor, rememberMonths } from "./monthMemory.ts";
import * as investmentData from "./investmentData.ts";
import { loadMarketData, noMarketData, ratesKey } from "./investmentData.ts";

/** A service that counts its reads; `value` is what a read brings right now. */
function fake() {
  const state = { value: 1, reads: 0, invoiceReads: 0 };
  const write = async () => { state.value++; };
  const service = {
    dashboard: async (month) => { state.reads++; return { month, value: state.value }; },
    invoices: async (month) => { state.invoiceReads++; return [{ month, total: state.value }]; },
    mutate: write,
    confirmImport: write,
    saveProfile: write,
    bankConnections: { sync: write, register: write, remove: write, list: async () => [] },
    summaries: { dismiss: write, generate: write, list: async () => [] },
  };
  return { state, service };
}

test("um mês já visto é lembrado, com a hora em que foi lido", async () => {
  const { state, service } = fake();
  const memory = rememberMonths(service, () => 500);
  assert.equal(memory.month("2026-11"), undefined);
  await memory.service.dashboard("2026-11");
  assert.deepEqual(memory.month("2026-11"), { data: { month: "2026-11", value: 1 }, at: 500 });
  assert.equal(state.reads, 1);
});

test("qualquer edição, importação ou sincronização descarta tudo o que foi lembrado", async () => {
  const writes = [
    (s) => s.mutate({}), (s) => s.confirmImport({}), (s) => s.saveProfile("x"),
    (s) => s.bankConnections.sync(), (s) => s.bankConnections.register("id"), (s) => s.bankConnections.remove("id"),
    (s) => s.summaries.dismiss("2026-11"), (s) => s.summaries.generate(),
  ];
  for (const write of writes) {
    const { state, service } = fake();
    const memory = rememberMonths(service);
    await memory.service.dashboard("2026-11");
    await memory.service.dashboard("2026-12");
    await memory.service.invoices("2027-01");
    await write(memory.service);
    assert.equal(memory.month("2026-11"), undefined, String(write));
    assert.equal(memory.month("2026-12"), undefined, String(write));
    await memory.service.invoices("2027-01");
    assert.equal(state.invoiceReads, 2, String(write));
  }
});

test("uma escrita que falha no meio também descarta", async () => {
  const { service } = fake();
  service.bankConnections.sync = async () => { throw new Error("um banco falhou"); };
  const memory = rememberMonths(service);
  await memory.service.dashboard("2026-12");
  await assert.rejects(memory.service.bankConnections.sync());
  assert.equal(memory.month("2026-12"), undefined);
});

test("leitura que começou antes de uma edição não é lembrada depois dela", async () => {
  const { service } = fake();
  let answer;
  service.dashboard = () => new Promise((resolve) => { answer = resolve; });
  const memory = rememberMonths(service);
  const reading = memory.service.dashboard("2026-12");
  await memory.service.mutate({});
  answer({ month: "2026-12", value: "velho" });
  await reading;
  assert.equal(memory.month("2026-12"), undefined);
});

test("faturas do mês vizinho não são pedidas duas vezes; vencidas ou com erro são pedidas de novo", async () => {
  const { state, service } = fake();
  let clock = 0;
  const memory = rememberMonths(service, () => clock);
  await memory.service.invoices("2027-01");
  await memory.service.invoices("2027-01");
  assert.equal(state.invoiceReads, 1);
  clock = rememberedFor;
  await memory.service.invoices("2027-01");
  assert.equal(state.invoiceReads, 2);
  let fails = true;
  service.invoices = async () => { if (fails) throw new Error("rede"); return []; };
  await assert.rejects(memory.service.invoices("2027-02"));
  fails = false;
  assert.deepEqual(await memory.service.invoices("2027-02"), []);
});

test("cotações ficam no aparelho: valem por 6 horas e servem de reserva quando a busca falha", async () => {
  const map = new Map();
  const store = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
  let queries = 0, broken = false;
  const rows = { market_rates: [{ series: "cdi", ref_date: "2026-12-01", value: 0.05 }], treasury_prices: [] };
  const db = { from: (table) => {
    const chain = { select: () => chain, gte: () => chain, order: () => chain,
      range: async () => { queries++; return broken ? { data: null, error: { message: "fora do ar" } } : { data: rows[table], error: null }; } };
    return chain;
  } };
  const hour = 3_600_000;
  const first = await loadMarketData(db, "2026-01-01", store, 1_000_000);
  assert.equal(queries, 2);
  // Outra abertura do app (a memória de 10 minutos já venceu): vem do aparelho.
  const second = await loadMarketData(db, "2026-03-01", store, 1_000_000 + hour);
  assert.equal(queries, 2);
  assert.deepEqual(second, first);
  await loadMarketData(db, "2026-01-01", store, 1_000_000 + 7 * hour);
  assert.equal(queries, 4);
  // Falhou a busca: melhor a cotação de ontem que nenhuma.
  broken = true;
  const kept = await loadMarketData(db, "2026-01-01", store, 1_000_000 + 30 * hour);
  assert.deepEqual(kept, first);
  // Pedindo desde antes do que há guardado, não inventa.
  const older = await loadMarketData(db, "2025-01-01", store, 1_000_000 + 60 * hour);
  assert.deepEqual(older.treasury, []);
  assert.equal(JSON.parse(map.get(ratesKey)).since, "2026-01-01");
});

/** Rate tables that can be made to fail or to answer late. */
function ratesDb() {
  const state = { broken: false, wait: Promise.resolve() };
  const rows = { market_rates: [{ series: "cdi", ref_date: "2026-12-01", value: 0.05 }], treasury_prices: [] };
  state.db = { from: (table) => {
    const chain = { select: () => chain, gte: () => chain, order: () => chain, range: async () => {
      await state.wait;
      return state.broken ? { data: null, error: { message: "fora do ar" } } : { data: rows[table], error: null };
    } };
    return chain;
  } };
  return state;
}
const ratesStore = () => {
  const map = new Map();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
};

test("cotação guardada há mais de um dia não substitui a busca que falhou", async () => {
  const state = ratesDb(), store = ratesStore(), hour = 3_600_000;
  await loadMarketData(state.db, "2026-01-01", store, 1_000_000);
  state.broken = true;
  assert.notDeepEqual(await loadMarketData(state.db, "2026-01-01", store, 1_000_000 + 24 * hour), noMarketData());
  // Sem cotação, o app mostra o saldo informado pelo banco, com a data dele.
  assert.deepEqual(await loadMarketData(state.db, "2026-01-01", store, 1_000_000 + 25 * hour), noMarketData());
});

test("ao sair, as cotações saem do aparelho, e uma busca em andamento não as grava de volta", async () => {
  const state = ratesDb(), store = ratesStore();
  await loadMarketData(state.db, "2026-01-01", store, 1_000_000);
  investmentData.forgetMarketData(store);
  assert.equal(store.map.has(ratesKey), false);

  let answer;
  state.wait = new Promise((resolve) => { answer = resolve; });
  const reading = loadMarketData(state.db, "2025-01-01", store, 2_000_000);
  investmentData.forgetMarketData(store);
  answer();
  await reading;
  assert.equal(store.map.has(ratesKey), false);
});
