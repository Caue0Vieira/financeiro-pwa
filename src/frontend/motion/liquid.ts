import { useEffect, useLayoutEffect, type RefObject } from "react";
import { isCovered } from "../nix/stage";

/** Downloads next to the user's data, so it does not delay the app's own code. */
let playEntrance: typeof import("./entrance").playEntrance | undefined;
void import("./entrance").then((module) => { playEntrance = module.playEntrance; }, () => undefined);

/** iOS-like spring: responsive, no exaggerated overshoot. */
export const iosSpring = { type: "spring", stiffness: 380, damping: 32, mass: 0.8 } as const;

const spotlightSurfaces =
  ".sidebar, .panel, .home-balance, .invoice-alerts, .feature-card, .budget-card, .profile-budget, .glass-hero";

/**
 * visionOS-style spotlight: one delegated pointer listener writes the cursor
 * position (--mx/--my) and intensity (--spot) onto the glass surface under it.
 */
export function useSpotlight(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const host = root.current;
    if (!host || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    let active: HTMLElement | null = null;
    let frame = 0;
    let last: PointerEvent | null = null;

    const release = () => {
      active?.style.setProperty("--spot", "0");
      active = null;
    };
    const paint = () => {
      frame = 0;
      if (!last) return;
      const target = (last.target as Element | null)?.closest<HTMLElement>(spotlightSurfaces) ?? null;
      if (target !== active) {
        release();
        active = target;
      }
      if (!active) return;
      const box = active.getBoundingClientRect();
      active.style.setProperty("--mx", `${last.clientX - box.left}px`);
      active.style.setProperty("--my", `${last.clientY - box.top}px`);
      active.style.setProperty("--spot", "1");
    };
    const onMove = (event: PointerEvent) => {
      last = event;
      if (!frame) frame = requestAnimationFrame(paint);
    };

    host.addEventListener("pointermove", onMove, { passive: true });
    host.addEventListener("pointerleave", release);
    return () => {
      cancelAnimationFrame(frame);
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", release);
      release();
    };
  }, [root]);
}

/**
 * Entrance animation of the shell, once per mount. It has to start before the first paint: when the
 * library is not here yet the screen just appears, instead of showing up, hiding and coming back.
 * Under the opening it stays still: the opening already is the entrance, and shows it whole.
 */
export function useEntrance(root: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => (root.current && !isCovered() ? playEntrance?.(root.current) : undefined), [root]);
}
