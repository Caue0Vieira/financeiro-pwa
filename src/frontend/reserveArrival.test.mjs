// O cofrinho que o app passa a ver não é ganho nem perda, em nenhum período, no Patrimônio e no cartão do Início.
// Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { addDays, shiftMonth, todayInSaoPaulo } from "../date.ts";

const today = todayInSaoPaulo();
let vite, NetWorth, NetWorthCard, netWorthLib, demo;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ default: NetWorth } = await vite.ssrLoadModule("/src/frontend/pages/NetWorth.tsx"));
  ({ NetWorthCard } = await vite.ssrLoadModule("/src/frontend/components/NetWorthCard.tsx"));
  netWorthLib = await vite.ssrLoadModule("/src/netWorth.ts");
  const { createDemoService } = await vite.ssrLoadModule("/src/backend/demo.ts");
  demo = await createDemoService().dashboard(today.slice(0, 7));
});
after(() => vite.close());

const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const day = (back) => addDays(today, -back);
const point = (back, accounts, reserved) => ({ date: day(back), accounts, investments: 0, cards: 0, ...(reserved !== undefined && { reserved }) });
const bank = (id, balance, reserve) => ({ id, name: `Banco ${id}`, balance,
  ...(reserve !== undefined && { reserve: { cents: reserve, counted: reserve, at: `${today}T12:00:00Z` } }) });
const arrived = (back, value) => ({ date: day(back), value });

/** Nothing really moved in any of them: history, banks now, arrivals of the banks still here, notes on screen. */
const cases = {
  "o banco com o cofrinho saiu do app": [[point(20, 100000), point(10, 100000, 50000)], [bank("Alfa", 100000)], [], 0],
  "o banco informou que não havia e depois a pessoa guardou": [
    [point(20, 100000), point(10, 100000, 0)], [bank("Alfa", 50000, 50000)], [arrived(10, 0)], 0],
  "um segundo banco passa a informar": [
    [point(20, 100000), point(10, 100000, 50000)], [bank("Alfa", 100000, 50000), bank("Beta", 0, 30000)],
    [arrived(10, 50000), arrived(0, 30000)], 2],
  "um segundo banco, com o primeiro já em todo o histórico": [
    [point(20, 100000, 50000), point(10, 100000, 50000)], [bank("Alfa", 100000, 50000), bank("Beta", 0, 30000)],
    [arrived(40, 50000), arrived(0, 30000)], 1],
  "guardou mais depois da chegada": [
    [point(20, 100000), point(10, 100000, 50000)], [bank("Alfa", 90000, 60000)], [arrived(10, 50000)], 1],
  "retirou tudo depois da chegada": [
    [point(20, 100000), point(10, 100000, 50000)], [bank("Alfa", 150000, 0)], [arrived(10, 50000)], 1],
};

const dataOf = ([history, accounts, reserveArrivals]) => ({
  ...demo, investments: [], invested: 0, cards: [], banks: [], accounts, netWorthHistory: history, reserveArrivals,
});

for (const [name, scene] of Object.entries(cases)) {
  test(name, () => {
    const data = dataOf(scene);
    const now = netWorthLib.netWorth(data);
    // 1M, 3M, 6M, 1A e Tudo, como o Patrimônio corta; o cartão do Início usa 1M.
    for (const months of [1, 3, 6, 12, 0]) {
      const from = months ? shiftMonth(today.slice(0, 7), -months) + today.slice(7) : "";
      const series = netWorthLib.netWorthSeries(data.netWorthHistory, now, today, from);
      assert.equal(netWorthLib.netWorthChange(series, data.reserveArrivals).change, 0, `${months}M`);
    }
    const page = text(renderToStaticMarkup(createElement(NetWorth, { data, navigate() {} })));
    assert.match(page, /R\$\s0,00 desde/);
    assert.doesNotMatch(page, /[+-]R\$\s[\d.,]+ desde/);
    assert.equal(page.match(/O salto de \d{2} de \S+ é o cofrinho \(R\$\s[\d.,]+\), que o app passou a ver\. Não é ganho\./g)?.length ?? 0,
      scene[3], "uma frase por chegada");
    assert.doesNotMatch(page, /guardado/i);
    const card = text(renderToStaticMarkup(createElement(NetWorthCard, { data, onOpen() {} })));
    assert.match(card, /R\$\s0,00 desde/);
  });
}

test("um período que começa depois da chegada conta as mudanças como qualquer outra", () => {
  const series = [point(5, 100000, 50000), point(0, 100000, 60000)];
  assert.equal(netWorthLib.netWorthChange(series, [arrived(10, 50000)]).change, 10000);
});

test("\"De onde vem\" soma a mesma variação do total", () => {
  const page = text(renderToStaticMarkup(createElement(NetWorth, { data: dataOf(cases["guardou mais depois da chegada"]), navigate() {} })));
  // Contas -100 e Cofrinho +100 sobre o que chegou.
  assert.match(page, /-R\$\s100,00/);
  assert.match(page, /\+R\$\s100,00/);
});

test("um valor que o banco deixou de mandar aparece como incompleto, sem pedir nada", () => {
  const data = { ...dataOf(cases["guardou mais depois da chegada"]),
    banks: [{ itemId: "b", name: "Banco Alfa", accountIds: [], bankUpdatedAt: null, stale: [], old: true }] };
  const page = text(renderToStaticMarkup(createElement(NetWorth, { data, navigate() {} })));
  assert.match(page, /Total incompleto\..*O cofrinho do Banco Alfa não veio agora: vale o último valor\./);
  assert.doesNotMatch(page, /[Rr]econect|[Aa]tualize/);
  assert.match(text(renderToStaticMarkup(createElement(NetWorthCard, { data, onOpen() {} }))), /Incompleto: cofrinho desatualizado/);
});
