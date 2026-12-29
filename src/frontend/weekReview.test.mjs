// "Pede atenção" da revisão da semana: sem as faturas não lista nenhuma e avisa; recebimento não é
// perguntado como pagamento. Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite;
let WeekReview;
let data;

before(async () => {
  // A first render runs no effects: give the screen a week already read, with no spending.
  const readEntries = {
    name: "read-entries",
    enforce: "pre",
    load: (id) => id.endsWith("/useEntries.ts") ? "export const useEntries = () => ({ entries: [], reload: async () => {} });" : undefined,
  };
  vite = await createServer({ configFile: false, plugins: [readEntries], server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ default: WeekReview } = await vite.ssrLoadModule("/src/frontend/pages/WeekReview.tsx"));
  const { createDemoService } = await vite.ssrLoadModule("/src/backend/demo.ts");
  const { todayInSaoPaulo } = await vite.ssrLoadModule("/src/date.ts");
  const month = todayInSaoPaulo().slice(0, 7);
  data = { ...await createDemoService().dashboard(month), month, categoryBudgets: [], matches: [] };
});
after(() => vite.close());

const render = (changes) => {
  const nothing = async () => {};
  const props = { data: { ...data, ...changes }, entries: nothing, alerts: [], hidden: new Set(), openEditor: nothing, openBill: nothing, navigate: nothing, refresh: nothing };
  return renderToStaticMarkup(createElement(WeekReview, props)).replace(/\s/g, " ");
};

test("sem as faturas, a revisão não lista nenhuma e mostra que essa parte não veio", () => {
  const html = render({ failedParts: ["invoices", "bills"] });
  assert.match(html, /Pede atenção/);
  assert.match(html, /As faturas não vieram, então não aparecem aqui\./);
  assert.match(html, /Tentar de novo/);
  assert.doesNotMatch(html, /Fatura (vence|venceu|sem confirmação)/);
});

test("com as faturas e nada pendente, não há bloco de atenção", () => {
  assert.doesNotMatch(render({}), /Pede atenção|não vieram/);
});

test("pergunta de recebimento não diz que foi paga", () => {
  const recurrences = [{ ...data.recurrences[0], id: "r:renda", description: "Renda Ficticia", kind: "income" }];
  const match = { id: "m1", status: "suggested", kind: "recurrence", recurrenceId: "r:renda", month: data.month, createdAt: "2026-01-01", entry: { date: `${data.month}-01`, description: "Pix recebido", amount: 1000 } };
  const html = render({ recurrences, matches: [match] });
  assert.match(html, /Renda Ficticia já caiu\?/);
  assert.doesNotMatch(html, /foi paga\?/);
});
