import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { checkEvery, createUpdater, dropPlace, filesOf, forgetPlace, heldUpdates, holdUpdate, keepPlace, keepsTyping, placeKept, sendingFetch } from "./update.ts";
import { screenLink } from "./frontend/sections.ts";

const page = (js, css = "index-a.css") => `<!doctype html><link rel="icon" href="/icons/favicon.svg?v=6">
  <script type="module" crossorigin src="/assets/${js}"></script><link rel="stylesheet" href="/assets/${css}">`;
const oldPage = page("index-old.js");
const newPage = page("index-new.js");

/** An app running the old version, with a clock and a network the test controls. */
function app(change = {}) {
  const kept = new Map();
  const self = {
    published: newPage, busy: false, visible: true, online: true, missing: false, clock: 1_000_000,
    asked: 0, brought: [], reloads: 0, onWait: undefined, kept, ...change,
  };
  self.open = (running = oldPage) => createUpdater({
    running: filesOf(running),
    page: async () => {
      self.asked++;
      if (self.published instanceof Error) throw self.published;
      return self.published;
    },
    bring: async (file) => {
      if (self.missing) throw new Error(file);
      self.brought.push(file);
    },
    busy: () => self.busy, visible: () => self.visible, online: () => self.online,
    reload: () => { self.reloads++; },
    memory: self.memory ?? { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) },
    now: () => self.clock,
    wait: async (ms) => { self.clock += ms; self.onWait?.(ms); },
  });
  return self;
}

test("back to the front with a new version published: reloads by itself, its files already here", async () => {
  const phone = app();
  await phone.open().check();
  assert.equal(phone.reloads, 1);
  assert.deepEqual(phone.brought, ["/assets/index-new.js"]);
});

test("a change only in the styles is a new version; the same version is not", async () => {
  const styles = app({ published: page("index-old.js", "index-b.css") });
  await styles.open().check();
  assert.equal(styles.reloads, 1);
  const same = app({ published: oldPage });
  await same.open().check();
  assert.equal(same.reloads, 0);
});

test("asks for the page at most once a minute", async () => {
  const phone = app({ published: oldPage });
  const updater = phone.open();
  await updater.check();
  phone.clock += checkEvery - 1;
  await updater.check();
  assert.equal(phone.asked, 1);
  phone.clock += 1;
  await updater.check();
  assert.equal(phone.asked, 2);
});

test("busy: never reloads; opens the new version on the next return, even within the minute", async () => {
  const phone = app({ busy: true });
  const updater = phone.open();
  await updater.check();
  assert.equal(phone.reloads, 0);
  phone.busy = false;
  await updater.check();
  assert.equal(phone.reloads, 1);
});

test("a new version waiting: still one look a minute, whatever the returns, and two events of one return ask once", async () => {
  const phone = app({ busy: true });
  const updater = phone.open();
  await Promise.all([updater.check(), updater.check()]);
  const waited = phone.clock;
  for (let i = 0; i < 5; i++) {
    phone.clock = waited + i;
    await updater.check();
  }
  assert.equal(phone.asked, 1);
  phone.clock = waited + checkEvery;
  await updater.check();
  assert.equal(phone.asked, 2);
  assert.equal(phone.reloads, 0);
});

test("busy only for a moment: waits and reloads", async () => {
  const phone = app({ busy: true });
  phone.onWait = () => { phone.busy = false; };
  await phone.open().check();
  assert.equal(phone.reloads, 1);
});

test("leaving the app while it waits cancels the reload", async () => {
  const phone = app({ busy: true });
  phone.onWait = () => { phone.busy = false; phone.visible = false; };
  await phone.open().check();
  assert.equal(phone.reloads, 0);
});

test("without internet, or with a strange answer, goes on in silence and looks again on the next return", async () => {
  for (const change of [{ online: false }, { published: new TypeError("Load failed") }, { published: "<h1>Wi-Fi do hotel</h1>" }]) {
    const phone = app(change);
    const updater = phone.open();
    await updater.check();
    assert.equal(phone.reloads, 0);
    Object.assign(phone, { online: true, published: newPage });
    await updater.check();
    assert.equal(phone.reloads, 1);
  }
});

test("the network of a phone that just woke up fails first: tries again", async () => {
  const phone = app({ published: new TypeError("Load failed") });
  phone.onWait = () => { phone.published = newPage; };
  await phone.open().check();
  assert.equal(phone.reloads, 1);
});

test("in the middle of a deploy, with a file still missing, does not reload", async () => {
  const phone = app({ missing: true });
  await phone.open().check();
  assert.equal(phone.reloads, 0);
});

test("never in a loop: the version that did not come after the reload is left alone for an hour", async () => {
  const phone = app();
  await phone.open().check();
  // The page opened is still the old one.
  for (let i = 0; i < 20; i++) {
    phone.clock += 2 * 60_000;
    await phone.open().check();
  }
  assert.equal(phone.reloads, 1);
  phone.clock += 60 * 60_000;
  await phone.open().check();
  assert.equal(phone.reloads, 2);
});

test("never in a loop: servers answering one version and the other", async () => {
  const phone = app();
  await phone.open().check();
  phone.published = oldPage;
  await phone.open(newPage).check();
  assert.equal(phone.reloads, 1);
});

test("a device that keeps nothing between reloads never reloads by itself", async () => {
  const blocked = () => { throw new Error("SecurityError"); };
  const phone = app({ memory: { getItem: blocked, setItem: blocked } });
  await phone.open().check();
  assert.equal(phone.reloads, 0);
});

test("a screen's file is gone: one reload when a new version replaced it, none otherwise", async () => {
  const phone = app();
  const updater = phone.open();
  assert.deepEqual(await Promise.all([updater.recover(), updater.recover()]), [true, true]);
  assert.equal(phone.reloads, 1);
  // Still the old version after it: the screen says it could not open.
  assert.equal(await phone.open().recover(), false);
  assert.equal(phone.reloads, 1);
  for (const change of [{ published: oldPage }, { online: false }, { published: new TypeError("Load failed") }, { busy: true }]) {
    const other = app(change);
    assert.equal(await other.open().recover(), false);
    assert.equal(other.reloads, 0);
  }
});

test("typed text and form choices are kept; empty fields, filters and closed screens are not", () => {
  const field = ({ asked = null, ...change }) => ({ type: "text", value: "", isConnected: true, form: null, getAttribute: () => asked, ...change });
  assert.ok(keepsTyping(field({ value: "mercado" })));
  assert.ok(keepsTyping(field({ type: "textarea", value: "posso comprar", form: {} })));
  assert.ok(keepsTyping(field({ type: "select-one", value: "x", form: {} })));
  assert.ok(!keepsTyping(field({ type: "textarea", value: " ", form: {} })));
  assert.ok(!keepsTyping(field({ type: "month", value: "2026-12" })));
  assert.ok(!keepsTyping(field({ value: "mercado", isConnected: false })));
  // Safari on a computer has no month picker and calls the field a text one.
  assert.ok(!keepsTyping(field({ asked: "month", value: "2026-11" })));
});

test("sending holds the update until a moment after the answer; reading does not", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const held = heldUpdates();
  const { fetch } = globalThis;
  globalThis.fetch = async () => new Response("ok");
  t.after(() => { globalThis.fetch = fetch; });
  await sendingFetch("/api/x");
  assert.equal(heldUpdates(), held);
  const sending = sendingFetch("/api/x", { method: "POST" });
  assert.equal(heldUpdates(), held + 1);
  await sending;
  assert.equal(heldUpdates(), held + 1);
  t.mock.timers.tick(1_000);
  assert.equal(heldUpdates(), held);
  const release = holdUpdate();
  release();
  release();
  assert.equal(heldUpdates(), held);
});

test("the reload comes back to the same screen, or to the one it belongs to", () => {
  const pages = ["home", "analytics", "commitments", "cards", "profile", "goals"];
  assert.equal(screenLink("goals", pages), "/?abrir=goals");
  assert.equal(screenLink("home", pages), "/");
  assert.equal(screenLink("commitment-detail", pages), "/?abrir=commitments");
  assert.equal(screenLink("settings-alerts", pages), "/?abrir=profile");
  assert.equal(screenLink("import", pages), "/");
  assert.equal(screenLink("bill", pages, { bill: { cardId: "c 1", month: "2026-12" } }), "/?abrir=commitments&cartao=c+1&mes=2026-12");
  assert.equal(screenLink("analytics", pages, { summaries: true }), "/?abrir=analytics&aba=resumos");
});

/** The browser's history entry: its state goes through a reload as a copy. */
function tab(state = null) {
  return { state, url: "/", replaceState(next, _title, url) { this.state = structuredClone(next); this.url = url; } };
}

const place = { owner: "ana", link: "/?abrir=goals", hidden: true, month: "2026-11", activityMonth: "2026-10" };

test("the reload gives back the hidden balance and the months chosen, once, and keeps no value", () => {
  const history = tab({ other: 1 });
  keepPlace(history, place);
  assert.equal(history.url, "/?abrir=goals");
  assert.deepEqual(history.state, { other: 1, "cintila-volta": { owner: "ana", hidden: true, month: "2026-11", activityMonth: "2026-10" } });
  assert.deepEqual(placeKept(history, "ana"), { hidden: true, month: "2026-11", activityMonth: "2026-10" });
  forgetPlace(history, "/");
  assert.deepEqual([history.url, history.state], ["/", { other: 1 }]);
  assert.equal(placeKept(history, "ana"), undefined);
});

test("a balance on screen comes back on screen; opened by hand, nothing is given back", () => {
  const history = tab();
  assert.equal(placeKept(history, "ana"), undefined);
  keepPlace(history, { owner: "ana", link: "/", hidden: false });
  assert.deepEqual(placeKept(history, "ana"), { hidden: false, month: undefined, activityMonth: undefined });
});

test("what one account left is never given to another", () => {
  const history = tab();
  keepPlace(history, place);
  assert.equal(placeKept(history, "bia"), undefined);
});

test("signed out after the reload: the mark and its link are dropped; the link of a notice is not", () => {
  const history = tab({ other: 1 });
  keepPlace(history, place);
  dropPlace(history, "/");
  assert.deepEqual([history.url, history.state], ["/", { other: 1 }]);
  const notice = { ...tab(), url: "/?abrir=commitments" };
  dropPlace(notice, "/");
  assert.equal(notice.url, "/?abrir=commitments");
});

test("in doubt, the balance opens hidden", () => {
  for (const strange of [null, "x", 0, {}, { hidden: "false" }, { month: "2026-11" }, { owner: "ana" }]) {
    assert.equal(placeKept(tab({ "cintila-volta": strange }), "ana").hidden, true, JSON.stringify(strange));
  }
  assert.equal(placeKept(tab({ "cintila-volta": { owner: "ana", hidden: true, month: "2026-13" } }), "ana").month, undefined);
});

test("the app reloads itself in a single place", async () => {
  const files = (await readdir(new URL(".", import.meta.url), { recursive: true })).filter((file) => /(?<!\.test)\.(ts|tsx)$/.test(file));
  const reloading = [];
  for (const file of files) {
    if (/location\.reload\(/.test(await readFile(new URL(file.replaceAll("\\", "/"), import.meta.url), "utf8"))) reloading.push(file);
  }
  assert.deepEqual(reloading, ["update.ts"]);
});
