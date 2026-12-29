import assert from "node:assert/strict";
import { test } from "node:test";
import { ending, ENTRY, gateMessage, gateStep, PANEL_CAP, SKIP_UNDER, wakeSteps } from "./gate.ts";
import { retryAfter } from "./retry.ts";
import { goalCrossings, markKey, storageMarks } from "./goals.ts";

// The rules SessionGate runs: wakeSteps while it waits, gateStep on each state, ending when it leaves.
const round = (n) => Math.round(n * 1000) / 1000;
const leaveAt = (state, answeredAt, changedAt, reduced = false) => {
  const step = gateStep(state, answeredAt, changedAt, reduced);
  return step.skip ? "skip" : round(step.at);
};
const awake = SKIP_UNDER + ENTRY;

test("session and dashboard both instant: no mascot, no flash", () => {
  assert.equal(leaveAt("panel", 0.03, 0.12), "skip");
  assert.equal(leaveAt("signed-out", 0.05, 0.05), "skip");
});

test("he wakes after the skip window; with reduced motion he only shows", () => {
  assert.deepEqual(wakeSteps(false), [["entrada", SKIP_UNDER], ["verificando", awake]]);
  assert.deepEqual(wakeSteps(true), [["verificando", SKIP_UNDER]]);
});

test("instant session, slow dashboard: waits for it and flies to the bubble", () => {
  assert.equal(leaveAt("loading", 0.03, 0.03), round(0.03 + PANEL_CAP));
  assert.equal(leaveAt("panel", 0.03, 0.8), 0.8);
  assert.deepEqual(ending("panel", true, false), { phase: "aprovado", length: 0.7 });
  assert.equal(gateMessage("verificando", "loading", false), "Abrindo seu painel…");
});

test("slow session, fast dashboard: flies as soon as the dashboard is in", () => {
  assert.equal(leaveAt("panel", 1, 1.1), 1.1);
  assert.equal(gateMessage("verificando", "checking", false), "Verificando sua sessão…");
  assert.equal(gateMessage("verificando", "checking", true), "Ainda verificando sua sessão…");
});

test("dashboard past the cap: leaves 1.2 s after the session answer, onto the skeleton's bubble", () => {
  assert.equal(leaveAt("loading", 0.3, 0.3), round(0.3 + PANEL_CAP));
  assert.equal(ending("loading", true, false).phase, "aprovado");
});

test("a dashboard faster than the wake-up still lets him wake before flying", () => {
  assert.equal(leaveAt("panel", 0.03, 0.2), round(awake));
});

test("load error, offline, password setup and an empty screen leave right away, with a hop", () => {
  for (const state of ["direct", "offline", "panel"]) {
    assert.equal(leaveAt(state, 0.03, 0.6), 0.6);
    assert.deepEqual(ending(state, false, false), { phase: "saida", length: 0.3 });
  }
  assert.equal(leaveAt("direct", 1, 1), 1);
  assert.equal(gateMessage("saida", "direct", false), "Sessão confirmada.");
  assert.equal(gateMessage("saida", "offline", false), "Verificando sua sessão…");
});

test("no session: he waves right at the answer and the login is already below", () => {
  assert.equal(leaveAt("signed-out", 1, 1), 1);
  assert.deepEqual(ending("signed-out", false, false), { phase: "semsessao", length: 0.7 });
  assert.equal(gateMessage("semsessao", "signed-out", false), "Sem sessão ativa. Indo para o login.");
});

test("reduced motion: no wake-up and no flight, only a 0.18 s fade", () => {
  assert.equal(leaveAt("panel", 0.03, 1, true), 1);
  assert.deepEqual(ending("panel", true, true), { phase: "saida", length: 0.18 });
  assert.deepEqual(ending("signed-out", false, true), { phase: "semsessao", length: 0.18 });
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

test("com o painel já no aparelho a capa sai assim que ele está na tela", async () => {
  const { gateStep } = await import("./gate.ts");
  assert.deepEqual(gateStep("panel", 0.3, 0.6, false, true), { skip: true });
  assert.equal(gateStep("panel", 0.3, 0.6, false).skip, false);
  assert.equal(gateStep("offline", 0.3, 0.6, false, true).skip, false);
});
