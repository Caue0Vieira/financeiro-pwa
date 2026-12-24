import { useEffect, useState, useSyncExternalStore } from "react";

/* One Nix per screen: while a scene shows its Nix, the assistant bubble steps aside. */
let hiders = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function hideBubble(): () => void {
  hiders++;
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    hiders--;
    emit();
  };
}

export function useBubbleHidden(): boolean {
  return useSyncExternalStore(subscribe, () => hiders > 0, () => false);
}

/* When the opening cover's Nix started flying to the bubble (performance.now(), 0 = not flying). */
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

/** Hides the assistant bubble while `active` is true. */
export function useHideBubble(active = true) {
  useEffect(() => (active ? hideBubble() : undefined), [active]);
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
