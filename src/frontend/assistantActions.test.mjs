import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assistantIntent, cancellationProposals, cancellationRequestFor, cancellationTarget, followUpMonth, isSubscriptionForecast, mentionedMonth, subscriptionForecastInput, subscriptionForecastMonths,
  parseMoney, parsePurchaseQuestion, parseQuickEntry, proposalFromSimulation, proposalProblem, proposalsFrom, purchaseName,
  splitAnswer, toMutations, visibleAnswer,
} from "./assistantActions.ts";
import { createDemoService } from "../backend/demo.ts";
import { forecastSubscription } from "./purchase.ts";

const cards = [
  { id: "nu", name: "Nubank", closingDay: 3, dueDay: 10 },
  { id: "inter", name: "Cartão Inter", closingDay: 25, dueDay: 5 },
];
const today = "2026-11-21";

test("asking about a hypothetical subscription never counts as requesting a record or cancellation", () => {
  const question = "Quanto eu teria para gastar se assinasse um serviço de R$ 49,90 por mês?";
  assert.equal(assistantIntent(question), "forecast");
  assert.ok(isSubscriptionForecast(question));
  assert.deepEqual(subscriptionForecastInput(question), { amount: 4990, cadence: "monthly" });
  assert.equal(subscriptionForecastInput("E se eu assinasse o plano por 12 meses?"), null);
  assert.deepEqual(subscriptionForecastInput("é 49,90", true), { amount: 4990, cadence: "monthly" });
  assert.deepEqual(subscriptionForecastInput("499/ano", true), { amount: 49900, cadence: "annual" });
  assert.equal(assistantIntent("E se eu cancelar a Assinatura Teste?"), "forecast");
  assert.equal(assistantIntent("Não quero cancelar a Assinatura Teste"), "question");
  for (const question of ["Qual assinatura eu cancelei?", "Como cancelar Claude no site?", "Se a gente cancelar Claude, o que acontece?"])
    assert.equal(assistantIntent(question), "question");
  assert.equal(assistantIntent("Pode cancelar a assinatura do Claude?"), "cancel");
  assert.equal(assistantIntent("Pode cancelar Claude? Só quero saber como funciona."), "question");
  assert.equal(assistantIntent("Cancelar Claude? É só uma dúvida."), "question");
  for (const qualifier of ["É só pra eu entender.", "Só queria confirmar se é possível.", "Como funciona?", "Apenas para saber."])
    assert.equal(cancellationRequestFor(`Pode cancelar Claude? ${qualifier}`, today), undefined);
  assert.equal(cancellationRequestFor("Pode cancelar Claude?", today).message, "Pode cancelar Claude?");
  assert.equal(mentionedMonth("Quanto sobraria se eu assinasse Claude por R$ 800 em dezembro?", today).month, "2026-12");
  assert.equal(mentionedMonth("Em dezembro, quanto sobraria se eu assinasse Claude por R$ 800?", today).month, "2026-12");
  assert.equal(mentionedMonth("Se eu assinar em dezembro de 2027 por R$ 800, quanto sobra?", today).month, "2027-12");
  assert.equal(mentionedMonth("Se eu assinar no próximo mês por R$ 800, quanto sobra?", today).month, "2026-12");
  assert.equal(assistantIntent("Pode cadastrar a Assinatura Teste de R$ 49,90?"), "create");
});

test("a subscription forecast compares each requested start month across the turn of the year", async () => {
  const question = "Quanto sobra se eu assinar Claude por R$ 800 em dezembro ou janeiro?";
  const startMonths = subscriptionForecastMonths(question, today);
  assert.deepEqual(startMonths, ["2026-12", "2027-01"]);
  assert.deepEqual(subscriptionForecastMonths("Em dezembro e em janeiro de 2027?", today), startMonths);
  assert.deepEqual(subscriptionForecastMonths("No próximo mês ou em março?", today), ["2026-12", "2027-03"]);
  const service = createDemoService();
  const price = subscriptionForecastInput(question);
  const scenarios = await Promise.all(startMonths.map(async (month) =>
    forecastSubscription(await service.dashboard(month), price.amount, price.cadence)));
  assert.deepEqual(scenarios.map(({ firstMonth, nextMonth }) => [firstMonth, nextMonth]), [
    ["2026-12", "2027-01"], ["2027-01", "2027-02"],
  ]);
});

test("subscription forecast shows the remainder and twelve-month cost without changing the budget", async () => {
  const data = await createDemoService().dashboard("2026-11");
  const monthly = forecastSubscription(data, 4990, "monthly");
  const annual = forecastSubscription(data, 4990, "annual");
  assert.equal(monthly.firstSurplus, data.projectedSurplus - 4990);
  assert.equal(monthly.nextSurplus, annual.nextSurplus - 4990);
  assert.equal(monthly.yearlyCost, 59880);
  assert.equal(annual.yearlyCost, 4990);
});

test("confirming a named test subscription ends the real recurrence, including when it has not started", async () => {
  const service = createDemoService();
  await service.mutate({
    type: "saveRecurrence",
    recurrence: { description: "Assinatura Teste", kind: "expense", amount: -4990, category: "Contas", startMonth: "2026-12", day: 5 },
  });
  const month = "2026-11";
  const rules = await service.expenseRecurrences(month);
  assert.deepEqual(cancellationProposals("cancele essa assinatura", rules), []);
  const request = "Cancele a assinatura teste que eu fiz pelo chat";
  assert.equal(assistantIntent(request), "cancel");
  const [proposal, ...others] = cancellationProposals(request, rules);
  assert.equal(others.length, 0);
  assert.equal(proposal.status, "pending");
  assert.equal(proposal.action.amount, 4990);
  assert.ok((await service.dashboard("2026-12")).upcoming.some(({ description }) => description === "Assinatura Teste"));
  for (const action of toMutations(proposal.action, today)) await service.mutate(action);
  assert.deepEqual(cancellationProposals(request, await service.expenseRecurrences(month)), []);
  assert.ok(!(await service.dashboard("2026-12")).upcoming.some(({ description }) => description === "Assinatura Teste"));
});

test("a month-only reply keeps the Claude cancellation request and matches its price and merchant alias", () => {
  const request = "remova a assinatura do claude de 800";
  const cancellation = cancellationRequestFor("em dezembro", today, undefined, request);
  assert.deepEqual(cancellation, { message: request, month: "2026-12" });
  assert.deepEqual(cancellationRequestFor(`${request} em dezembro`, today), cancellation);
  assert.equal(cancellationRequestFor("em dezembro", today, undefined, "Quanto sobraria se eu assinasse por R$ 49,90?"), undefined);
  assert.equal(followUpMonth("E em janeiro?", today), "2027-01");
  assert.deepEqual(cancellationTarget("Remova a assinatura do Claude de 800 reais."), { name: "claude", amount: 80000 });

  const rule = { id: "max", description: "ANTHROPIC · Claude Max", amount: -80000, startMonth: "2026-12" };
  const [proposal, ...others] = cancellationProposals(cancellation.message, [
    rule, { ...rule, id: "pro", description: "Claude Pro", amount: -9900 },
    { ...rule, id: "claudeville", description: "Claudeville" },
  ], { month: cancellation.month, merchantName: (label) => /\b(?:claude|anthropic)\b/i.test(label) ? "Claude" : undefined });
  assert.equal(others.length, 0);
  assert.deepEqual(toMutations(proposal.action, today), [{ type: "endRecurrence", id: "max", endMonth: "2026-12" }]);
  assert.equal(cancellationProposals("Cancelar Claude Pro de 800", [rule]).length, 0);
});

test("the Nix can propose a detected subscription or a planned manual expense and protects confirmed charges", async () => {
  const service = createDemoService();
  const item = { date: "2026-12-05", description: "Claude Max", amount: -80000, kind: "expense", category: "Contas", status: "planned" };
  await service.mutate({ type: "saveEntry", entry: item });
  const planned = await service.search({ status: "planned", text: "Claude" });
  const detected = { key: "anthropic claude", name: "Anthropic Claude Max", amount: 80000, cadence: "monthly", status: "confirmed" };
  const proposals = cancellationProposals("Cancelar Claude de R$ 800", [], { planned, detected: [detected] });
  assert.deepEqual(proposals.map(({ action }) => action.type), ["removePlanned", "cancelDetected"]);
  const [mutation] = toMutations(proposals[0].action, today);
  await service.mutate(mutation);
  assert.equal((await service.search({ status: "planned", text: "Claude" })).length, 0);
  await service.mutate({ type: "saveEntry", entry: { ...item, status: "confirmed" } });
  const [confirmed] = await service.search({ status: "confirmed", text: "Claude" });
  assert.equal(cancellationProposals("Cancelar Claude de 800", [], { planned: [confirmed] }).length, 0);
  await assert.rejects(service.mutate({ ...mutation, id: confirmed.id }), /não está mais disponível/);
});

test("money in the ways people type it", () => {
  assert.equal(parseMoney("R$ 4.000,00"), 400000);
  assert.equal(parseMoney("4000"), 400000);
  assert.equal(parseMoney("1.500,5"), 150050);
  assert.equal(parseMoney("4 mil"), 400000);
  assert.equal(parseMoney("4k"), 400000);
  assert.equal(parseMoney(1500.5), 150050);
  assert.equal(parseMoney("abc"), undefined);
});

test("purchase questions become simulations", () => {
  assert.deepEqual(parsePurchaseQuestion("Posso comprar uma TV de 4 mil em 10x no Nubank?", cards),
    { total: 400000, count: 10, mode: "card", cardId: "nu" });
  assert.deepEqual(parsePurchaseQuestion("vale a pena comprar um sofá de R$ 2.500 à vista?", cards),
    { total: 250000, count: 1, mode: "cash", cardId: undefined });
  assert.deepEqual(parsePurchaseQuestion("e se eu parcelar 12 vezes no boleto uma moto de 18000", cards),
    { total: 1800000, count: 12, mode: "account", cardId: undefined });
  // "parcela de 400 em 10x" is the installment, not the total.
  assert.equal(parsePurchaseQuestion("vou assumir parcela de R$ 400 em 10x no inter", cards).total, 400000);
  assert.equal(parsePurchaseQuestion("vou assumir parcela de R$ 400 em 10x no inter", cards).cardId, "inter");
  assert.equal(parsePurchaseQuestion("como estou este mês?", cards), null);
  assert.equal(parsePurchaseQuestion("vou receber 1500 de freela", cards), null);
  assert.equal(parsePurchaseQuestion("Posso comprar uma TV em 12x por R$ 89,90 cada?", cards).total, 107880);
  assert.equal(parsePurchaseQuestion("Posso comprar uma TV em 12x de R$ 89,90?", cards).total, 107880);
  assert.equal(parsePurchaseQuestion("Posso comprar uma TV por R$ 89,90 a parcela em 12x?", cards).total, 107880);
  assert.equal(parsePurchaseQuestion("Posso comprar uma TV por R$ 1.078,80 em 12x?", cards).total, 107880);
  for (const wording of ["em 12 parcelas a R$ 89,90", "por R$ 89,90 por mês em 12x", "por R$ 89,90 ao mês em 12 vezes", "em 12 vezes de R$ 89,90"]) {
    const purchase = parsePurchaseQuestion(`Posso comprar uma TV ${wording}?`, cards);
    assert.equal(purchase.count, 12);
    assert.equal(purchase.total, 107880);
  }
});

test("item names come from the question", () => {
  assert.equal(purchaseName("Posso comprar uma TV de 4 mil em 10x?"), "TV");
  assert.equal(purchaseName("quero comprar um notebook novo por 5000"), "Notebook novo");
  assert.equal(purchaseName("cabe 4000 em 10x?"), "Compra");
});

const answer = `Anotei duas coisas para você confirmar.
\`\`\`acoes
[{"tipo":"receita","descricao":"Freela","valor":1500,"mes":"2026-12"},
 {"tipo":"parcelado","descricao":"TV","valor_parcela":400,"parcelas":10,"cartao":"Nubank"},
 {"tipo":"recorrente","natureza":"despesa","descricao":"Academia","valor":"120,00","dia":10},
 {"tipo":"apagar","descricao":"tudo"}]
\`\`\``;

test("the actions block is hidden while streaming and parsed at the end", () => {
  assert.equal(visibleAnswer(answer), "Anotei duas coisas para você confirmar.");
  assert.equal(visibleAnswer("Texto em andamento\n``"), "Texto em andamento");
  const { text, raw } = splitAnswer(answer);
  assert.equal(text, "Anotei duas coisas para você confirmar.");
  assert.equal(raw.length, 4);
  assert.deepEqual(splitAnswer("Sem ações aqui.").raw, []);
  assert.deepEqual(splitAnswer("Quebrado\n```acoes\n[{").raw, []);
});

test("proposals are validated, unknown kinds dropped and capped at three", () => {
  const proposals = proposalsFrom(splitAnswer(answer).raw, { cards, today });
  assert.equal(proposals.length, 3);
  const [income, tv, gym] = proposals.map(({ action }) => action);
  assert.deepEqual(income, { type: "once", flow: "income", description: "Freela", amount: 150000, date: "2026-12-05", category: "Receitas" });
  // Bought on the 21st, after the Nubank closing day (3): first installment on the December invoice.
  assert.equal(tv.type, "installments");
  assert.deepEqual([tv.total, tv.count, tv.cardId, tv.firstMonth], [400000, 10, "nu", "2026-12"]);
  assert.deepEqual([gym.flow, gym.amount, gym.day, gym.startMonth], ["expense", 12000, 10, "2026-12"]);
  assert.ok(proposals.every(({ status }) => status === "pending"));
});

test("months far away or malformed fall back to next month", () => {
  const [far] = proposalsFrom([{ tipo: "despesa", descricao: "X", valor: 10, mes: "2035-01" }], { cards, today });
  assert.equal(far.action.date.slice(0, 7), "2026-12");
});

test("installments without a known card wait for the card choice", () => {
  const [action] = proposalsFrom([{ tipo: "parcelado", descricao: "Celular", valor_total: 3000, parcelas: 6 }], { cards, today }).map((p) => p.action);
  assert.equal(action.cardId, "");
  assert.equal(proposalProblem(action), "Escolha o cartão.");
  assert.equal(proposalProblem({ ...action, cardId: "nu" }), "");
});

test("confirmed proposals become the same mutations the screens send", () => {
  const [income, tv, gym] = proposalsFrom(splitAnswer(answer).raw, { cards, today }).map(({ action }) => action);
  assert.deepEqual(toMutations(income, today), [{
    type: "saveEntry",
    entry: { date: "2026-12-05", description: "Freela", amount: 150000, kind: "income", status: "planned", category: "Receitas" },
  }]);
  assert.deepEqual(toMutations(tv, today), [{
    type: "addInstallments", cardId: "nu", description: "TV", category: "Compras", total: 400000, count: 10, firstMonth: "2026-12",
  }]);
  assert.equal(toMutations(gym, today)[0].recurrence.amount, -12000);
  const [boleto] = toMutations({ type: "installments", description: "Moto", total: 100000, count: 3, payWith: "account", cardId: "", firstMonth: "2026-12", category: "Compras" }, today);
  assert.equal(boleto.type, "savePlannedInstallments");
  assert.deepEqual(boleto.entries.map((entry) => [entry.date, entry.description, entry.amount]), [
    ["2026-12-21", "Moto (1/3)", -33334], ["2027-01-21", "Moto (2/3)", -33333], ["2027-02-21", "Moto (3/3)", -33333],
  ]);
});

test("retrying a boleto proposal writes the same batch without duplicating installments", async () => {
  const service = createDemoService();
  const id = crypto.randomUUID();
  const action = { type: "installments", description: "Boleto de teste", total: 10000, count: 3, payWith: "account", cardId: "", firstMonth: "2026-12", category: "Compras" };
  const [initial] = toMutations(action, today, [], id);
  const [retry] = toMutations(action, today, [], id);
  assert.deepEqual(initial, retry);
  await service.mutate(initial);
  await service.mutate(retry);
  assert.equal((await service.search({ status: "planned", text: "Boleto de teste" })).length, 3);
});

test("a simulation can be recorded as it was simulated", () => {
  const sim = { mode: "card", count: 10, total: 400000, firstMonth: "2026-12" };
  const { action } = proposalFromSimulation(sim, "nu", "TV", today);
  assert.deepEqual([action.type, action.cardId, action.firstMonth, action.count], ["installments", "nu", "2026-12", 10]);
  const cash = proposalFromSimulation({ mode: "cash", count: 1, total: 250000, firstMonth: "2026-11" }, undefined, "Sofá", today).action;
  assert.deepEqual([cash.type, cash.date, cash.amount], ["once", today, 250000]);
});

const accounts = [{ id: "bb", name: "Banco do Brasil" }];
const known = { ifood: "iFood", uber: "Uber" };
const quick = (text, extra = {}) => parseQuickEntry(text, {
  cards, accounts, today,
  categorize: (description) => ({ iFood: "Alimentação", Uber: "Transporte" })[description] ?? "",
  merchantName: (description) => known[description.toLowerCase()],
  ...extra,
});

test("quick entry: what was spent, where, when and how it was paid", () => {
  assert.deepEqual(quick("gastei 45 no ifood ontem no nubank"), {
    type: "entry", flow: "expense", description: "iFood", amount: 4500, date: "2026-11-20", category: "Alimentação", payWith: "card:nu",
  });
  assert.deepEqual(quick("Paguei R$ 23,90 de uber hoje no pix"), {
    type: "entry", flow: "expense", description: "Uber", amount: 2390, date: today, category: "Transporte", payWith: "account:bb",
  });
  const padaria = quick("gastei 18,50 na padaria São João dia 12 no banco do brasil");
  assert.deepEqual([padaria.description, padaria.amount, padaria.date, padaria.payWith, padaria.category], ["Padaria São João", 1850, "2026-11-12", "account:bb", "Compras"]);
  // Dates: day after today is last month; dd/mm; weekdays go back to the last one.
  assert.equal(quick("gastei 30 no mercado dia 25").date, "2026-10-25");
  assert.equal(quick("comprei um livro de 80 reais em 03/11").date, "2026-11-03");
  assert.equal(quick("gastei 50 com gasolina na sexta").date, "2026-11-20");
  assert.equal(quick("gastei 50 com gasolina no sábado").date, "2026-11-14");
  assert.equal(quick("gastei 50 com gasolina na sexta").description, "Gasolina");
});

test("quick entry: income, installments and what is not an entry", () => {
  const freela = quick("recebi 1.500 de freela");
  assert.deepEqual([freela.type, freela.flow, freela.description, freela.amount, freela.category], ["entry", "income", "Freela", 150000, "Receitas"]);
  const tv = quick("comprei uma TV de 3 mil em 10x no inter");
  assert.deepEqual([tv.type, tv.description, tv.total, tv.count, tv.cardId, tv.firstMonth], ["installments", "TV", 300000, 10, "inter", "2026-12"]);
  assert.equal(quick("posso gastar 300 no shopping?"), null);
  assert.equal(quick("quanto gastei no ifood"), null);
  assert.equal(quick("gastei muito este mês"), null);
  assert.equal(quick("como estou?"), null);
});

test("an entry is saved confirmed, on the card's invoice when paid by card", () => {
  const [onCard] = toMutations(quick("gastei 45 no ifood ontem no nubank"), today, cards);
  // Nubank closes on the 3rd: a purchase on Nov 20 goes to the December invoice.
  assert.deepEqual(onCard.entry, {
    date: "2026-11-20", description: "iFood", amount: -4500, kind: "expense", status: "confirmed", category: "Alimentação",
    accountId: undefined, cardId: "nu", invoiceMonth: "2026-12",
  });
  const [income] = toMutations(quick("recebi 300 de freela no pix"), today, cards);
  assert.deepEqual([income.entry.amount, income.entry.accountId, income.entry.cardId], [30000, "bb", undefined]);
});

test("the AI can propose a quick entry too", () => {
  const [entry] = proposalsFrom([{ tipo: "gasto", descricao: "Padaria", valor: "12,50", data: "2026-11-19", pagamento: "nubank" }], { cards, today, accounts })
    .map(({ action }) => action);
  assert.deepEqual(entry, { type: "entry", flow: "expense", description: "Padaria", amount: 1250, date: "2026-11-19", category: "Compras", payWith: "card:nu" });
  const [future] = proposalsFrom([{ tipo: "recebido", descricao: "Pix", valor: 10, data: "2027-01-01" }], { cards, today }).map(({ action }) => action);
  assert.equal(future.date, today);
});
