import assert from "node:assert/strict";
import { test } from "node:test";
import { ENTRY, gateMessage, gatePlan, PANEL_CAP, SKIP_UNDER } from "./gate.ts";
import { retryAfter } from "./retry.ts";
import { goalCrossings, markKey, storageMarks } from "./goals.ts";

const phases = (plan) => plan.steps.map(([phase]) => phase);
const round = (n) => Math.round(n * 1000) / 1000;
const endingAt = (plan) => round(plan.steps.at(-2)[1]);
const awake = SKIP_UNDER + ENTRY;

test("session and dashboard both instant: no mascot, no flash", () => {
  const plan = gatePlan([[0.03, "loading"], [0.12, "panel"]], true, false);
  assert.deepEqual(phases(plan), ["espera", "fim"]);
  assert.equal(plan.end, 0.12);
  assert.deepEqual(phases(gatePlan([[0.05, "signed-out"]], false, false)), ["espera", "fim"]);
});

test("instant session, slow dashboard: waits for it and flies to the real bubble", () => {
  const plan = gatePlan([[0.03, "loading"], [0.8, "panel"]], true, false);
  assert.deepEqual(phases(plan), ["espera", "entrada", "verificando", "aprovado", "fim"]);
  assert.equal(plan.from, "panel");
  assert.equal(endingAt(plan), 0.8);
  assert.equal(round(plan.end), 1.5);
  assert.equal(gateMessage("verificando", "loading", false), "Abrindo seu painel…");
});

test("slow session, fast dashboard: flies as soon as the dashboard is in", () => {
  const plan = gatePlan([[1, "loading"], [1.1, "panel"]], true, false);
  assert.equal(plan.steps.at(-2)[0], "aprovado");
  assert.equal(endingAt(plan), 1.1);
  assert.equal(gateMessage("verificando", "checking", false), "Verificando sua sessão…");
  assert.equal(gateMessage("verificando", "checking", true), "Ainda verificando sua sessão…");
});

test("dashboard past the cap: leaves 1.2 s after the session answer, onto the skeleton's bubble", () => {
  const plan = gatePlan([[0.3, "loading"], [5, "panel"]], true, false);
  assert.equal(plan.from, "loading");
  assert.equal(plan.steps.at(-2)[0], "aprovado");
  assert.equal(endingAt(plan), round(0.3 + PANEL_CAP));
});

test("a dashboard faster than the wake-up still lets him wake before flying", () => {
  const plan = gatePlan([[0.03, "loading"], [0.2, "panel"]], true, false);
  assert.equal(endingAt(plan), round(awake));
});

test("load error, offline and password setup leave right away, without the cap", () => {
  for (const state of ["direct", "offline"]) {
    const plan = gatePlan([[0.03, "loading"], [0.6, state]], false, false);
    assert.equal(plan.steps.at(-2)[0], "saida");
    assert.equal(endingAt(plan), 0.6);
    assert.equal(round(plan.end), 0.9);
  }
  assert.equal(endingAt(gatePlan([[1, "direct"]], false, false)), 1);
  assert.equal(gateMessage("saida", "direct", false), "Sessão confirmada.");
  assert.equal(gateMessage("saida", "offline", false), "Verificando sua sessão…");
});

test("no session: he waves right at the answer and the login is already below", () => {
  const plan = gatePlan([[1, "signed-out"]], false, false);
  assert.deepEqual(phases(plan), ["espera", "entrada", "verificando", "semsessao", "fim"]);
  assert.equal(round(plan.end), 1.7);
  assert.equal(gateMessage("semsessao", "signed-out", false), "Sem sessão ativa. Indo para o login.");
});

test("reduced motion: no wake-up and no flight, only a 0.18 s fade", () => {
  const plan = gatePlan([[0.03, "loading"], [1, "panel"]], true, true);
  assert.deepEqual(phases(plan), ["espera", "verificando", "saida", "fim"]);
  assert.equal(round(plan.end), 1.18);
  assert.deepEqual(phases(gatePlan([[1, "signed-out"]], false, true)), ["espera", "verificando", "semsessao", "fim"]);
});

test("retry: a fast success shows the check, an old failure never survives a later load", () => {
  assert.equal(retryAfter("trying", true), "ok");
  assert.equal(retryAfter("trying", false), "failed");
  assert.equal(retryAfter("failed", true), "idle");
  assert.equal(retryAfter("idle", true), "idle");
  assert.equal(retryAfter("idle", false), "idle");
});

function marks() {
  const set = new Set();
  return { has: (id) => set.has(id), add: (id) => set.add(id), set };
}

test("goal party: once, only when a deposit crosses the target", () => {
  const seen = new Map();
  const m = marks();
  assert.deepEqual(goalCrossings([{ id: "a", saved: 50, amount: 100 }], seen, m), []);
  assert.deepEqual(goalCrossings([{ id: "a", saved: 100, amount: 100 }], seen, m), ["a"]);
  // A later deposit, a reload or a dip and a second crossing never repeat it.
  assert.deepEqual(goalCrossings([{ id: "a", saved: 120, amount: 100 }], seen, m), []);
  assert.deepEqual(goalCrossings([{ id: "a", saved: 80, amount: 100 }], seen, m), []);
  assert.deepEqual(goalCrossings([{ id: "a", saved: 100, amount: 100 }], seen, m), []);
  assert.deepEqual(goalCrossings([{ id: "a", saved: 100, amount: 100 }], new Map(), m), []);
});

test("goals already complete before this version stay quiet when the app opens", () => {
  const m = marks();
  const goals = [
    { id: "old1", saved: 500, amount: 500 },
    { id: "old2", saved: 900, amount: 300 },
    { id: "open", saved: 10, amount: 300 },
  ];
  assert.deepEqual(goalCrossings(goals, new Map(), m), []);
  assert.deepEqual([...m.set].sort(), ["old1", "old2"]);
  // A goal with no amount never celebrates.
  assert.deepEqual(goalCrossings([{ id: "z", saved: 0, amount: 0 }], new Map([["z", -1]]), m), []);
});

test("goal marks persist as nix-meta:<id>", () => {
  const store = new Map();
  const m = storageMarks({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
  m.add("abc");
  assert.equal(store.get(markKey("abc")), "1");
  assert.equal(markKey("abc"), "nix-meta:abc");
  assert.ok(m.has("abc"));
});
