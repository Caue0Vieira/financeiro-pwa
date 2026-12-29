import assert from "node:assert/strict";
import { test } from "node:test";
import { monthPace, paceFrom } from "./pace.ts";
import { spendingByStore, storeOf, storesFrom } from "./stores.ts";

// Dados fictícios; valores em centavos, despesa negativa como no app.
const spent = (date, amount, description = "Loja Fictícia", extra = {}) =>
  ({ date, description, amount: -amount, kind: "expense", status: "confirmed", ...extra });

const history = [
  spent("2026-09-01", 100), spent("2026-09-10", 200), spent("2026-09-30", 700),
  spent("2026-10-02", 300), spent("2026-10-10", 300), spent("2026-10-31", 1000),
  spent("2026-11-03", 500), spent("2026-11-11", 400),
  spent("2026-12-01", 250), spent("2026-12-09", 350),
];

test("ritmo: gasto até hoje contra o mesmo dia dos últimos 3 meses", () => {
  const pace = monthPace(history, "2026-12-10");
  assert.equal(paceFrom("2026-12-10"), "2026-09-01");
  assert.deepEqual(pace.compared, ["2026-09", "2026-10", "2026-11"]);
  assert.equal(pace.spent, 600);
  // Até o dia 10: set 300, out 600, nov 500.
  assert.equal(pace.usual, 467);
  assert.equal(pace.difference, 133);
  assert.equal(pace.points.length, 31);
  assert.deepEqual(pace.points[8], { day: 9, spent: 600, usual: 300 });
  assert.equal(pace.points[10].spent, null);
  assert.equal(pace.points[30].usual, Math.round((1000 + 1600 + 900) / 3));
});

test("ritmo: previstos, transferências, pagamento de fatura, guardado e datas futuras ficam fora; estorno abate", () => {
  const pace = monthPace([
    spent("2026-12-02", 1000),
    spent("2026-12-03", -200, "Estorno", { kind: "refund" }),
    spent("2026-12-04", 5000, "Previsto", { status: "planned" }),
    spent("2026-12-04", 5000, "Transferência", { kind: "transfer" }),
    spent("2026-12-04", 5000, "Fatura", { kind: "card_payment" }),
    spent("2026-12-04", 5000, "Cofrinho", { kind: "saving" }),
    spent("2026-12-20", 5000, "Depois de hoje"),
  ], "2026-12-10");
  assert.equal(pace.spent, 800);
  assert.equal(pace.usual, null);
  assert.equal(pace.difference, null);
});

test("ritmo: mês em que o histórico começa pela metade não entra na média", () => {
  const pace = monthPace([spent("2026-10-20", 999), spent("2026-11-05", 400), spent("2026-12-01", 100)], "2026-12-10");
  assert.deepEqual(pace.compared, ["2026-11"]);
  assert.equal(pace.usual, 400);
});

test("ritmo: no último dia compara meses inteiros, mesmo mais longos que o atual", () => {
  const entries = [spent("2026-11-01", 100), spent("2026-12-01", 100), spent("2026-12-31", 900), spent("2027-01-31", 50), spent("2027-02-28", 10)];
  const pace = monthPace(entries, "2027-02-28");
  assert.equal(pace.usual, Math.round((100 + 1000 + 50) / 3));
  assert.equal(pace.points.length, 28);
});

test("loja: o mesmo estabelecimento junta variações da descrição do banco", () => {
  const name = (text) => storeOf(text)?.name;
  assert.equal(name("IFOOD *RESTAURANTE 239"), "iFood");
  assert.equal(name("iFood * Pizzaria"), "iFood");
  assert.equal(name("UBER *TRIP 88"), "Uber");
  assert.equal(name("99APP *99APP"), "99");
  assert.equal(name("PG *DROGARIA CENTRAL 12"), "Drogaria Central");
  assert.equal(name("PIX ENVIADO PADARIA DA ESQUINA"), "Padaria da Esquina");
  assert.equal(name("Pagamento de boleto"), undefined);
  assert.equal(name("123 456"), undefined);
});

test("loja: nomes que começam igual continuam sendo lojas diferentes", () => {
  const differ = (a, b) => assert.notEqual(storeOf(a).key, storeOf(b).key, `${a} x ${b}`);
  differ("PADARIA DA ESQUINA", "PADARIA DA PRACA");
  differ("POSTO SAO JOAO", "POSTO SAO PEDRO");
  differ("MERCADO DE MINAS", "MERCADO DE SAO JOSE");
  differ("Mercado de Santo Antônio", "Mercado de Santa Rita");
  differ("PADARIA PAO QUENTE CENTRO", "PADARIA PAO QUENTE NORTE");
  differ("FARMACIA A", "FARMACIA B");
  // "de", "da" e "do" não fazem diferença.
  assert.equal(storeOf("PADARIA DA ESQUINA").key, storeOf("Padaria Esquina 44").key);
});

test("loja: o intermediário do pagamento não é a loja", () => {
  const name = (text) => storeOf(text)?.name;
  assert.equal(name("Mercado Pago *Lanchonete"), "Lanchonete");
  assert.equal(name("MERCADOPAGO*FARMACIA"), "Farmacia");
  assert.equal(name("MP *Barbearia do Zé"), "Barbearia do Ze");
  assert.equal(name("PagSeguro *Papelaria"), "Papelaria");
  assert.equal(name("PAYPAL *LIVRARIA"), "Livraria");
  assert.equal(name("PICPAY *Sorveteria"), "Sorveteria");
  assert.equal(name("STONE *Quitanda"), "Quitanda");
  assert.equal(name("PIX ENVIADO MERCADO PAGO LANCHONETE"), "Lanchonete");
  assert.equal(name("Mercado Pago *iFood"), "iFood");
  // Sem o nome de quem vendeu, não há loja.
  assert.equal(name("Mercado Pago"), undefined);
  assert.equal(name("PAG*123456"), undefined);
  // Palavra que também é nome de loja só sai quando marcada como intermediário.
  assert.equal(name("Stone Burger"), "Stone Burger");
  assert.equal(name("Mercado Pagoto"), "Mercado Pagoto");
});

test("loja: ranking do mês com seta, comparando até o mesmo dia enquanto o mês corre", () => {
  const entries = [
    spent("2026-11-05", 1000, "IFOOD *A"), spent("2026-11-25", 9000, "IFOOD *B"),
    spent("2026-11-05", 500, "Padaria Central"), spent("2026-11-06", 500, "UBER *TRIP"),
    spent("2026-12-02", 1500, "IFOOD *C"), spent("2026-12-03", 510, "PADARIA CENTRAL 7"),
    spent("2026-12-04", 100, "UBER *TRIP"), spent("2026-12-05", 2000, "Cinema Novo"),
    spent("2026-12-06", 300, "Pagamento"),
    spent("2026-12-07", 800, "Loja Devolvida"), spent("2026-12-08", -800, "Loja Devolvida", { kind: "refund" }),
  ];
  const result = spendingByStore(entries, "2026-12", "2026-12-10");
  assert.equal(storesFrom("2026-12"), "2026-11-01");
  assert.equal(result.comparedUntil, "2026-11-10");
  assert.deepEqual(result.stores.map(({ name, total, previous, change }) => [name, total, previous, change]), [
    ["Cinema Novo", 2000, 0, "new"],
    ["iFood", 1500, 1000, "up"],
    ["Padaria Central", 510, 500, "same"],
    ["Uber", 100, 500, "down"],
  ]);
  assert.equal(result.unnamed, 300);
});

test("loja: mês já fechado compara com o mês anterior inteiro", () => {
  const entries = [spent("2026-10-30", 400, "Mercado Bom"), spent("2026-11-02", 100, "Mercado Bom")];
  const result = spendingByStore(entries, "2026-11", "2026-12-10");
  assert.equal(result.comparedUntil, "2026-10-31");
  assert.deepEqual(result.stores.map(({ count, previous, change }) => [count, previous, change]), [[1, 400, "down"]]);
});
