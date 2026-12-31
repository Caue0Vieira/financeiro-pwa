import assert from "node:assert/strict";
import { test } from "node:test";
import { retryAfter } from "./retry.ts";
import { goalCrossings, markKey, storageMarks } from "./goals.ts";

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
