// Telas abertas pelo Perfil: preferências que falham, valor ainda digitado, desativar avisos e foto durante o nome. Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { defaultPreferences } from "../notices.ts";
import { preferenceSaver, turnOff } from "./preferenceSaver.ts";

let vite;
let Settings;
let Profile;
let savingName;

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
  ({ savingName } = await vite.ssrLoadModule("/src/frontend/savingName.ts"));
});
after(() => vite.close());

/** A server that keeps what it is sent, and fails or waits when the test says so. */
function server() {
  const self = {
    stored: { ...defaultPreferences },
    shown: { ...defaultPreferences },
    sent: [],
    failures: [],
    /** One entry per save: true fails it. */
    plan: [],
  };
  self.saver = preferenceSaver({
    initial: { ...defaultPreferences },
    save: async (preferences) => {
      self.sent.push(preferences);
      const fails = self.plan.shift();
      await new Promise((resolve) => setImmediate(resolve));
      if (fails) throw new Error("falha fictícia");
      self.stored = preferences;
    },
    read: async () => ({ ...self.stored }),
    show: (preferences) => { self.shown = preferences; },
    fail: (change) => self.failures.push(change),
  });
  return self;
}

test("preferência que falha volta ao valor gravado e avisa", async () => {
  const s = server();
  s.plan = [true];
  s.saver.change({ billDue: false });
  assert.equal(s.shown.billDue, false, "o interruptor muda na hora");
  await s.saver.settled();
  assert.equal(s.shown.billDue, true);
  assert.equal(s.stored.billDue, true);
  assert.deepEqual(s.failures, [{ billDue: false }]);
});

test("dois toques seguidos: a falha de um não desfaz o outro", async () => {
  for (const [plan, billDue, budget] of [[[true, false], true, false], [[false, true], false, true]]) {
    const s = server();
    s.plan = [...plan];
    s.saver.change({ billDue: false });
    s.saver.change({ budget: false });
    await s.saver.settled();
    assert.deepEqual([s.stored.billDue, s.stored.budget], [billDue, budget], `gravado, falhas ${plan}`);
    assert.deepEqual(s.shown, s.stored, "a tela mostra o que foi gravado");
    assert.equal(s.failures.length, 1);
  }
});

test("depois de uma falha, a tela mostra o que o servidor tem, mesmo que ele tenha gravado", async () => {
  const s = server();
  s.plan = [true];
  s.saver.change({ billDue: false });
  s.stored = { ...s.stored, billDue: false };
  await s.saver.settled();
  assert.equal(s.shown.billDue, false);
});

test("valor ainda sendo digitado é gravado ao sair da tela", async () => {
  const s = server();
  s.saver.change({ largeExpenseMin: 12300 }, 800);
  s.saver.change({ largeExpenseMin: 45600 }, 800);
  assert.equal(s.sent.length, 0);
  assert.equal(s.shown.largeExpenseMin, 45600);
  s.saver.flush();
  await s.saver.settled();
  assert.equal(s.stored.largeExpenseMin, 45600);
  assert.equal(s.sent.length, 1);
  s.saver.flush();
  await s.saver.settled();
  assert.equal(s.sent.length, 1, "nada mais a enviar");
});

test("um interruptor não descarta o valor que ainda espera", async () => {
  const s = server();
  s.saver.change({ largeExpenseMin: 45600 }, 800);
  s.saver.change({ budget: false });
  await s.saver.settled();
  assert.equal(s.shown.largeExpenseMin, 45600);
  s.saver.flush();
  await s.saver.settled();
  assert.deepEqual([s.stored.largeExpenseMin, s.stored.budget], [45600, false]);
});

test("desativar: falha no servidor depois de desinscrever o aparelho mostra desativado e o erro", async () => {
  const steps = [];
  await assert.rejects(turnOff({
    unsubscribe: async () => { steps.push("aparelho"); },
    remove: async () => { throw new Error("falha fictícia"); },
    off: () => steps.push("desativado"),
  }), /falha fictícia/);
  assert.deepEqual(steps, ["aparelho", "desativado"]);
});

test("desativar: enquanto o aparelho segue inscrito, a tela segue ativada", async () => {
  let off = false;
  await assert.rejects(turnOff({
    unsubscribe: async () => { throw new Error("falha no aparelho"); },
    remove: async () => {},
    off: () => { off = true; },
  }), /falha no aparelho/);
  // Demonstração: não há inscrição no aparelho.
  await assert.rejects(turnOff({ remove: async () => { throw new Error("falha fictícia"); }, off: () => { off = true; } }));
  assert.equal(off, false);
});

const data = { profile: { name: "Pessoa Fictícia" } };
const commands = {};
const screen = (Component, props) => renderToStaticMarkup(createElement(Component, {
  data, commands, preview: true, email: "", month: "2026-12", showNotice: () => {}, navigate: () => {}, goBack: () => {}, ...props,
}));
const photoButtons = () => [screen(Settings, { screen: "settings-personal" }), screen(Profile, { onSignOut: async () => {} })]
  .map((html) => html.match(/<button[^>]*aria-haspopup="dialog"[^>]*>/)[0]);

test("Trocar foto fica travado enquanto o nome está sendo salvo, em Dados pessoais e no Perfil", async () => {
  assert.ok(photoButtons().every((button) => !button.includes("disabled")));
  let finish;
  const saving = savingName(() => new Promise((resolve) => { finish = resolve; }));
  assert.deepEqual(photoButtons().map((button) => button.includes("disabled")), [true, true]);
  finish();
  await saving;
  assert.ok(photoButtons().every((button) => !button.includes("disabled")));
});

test("Trocar foto destrava quando salvar o nome falha", async () => {
  await assert.rejects(savingName(async () => { throw new Error("falha fictícia"); }));
  assert.ok(photoButtons().every((button) => !button.includes("disabled")));
});
