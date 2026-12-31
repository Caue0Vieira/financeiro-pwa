// "Sobra do mês": o número do Início é entradas menos gastos, e é dito assim em todo lugar que o mostra.
// Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite;
let FinanceApp;
let demo;

/** Only synchronous work: test files share this process, and none of them must see these globals. */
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
  const noThemeButton = {
    name: "no-theme-button",
    enforce: "pre",
    load: (id) => id.endsWith("/components/ThemeToggle.tsx") ? "export const ThemeToggle = () => null;" : undefined,
  };
  vite = await createServer({ configFile: false, plugins: [noThemeButton], server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ default: FinanceApp } = await vite.ssrLoadModule("/src/frontend/FinanceApp.tsx"));
  const { createDemoService } = await vite.ssrLoadModule("/src/backend/demo.ts");
  demo = { ...await createDemoService().dashboard("2026-12"), month: "2026-12" };
});
after(() => vite.close());

const render = (path, name, props) => vite.ssrLoadModule(path).then((module) =>
  inBrowser(() => renderToStaticMarkup(createElement(module[name], props)).replace(/\s/g, " ")));

const home = (data) => inBrowser(() => {
  const nothing = async () => {};
  return renderToStaticMarkup(createElement(FinanceApp, {
    data, selectedMonth: "2026-12", onMonth() {}, commands: { refresh: nothing }, importView: null, preview: false, email: "", onSignOut: nothing,
  })).replace(/\s/g, " ");
});

test("o cartão do Início diz Sobra do mês e que não é o saldo do banco, sobrando ou faltando", () => {
  for (const projectedSurplus of [45000, -120000]) {
    const html = home({ ...demo, projectedSurplus });
    assert.match(html, /home-balance-label">Sobra do mês</);
    assert.match(html, /Sobra de dezembro/);
    assert.match(html, /Entradas menos gastos do mês\. Não é o saldo do banco\./);
    assert.match(html, /Ocultar a sobra do mês/);
    assert.doesNotMatch(html, /Saldo previsto|Previsto em|saldo previsto|mês do saldo/);
  }
});

test("o que o Nix recebe fala em sobra do mês, não em saldo nem em sobra prevista", async () => {
  const { financialSummary } = await vite.ssrLoadModule("/src/frontend/purchase.ts");
  const { assistantFacts } = await vite.ssrLoadModule("/src/frontend/assistantContext.ts");
  for (const text of [financialSummary(demo), assistantFacts(demo, ["budget"])]) {
    assert.match(text, /sobra do mês \(entradas menos gastos; não é o saldo do banco\)/i);
    assert.doesNotMatch(text, /sobra prevista/i);
  }
});

test("o PDF do mês chama entradas menos saídas de Sobra", async () => {
  const { monthPdf } = await vite.ssrLoadModule("/src/frontend/exports.ts");
  const pdf = Buffer.from(monthPdf("2026-11", [], { account: () => "", card: () => "" }, "2026-12-01")).toString("latin1");
  assert.match(pdf, /\(Sobra\)/);
  assert.doesNotMatch(pdf, /\(Saldo\)/);
});

const banks = [
  { itemId: "a", name: "Banco Alfa", accountIds: ["a1"], bankUpdatedAt: null, stale: [], investments: "reconnect" },
  { itemId: "b", name: "Banco Beta", accountIds: ["b1"], bankUpdatedAt: null, stale: [], investments: "none", pots: true },
  { itemId: "c", name: "Banco Gama", accountIds: ["c1"], bankUpdatedAt: null, stale: [], investments: "synced", pots: true },
];

test("o Patrimônio diz que está incompleto e o que falta, sem pedir cadastro", async () => {
  const data = { ...demo, banks };
  const screen = await render("/src/frontend/pages/NetWorth.tsx", "default", { data, navigate() {} });
  assert.match(screen, /Total incompleto/);
  assert.match(screen, /não recebe os investimentos de Banco Alfa/);
  assert.match(screen, /cofrinhos do Banco Beta/);
  assert.doesNotMatch(screen, /Banco Gama/);
  assert.doesNotMatch(screen, /[Cc]adastr|[Cc]onect|[Aa]dicion/);

  const card = await render("/src/frontend/components/NetWorthCard.tsx", "NetWorthCard", { data, visible: true, onOpen() {} });
  assert.match(card, /<small>Incompleto: faltam dados<\/small>/);
});

test("com tudo informado, o Patrimônio não fala em incompleto", async () => {
  const data = { ...demo, banks: [banks[2]] };
  const screen = await render("/src/frontend/pages/NetWorth.tsx", "default", { data, navigate() {} });
  const card = await render("/src/frontend/components/NetWorthCard.tsx", "NetWorthCard", { data, visible: true, onOpen() {} });
  assert.doesNotMatch(screen + card, /[Ii]ncompleto/);
});
