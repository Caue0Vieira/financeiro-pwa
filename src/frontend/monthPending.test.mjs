// O número de um mês nunca aparece com o nome de outro: enquanto o mês escolhido não chega, as
// telas do mês mostram o seletor e um aviso no lugar dos números. Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite;
let FinanceApp;
let data;

/**
 * Lends the first render what a browser would give it. Only synchronous work: test files share
 * this process, and none of them must see these globals.
 */
function inBrowser(run) {
  const names = ["window", "localStorage"];
  const had = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const listens = { addEventListener() {}, removeEventListener() {} };
  set("window", { ...listens, location: new URL("http://localhost/"), history: { state: null }, matchMedia: () => ({ ...listens, matches: false }) });
  set("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  try {
    return run();
  } finally {
    names.forEach((name, index) => had[index] ? Object.defineProperty(globalThis, name, had[index]) : delete globalThis[name]);
  }
}

before(async () => {
  // The theme button follows the system's theme, which only exists in a real browser.
  const noThemeButton = {
    name: "no-theme-button",
    enforce: "pre",
    load: (id) => id.endsWith("/components/ThemeToggle.tsx") ? "export const ThemeToggle = () => null;" : undefined,
  };
  vite = await createServer({ configFile: false, plugins: [noThemeButton], server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ default: FinanceApp } = await vite.ssrLoadModule("/src/frontend/FinanceApp.tsx"));
  const { createDemoService } = await vite.ssrLoadModule("/src/backend/demo.ts");
  const demo = await createDemoService().dashboard("2026-12");
  data = { ...demo, month: "2026-12", received: 111111, expenses: 222222, toPay: 333333, projectedSurplus: 444444 };
});
after(() => vite.close());

/** The home screen as HTML. */
const home = (props) => inBrowser(() => {
  const nothing = async () => {};
  return renderToStaticMarkup(createElement(FinanceApp, {
    data, onMonth() {}, commands: { refresh: nothing }, importView: null, preview: false, email: "", onSignOut: nothing, ...props,
  })).replace(/\s/g, " ");
});
/** The month's totals of the panel in hand, as the screens write them. */
const totals = /1\.111,11|2\.222,22|3\.333,33|4\.444,44/;

test("o mês escolhido é o dos números: eles aparecem", () => {
  const html = home({ selectedMonth: "2026-12" });
  assert.match(html, totals);
  assert.doesNotMatch(html, /month-pending/);
});

test("sem internet, um mês que o aparelho não tem não mostra os números de outro", () => {
  const html = home({ selectedMonth: "2026-11", monthProblem: "offline" });
  assert.doesNotMatch(html, totals);
  assert.match(html, /novembro de 2026 não estão guardados neste aparelho/);
  assert.match(html, /Voltar para dezembro de 2026/);
  assert.match(html, /value="2026-11"/);
});

test("com internet e a leitura falhando, também não, e dá para tentar de novo", () => {
  const html = home({ selectedMonth: "2026-11", monthProblem: "failed" });
  assert.doesNotMatch(html, totals);
  assert.match(html, /Não foi possível carregar os dados de novembro de 2026/);
  assert.match(html, /Voltar para dezembro de 2026/);
  assert.match(html, /Tentar de novo/);
});

test("enquanto o mês carrega, fica um carregando no lugar dos números", () => {
  const html = home({ selectedMonth: "2026-11" });
  assert.doesNotMatch(html, totals);
  assert.match(html, /Carregando novembro de 2026/);
});

test("a fatura de um mês que não chegou mostra o aviso, sem número de outro mês", async () => {
  const module = await vite.ssrLoadModule("/src/frontend/pages/BillView.tsx");
  const unavailable = createElement("p", null, "mês pendente");
  const commands = { search: async () => [], refresh: async () => {} };
  const matchActions = { hidden: new Set() };
  const html = inBrowser(() => renderToStaticMarkup(createElement(module.default, {
    data, cardId: "card:x", month: "2026-11", commands, openEditor: () => {}, matchActions, unavailable,
  })));
  assert.match(html, /mês pendente/);
  assert.doesNotMatch(html, /R\$/);
});

test("orçamento e contas a pagar trocam os números pelo mesmo aviso", async () => {
  const placeholder = createElement("p", null, "mês pendente");
  const monthControl = createElement("p", null, "seletor");
  const nothing = () => {};
  const matchActions = { hidden: new Set() };
  const screens = [
    ["/src/frontend/pages/Planning.tsx", "default", { data, placeholder, monthControl, analyze: nothing, openEditor: nothing }],
    ["/src/frontend/pages/Commitments.tsx", "default", { data, placeholder, monthControl, setModal: nothing, openView: nothing, matchActions, refresh: nothing }],
    ["/src/frontend/pages/Commitments.tsx", "CommitmentDetail", { view: "fixed", data, placeholder, monthControl, setModal: nothing, matchActions }],
  ];
  for (const [path, name, props] of screens) {
    const module = await vite.ssrLoadModule(path);
    const html = inBrowser(() => renderToStaticMarkup(createElement(module[name], props)));
    assert.match(html, /mês pendente/, `${path} ${name}`);
    assert.match(html, /seletor/, `${path} ${name}`);
    assert.doesNotMatch(html, /R\$/, `${path} ${name}`);
  }
});

test("o cartão de saldo só parece carregando enquanto o mês carrega", () => {
  const waiting = home({ selectedMonth: "2026-11" });
  assert.match(waiting, /home-balance-wait/);
  assert.doesNotMatch(waiting, /Sobra indisponível/);
  for (const monthProblem of ["failed", "offline"]) {
    const html = home({ selectedMonth: "2026-11", monthProblem });
    assert.doesNotMatch(html, /home-balance-wait/);
    assert.match(html, /Sobra indisponível/);
  }
});
