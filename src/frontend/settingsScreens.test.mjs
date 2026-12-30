// Telas abertas pelo Perfil: preferências que falham ou não respondem, desativar avisos e foto durante o nome. Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { defaultPreferences } from "../notices.ts";
import { TimeLimit, waitLimit } from "./limit.ts";
import { preferenceSaver, turnOff } from "./preferenceSaver.ts";

let vite;
let Settings;
let Profile;
let saving;

// O tema de verdade lê a janela do navegador ao ser carregado.
const theme = {
  name: "tema-de-teste",
  enforce: "pre",
  resolveId: (id) => (id.endsWith("theme/ThemeProvider") ? "\0tema" : undefined),
  load: (id) => (id === "\0tema"
    ? "export const themeLabels = { system: 'Automático' }; export const useTheme = () => ({ theme: 'system', setTheme() {} });"
    : undefined),
};

before(async () => {
  vite = await createServer({ configFile: false, plugins: [theme], server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ default: Settings } = await vite.ssrLoadModule("/src/frontend/pages/Settings.tsx"));
  ({ default: Profile } = await vite.ssrLoadModule("/src/frontend/pages/Profile.tsx"));
  saving = await vite.ssrLoadModule("/src/frontend/savingName.ts");
});
after(() => vite.close());

const turn = () => new Promise((resolve) => setImmediate(resolve));
const hang = () => new Promise(() => {});

/** A server that keeps what it is sent, and fails or stays silent when the test says so. */
function server() {
  const self = {
    stored: { ...defaultPreferences },
    shown: { ...defaultPreferences },
    sent: [],
    signals: [],
    failures: [],
    /** One entry per save: "ok", "fail" or a function that answers it. */
    plan: [],
    read: async () => ({ ...self.stored }),
  };
  self.saver = preferenceSaver({
    initial: { ...defaultPreferences },
    save: async (preferences, signal) => {
      self.sent.push(preferences);
      self.signals.push(signal);
      const answer = self.plan.shift() ?? "ok";
      if (typeof answer === "function") return answer(preferences);
      await turn();
      if (answer === "fail") throw new Error("falha fictícia");
      self.stored = preferences;
    },
    read: (signal) => self.read(signal),
  });
  self.saver.watch({ show: (preferences) => { self.shown = preferences; }, fail: (change) => self.failures.push(change) });
  return self;
}

test("preferência que falha volta ao valor gravado e avisa", async () => {
  const s = server();
  s.plan = ["fail"];
  s.saver.change({ billDue: false });
  assert.equal(s.shown.billDue, false, "o interruptor muda na hora");
  await s.saver.settled();
  assert.equal(s.shown.billDue, true);
  assert.equal(s.stored.billDue, true);
  assert.deepEqual(s.failures, [{ billDue: false }]);
});

test("dois toques seguidos: a falha de um não desfaz o outro", async () => {
  for (const [plan, billDue, budget] of [[["fail", "ok"], true, false], [["ok", "fail"], false, true]]) {
    const s = server();
    s.plan = [...plan];
    s.saver.change({ billDue: false });
    s.saver.change({ budget: false });
    await s.saver.settled();
    assert.deepEqual([s.stored.billDue, s.stored.budget], [billDue, budget], `gravado, ${plan}`);
    assert.deepEqual(s.shown, s.stored, "a tela mostra o que foi gravado");
    assert.equal(s.failures.length, 1);
  }
});

test("o que muda durante um envio vai junto no próximo", async () => {
  const s = server();
  s.saver.change({ billDue: false });
  s.saver.change({ budget: false });
  s.saver.change({ subscriptions: false });
  await s.saver.settled();
  assert.equal(s.sent.length, 2);
  assert.deepEqual([s.stored.billDue, s.stored.budget, s.stored.subscriptions], [false, false, false]);
});

test("depois de uma falha, a tela mostra o que o servidor tem, mesmo que ele tenha gravado", async () => {
  const s = server();
  s.plan = ["fail"];
  s.saver.change({ billDue: false });
  s.stored = { ...s.stored, billDue: false };
  await s.saver.settled();
  assert.equal(s.shown.billDue, false);
});

test("gravação que nunca responde é cancelada no limite e a próxima é enviada", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = server();
  s.plan = [hang];
  s.saver.change({ billDue: false });
  s.saver.change({ budget: false });
  t.mock.timers.tick(waitLimit - 1);
  await turn();
  assert.equal(s.sent.length, 1);
  assert.equal(s.signals[0].aborted, false);
  t.mock.timers.tick(1);
  await turn();
  await turn();
  await s.saver.settled();
  assert.equal(s.signals[0].aborted, true, "o pedido é cancelado, não só abandonado");
  assert.deepEqual([s.stored.billDue, s.stored.budget], [true, false]);
  assert.deepEqual(s.shown, s.stored);
  assert.deepEqual(s.failures, [{ billDue: false }]);
  assert.equal(s.saver.busy(), false);
});

test("releitura que nunca responde também tem limite: fica o último valor gravado", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = server();
  let asked;
  s.plan = ["fail"];
  s.read = (signal) => { asked = signal; return hang(); };
  s.saver.change({ billDue: false });
  await turn();
  await turn();
  assert.ok(s.saver.busy());
  t.mock.timers.tick(waitLimit);
  await s.saver.settled();
  assert.equal(asked.aborted, true);
  assert.equal(s.shown.billDue, true);
  assert.equal(s.saver.busy(), false);
});

test("resposta que chega depois do limite não muda a tela nem a escolha mais nova", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = server();
  let answer;
  s.plan = [() => new Promise((resolve) => { answer = resolve; })];
  s.saver.change({ billDue: false });
  t.mock.timers.tick(waitLimit);
  await s.saver.settled();
  s.saver.change({ budget: false });
  await s.saver.settled();
  answer();
  await turn();
  s.saver.change({ subscriptions: false });
  await s.saver.settled();
  assert.deepEqual([s.shown.billDue, s.shown.budget, s.shown.subscriptions], [true, false, false]);
  assert.equal(s.sent.at(-1).billDue, true, "o valor que não foi confirmado não volta no envio seguinte");
});

test("valor ainda sendo digitado é enviado uma vez com flush", async () => {
  const s = server();
  s.saver.change({ largeExpenseMin: 12300 }, 800);
  s.saver.change({ largeExpenseMin: 45600 }, 800);
  s.saver.change({ budget: false });
  await s.saver.settled();
  assert.equal(s.shown.largeExpenseMin, 45600, "um interruptor não descarta o que foi digitado");
  s.saver.flush();
  await s.saver.settled();
  s.saver.flush();
  await s.saver.settled();
  assert.deepEqual([s.stored.largeExpenseMin, s.stored.budget, s.sent.length], [45600, false, 2]);
});

test("avisos desativados: o que estava a caminho é cancelado e nada mais é enviado", async () => {
  const s = server();
  s.plan = [hang];
  s.saver.change({ billDue: false });
  s.saver.change({ budget: false });
  s.saver.change({ largeExpenseMin: 45600 }, 800);
  s.saver.stop();
  s.saver.flush();
  assert.equal(s.signals[0].aborted, true);
  assert.equal(s.sent.length, 1);
  assert.deepEqual(s.failures, []);
});

test("desativar: falha só no servidor é sucesso, porque o aparelho já não recebe", async () => {
  const steps = [];
  await turnOff({
    unsubscribe: async () => { steps.push("aparelho"); return true; },
    remove: async () => { steps.push("servidor"); throw new Error("falha fictícia"); },
    off: () => steps.push("desativado"),
  });
  assert.deepEqual(steps, ["aparelho", "desativado", "servidor"]);
});

test("desativar: se o aparelho não desativou, segue ativado e é erro", async () => {
  let off = false;
  const mark = () => { off = true; };
  const remove = async () => {};
  await assert.rejects(turnOff({ unsubscribe: async () => { throw new Error("falha no aparelho"); }, remove, off: mark }), /falha no aparelho/);
  await assert.rejects(turnOff({ unsubscribe: async () => false, remove, off: mark }));
  // Demonstração: não há inscrição no aparelho.
  await assert.rejects(turnOff({ remove: async () => { throw new Error("falha fictícia"); }, off: mark }));
  assert.equal(off, false);
});

const data = { profile: { name: "Pessoa Fictícia" } };
const commands = {};
const screen = (Component, props) => renderToStaticMarkup(createElement(Component, {
  data, commands, preview: true, email: "", month: "2026-12", showNotice: () => {}, navigate: () => {}, goBack: () => {}, ...props,
}));
const photoButtons = () => [screen(Settings, { screen: "settings-personal" }), screen(Profile, { onSignOut: async () => {} })]
  .map((html) => html.match(/<button[^>]*aria-haspopup="dialog"[^>]*>/)[0]);

const locked = () => photoButtons().map((button) => button.includes("disabled"));
const refresh = async () => {};

test("Trocar foto fica travado enquanto o nome está sendo salvo, em Dados pessoais e no Perfil", async () => {
  assert.deepEqual(locked(), [false, false]);
  let finish;
  const done = saving.saveName("Nome Novo", { save: () => new Promise((resolve) => { finish = resolve; }), refresh });
  assert.deepEqual(locked(), [true, true]);
  finish();
  await done;
  assert.deepEqual(locked(), [false, false]);
});

test("nome que nunca responde destrava a foto no limite e cancela o pedido", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal;
  const done = saving.saveName("Nome Novo", { save: (s) => { signal = s; return hang(); }, refresh });
  const failed = assert.rejects(done, (error) => error.constructor.name === TimeLimit.name);
  t.mock.timers.tick(waitLimit);
  await failed;
  assert.equal(signal.aborted, true);
  assert.deepEqual(locked(), [false, false]);
});

test("nome gravado e ainda não relido vai junto com a foto", async () => {
  await assert.rejects(saving.saveName("Nome Gravado", { save: async () => {}, refresh: async () => { throw new Error("falha fictícia"); } }));
  assert.equal(saving.nameToKeep("Nome Antigo"), "Nome Gravado");
  await saving.saveName("Outro Nome", { save: async () => {}, refresh });
  assert.equal(saving.nameToKeep("Outro Nome"), "Outro Nome");
  assert.deepEqual(locked(), [false, false]);
});
