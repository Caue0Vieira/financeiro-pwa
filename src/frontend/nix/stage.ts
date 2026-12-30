import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** How many are holding something; each release counts once. */
function counter() {
  let count = 0;
  return {
    get held() { return count > 0; },
    hold(): () => void {
      count++;
      emit();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        count--;
        emit();
      };
    },
  };
}

/* One Nix per screen: while a scene shows its Nix, the one that opens the chat (the "bubble": the
   circle of the field on Início, the button in the heading elsewhere) steps aside. */
const bubble = counter();
export const hideBubble = () => bubble.hold();

export function useBubbleHidden(): boolean {
  return useSyncExternalStore(subscribe, () => bubble.held, () => false);
}

/* The opening cover, and the lists still loading under it. */
const cover = counter();
const lists = counter();
export const raiseCover = () => cover.hold();
export const isCovered = () => cover.held;

export function useCovered(): boolean {
  return useSyncExternalStore(subscribe, () => cover.held, () => false);
}

/** A screen says its list is still on the way, so the cover knows what it is about to reveal. */
export function useListLoading(loading: boolean) {
  useEffect(() => (loading ? lists.hold() : undefined), [loading]);
}

/** True while the cover is up and a list below it is still loading. */
export function useCoverWaiting(): boolean {
  return useSyncExternalStore(subscribe, () => cover.held && lists.held, () => false);
}

/* When the opening cover's Nix started flying to his place (performance.now(), 0 = not flying). */
let flight = 0;

export function flyToBubble() {
  flight = performance.now();
  emit();
  // Long enough for the flight (0.66 s) and the landing ring (0.34 s).
  setTimeout(() => { flight = 0; emit(); }, 1100);
}

export function useBubbleFlight(): number {
  return useSyncExternalStore(subscribe, () => flight, () => 0);
}

/** Hides the Nix that opens the chat while `active` is true, from the very first frame of the scene. */
export function useHideBubble(active = true) {
  useLayoutEffect(() => (active ? hideBubble() : undefined), [active]);
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** A timed sequence of phases: [[phase, seconds], …]; the last one stays (its time is ignored). */
export type Timeline<P extends string> = readonly (readonly [P, number])[];

/** Runs a timeline from the start whenever `key` changes; returns the current phase. */
export function useTimeline<P extends string>(timeline: Timeline<P>, key: unknown = 0): P {
  const [phase, setPhase] = useState<P>(timeline[0][0]);
  useEffect(() => {
    setPhase(timeline[0][0]);
    const timers: ReturnType<typeof setTimeout>[] = [];
    let at = 0;
    for (let i = 0; i < timeline.length - 1; i++) {
      at += timeline[i][1] * 1000;
      const next = timeline[i + 1][0];
      timers.push(setTimeout(() => setPhase(next), at));
    }
    return () => timers.forEach(clearTimeout);
  }, [key]); // the timeline is a constant per call site; `key` restarts it
  return phase;
}

const held: Timeline<"espera"> = [["espera", 0]];

/**
 * A scene's timeline. It stays in "espera" (Nix unseen) until the opening cover is gone,
 * so there is never a second Nix under the cover's.
 */
export function useSceneTimeline<P extends string>(timeline: Timeline<P>, key: unknown = 0): P | "espera" {
  const covered = useCovered();
  return useTimeline<P | "espera">(covered ? held : timeline, covered ? "espera" : key);
}
