// Salvar o nome e a foto em Dados pessoais quando o painel demora ou falha ao recarregar. Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";
import { waitLimit } from "./limit.ts";

// Sem navegador nos testes: os hooks destas telas são trocados por uma versão mínima.
const hooks = {
  name: "hooks-de-teste",
  enforce: "pre",
  transform: (code, id) => (/(Settings\.tsx|PhotoEditor\.tsx|savingName\.ts)$/.test(id)
    ? code.replace(/from "react";/, 'from "virtual:hooks";') : undefined),
  resolveId: (id) => (id === "virtual:hooks" ? "\0hooks"
    : id.endsWith("theme/ThemeProvider") ? "\0tema" : undefined),
  load: (id) => (id === "\0hooks"
    ? `export const useState = (initial) => globalThis.telaDeTeste.useState(initial);
       export const useRef = (initial) => globalThis.telaDeTeste.useRef(initial);
       export const useEffect = (effect, deps) => globalThis.telaDeTeste.useEffect(effect, deps);
       export const useSyncExternalStore = (subscribe, read) => read();`
    : id === "\0tema" ? "export const themeLabels = {}; export const useTheme = () => ({});"
    : undefined),
};

let vite;
let Settings;
before(async () => {
  vite = await createServer({ configFile: false, plugins: [hooks], server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ default: Settings } = await vite.ssrLoadModule("/src/frontend/pages/Settings.tsx"));
});
after(() => vite.close());

const turn = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 5; i++) await turn(); };
const hang = () => new Promise(() => {});
const fail = async () => { throw new Error("falha fictícia"); };

function find(node, match) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, match);
      if (found) return found;
    }
  } else if (node?.props) return match(node.props, node.type) ? node : find(node.props.children, match);
}

/** Dados pessoais of an account whose panel shows `name`. Mounted anew, as after signing in. */
function personal(name, { saveProfile, refresh }) {
  const calls = [];
  const notices = [];
  const props = {
    screen: "settings-personal", month: "2026-12", preview: true, email: "",
    data: { profile: { name } },
    commands: {
      saveProfile: async (...args) => { calls.push(args); await saveProfile?.(...args); },
      refresh: refresh ?? (async () => {}),
    },
    showNotice: (message, kind) => notices.push([message, kind ?? "success"]),
    navigate: () => {}, goBack: () => {},
  };
  const Personal = find(Settings(props), (_, type) => type?.name === "Personal").type;
  const cells = [];
  let queue = [];
  let at = 0;
  let tree;
  const runtime = {
    useState(initial) {
      const n = at++;
      if (!(n in cells)) cells[n] = initial;
      return [cells[n], (next) => { cells[n] = next; render(); }];
    },
    useRef(current) {
      return (cells[at++] ??= { current });
    },
    useEffect(effect, deps) {
      const n = at++;
      if (!cells[n] || deps.some((value, i) => value !== cells[n][i])) queue.push(effect);
      cells[n] = deps;
    },
  };
  function render() {
    at = 0;
    globalThis.telaDeTeste = runtime;
    tree = Personal(props);
    const effects = queue;
    queue = [];
    effects.forEach((effect) => effect());
  }
  render();
  const element = (match) => find(tree, match)?.props;
  /** Rendered again first: the shared "saving" flag does not render this stand-in by itself. */
  const read = (match) => { render(); return element(match); };
  const field = () => read((p) => p.name === "name");
  return {
    calls,
    notices,
    name: () => field().value,
    type: (value) => field().onChange({ target: { value } }),
    submit: () => { read((_, type) => type === "form").onSubmit({ preventDefault() {} }); },
    saveDisabled: () => read((p) => p.children === "Salvar").disabled,
    photoDisabled: () => read((p) => p["aria-haspopup"] === "dialog").disabled,
    photo(file) {
      read((p) => p["aria-haspopup"] === "dialog").onClick();
      return element((p) => p.onSave).onSave(file);
    },
    panel(next) {
      props.data = { profile: { name: next } };
      render();
    },
  };
}

test("nome gravado com o painel que nunca responde é sucesso, e a foto não reenvia o nome", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const screen = personal("Nome Antigo", { refresh: hang });
  screen.type("Nome Novo");
  screen.submit();
  await settle();
  t.mock.timers.tick(waitLimit * 2);
  await settle();
  assert.deepEqual(screen.notices, [["Perfil atualizado.", "success"]]);
  assert.equal(screen.name(), "Nome Novo", "o campo não volta ao nome antigo");
  assert.equal(screen.saveDisabled(), true);
  assert.equal(screen.photoDisabled(), false);
  void screen.photo(null);
  await settle();
  assert.deepEqual(screen.calls.at(-1), [undefined, null]);
});

test("nome gravado com o painel que falha é sucesso, e a foto não reenvia o nome", async () => {
  const screen = personal("Nome Antigo", { refresh: fail });
  screen.type("Nome Novo");
  screen.submit();
  await settle();
  assert.deepEqual(screen.notices, [["Perfil atualizado.", "success"]]);
  assert.equal(screen.name(), "Nome Novo");
  assert.equal(screen.photoDisabled(), false);
  const file = { name: "foto-ficticia.jpg" };
  await assert.rejects(screen.photo(file));
  assert.deepEqual(screen.calls.at(-1), [undefined, file]);
});

test("depois que o painel chega, o campo volta a seguir o nome dele", async () => {
  const screen = personal("Nome Antigo", {});
  screen.type("Nome Novo");
  screen.submit();
  await settle();
  screen.panel("Nome Novo");
  assert.equal(screen.name(), "Nome Novo");
  screen.panel("Nome de Outro Aparelho");
  assert.equal(screen.name(), "Nome de Outro Aparelho");
  assert.equal(screen.saveDisabled(), true);
});

test("o nome salvo numa conta não vai para a outra", async () => {
  const first = personal("Conta A", { refresh: fail });
  first.type("Nome da Conta A");
  first.submit();
  await settle();
  const second = personal("Conta B", {});
  assert.equal(second.name(), "Conta B");
  await second.photo(null);
  assert.deepEqual(second.calls, [[undefined, null]]);
});

test("nome que não grava no limite é erro, destrava a foto e mantém o que foi digitado", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let read = 0;
  const screen = personal("Nome Antigo", { saveProfile: hang, refresh: async () => { read++; } });
  screen.type("Nome Novo");
  screen.submit();
  await settle();
  assert.equal(screen.photoDisabled(), true);
  t.mock.timers.tick(waitLimit);
  await settle();
  assert.deepEqual(screen.notices, [["Não foi possível atualizar o perfil.", "error"]]);
  assert.equal(screen.name(), "Nome Novo");
  assert.equal(screen.saveDisabled(), false);
  assert.equal(screen.photoDisabled(), false);
  assert.equal(read, 0);
});
