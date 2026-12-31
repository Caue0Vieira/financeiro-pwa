// O clique que o iPhone manda dezenas de ms depois de um arrasto não pode desfazer o arrasto.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "vite";

// Sem navegador nos testes: os hooks viram uma versão mínima e o vidro, uma vista pronta.
const hooks = {
  name: "hooks-de-gesto",
  enforce: "pre",
  transform: (code, id) => (/(GlassSwitch\.tsx|useTabLens\.ts)$/.test(id)
    ? code.replace(/from "react";/, 'from "virtual:hooks";').replace(/from "\.\/useGlassView";/, 'from "virtual:vista";')
    : undefined),
  resolveId: (id) => (id === "virtual:hooks" || id === "virtual:vista" ? `\0${id}` : undefined),
  load: (id) => (id === "\0virtual:hooks"
    ? `export const useRef = (initial) => globalThis.gestoDeTeste.useRef(initial);
       export const useEffect = () => {};`
    : id === "\0virtual:vista" ? "export const useGlassView = () => ({ current: { invalidate() {} } });" : undefined),
};

let vite;
let GlassSwitch;
let useTabLens;
before(async () => {
  vite = await createServer({ configFile: false, plugins: [hooks], server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ GlassSwitch } = await vite.ssrLoadModule("/src/frontend/glass/GlassSwitch.tsx"));
  ({ useTabLens } = await vite.ssrLoadModule("/src/frontend/glass/useTabLens.ts"));
});
after(() => vite.close());

/** Runs with a pretend window, the clock in the test's hands and refs that last between renders. */
function gesture(t, run) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const target = new EventTarget();
  const fake = {
    window: {
      matchMedia: () => ({ matches: false }),
      setTimeout: (...args) => setTimeout(...args),
      clearTimeout: (timer) => clearTimeout(timer),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    },
    getComputedStyle: () => ({ getPropertyValue: () => "", letterSpacing: "normal" }),
  };
  const before = Object.fromEntries(Object.keys(fake).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(fake)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const refs = [];
  let at = 0;
  globalThis.gestoDeTeste = { useRef: (initial) => (refs[at++] ??= { current: initial }) };
  const render = (component) => {
    at = 0;
    return component();
  };
  try {
    run(render);
  } finally {
    for (const [name, descriptor] of Object.entries(before)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
    delete globalThis.gestoDeTeste;
  }
}

const finger = (more) => ({ isPrimary: true, button: 0, pointerId: 1, clientY: 20, currentTarget: { matches: () => false, setPointerCapture() {} }, ...more });

/** An on switch, dragged off by `px` and let go. `click` is what the browser sends afterwards. */
function switched(render, px) {
  const sent = [];
  let checked = true;
  const draw = () => render(() => GlassSwitch({ checked, onChange: (next) => { sent.push(next); checked = next; } }));
  const tree = draw();
  tree.props.ref.current = { dataset: {} };
  const input = () => draw().props.children[0].props;
  input().onPointerDown(finger({ clientX: 100, timeStamp: 0 }));
  input().onPointerMove(finger({ clientX: 100 - px, timeStamp: 100 }));
  input().onPointerUp(finger({ type: "pointerup", clientX: 100 - px, timeStamp: 300 }));
  return { sent, click: (detail = 1) => input().onChange({ target: { checked: !checked }, nativeEvent: { detail } }) };
}

for (const px of [12, 18, 22]) {
  test(`interruptor: clique 40 ms depois do arrasto de ${px} px não volta`, (t) => gesture(t, (render) => {
    const { sent, click } = switched(render, px);
    assert.deepEqual(sent, [false]);
    t.mock.timers.tick(40);
    click();
    assert.deepEqual(sent, [false]);
  }));
}

test("interruptor: toque que treme 4 px continua sendo toque", (t) => gesture(t, (render) => {
  const { sent, click } = switched(render, 4);
  assert.deepEqual(sent, []);
  t.mock.timers.tick(40);
  click();
  assert.deepEqual(sent, [false]);
}));

test("interruptor: o clique do teclado ou do leitor de tela (detail 0) não é engolido", (t) => gesture(t, (render) => {
  const reader = switched(render, 14);
  reader.click(0);
  assert.deepEqual(reader.sent, [false, true]);
}));

for (const [name, between] of [
  ["um toque novo", () => window.dispatchEvent(new Event("pointerdown"))],
  ["uma tecla", () => window.dispatchEvent(new Event("keydown"))],
  ["400 ms", (t) => t.mock.timers.tick(400)],
]) {
  test(`interruptor: depois de ${name}, o clique vale`, (t) => gesture(t, (render) => {
    const { sent, click } = switched(render, 14);
    between(t);
    click();
    assert.deepEqual(sent, [false, true]);
  }));
}

/** Three tabs of 100 px, the middle one chosen; a finger goes down at `from`, moves to `to` and lifts. */
function carried(render, from, to) {
  const picked = [];
  const box = (left, width) => ({ getBoundingClientRect: () => ({ left, top: 0, width, height: 40, bottom: 40 }) });
  const nodes = [0, 1, 2].map((i) => ({ ...box(i * 100, 100), dataset: {}, textContent: `${i}`, querySelector: () => null }));
  const lens = render(() => useTabLens({ look: "pill", selected: 1, pick: (i) => picked.push(i) }));
  lens.host.current = { ...box(0, 300), dataset: {}, style: {}, querySelectorAll: () => nodes };
  lens.canvas.current = { style: {} };
  lens.handlers.onPointerDown(finger({ clientX: from, timeStamp: 0 }));
  if (to !== from) lens.handlers.onPointerMove(finger({ clientX: to, timeStamp: 100 }));
  lens.handlers.onPointerUp(finger({ clientX: to, timeStamp: 200 }));
  const click = (detail = 1) => {
    let stopped = false;
    lens.handlers.onClickCapture({ nativeEvent: { detail }, preventDefault() { stopped = true; }, stopPropagation() {} });
    return stopped;
  };
  return { picked, click };
}

test("abas: o clique atrasado não volta para onde o arrasto começou", (t) => gesture(t, (render) => {
  const { picked, click } = carried(render, 195, 209);
  assert.deepEqual(picked, [2]);
  t.mock.timers.tick(40);
  assert.equal(click(), true);
  assert.equal(click(), false, "só o clique do próprio gesto");
}));

test("abas: teclado e toque novo passam", (t) => gesture(t, (render) => {
  const { click } = carried(render, 195, 209);
  assert.equal(click(0), false);
  window.dispatchEvent(new Event("pointerdown"));
  assert.equal(click(), false);
}));
