import assert from "node:assert/strict";
import { test } from "node:test";
import { ENTRY, gateMessage, gatePlan, LATE_AFTER, SKIP_UNDER } from "./gate.ts";
import { goalCrossings, markKey, storageMarks } from "./goals.ts";

const phases = (plan) => plan.steps.map(([phase]) => phase);
const round = (n) => Math.round(n * 1000) / 1000;

test("fast answer (cached session) skips the mascot: no flash", () => {
  const plan = gatePlan(0.08, "signed-in", true, false);
  assert.deepEqual(phases(plan), ["espera", "fim"]);
  assert.equal(plan.end, 0.08);
});

test("answer just after the skip window still plays the whole wake-up, then flies to the bubble", () => {
  const plan = gatePlan(0.2, "signed-in", true, false);
  assert.deepEqual(phases(plan), ["espera", "entrada", "aprovado", "fim"]);
  assert.equal(round(plan.steps[2][1]), round(SKIP_UNDER + ENTRY));
  assert.equal(round(plan.end), round(SKIP_UNDER + ENTRY + 0.7));
});

test("slow answer loops while checking and ends exactly 0.7 s after the answer", () => {
  const plan = gatePlan(4, "signed-in", true, false);
  assert.deepEqual(phases(plan), ["espera", "entrada", "verificando", "aprovado", "fim"]);
  assert.equal(plan.steps[3][1], 4);
  assert.equal(round(plan.end), 4.7);
  assert.equal(gateMessage("verificando", 1), "Verificando sua sessão…");
  assert.equal(gateMessage("verificando", LATE_AFTER), "Ainda verificando sua sessão…");
});

test("no session: he waves, says where he is going, and the login is already below", () => {
  const plan = gatePlan(1, "signed-out", false, false);
  assert.deepEqual(phases(plan), ["espera", "entrada", "verificando", "semsessao", "fim"]);
  assert.equal(round(plan.end), 1.7);
  assert.equal(gateMessage("semsessao", 1), "Sem sessão ativa. Indo para o login.");
});

test("signed in but no bubble below (offline, load error, password setup, skeleton): hop and fade in place", () => {
  for (const at of [0.3, 2]) {
    const plan = gatePlan(at, "signed-in", false, false);
    assert.equal(plan.steps.at(-2)[0], "saida");
    assert.equal(round(plan.end - plan.steps.at(-2)[1]), 0.3);
  }
  assert.equal(gateMessage("saida", 0), "Sessão confirmada.");
});

test("reduced motion: no wake-up and no flight, only a 0.18 s fade right at the answer", () => {
  const plan = gatePlan(1, "signed-in", true, true);
  assert.deepEqual(phases(plan), ["espera", "verificando", "saida", "fim"]);
  assert.equal(plan.steps[2][1], 1);
  assert.equal(round(plan.end), 1.18);
  assert.deepEqual(phases(gatePlan(1, "signed-out", false, true)), ["espera", "verificando", "semsessao", "fim"]);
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
