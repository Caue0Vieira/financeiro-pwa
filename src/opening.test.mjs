import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { afterFirstDrawing, afterOpening, endOpening, coveredIn, coverReload, keepOpening, openingStays, panelCap } from "./opening.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const html = read("index.html");
const head = html.slice(0, html.indexOf("</head>"));
const inline = /<script>([\s\S]*?)<\/script>/.exec(head)[1];

/** Runs the page's own script as the browser does, before the first drawing. */
function before({ dark = false, theme, reload = false } = {}) {
  const attributes = {};
  const session = new Map(reload ? [["ac-troca", "1"]] : []);
  let color;
  runInNewContext(inline, {
    document: {
      documentElement: { setAttribute: (name, value) => { attributes[name] = value; }, hasAttribute: (name) => name in attributes },
      querySelector: () => ({ setAttribute: (_name, value) => { color = value; } }),
    },
    matchMedia: () => ({ matches: dark }),
    localStorage: { getItem: () => theme ?? null },
    sessionStorage: { getItem: (key) => session.get(key) ?? null, removeItem: (key) => session.delete(key) },
  });
  return { attributes, color, session };
}

const globals = ["document", "window", "requestAnimationFrame", "MutationObserver"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
/** Every test file runs in this same process: nothing of the page may stay behind. */
function leavePage() {
  for (const [name, had] of globals) {
    if (had) Object.defineProperty(globalThis, name, had);
    else delete globalThis[name];
  }
}

/** A page with the opening (or not), as far as opening.ts looks at it. */
function page(t, { drawn = true, script = true } = {}) {
  const self = { drawn, asked: 0, frames: [], marks: new Map(), added: [], color: undefined, changed: undefined };
  const element = { remove: () => { self.drawn = false; self.changed?.(); }, cloneNode: () => ({ className: "", remove: () => { self.added = []; } }) };
  self.document = {
    getElementById: () => (self.drawn ? element : self.added[0] ?? null), body: { append: (node) => self.added.push(node) }, querySelector: () => ({ setAttribute: (_name, value) => { self.color = value; } }),
    documentElement: { dataset: { theme: "dark" }, setAttribute: (name, value) => self.marks.set(name, value) },
  };
  globalThis.document = self.document;
  globalThis.window = script ? { aberturaCintila: { pronto: () => { self.asked++; } } } : {};
  globalThis.requestAnimationFrame = (run) => self.frames.push(run);
  globalThis.MutationObserver = class { constructor(run) { this.run = run; } observe() { self.changed = this.run; } disconnect() { self.changed = undefined; } };
  t.after(leavePage);
  return self;
}

test("the policy lets exactly this one inline script run", () => {
  const hash = `'sha256-${createHash("sha256").update(inline).digest("base64")}'`;
  assert.equal(/script-src ([^;]*);/.exec(read("public/_headers"))[1], `'self' ${hash}`, `put ${hash} in public/_headers`);
  assert.equal(html.match(/<script>/g).length, 1);
});

test("nothing of the app comes before the opening", () => {
  assert.doesNotMatch(head, /<script[^>]*src|rel="stylesheet"/);
  const drawn = html.indexOf('id="abertura"');
  assert.ok(drawn > 0 && drawn < html.indexOf("/assets/abertura-cintila-v2.js") && drawn < html.indexOf('id="root"'));
  assert.ok(existsSync(new URL("../public/assets/abertura-cintila-v2.js", import.meta.url)));
});

test("WebKit draws at once: more than 200 letters inside the opening", () => {
  const letters = /<div class="ac-letras"[^>]*>([^<]*)</.exec(html)[1].replace(/\s/g, "");
  assert.ok(letters.length > 200, String(letters.length));
});

test("a still image for each iPhone, light and dark, of the size the link says", () => {
  const links = [...head.matchAll(/<link rel="apple-touch-startup-image" media="([^"]+)" href="([^"]+)">/g)];
  assert.equal(links.length, 26);
  for (const [, media, href] of links) {
    const [width, height, ratio] = ["device-width", "device-height", "pixel-ratio"].map((name) => Number(new RegExp(`${name}: (\\d+)`).exec(media)[1]));
    const png = readFileSync(new URL(`../public${href}`, import.meta.url));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [width * ratio, height * ratio], href);
    assert.equal(href.includes("escuro"), media.includes("scheme: dark"));
    // The drawing is centred on the whole screen, as in the image.
    assert.ok(head.includes(`(device-height:${height}px){#abertura{--cy:calc(100% - ${height / 2}px)}}`), href);
  }
});

test("with less motion, everything that moves is turned off by its own selector", () => {
  // A shorter selector loses to the rule that starts the animation, and the piece goes on moving.
  const [usual, less] = head.split("@media (prefers-reduced-motion:reduce){");
  const moving = [...usual.matchAll(/^(#abertura [^{]+)\{animation:[^}]*infinite\}/gm)].map(([, selector]) => selector);
  const off = /^(.+)\{animation:none\}/m.exec(less)[1].split(",");
  assert.equal(moving.length, 3);
  assert.deepEqual(off.toSorted(), moving.toSorted());
  // app.css cuts every animation to .01ms: one that repeats has to keep its own time, or it flashes.
  assert.match(read("src/frontend/styles/app.css"), /animation-duration: \.01ms !important/);
  for (const [rule] of less.slice(0, less.indexOf("</style>")).matchAll(/\{[^{}]*infinite[^{}]*\}/g)) assert.match(rule, /animation-duration:\d+s!important/);
});

test("the theme is set before the first drawing; the colour around is the opening's", () => {
  assert.deepEqual(before().attributes, { "data-theme": "light" });
  assert.equal(before().color, "#edf5f0");
  assert.deepEqual(before({ dark: true, theme: "system" }).attributes, { "data-theme": "dark" });
  // Another theme forced in the app: the opening goes on following the phone, as its still image does.
  assert.deepEqual(before({ dark: true, theme: "light" }), { attributes: { "data-theme": "light" }, color: "#070f0f", session: new Map() });
});

test("reloading on a new version opens in the app's own theme, once", () => {
  const { attributes, color, session } = before({ dark: true, theme: "light", reload: true });
  assert.deepEqual(attributes, { "data-ac-troca": "", "data-theme": "light" });
  assert.equal(color, "#edf5f0");
  assert.equal(session.size, 0);
});

test("the reload goes under the still opening; still opening, the new page opens again", (t) => {
  const kept = new Map([["ac-abriu", "1"]]);
  const memory = { setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key) };
  const phone = page(t);
  keepOpening();
  assert.equal(coverReload(memory), 0);
  assert.deepEqual([kept.size, phone.added.length], [0, 0]);

  phone.drawn = false;
  assert.equal(coverReload(memory), coveredIn);
  assert.equal(phone.added[0].className, "ac-parada");
  assert.deepEqual([kept.get("ac-troca"), phone.marks.has("data-ac-troca"), phone.color], ["1", true, "#070f0f"]);
  assert.doesNotThrow(() => coverReload({ setItem() { throw new Error("blocked"); } }));
});

test("a reload just after the opening left keeps its cover until the page goes", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const phone = page(t);
  keepOpening();
  endOpening();
  phone.drawn = false;
  coverReload({ setItem() {}, removeItem() {} });
  t.mock.timers.tick(3_000);
  assert.equal(phone.added.length, 1);
});

test("leaves as soon as there is something to show; a slow dashboard opens on the skeleton", () => {
  assert.equal(openingStays("checking"), undefined);
  assert.equal(openingStays("loading"), panelCap);
  for (const state of ["panel", "direct", "offline", "signed-out"]) assert.equal(openingStays(state), 0);
});

test("the app starts on the second frame; in the background, after 0.3 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const phone = page(t);
  let started = false;
  void afterFirstDrawing(phone.document).then(() => { started = true; });
  phone.frames.shift()();
  await Promise.resolve();
  assert.equal(started, false);
  phone.frames.shift()();
  await Promise.resolve();
  assert.equal(started, true);

  started = false;
  void afterFirstDrawing(phone.document).then(() => { started = true; });
  t.mock.timers.tick(300);
  await Promise.resolve();
  assert.equal(started, true);

  await afterFirstDrawing(page(t, { drawn: false }).document);
});

test("without its script, or with it broken, the opening still goes", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const missing = page(t, { script: false });
  endOpening();
  assert.equal(missing.drawn, false);

  const broken = page(t);
  endOpening();
  assert.deepEqual([broken.asked, broken.drawn], [1, true]);
  t.mock.timers.tick(3_000);
  assert.equal(broken.drawn, false);
});

test("what waits for the opening runs when it leaves the page, once; at once without it", (t) => {
  const phone = page(t);
  let runs = 0;
  afterOpening(() => { runs++; });
  phone.changed();
  assert.equal(runs, 0);
  phone.document.getElementById().remove();
  assert.equal(runs, 1);
  afterOpening(() => { runs++; });
  assert.equal(runs, 2);
});
