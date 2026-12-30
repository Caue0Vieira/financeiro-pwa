// Os estados da tela Notificações, o sininho do Início e onde o Nix fica em cada tela. Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite;
let Notifications;
let common;
let askNix;
let Bell;

before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ default: Notifications } = await vite.ssrLoadModule("/src/frontend/pages/Notifications.tsx"));
  common = await vite.ssrLoadModule("/src/frontend/components/common.tsx");
  askNix = await vite.ssrLoadModule("/src/frontend/components/AskNix.tsx");
  ({ Bell } = await vite.ssrLoadModule("/src/frontend/components/Bell.tsx"));
});
after(() => vite.close());

/** Only synchronous: the other test files share this process. */
function online(value, run) {
  const had = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: value }, configurable: true, writable: true });
  try { return run(); } finally { if (had) Object.defineProperty(globalThis, "navigator", had); else delete globalThis.navigator; }
}
const nothing = () => {};
const list = (changes, connected = true) => online(connected, () => renderToStaticMarkup(createElement(Notifications, {
  notices: { items: [], more: false, status: "ready", fromDevice: false, unread: 0, loadingMore: false, shown: 0, load: async () => {}, showMore: async () => {}, restart: nothing, markRead: async () => {}, markAllRead: async () => {}, ...changes },
  onOpen: nothing, onChoose: nothing, notify: nothing,
})));
const items = [
  { id: "2", kind: "contribution_day", title: "Dia de aporte", body: "Texto fictício.", url: "/?abrir=investments", createdAt: new Date().toISOString(), read: false },
  { id: "1", kind: "bill_due", title: "Conta a vencer", body: "Luz: R$ 10,00.", url: "/?abrir=commitments", createdAt: "2020-01-02T12:00:00Z", read: true },
];

test("carregando: esqueleto, sem dizer que está vazio", () => {
  for (const status of ["idle", "loading"]) {
    const html = list({ status });
    assert.equal(html.split('class="ic-skel"').length - 1, 4);
    assert.doesNotMatch(html, /Nenhum aviso|não vieram|Marcar todas/);
  }
});

test("vazio e erro são telas diferentes", () => {
  const empty = list({});
  assert.match(empty, /Nenhum aviso por enquanto/);
  assert.match(empty, /Escolher avisos/);
  assert.doesNotMatch(empty, /Tentar de novo/);
  const failed = list({ status: "failed" });
  assert.match(failed, /Os avisos não vieram/);
  assert.match(failed, /Tentar de novo/);
  assert.doesNotMatch(failed, /Nenhum aviso|Marcar todas|Escolher avisos/);
  assert.match(list({ status: "failed" }, false), /Sem internet/);
});

test("com avisos: grupos, não lida marcada, e marcar todas só quando há o que marcar", () => {
  const html = list({ items, unread: 1, shown: 2 });
  assert.match(html, />Hoje<[\s\S]*Dia de aporte[\s\S]*>Antes<[\s\S]*Conta a vencer/);
  assert.equal(html.split("data-unread").length - 1, 1);
  assert.match(html, /\(não lida\)/);
  assert.doesNotMatch(html, /disabled=""/);
  assert.match(list({ items, unread: 0, shown: 2 }), /disabled=""[^>]*>(?:(?!<\/button>)[\s\S])*Marcar todas/);
});

test("ver mais aparece quando há anteriores aqui ou no servidor", () => {
  assert.match(list({ items, shown: 1 }), /Ver mais/);
  assert.match(list({ items, shown: 2, more: true }), /Ver mais/);
  assert.doesNotMatch(list({ items, shown: 2 }), /Ver mais/);
});

test("sem internet: a lista guardada continua, com a faixa, sem poder marcar", () => {
  const html = list({ items, unread: 1, shown: 2, status: "failed" }, false);
  assert.match(html, /Sem internet\. Estes são os avisos guardados\./);
  assert.match(html, /Dia de aporte/);
  assert.match(html, /disabled=""/);
  // Com internet e a leitura falhando, a lista não some.
  assert.match(list({ items, shown: 2, status: "failed" }), /Não foi possível atualizar[\s\S]*Tentar de novo[\s\S]*Dia de aporte/);
});

test("o sininho diz quantas e some com a marca em zero", () => {
  const bell = (unread) => renderToStaticMarkup(createElement(Bell, { unread, onOpen: nothing, className: "", size: 20 }));
  assert.match(bell(12), /aria-label="Notificações, 12 não lidas"[\s\S]*<b aria-hidden="true">9\+<\/b>/);
  assert.doesNotMatch(bell(0), /<b[ >]/);
});

test("o cabeçalho leva o botão do Nix, menos onde ele não tem botão (Início e chat)", () => {
  const heading = (open) => renderToStaticMarkup(createElement(askNix.NixNavigation.Provider, { value: open }, createElement(common.PageHeading, { title: "Tela" })));
  assert.match(heading(nothing), /aria-label="Falar com o Nix"/);
  assert.doesNotMatch(heading(null), /Nix/);
});
