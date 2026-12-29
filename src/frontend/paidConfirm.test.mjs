// "Já paguei" com "Desfazer": a tela responde na hora e a gravação só sai depois. Dados fictícios.
import assert from "node:assert/strict";
import { test } from "node:test";
import { billSituation } from "./bill.ts";
import { paidQueue, withAnswered } from "./paidConfirm.ts";

const invoice = {
  cardId: "c", month: "2026-12", closingDate: "2026-12-03", dueDate: "2026-12-30", adjusted: false, total: 128437, paid: 128437,
  linkLimit: 133510, spare: [{ paymentId: "p", amount: 5073 }],
  bill: { id: "b", cardId: "c", month: "2026-12", dueDate: "2026-12-30", total: 133510, minimumPayment: null, financeCharges: [] },
};

function app(t, { write = async () => {}, refresh = async () => {} } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen = { writes: [], notices: [], answered: new Map(), undo: undefined, refreshed: 0 };
  const queue = paidQueue(() => ({
    write: async (link) => { seen.writes.push(link); await write(link); },
    refresh: async () => { seen.refreshed++; await refresh(); },
    notify: (message, kind = "success", undo) => { seen.notices.push([kind, message]); seen.undo = undo; },
    changed: (answered) => { seen.answered = answered; },
  }), 6000);
  const screen = () => billSituation(withAnswered({ invoices: [invoice] }, seen.answered).invoices[0], "2026-12-29").chip.text;
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { queue, seen, screen, settle };
}

test("um toque mostra Desfazer e só grava depois de 6 segundos", async (t) => {
  const { queue, seen, screen, settle } = app(t);
  assert.equal(screen(), "Sem confirmação");
  queue.confirm(invoice);
  assert.equal(screen(), "Paga");
  assert.equal(typeof seen.undo, "function");
  t.mock.timers.tick(5999);
  assert.deepEqual(seen.writes, []);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(seen.writes, [{ type: "settleInvoice", paymentId: "p", cardId: "c", month: "2026-12", amount: 5073 }]);
  assert.equal(seen.refreshed, 1);
});

test("Desfazer não grava nada e a tela volta", async (t) => {
  const { queue, seen, screen, settle } = app(t);
  queue.confirm(invoice);
  seen.undo();
  assert.equal(screen(), "Sem confirmação");
  t.mock.timers.tick(10_000);
  queue.flush();
  await settle();
  assert.deepEqual(seen.writes, []);
});

test("toque duplo grava uma vez só, também enquanto a gravação corre", async (t) => {
  let finish;
  const { queue, seen, settle } = app(t, { write: () => new Promise((resolve) => { finish = resolve; }) });
  queue.confirm(invoice);
  queue.confirm(invoice);
  t.mock.timers.tick(6000);
  await settle();
  queue.confirm(invoice);
  t.mock.timers.tick(6000);
  finish();
  await settle();
  assert.equal(seen.writes.length, 1);
  assert.equal(seen.notices.length, 1);
});

test("falha ao gravar: a tela volta ao que era e avisa", async (t) => {
  const { queue, seen, screen, settle } = app(t, { write: async () => { throw new Error(""); } });
  queue.confirm(invoice);
  t.mock.timers.tick(6000);
  await settle();
  assert.equal(screen(), "Sem confirmação");
  assert.deepEqual(seen.notices.at(-1), ["error", "Não foi possível anotar o pagamento. Tente de novo."]);
});

test("gravou e o painel não recarregou: a tela não volta a pedir", async (t) => {
  const { queue, seen, screen, settle } = app(t, { refresh: async () => { throw new Error("sem rede"); } });
  queue.confirm(invoice);
  t.mock.timers.tick(6000);
  await settle();
  assert.equal(screen(), "Paga");
  queue.confirm(invoice);
  t.mock.timers.tick(6000);
  assert.equal(seen.writes.length, 1);
});

test("sair antes do fim do Desfazer envia o que esperava, como nas perguntas", async (t) => {
  const { queue, seen, settle } = app(t);
  queue.confirm(invoice);
  queue.flush();
  queue.flush();
  await settle();
  t.mock.timers.tick(6000);
  assert.equal(seen.writes.length, 1);
});

test("com o número novo do painel, a resposta antiga não soma de novo", () => {
  const answered = new Map([["c:2026-12", { before: 128437, amount: 5073 }]]);
  const fresh = { invoices: [{ ...invoice, paid: 133510, spare: undefined }] };
  assert.equal(withAnswered(fresh, answered), fresh);
});
