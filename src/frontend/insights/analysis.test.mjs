import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { merchantKey } from "../../subscriptions.ts";
import { addDays } from "../../date.ts";
import { readCharges } from "./answers.ts";
import { attention } from "./attention.ts";
import { cuts, strangeCharges } from "./charges.ts";
import { billKey, detectedInMonth, detectSeries } from "../../detected.ts";
import { installmentPayoff } from "./payoff.ts";
import { billPayees, isPurchase, monthStores } from "./purchases.ts";
import { storeOf } from "./stores.ts";

// Dados fictícios; valores em centavos, despesa negativa como no app.
const today = "2026-12-29";
let serial = 0;
const buy = (date, amount, description, extra = {}) => ({
  id: `t${String(++serial).padStart(4, "0")}`, date, description, amount: -amount, kind: "expense", status: "confirmed",
  source: "pluggy", cardId: "card", category: "Compras", ...extra,
});
const cards = [{ id: "card", name: "Cartão Fictício" }];
/** Uma compra de R$ 50 a cada 3 dias na mesma padaria, de agosto em diante: o "de sempre". */
const usual = () => Array.from({ length: 48 }, (_, i) => buy(addDays("2026-08-01", i * 3), 5000, "PADARIA MODELO"));
const run = (entries, extra = {}) => strangeCharges({ entries: [...usual(), ...entries], cards, today, ...extra });
const kinds = (entries, extra) => run(entries, extra).cases.map((item) => item.kind);
const twice = (amount = 4590, description = "LANCHONETE AURORA", extra = {}) =>
  [buy("2026-12-20", amount, description, extra), buy("2026-12-20", amount, description, extra)];

test("cobrança estranha: nada a perguntar no dia a dia", () => {
  assert.deepEqual(run([]), { cases: [], shortHistory: false });
});

test("parece repetida: mesma loja, valor, dia e cartão", () => {
  const [found] = run(twice()).cases;
  assert.equal(found.kind, "repeated");
  assert.equal(found.entries.length, 2);
  assert.equal(found.unknown, false);
});

test("parece repetida: os casos que não viram pergunta", () => {
  const none = (entries, extra, why) => assert.deepEqual(kinds(entries, extra), [], why);
  none(twice(cuts.repeatedFrom - 1), {}, "valor pequeno");
  none(twice(4590, "VIACAO AURORA", { category: "Transporte" }), {}, "transporte");
  none([...twice(), buy("2026-12-21", 4590, "LANCHONETE AURORA", { kind: "refund", amount: 4590 })], {}, "estorno e a compra");
  none([...twice(), buy("2026-12-22", 0, "ESTORNO LANCHONETE", { kind: "income", amount: 4590 })], {}, "estorno como entrada");
  none(twice(4590, "LOJA AURORA 1/3", { installmentNumber: 1, installmentCount: 3 }), {}, "parcelas da mesma compra");
  none(twice(4590, "CONTA PROPRIA", { kind: "transfer" }), {}, "transferência");
  none(twice(4590, "PIX ENVIADO AURORA", { cardId: undefined, accountId: "acc", category: "Sem categoria" }), {}, "pix");
  none(twice(4590, "PAGAMENTO DE FATURA", { kind: "card_payment", cardId: undefined, accountId: "acc" }), {}, "pagamento de fatura");
  none([buy("2026-12-20", 4590, "LANCHONETE AURORA"), buy("2026-12-20", 4590, "LANCHONETE AURORA", { source: "manual" })], {}, "duas fontes");
  none([buy("2026-12-20", 4590, "LANCHONETE AURORA"), buy("2026-12-20", 4590, "LANCHONETE AURORA", { cardId: "other" })], {}, "cartões diferentes");
  none([...twice(), ...twice().map((entry) => ({ ...entry, id: `${entry.id}b`, date: "2026-11-20" }))], {}, "hábito da loja");
  const old = addDays(today, -cuts.days);
  none([buy(old, 4590, "LANCHONETE AURORA"), buy(old, 4590, "LANCHONETE AURORA")], {}, "antiga demais");
  none(twice().map((entry) => ({ ...entry, status: "planned" })), {}, "prevista");
});

test("parece repetida: conta, assinatura ou fixa reconhecida também pergunta quando vem duas vezes", () => {
  const asks = (entries, extra, why) => assert.deepEqual(kinds(entries, extra), ["repeated"], why);
  const debit = { cardId: undefined, accountId: "acc" };
  asks(twice(4590, "ASSINATURA AURORA"), { known: new Set([merchantKey("ASSINATURA AURORA")]) }, "assinatura no cartão");
  asks(twice(4590, "CONTA AURORA", { recurrenceId: "rule" }), {}, "conta fixa no cartão");
  asks(twice(21350, "ENERGIA AURORA", { ...debit, category: "Moradia" }), { bills: new Set([billKey("ENERGIA AURORA")]) }, "conta achada, paga pela conta");
  const rent = twice(180000, "PIX ENVIADO IMOBILIARIA AURORA", { ...debit, category: "Transferências" });
  asks([rent[0], { ...rent[1], recurrenceId: "rule" }], {}, "só uma das duas ligada à conta fixa");
});

test("parece repetida: nem a conta reconhecida vira pergunta nestes casos", () => {
  const known = new Set([merchantKey("CONTA AURORA")]);
  const none = (entries, why) => assert.deepEqual(kinds(entries, { known }), [], why);
  const [one, other] = twice(4590, "CONTA AURORA");
  none([one], "uma vez só");
  none([one, { ...one }], "cópia da mesma transação");
  none([one, { ...other, date: "2026-12-21" }], "outro dia");
  none([one, { ...other, cardId: "other" }], "outro cartão");
  none([one, { ...other, amount: -4591 }], "outro valor");
  none([one, { ...other, source: "manual" }], "uma digitada");
  none(twice(4590, "CONTA AURORA", { installmentNumber: 2, installmentCount: 6 }), "parcelamento");
  none([one, other, buy("2026-12-22", 0, "CONTA AURORA", { kind: "refund", amount: 4590 })], "estorno");
  none([one, { ...other, kind: "refund", amount: 4590 }], "a segunda é o estorno");
  none(twice(4590, "CONTA AURORA", { bankFee: "fee" }), "tarifa do banco");
  none(twice(4590, "CONTA AURORA", { status: "planned" }), "prevista");
  assert.deepEqual(kinds(twice(4590, "ENERGIA AURORA", { cardId: undefined, accountId: "acc", category: "Moradia" })), [], "conta de luz que o app não reconheceu");
});

test("parece repetida: a conta que o app achou no banco, do jeito que ele acha", () => {
  for (const source of [{ cardId: "card" }, { cardId: undefined, accountId: "acc" }]) {
    const paid = ["07", "08", "09", "10", "11", "12", "12"].map((month) => buy(`2026-${month}-14`, 21350, "DEB AUT ENEL DISTRIBUICAO", { ...source, category: "Moradia" }));
    const series = detectSeries(paid, new Map(), today, []);
    const { recurrences } = detectedInMonth({ series, decisions: new Map(), rules: [], monthEntries: [], month: "2026-12-01", today });
    const found = strangeCharges({ entries: paid, bills: billPayees(recurrences), cards, today }).cases;
    assert.deepEqual(found.map((item) => [item.kind, item.entries.length]), [["repeated", 2]], source.cardId ? "no cartão" : "na conta");
  }
});

test("parece repetida: parcela só no texto e boletos sem nome não viram pergunta", () => {
  const known = new Set([merchantKey("LOJA AURORA")]);
  const pair = (one, other, extra = {}, first = {}) => [buy("2026-12-20", 9000, one, { ...extra, ...first }), buy("2026-12-20", 9000, other, extra)];
  assert.deepEqual(kinds(pair("LOJA AURORA 1/3", "LOJA AURORA 2/3"), { known }), []);
  assert.deepEqual(kinds(pair("LOJA AURORA PARC 02/10", "LOJA AURORA PARC 03/10")), []);
  assert.deepEqual(kinds(pair("LOJA AURORA 20/12", "LOJA AURORA 20/12")), ["repeated"], "a data no texto não esconde a repetida");
  const debit = { cardId: undefined, accountId: "acc", category: "Sem categoria" };
  assert.deepEqual(kinds(pair("PAGAMENTO DE BOLETO 111", "PAGAMENTO DE BOLETO 222", debit, { recurrenceId: "rule" })), []);
});

test("por loja: conta fixa achada no banco e paga direto da conta fica fora; no cartão, entra", () => {
  for (const description of ["PAGAMENTO BOLETO COLEGIO AURORA", "PIX ENVIADO ACADEMIA BOREAL"]) {
    for (const [source, shops] of [[{ cardId: undefined, accountId: "acc" }, 0], [{ cardId: "card" }, 1]]) {
      const paid = ["07", "08", "09", "10", "11", "12"].map((month) => buy(`2026-${month}-14`, 21350, description, { ...source, category: "Saúde" }));
      const { recurrences } = detectedInMonth({ series: detectSeries(paid, new Map(), today, []), decisions: new Map(), rules: [], monthEntries: [], month: "2026-12-01", today });
      assert.equal(recurrences.length, 1, description);
      assert.equal(monthStores(paid, recurrences, "2026-12", today).stores.length, shops, description);
    }
  }
});

test("loja nova e outra moeda continuam sem perguntar sobre o que o app reconhece", () => {
  const big = buy("2026-12-18", 90000, "ELETRO BOREAL");
  const extra = { known: new Set([merchantKey("ELETRO BOREAL")]) };
  assert.deepEqual(kinds([big], extra), []);
  assert.deepEqual(kinds([big], { ...extra, foreign: [{ entryId: big.id, currency: "USD", amount: 1000 }] }), []);
  assert.deepEqual(kinds([{ ...big, recurrenceId: "rule" }]), []);
});

test("loja nova com valor alto", () => {
  const [found] = run([buy("2026-12-18", 90000, "ELETRO BOREAL")]).cases;
  assert.equal(found.kind, "newStore");
  assert.equal(found.entries.length, 1);
});

test("loja nova: os casos que não viram pergunta", () => {
  const none = (entries, extra) => assert.deepEqual(kinds(entries, extra), []);
  none([buy("2026-12-18", cuts.newStoreFrom - 1, "ELETRO BOREAL")]);
  // Compra de sempre alta: R$ 450 não é 5 vezes R$ 100.
  const dear = usual().map((entry) => ({ ...entry, amount: -10000 }));
  assert.deepEqual(strangeCharges({ entries: [...dear, buy("2026-12-18", 45000, "ELETRO BOREAL")], cards, today }).cases, []);
  none([buy("2026-06-01", 2000, "ELETRO BOREAL"), buy("2026-12-18", 90000, "ELETRO BOREAL")]);
  none([buy("2026-12-18", 90000, "IMOBILIARIA BOREAL", { category: "Moradia" })]);
  none([buy("2026-12-18", 90000, "ELETRO BOREAL", { source: "manual" })]);
  none([buy("2026-12-18", 90000, "ELETRO BOREAL 1/6", { installmentNumber: 1, installmentCount: 6 })]);
  none([buy("2026-12-18", 90000, "ELETRO BOREAL"), buy("2026-12-19", 0, "ELETRO BOREAL", { kind: "refund", amount: 90000 })]);
});

test("loja nova: com pouco histórico não pergunta e avisa", () => {
  const new_ = buy("2026-12-18", 90000, "ELETRO BOREAL");
  const few = strangeCharges({ entries: [...usual().slice(-5), new_], cards, today });
  assert.deepEqual(few.cases, []);
  assert.equal(few.shortHistory, true);
  const incomplete = strangeCharges({ entries: [...usual(), new_], cards: [{ ...cards[0], historyIncomplete: true }], today });
  assert.deepEqual(incomplete.cases, []);
  assert.equal(incomplete.shortHistory, true);
});

test("outra moeda: só na primeira compra na loja", () => {
  const bought = buy("2026-12-18", 5500, "STORE NEBULA");
  const foreign = [{ entryId: bought.id, currency: "USD", amount: 1000 }];
  const [found] = run([bought], { foreign }).cases;
  assert.equal(found.kind, "foreign");
  assert.equal(found.foreign.currency, "USD");
  assert.deepEqual(kinds([buy("2026-10-01", 5500, "STORE NEBULA"), bought], { foreign }), []);
});

test("Está certo ensina, Desfazer volta, Não reconheço fica marcado", () => {
  const entries = [buy("2026-12-18", 90000, "ELETRO BOREAL")];
  const [found] = run(entries).cases;
  assert.deepEqual(kinds(entries, { answers: new Map([[found.teach, "ok"]]) }), []);
  assert.deepEqual(kinds(entries, { answers: new Map() }), ["newStore"]);
  assert.equal(run(entries, { answers: new Map([[found.id, "unknown"]]) }).cases[0].unknown, true);
  // O que foi ensinado vale para a próxima cobrança igual, não para outra loja.
  const [pair] = run(twice()).cases;
  const answers = new Map([[pair.teach, "ok"]]);
  assert.deepEqual(kinds(twice(), { answers }), []);
  assert.deepEqual(kinds(twice(4590, "LANCHONETE ZENITE"), { answers }), ["repeated"]);
});

test("no máximo cinco perguntas de uma vez", () => {
  const many = Array.from({ length: 8 }, (_, i) => twice(3000 + i, "LANCHONETE AURORA")).flat();
  assert.equal(run(many).cases.length, cuts.most);
});

test("pede atenção: cobranças para conferir entram depois das faturas", () => {
  const items = attention({ invoices: [], charges: 2, budgets: [], categories: [] });
  assert.deepEqual(items, [{ kind: "charges", count: 2 }]);
  assert.deepEqual(attention({ invoices: [], charges: 0, budgets: [], categories: [] }), []);
});

test("cobrança estranha é pergunta: nenhuma tela fala em fraude ou golpe", () => {
  for (const file of ["../pages/StrangeCharges.tsx", "../components/AnalysisTop.tsx", "../pages/WeekReview.tsx"]) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /fraud|golpe/i, file);
  }
});

const parcel = (number, count, amount, description = "LOJA AURORA", extra = {}) =>
  buy("2026-12-05", amount, `${description} ${number}/${count}`, { installmentNumber: number, installmentCount: count, invoiceMonth: "2026-12", ...extra });

test("parcelas: quanto fica livre por mês e a partir de quando", () => {
  const payoff = installmentPayoff([parcel(8, 10, 10000), parcel(2, 6, 5000, "MOVEIS BOREAL")], cards, today);
  // O mês que vem tem as duas.
  assert.equal(payoff.base, 15000);
  // 10/10 cai em fevereiro, 6/6 em abril: a partir de maio não sobra parcela.
  assert.equal(payoff.freeFrom, "2027-05");
  assert.deepEqual(payoff.months.map((item) => [item.month, item.amount]), [
    ["2027-01", 15000], ["2027-02", 15000], ["2027-03", 5000], ["2027-04", 5000], ["2027-05", 0], ["2027-06", 0],
  ]);
  assert.deepEqual(payoff.purchases.map((item) => [item.name, item.number, item.count, item.lastMonth]), [
    ["LOJA AURORA", 9, 10, "2027-02"], ["MOVEIS BOREAL", 3, 6, "2027-04"],
  ]);
  assert.equal(payoff.estimated, true);
  assert.deepEqual(payoff.missing, []);
});

test("parcelas: a última no mês corrente, e nada em aberto", () => {
  const last = installmentPayoff([parcel(10, 10, 10000)], cards, today);
  assert.equal(last.base, 10000);
  assert.equal(last.freeFrom, "2027-01");
  const none = installmentPayoff([buy("2026-12-05", 10000, "LOJA AURORA"), ...usual()], cards, today);
  assert.equal(none.base, 0);
  assert.equal(none.freeFrom, null);
  assert.deepEqual(none.purchases, []);
});

test("parcelas: previsões não contam e cartão sem tudo é dito", () => {
  const only = installmentPayoff([parcel(2, 6, 5000, "LOJA AURORA", { projected: true })], cards, today);
  assert.equal(only.freeFrom, null);
  const incomplete = installmentPayoff([parcel(2, 6, 5000)], [{ ...cards[0], historyIncomplete: true }], today);
  assert.deepEqual(incomplete.missing, ["Cartão Fictício"]);
  // O banco parou de mandar antes da última: não é levada adiante, e o cartão aparece como faltando.
  const stopped = installmentPayoff([parcel(2, 6, 5000, "LOJA AURORA", { date: "2026-09-05", invoiceMonth: "2026-09" })], cards, today);
  assert.equal(stopped.freeFrom, null);
  assert.deepEqual(stopped.missing, ["Cartão Fictício"]);
});

test("compra: contas fixas, transferências e tarifas ficam fora das lojas", () => {
  const account = (description, extra = {}) => buy("2026-12-10", 1000, description, { cardId: undefined, accountId: "acc", ...extra });
  assert.equal(isPurchase(buy("2026-12-10", 1000, "MERCADO AURORA")), true);
  assert.equal(isPurchase(account("MERCADO AURORA", { category: "Mercado" })), true);
  assert.equal(isPurchase(account("ALUGUEL", { category: "Moradia" })), false);
  assert.equal(isPurchase(account("TARIFA", { category: "Tarifas e impostos" })), false);
  assert.equal(isPurchase(account("PIX ENVIADO JOAO", { category: "Sem categoria" })), false);
  assert.equal(isPurchase(account("LUZ", { recurrenceId: "rule" })), false);
  assert.equal(isPurchase(account("ACADEMIA AURORA"), new Set([merchantKey("ACADEMIA AURORA")])), false);
  assert.equal(isPurchase(buy("2026-12-10", 1000, "X", { kind: "transfer" })), false);
  assert.equal(isPurchase(buy("2026-12-10", 1000, "X", { status: "planned" })), false);
});

test("loja: \"compra\" no nome da loja fica; na frente, é o banco falando", () => {
  assert.equal(storeOf("SUPERMERCADO BOA COMPRA").name, "Supermercado Boa Compra");
  assert.equal(storeOf("PG *COMPRA LOJA AURORA").name, "Loja Aurora");
  assert.equal(storeOf("Compra no débito Padaria Modelo").name, "Padaria Modelo");
});

test("lojas do mês: só compara quando o mês passado está inteiro", () => {
  const rent = { kind: "expense", description: "ACADEMIA AURORA" };
  const entries = [buy("2026-11-20", 1000, "MERCADO AURORA"), buy("2026-12-10", 3000, "MERCADO AURORA"), buy("2026-12-11", 9000, "ACADEMIA AURORA", { cardId: undefined, accountId: "acc" })];
  const half = monthStores(entries, [rent], "2026-12", today);
  assert.equal(half.compared, false);
  assert.deepEqual(half.stores.map((store) => [store.name, store.total]), [["Mercado Aurora", 3000]]);
  assert.equal(monthStores([buy("2026-11-02", 500, "MERCADO AURORA"), ...entries], [rent], "2026-12", today).compared, true);
});

test('a repeated charge is asked again when the earlier one was refunded or not recognised', () => {
  const row = (id, date, amount = -5000, kind = 'expense', description = 'LOJA NEBULA') => ({ id, date, description, amount, kind, status: 'confirmed', source: 'pluggy', category: 'Compras', cardId: 'c' });
  const pair = (p, date) => [row(p + 'a', date), row(p + 'b', date)];
  const ids = (entries, answers = []) => strangeCharges({ entries, answers: new Map(answers), today: '2026-12-29' }).cases.map((item) => item.id);
  const old = pair('p', '2026-09-10');
  const now = pair('q', '2026-12-27');
  assert.deepEqual(ids([...old, ...now]), []);
  assert.deepEqual(ids([...old, row('r', '2026-09-12', 5000, 'refund', 'ESTORNO LOJA NEBULA'), ...now]), ['repeated:qa']);
  assert.deepEqual(ids([...old, ...now], [['repeated:pa', 'unknown']]), ['repeated:qa']);
});

test('two equal purchases in installments are two lines that add up to the month', () => {
  const row = (id) => ({ id, date: '2026-12-05', description: 'LOJA ORBITA', amount: -5000, kind: 'expense', status: 'confirmed', source: 'pluggy', cardId: 'c', installmentNumber: 1, installmentCount: 5, invoiceMonth: '2026-12' });
  const payoff = installmentPayoff([row('x1'), row('x2')], [{ id: 'c', name: 'Cartão' }], '2026-12-29');
  assert.equal(payoff.base, 10000);
  assert.deepEqual(payoff.purchases.map((item) => item.amount), [5000, 5000]);
});

test('the ones not recognised do not take a place among the five waiting', () => {
  const many = Array.from({ length: 8 }, (_, i) => twice(3000 + i, "LANCHONETE AURORA")).flat();
  const [first, second] = run(many).cases;
  const cases = run(many, { answers: new Map([[first.id, "unknown"], [second.id, "unknown"]]) }).cases;
  assert.equal(cases.filter((item) => !item.unknown).length, cuts.most);
  // Os marcados continuam na lista, onde estavam.
  assert.deepEqual(cases.slice(0, 2).map((item) => [item.id, item.unknown]), [[first.id, true], [second.id, true]]);
});

test('answers that cannot be saved yet survive a new reading, saved ones come from the database', async () => {
  const store = (saves) => ({ load: async () => ({ answers: [], foreign: [], saves }), answer: async () => {} });
  const temporary = store(false);
  (await readCharges(temporary)).answers.set("repeated:x", "ok");
  assert.equal((await readCharges(temporary)).answers.get("repeated:x"), "ok");
  // Outra conta recebe outra cópia do guardador e começa sem respostas.
  assert.equal((await readCharges({ ...temporary })).answers.size, 0);
  const saved = store(true);
  (await readCharges(saved)).answers.set("repeated:x", "ok");
  assert.equal((await readCharges(saved)).answers.size, 0);
});

test('parcelas: the list adds up to the month, without finished purchases', () => {
  const next = { invoiceMonth: "2027-01" };
  const payoff = installmentPayoff([
    // Acabou no mês corrente: fora da lista, que é do mês que vem em diante.
    parcel(3, 3, 9000, "CURSO VELHO"),
    // Uma no mês que vem, outra só começa depois.
    parcel(2, 4, 5000, "MOVEIS BOREAL", next),
    parcel(1, 2, 7000, "OTICA NEBULA", { invoiceMonth: "2027-03" }),
  ], cards, today);
  const names = payoff.purchases.map((item) => item.name);
  assert.ok(!names.some((name) => name.includes("CURSO")), names.join());
  assert.equal(payoff.purchases.filter((item) => !item.later).reduce((sum, item) => sum + item.amount, 0), payoff.base);
  const later = payoff.purchases.find((item) => item.later);
  assert.deepEqual([later.later, later.number, later.amount], ["2027-03", 1, 7000]);
});

test('compras em outra moeda: the newest are read first', () => {
  const service = readFileSync(new URL("../../backend/supabase.ts", import.meta.url), "utf8");
  assert.match(service, /from\("foreign_charges"\)[^;]*?\.order\("occurred_on", \{ ascending: false \}\)\.order\("external_id"\)\.limit\(200\)/s);
});
