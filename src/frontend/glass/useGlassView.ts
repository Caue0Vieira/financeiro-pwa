import { useEffect, useRef, type RefObject } from "react";
import { afterOpening } from "../../opening";
import type { GlassViewHandle, GlassViewSpec } from "./lib/runtime";
import { liquidGlass } from "./config";

type Runtime = Awaited<ReturnType<typeof import("./lib/runtime").getGlassRuntime>>;

/** How long the page must go untouched before the glass is set up (ms). */
const quiet = 1200;
let runtime: Promise<Runtime> | undefined;

/** Resolves after the page has loaded, the opening has left and nobody has touched or scrolled for a moment. */
function idle() {
  return new Promise<void>((resolve) => {
    const touches = ["pointerdown", "scroll", "keydown", "wheel"] as const;
    let timer = 0;
    const done = () => {
      for (const type of touches) window.removeEventListener(type, wait, true);
      resolve();
    };
    function wait() {
      window.clearTimeout(timer);
      // Safari has no requestIdleCallback: the quiet moment is enough there.
      timer = window.setTimeout(() => (window.requestIdleCallback ? window.requestIdleCallback(done, { timeout: 2000 }) : done()), quiet);
    }
    const start = () =>
      // The glass must not set itself up under the opening's animation.
      afterOpening(() => {
        for (const type of touches) window.addEventListener(type, wait, { capture: true, passive: true });
        wait();
      });
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
  });
}

/** The lib's renderer: its own chunk, fetched once, with the shader compiled beside the page. */
const loadRuntime = () =>
  (runtime ??= idle()
    .then(() => import("./lib/runtime"))
    .then(async ({ getGlassRuntime }) => {
      const loaded = await getGlassRuntime();
      await loaded.compiled();
      return loaded;
    }));

/**
 * Registers a canvas with the glass renderer once it is ready. `handle` stays null, and the CSS
 * control stays as it is, while it loads, if it cannot be drawn, and while its context is lost.
 */
export function useGlassView(canvas: RefObject<HTMLCanvasElement | null>, spec: () => GlassViewSpec, onLost: () => void) {
  const latest = useRef({ spec, onLost });
  latest.current = { spec, onLost };
  const handle = useRef<GlassViewHandle>(null);

  useEffect(() => {
    const element = canvas.current;
    if (!liquidGlass || !element) return;
    let disposed = false;
    let view: GlassViewHandle | undefined;
    loadRuntime()
      .then((loaded) =>
        loaded.createView(element, () => latest.current.spec(), (gone) => {
          if (disposed) return;
          handle.current = gone ? null : (view ?? null);
          if (gone) latest.current.onLost();
          else view?.invalidate();
        }),
      )
      .then((created) => {
        if (disposed) return created.dispose();
        view = created;
        handle.current = created;
      })
      .catch((error) => console.warn("Liquid glass unavailable", error));
    return () => {
      disposed = true;
      handle.current = null;
      view?.dispose();
    };
  }, [canvas]);

  return handle;
}
