// A ligação da tela de preferências com a gravação: sair, voltar e desativar. Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { defaultPreferences } from "../notices.ts";
import { waitLimit } from "./limit.ts";

// Sem navegador nos testes: os hooks da tela são trocados por uma versão mínima, que roda os efeitos.
const hooks = {
  name: "hooks-de-teste",
  enforce: "pre",
  transform: (code, id) => (/(PushSettings\.tsx|useOnline\.ts)$/.test(id) ? code.replace(/from "react";/, 'from "virtual:hooks";') : undefined),
  resolveId: (id) => (id === "virtual:hooks" ? "\0hooks" : undefined),
  load: (id) => (id === "\0hooks"
    ? `export { Fragment } from "react";
       export const useState = (initial) => globalThis.telaDeTeste.useState(initial);
       export const useEffect = (effect, deps) => globalThis.telaDeTeste.useEffect(effect, deps);`
    : undefined),
};

let vite;
let PushSettings;
before(async () => {
  vite = await createServer({ configFile: false, plugins: [hooks], server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ PushSettings } = await vite.ssrLoadModule("/src/frontend/components/PushSettings.tsx"));
});
after(() => vite.close());

const turn = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 5; i++) await turn(); };

function mount(props) {
  const cells = [];
  const effects = new Map();
  let queue = [];
  let at = 0;
  let tree;
  const screen = {
    useState(initial) {
      const n = at++;
      if (!(n in cells)) cells[n] = typeof initial === "function" ? initial() : initial;
      return [cells[n], (next) => { cells[n] = typeof next === "function" ? next(cells[n]) : next; render(); }];
    },
    useEffect(effect, deps) {
      const n = at++;
      if (!(n in cells) || deps.some((value, i) => value !== cells[n][i])) queue.push([n, effect]);
      cells[n] = deps;
    },
  };
  function render() {
    at = 0;
    globalThis.telaDeTeste = screen;
    tree = PushSettings(props);
    const due = queue;
    queue = [];
    // As in React: the previous run of an effect is cleaned up before the next.
    for (const [n, effect] of due) {
      effects.get(n)?.();
      effects.set(n, effect());
    }
  }
  render();
  const all = (node, match, found = []) => {
    if (Array.isArray(node)) node.forEach((child) => all(child, match, found));
    else if (node?.props) {
      if (match(node.props, node.type)) found.push(node.props);
      all(node.props.children, match, found);
    }
    return found;
  };
  return {
    amount: () => all(tree, (p) => p.name === "largeExpenseMin")[0],
    switches: () => all(tree, (p) => p.role === "switch"),
    button: (label) => all(tree, (p, type) => type === "button" && [p.children].flat().includes(label))[0],
    text: () => JSON.stringify(tree),
    leave: () => effects.forEach((cleanup) => cleanup?.()),
  };
}

/** Runs with a pretend browser whose device already has notices on. */
async function device(run) {
  const sub = { endpoint: "https://push.example.test/aparelho", toJSON: () => ({ keys: {} }), unsubscribe: async () => true };
  const fake = {
    window: { matchMedia: () => ({ matches: false }), PushManager: true, Notification: true, addEventListener() {}, removeEventListener() {} },
    navigator: { onLine: true, userAgent: "teste", serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => sub } }) } },
    Notification: { permission: "granted" },
  };
  const before = Object.fromEntries(Object.keys(fake).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(fake)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const push = {
    sent: [], reads: 0, notices: [],
    preferences: async () => { push.reads++; return { ...defaultPreferences }; },
    update: async (endpoint, preferences) => { push.sent.push(preferences); },
    remove: async () => {},
  };
  const props = { push, preview: false, showNotice: (message, kind) => push.notices.push([message, kind ?? "success"]) };
  try {
    await run(push, props);
  } finally {
    for (const [name, descriptor] of Object.entries(before)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
    delete globalThis.telaDeTeste;
  }
}

test("sair da tela envia o Gasto alto que ainda esperava", () => device(async (push, props) => {
  const screen = mount(props);
  await settle();
  screen.amount().onValueChange(12300);
  assert.equal(push.sent.length, 0);
  screen.leave();
  assert.equal(push.sent[0]?.largeExpenseMin, 12300);
  await settle();
}));

test("sair e voltar com uma gravação sem resposta abre na hora, sem segunda fila", (t) => device(async (push, props) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  push.update = (endpoint, preferences) => { push.sent.push(preferences); return new Promise(() => {}); };
  const first = mount(props);
  await settle();
  first.switches()[0].onChange({ target: { checked: false } });
  first.leave();
  const second = mount(props);
  await settle();
  assert.equal(second.switches()[0].checked, false);
  assert.equal(push.reads, 1, "não lê por cima do que está a caminho");
  second.switches()[1].onChange({ target: { checked: false } });
  assert.equal(push.sent.length, 1);
  t.mock.timers.tick(waitLimit);
  await settle();
  assert.equal(push.sent.length, 2);
  assert.deepEqual([push.sent[1].billDue, push.sent[1].invoiceClosing], [true, false]);
  assert.equal(second.switches()[0].checked, true, "o que não gravou volta");
  t.mock.timers.tick(waitLimit);
  await settle();
}));

test("abrir a tela tem um único limite, mesmo que a leitura nunca responda", (t) => device(async (push, props) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  push.preferences = () => new Promise(() => {});
  const screen = mount(props);
  await settle();
  assert.match(screen.text(), /Verificando/);
  t.mock.timers.tick(waitLimit);
  await settle();
  assert.match(screen.text(), /Não foi possível verificar os avisos\./);
  assert.ok(screen.button("Tentar de novo"));
}));

test("Tentar de novo abre a tela outra vez, com o mesmo limite", (t) => device(async (push, props) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  push.preferences = () => new Promise(() => {});
  const screen = mount(props);
  await settle();
  t.mock.timers.tick(waitLimit);
  await settle();
  screen.button("Tentar de novo").onClick();
  await settle();
  assert.match(screen.text(), /Verificando/);
  t.mock.timers.tick(waitLimit);
  await settle();
  push.preferences = async () => ({ ...defaultPreferences });
  screen.button("Tentar de novo").onClick();
  await settle();
  assert.ok(screen.button("Desativar"));
}));

test("desativar não espera a gravação parada, e falha no servidor é sucesso", (t) => device(async (push, props) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal;
  push.update = (endpoint, preferences, s) => { signal = s; push.sent.push(preferences); return new Promise(() => {}); };
  push.remove = async () => { throw new Error("falha fictícia"); };
  const screen = mount(props);
  await settle();
  screen.switches()[0].onChange({ target: { checked: false } });
  screen.button("Desativar").onClick();
  await settle();
  assert.equal(signal.aborted, true);
  assert.ok(screen.button("Desativar") === undefined);
  assert.deepEqual(push.notices, [["Notificações desativadas neste aparelho.", "success"]]);
}));
