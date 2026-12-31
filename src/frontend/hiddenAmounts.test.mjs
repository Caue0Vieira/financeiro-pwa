// Com o olho fechado, o Início não mostra nem lê em voz alta nenhum valor em reais. Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite;
let FinanceApp;
let panel;
const month = "2026-12";
const nothing = async () => {};

/** Lends the first render what a browser would give it; `hidden` is what a reload of the app leaves behind. */
function inBrowser(hidden, run) {
  const names = ["window", "localStorage", "sessionStorage"];
  const had = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const listens = { addEventListener() {}, removeEventListener() {} };
  const kept = hidden === undefined ? null : JSON.stringify({ hidden });
  set("window", { ...listens, location: new URL("http://localhost/"), matchMedia: () => ({ ...listens, matches: false }) });
  set("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  set("sessionStorage", { getItem: (key) => key === "cintila-volta" ? kept : null, setItem() {}, removeItem() {} });
  try {
    return run();
  } finally {
    names.forEach((name, index) => had[index] ? Object.defineProperty(globalThis, name, had[index]) : delete globalThis[name]);
  }
}

/** The entries the weekly review reads come from an effect, which a render to text never runs. */
let weekEntries;
before(async () => {
  const stubs = {
    name: "stubs",
    enforce: "pre",
    load: (id) => id.endsWith("/components/ThemeToggle.tsx") ? "export const ThemeToggle = () => null;"
      : id.endsWith("/src/frontend/useEntries.ts") ? "export const useEntries = () => ({ entries: globalThis.__weekEntries?.() });"
      : undefined,
  };
  globalThis.__weekEntries = () => weekEntries;
  vite = await createServer({ configFile: false, plugins: [stubs], server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ default: FinanceApp } = await vite.ssrLoadModule("/src/frontend/FinanceApp.tsx"));
  const { createDemoService } = await vite.ssrLoadModule("/src/backend/demo.ts");
  const { todayInSaoPaulo, addDays } = await vite.ssrLoadModule("/src/date.ts");
  const demo = await createDemoService().dashboard(month);
  const today = todayInSaoPaulo();
  const account = demo.accounts[0].id;
  const entry = (id, amount, fields = {}) => ({
    id, date: today, description: `Lançamento ${id}`, amount, kind: amount > 0 ? "income" : "expense",
    category: "Compras", status: "confirmed", source: "statement", ...fields,
  });
  // Everything Início can show at once: each number here has to disappear.
  panel = {
    ...demo, month, received: 111111, expenses: 222222, toPay: 333333, projectedSurplus: 444444,
    accounts: [{ id: account, name: "Banco Exemplo", balance: 555555 }],
    cards: [{ id: "visa", name: "Cartão Exemplo", accountId: account, dueDay: 10, closingDay: 3 }],
    invoices: [{ cardId: "visa", month, total: 99999, paid: 11111, adjusted: false, closingDate: addDays(today, -7), dueDate: addDays(today, 1) }],
    recurrences: [{ id: "luz", description: "Conta de luz", amount: -12345, kind: "expense", category: "Moradia", startMonth: month, day: 28 }],
    recent: [entry("r1", -6789), entry("r2", 98765, { installmentNumber: 1, installmentCount: 3 })],
    upcoming: [
      entry("u1", -12345, { status: "planned", recurrenceId: "luz" }),
      entry("u2", -23456, { status: "planned", maybePaid: { amount: 23400, date: today } }),
    ],
    netWorthHistory: [{ date: addDays(today, -20), accounts: 400000, investments: 0, cards: 0 }],
    summary: { month: "2026-11", text: "", income: 50000, expenses: 87654, balance: -37654, growth: [], goalMet: null, goal: 0, largest: null, dismissed: false },
    matches: [{
      id: "m1", status: "suggested", kind: "recurrence", recurrenceId: "luz", transactionId: "t1", month, reason: "amount",
      confirmedAt: null, createdAt: `${today}T12:00:00Z`, entry: { date: today, description: "Pix para Energia", amount: -12345, accountId: account },
    }],
    banks: [], failedParts: [],
  };
});
after(async () => {
  delete globalThis.__weekEntries;
  await vite.close();
});

const home = (hidden, changes = {}) => inBrowser(hidden, () => renderToStaticMarkup(createElement(FinanceApp, {
  data: { ...panel, ...changes }, selectedMonth: month, onMonth() {}, commands: { refresh: nothing }, importView: null,
  preview: false, email: "", onSignOut: nothing,
})).replace(/\s| /g, " "));

/** Reais written anywhere in the page: text, labels or attributes. */
const amounts = (html) => html.match(/R\$[^<"]*|\d[\d.]*,\d{2}(?!\d)/g) ?? [];

/** A connection that brings no investments and keeps money in a savings pot. */
const incomplete = { itemId: "b1", name: "Banco Exemplo", accountIds: [], bankUpdatedAt: null, stale: [], investments: "reconnect", pots: true };

const states = {
  "tudo na tela, com pagamento a confirmar": {},
  "resumo do mês passado": { matches: [] },
  "banco sem atualização": () => ({
    matches: [],
    investments: [{ id: "i1", name: "CDB Exemplo", type: "fixed", value: 77777, contributed: 70000, source: "pluggy", bankSilentSince: "2026-12-01", updatedOn: "2026-12-01" }],
  }),
  "sobra e mês negativos": { projectedSurplus: -444444, received: 0 },
  "partes que não vieram": { failedParts: ["banks", "invoices"] },
  "sem histórico de patrimônio": { netWorthHistory: [] },
  "patrimônio incompleto": { matches: [], banks: [incomplete] },
};
const changesOf = (state) => typeof states[state] === "function" ? states[state]() : states[state];

for (const state of Object.keys(states)) {
  test(`olho fechado: ${state}`, () => {
    assert.ok(amounts(home(false, changesOf(state))).length >= 8, "com o olho aberto os valores aparecem");
    assert.deepEqual(amounts(home(true, changesOf(state))), []);
  });
}

test("olho fechado: cada parte do Início continua lá, só sem o valor", () => {
  const html = home(true);
  for (const part of [/confirmado no mês/, /Recebido/, /A pagar/, /Patrimônio total/, /já pago/, /Lançamento r1/, /Conta de luz/, /Talvez já paga/, /Pix para Energia/]) {
    assert.match(html, part);
  }
  // Read aloud: the button of a transaction and the amounts say "valor oculto".
  assert.match(html, /aria-label="Editar Lançamento r1, Hoje, valor oculto"/);
});

test("olho fechado: não dá para saber se o mês sobrou ou faltou, nem ler a linha do patrimônio", () => {
  const html = home(true, { matches: [] });
  assert.doesNotMatch(html, /Sobrou|Faltou/);
  assert.doesNotMatch(html, /<polyline/);
  assert.match(home(false, { matches: [] }), /Faltou.*<polyline/);
});

test("olho fechado: Sobra do mês e o aviso de patrimônio incompleto continuam, sem valor", () => {
  const html = home(true, { matches: [], banks: [incomplete] });
  assert.match(html, /Sobra do mês/);
  assert.match(html, /Incompleto: faltam dados/);
  assert.deepEqual(amounts(html), []);
});

/** An element that answers like WebKit: "auto" until it is laid out again after each change. */
function fakeRoom(run) {
  const names = ["document", "getComputedStyle", "ResizeObserver"];
  const had = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  let laidOut = false, resized;
  const changes = (target) => new Proxy(target, {
    set: (object, key, value) => { laidOut = false; object[key] = value; return true; },
    deleteProperty: (object, key) => { laidOut = false; return delete object[key]; },
  });
  const element = {
    onScreen: true, style: changes({ width: "" }), dataset: changes({}),
    get offsetWidth() { return this.onScreen ? 8 : 0; },
    getBoundingClientRect() { laidOut = true; },
  };
  set("document", { fonts: { addEventListener() {}, removeEventListener() {} } });
  // Ten pixels a character, in a font of twenty: half an em each.
  set("getComputedStyle", () => ({ width: laidOut && element.onScreen ? `${(element.dataset.measure ?? "0").length * 10}px` : "auto", fontSize: "20px" }));
  set("ResizeObserver", class { constructor(callback) { resized = callback; } observe() {} disconnect() { resized = () => {}; } });
  try {
    run(element, () => resized());
  } finally {
    names.forEach((name, index) => had[index] ? Object.defineProperty(globalThis, name, had[index]) : delete globalThis[name]);
  }
}

test("largura do valor escondido: medida mesmo quando o WebKit ainda não montou a caixa, e o valor não fica na página", async () => {
  const { keepRoom } = await vite.ssrLoadModule("/src/frontend/components/Amount.tsx");
  fakeRoom((element) => {
    keepRoom(element, "R$ 12,34");
    assert.equal(element.style.width, "4em");
    assert.deepEqual({ ...element.dataset }, {});
  });
});

test("largura do valor escondido: o que não aparece nesta tela é medido quando passa a aparecer, já com o valor novo", async () => {
  const { keepRoom } = await vite.ssrLoadModule("/src/frontend/components/Amount.tsx");
  fakeRoom((element, resize) => {
    keepRoom(element, "R$ 12,34")();
    element.onScreen = false;
    keepRoom(element, "R$ 1.234,56");
    assert.equal(element.style.width, "");
    element.onScreen = true;
    resize();
    assert.equal(element.style.width, "5.5em");
  });
});

test("olho fechado: revisão da semana", async () => {
  const { ReviewCard } = await vite.ssrLoadModule("/src/frontend/components/ReviewCard.tsx");
  const { default: Dashboard } = await vite.ssrLoadModule("/src/frontend/pages/Dashboard.tsx");
  const { reviewWeek } = await vite.ssrLoadModule("/src/frontend/insights/week.ts");
  const { addDays } = await vite.ssrLoadModule("/src/date.ts");
  // The card only shows from Sunday to Tuesday.
  const RealDate = Date;
  const monday = new RealDate("2026-12-28T15:00:00Z").getTime();
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [monday])); }
    static now() { return monday; }
  };
  try {
    const { end } = reviewWeek("2026-12-28");
    weekEntries = Array.from({ length: 9 }, (_, week) => ({
      id: `w${week}`, date: addDays(end, -7 * week - 2), description: "Mercado", amount: week ? -20000 : -34567,
      kind: "expense", category: "Mercado", status: "confirmed", source: "statement",
    }));
    const render = (visible) => inBrowser(undefined, () => renderToStaticMarkup(createElement(Dashboard, {
      data: { ...panel, matches: [], summary: null }, month, onMonth() {}, monthControl: null, unread: 0, onAskNix() {}, invoiceReminders: null,
      openEditor() {}, navigate() {}, matchActions: { hidden: new Set() }, refresh: nothing, balanceVisible: visible, onToggleBalance() {},
      onDismissSummary() {}, onSummaryHistory() {},
      review: createElement(ReviewCard, { entries: nothing, revision: null, onOpen() {} }),
    })).replace(/\s| /g, " "));
    assert.match(render(true), /Saíram R\$ 345,67/);
    assert.match(render(true), /a mais que o normal/);
    assert.match(render(false), /Saíram/);
    assert.deepEqual(amounts(render(false)), []);
  } finally {
    globalThis.Date = RealDate;
    weekEntries = undefined;
  }
});

test("as outras telas não mudam com o olho fechado: a mesma linha mostra o valor fora do Início", async () => {
  const { Entries } = await vite.ssrLoadModule("/src/frontend/components/common.tsx");
  const html = renderToStaticMarkup(createElement(Entries, { entries: panel.recent, onEdit() {} }));
  assert.match(html, /67,89/);
  assert.doesNotMatch(html, /amount-hidden/);
});

test("olho fechado: o cofrinho some também no Patrimônio e em Contas; os outros valores dessas telas seguem", async () => {
  const { default: NetWorth } = await vite.ssrLoadModule("/src/frontend/pages/NetWorth.tsx");
  const { default: Cards } = await vite.ssrLoadModule("/src/frontend/pages/Cards.tsx");
  const { addDays, todayInSaoPaulo } = await vite.ssrLoadModule("/src/date.ts");
  const account = { ...panel.accounts[0], reserve: { cents: 76543, counted: 76543, at: `${todayInSaoPaulo()}T12:00:00Z` } };
  const data = { ...panel, matches: [], accounts: [account] };
  // Yesterday knew nothing of it: the note about the step is on screen too.
  const history = [{ date: addDays(todayInSaoPaulo(), -1), accounts: 400000, investments: 0, cards: 0 }];
  const screens = {
    networth: (hidden) => createElement(NetWorth, {
      data: { ...data, netWorthHistory: history, reserveArrivals: [{ date: todayInSaoPaulo(), value: 76543 }] }, navigate() {}, hidden }),
    cards: (hidden) => createElement(Cards, { data, cards: data.cards, commands: { refresh: nothing }, openEditor() {}, navigate() {},
      showNotice() {}, openBill() {}, hidden }),
  };
  for (const [name, screen] of Object.entries(screens)) {
    const render = (hidden) => inBrowser(undefined, () => renderToStaticMarkup(screen(hidden))).replace(/\s| /g, " ");
    const open = render(false);
    assert.match(open, /Cofrinho/, name);
    assert.doesNotMatch(open, /guardado/i, name);
    assert.match(open, /765,43/, name);
    const closed = render(true);
    assert.match(closed, /Cofrinho/, name);
    assert.doesNotMatch(closed, /765,43/, name);
    assert.match(closed, /5\.555,55/, name);
  }
});
