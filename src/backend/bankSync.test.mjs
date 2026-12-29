import assert from "node:assert/strict";
import { test } from "node:test";
import { oneAtATime, registerBank, syncBanks } from "./bankSync.ts";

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

/** Answers one call after the other; an Error in the list is thrown. */
const answers = (...list) => {
  const call = async () => {
    const next = list[Math.min(call.calls++, list.length - 1)];
    if (next instanceof Error) throw next;
    return next;
  };
  call.calls = 0;
  return call;
};
const more = (inserted, extra) => ({ inserted, partial: true, ...extra });

test("enquanto vier partial, repete o mesmo banco, soma o que entrou e só mostra pronto no fim", async () => {
  const sync = answers(more(10), more(20, { warning: "aviso" }), { inserted: 5, warning: "aviso" });
  const snapshots = [];
  const result = await syncBanks(banks.slice(0, 1), sync, (steps) => snapshots.push(steps[0]));
  assert.equal(sync.calls, 3);
  assert.deepEqual(result, { inserted: 35, warning: "Banco A: aviso" });
  assert.deepEqual(snapshots.map((step) => step.status), ["waiting", "syncing", "done"]);
  assert.equal(snapshots.at(-1).inserted, 35);
});

test("partial até o teto para em 5 repetições e não conta como falha", async () => {
  const sync = answers(more(1));
  let last;
  const result = await syncBanks(banks.slice(0, 1), sync, (steps) => { last = steps[0]; });
  assert.equal(sync.calls, 6);
  assert.deepEqual(result, { inserted: 6, partial: true });
  assert.deepEqual([last.status, last.partial], ["done", true]);
});

test("erro numa repetição para o banco, sem perder a conta do que já tinha entrado", async () => {
  const sync = answers(more(10), new Error("banco fora do ar"), { inserted: 99 });
  await assert.rejects(syncBanks(banks.slice(0, 1), sync),
    { message: "10 lançamento(s) novo(s). Não foi possível sincronizar Banco A: banco fora do ar" });
  assert.equal(sync.calls, 2);
});

test("a primeira conexão também continua até o fim, pelo sincronizar do banco", async () => {
  const link = answers(more(100));
  const sync = answers(more(50), { inserted: 7 });
  assert.deepEqual(await registerBank(link, sync), { inserted: 157 });
  assert.deepEqual([link.calls, sync.calls], [1, 2]);
});

test("na primeira conexão, o teto volta como partial e um erro no meio vira aviso", async () => {
  const sync = answers(more(1));
  assert.deepEqual(await registerBank(answers(more(1)), sync), { inserted: 6, partial: true });
  assert.equal(sync.calls, 5);
  assert.deepEqual(await registerBank(answers(more(100)), answers(new Error("Sem resposta."))), {
    inserted: 100,
    warning: "A importação parou no meio (Sem resposta). Toque em Sincronizar para continuar.",
  });
  await assert.rejects(registerBank(answers(new Error("Item ID inválido")), sync), { message: "Item ID inválido" });
});

/** A run that reports one step and waits to be finished by the test. */
function held() {
  const runs = [];
  const flight = oneAtATime((onProgress) => new Promise((resolve, reject) => {
    runs.push({ resolve, reject, onProgress });
    onProgress([{ itemId: "a", bank: "Banco Fictício", status: "syncing" }]);
  }));
  return { runs, flight };
}

test("pedir de novo enquanto sincroniza entra na mesma rodada, com o andamento", async () => {
  const { runs, flight } = held();
  assert.equal(flight.running(), false);
  const first = [], second = [];
  const one = flight.start((steps) => first.push(steps[0].status));
  // Saiu da tela e voltou: outro ouvinte, a mesma rodada.
  const two = flight.start((steps) => second.push(steps[0].status));
  assert.equal(flight.running(), true);
  assert.equal(runs.length, 1);
  runs[0].onProgress([{ itemId: "a", bank: "Banco Fictício", status: "done" }]);
  runs[0].resolve({ inserted: 2 });
  assert.deepEqual([await one, await two], [{ inserted: 2 }, { inserted: 2 }]);
  assert.deepEqual(first, ["syncing", "done"]);
  assert.deepEqual(second, ["syncing", "done"]);
  assert.equal(flight.running(), false);
});

test("depois de terminar, de falhar ou de trocar de conta, começa outra rodada", async () => {
  const { runs, flight } = held();
  const failed = flight.start();
  runs[0].reject(new Error("rede"));
  await assert.rejects(failed, /rede/);
  assert.equal(flight.running(), false);
  const old = flight.start();
  flight.reset();
  assert.equal(flight.running(), false);
  const next = flight.start();
  assert.equal(runs.length, 3);
  // A rodada da conta anterior terminando não derruba a nova.
  runs[1].resolve("antiga");
  await old;
  assert.equal(flight.running(), true);
  runs[2].resolve("nova");
  assert.equal(await next, "nova");
});

test("enquanto uma conexão é vinculada, sincronizar espera por ela em vez de importar de novo", async () => {
  const { runs, flight } = held();
  let linked;
  const link = flight.follow(new Promise((resolve) => { linked = resolve; }));
  assert.equal(flight.running(), true);
  const asked = flight.start();
  assert.equal(runs.length, 0);
  linked({ inserted: 4 });
  assert.deepEqual([await link, await asked], [{ inserted: 4 }, { inserted: 4 }]);
  assert.equal(flight.running(), false);
  // Vincular que falha também libera.
  await assert.rejects(flight.follow(Promise.reject(new Error("ID inválido"))), /ID inválido/);
  assert.equal(flight.running(), false);
});
