import assert from "node:assert/strict";
import test from "node:test";
import { changeBetween, layOver, redirected, springAt } from "./screens.ts";

test("a mola sai de onde o dedo soltou e assenta na tela escolhida", () => {
  assert.equal(springAt(0, 0.4, 1, 0), 0.4);
  assert.ok(Math.abs(springAt(0.45, 0.4, 1, 0) - 1) < 0.001);
  assert.ok(Math.abs(springAt(0.45, 0.4, 0, 0)) < 0.001);
  assert.ok(springAt(0.03, 0.4, 1, 4) > springAt(0.03, 0.4, 1, 0), "soltar com impulso anda mais");
});

test("trocar de destino no meio não move o que está na tela", () => {
  const inicio = new Map([["home", 0], ["analytics", 1]]);
  const metas = redirected(inicio, 0.4, "goals", 1);
  assert.deepEqual([...metas], [["home", 0], ["analytics", 1], ["goals", 2]]);
  assert.deepEqual([...redirected(metas, 0.6, "home", -1)], [["home", 0], ["analytics", 1]], "voltar usa a tela que já está lá");
  assert.deepEqual([...redirected(metas, 1.5, "profile", 1)], [["analytics", 1], ["goals", 2], ["profile", 3]], "quem já saiu vai embora");
  assert.deepEqual([...redirected(metas, 0.5, "profile", -1)], [["home", 0], ["analytics", 1], ["profile", -1]]);
  assert.deepEqual([...redirected(inicio, 0, "goals", 1)], [["home", 0], ["goals", 1]], "tela que nem apareceu cede o lugar");
  assert.deepEqual([...redirected(inicio, 0, "profile", -1, "analytics")], [["home", 0], ["analytics", 1], ["profile", -1]]);
});

const abas = ["home", "analytics", "goals", "profile"];
const como = (from, to, back, origin) => {
  const { direction, scroll } = changeBetween(from, to, back, abas, origin);
  return [direction, scroll];
};

test("entrar vem da direita e voltar cai no ponto em que a pessoa estava", () => {
  assert.deepEqual(como("home", "investments", false), [1, 0]);
  assert.deepEqual(como("investments", "home", true, { from: "home", scroll: 320 }), [-1, 320]);
  assert.deepEqual(como("cards", "more", true, { from: "more", scroll: 80 }), [-1, 80], "volta de um atalho do Mais");
  assert.deepEqual(como("more", "home", true, { from: "home", scroll: 210 }), [-1, 210]);
  assert.deepEqual(como("home", "assistant", false), [1, 0], "o chat entra como as outras telas");
  assert.deepEqual(como("assistant", "cards", true, { from: "cards", scroll: 90 }), [-1, 90]);
  assert.deepEqual(como("assistant", "cards", false, { from: "cards", scroll: 90 }), [-1, 90], "sair do chat para onde estava é voltar");
  assert.deepEqual(como("assistant", "investments", false, { from: "cards", scroll: 90 }), [1, 0], "do chat para outra tela é entrar");
  assert.deepEqual(como("investments", "home", false, { from: "home", scroll: 150 }), [-1, 150], "ir ao Início por onde veio");
  assert.deepEqual(como("investments", "home", false, { from: "more", scroll: 150 }), [-1, 0], "Início sempre volta, do topo se veio de outra");
  assert.deepEqual(como("commitments", "cards", false, { from: "home", scroll: 150 }), [1, 0]);
  assert.deepEqual(como("commitments", "cards", true, { from: "home", scroll: 150 }), [-1, 0], "voltar para outra tela não herda rolagem");
});

test("as abas de baixo deslizam na ordem delas e abrem do topo", () => {
  assert.deepEqual(como("home", "analytics", false), [1, 0]);
  assert.deepEqual(como("profile", "goals", false), [-1, 0]);
  assert.deepEqual(como("goals", "home", false, { from: "home", scroll: 400 }), [-1, 0], "toque na aba abre do topo");
  assert.deepEqual(como("goals", "profile", true, { from: "profile", scroll: 40 }), [1, 40], "a ordem das abas vale também ao voltar");
  assert.deepEqual(como("profile", "home", true, { from: "home", scroll: 260 }), [-1, 260], "o botão voltar devolve a rolagem");
});

test("voltar arrastando: a rolagem só é devolvida com a tela de destino já na página", (t) => {
  const viewport = 844;
  // Como no navegador: a altura da página é a da camada que não está solta por cima, e a rolagem é cortada nela.
  const screen = (height, position) => ({ height, style: { position } });
  const contas = screen(947, "");
  const inicio = screen(1600, "absolute");
  let scrollY = 0;
  globalThis.window = {
    scrollTo({ top }) {
      const tall = Math.max(...[contas, inicio].filter((s) => s.style.position !== "absolute").map((s) => s.height));
      scrollY = Math.min(top, tall - viewport);
    },
  };
  t.after(() => delete globalThis.window);

  layOver(inicio, [contas, inicio], 586);
  assert.equal(scrollY, 586, "sem cortar na altura da tela que está saindo (103)");
  assert.equal(contas.style.position, "absolute");
  assert.equal(inicio.style.position, "");

  scrollY = 40;
  layOver(contas, [contas, inicio], undefined);
  assert.equal(scrollY, 40, "com o dedo na tela a rolagem não é mexida");
});
