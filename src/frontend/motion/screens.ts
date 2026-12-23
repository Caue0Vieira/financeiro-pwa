import { useLayoutEffect, useRef, useState } from "react";
import type { Page } from "../types";

/**
 * Animated change between two screens. While it runs both are on the page, each in its own `.screen`
 * layer: the current one in the flow and the other laid over it.
 * - "push": the new screen comes from the side and pushes the current one out (Smooth UI, Motion Switch "page").
 * - "grow": the card marked with `data-opens` grows into the screen and shrinks back on leaving
 *   (Cult UI, Expandable Screen).
 * A finger and the release use the same `paint`, so the screens follow the drag and settle from there.
 */
export type Change = { from: Page; to: Page; kind: "push" | "grow"; direction: 1 | -1 };
type Move = Change & {
  progress: number;
  goal: 0 | 1;
  /** Scroll of each screen: the one leaving keeps its place, and a card is found again where it was. */
  scroll: Record<"from" | "to", number>;
  /** Finger still down: the screen only changes on release. */
  held: boolean;
  settling: boolean;
  velocity: number;
  frame: number;
  card?: { top: number; left: number; right: number; bottom: number; ghost: HTMLElement };
};

const growMs = 300;
/** Spring of the original (250 ms, bounce .1): damping ratio .9 at 34 rad/s. */
const spring = { frequency: 34, damping: 0.9 };

const mix = (from: number, to: number, at: number) => from + (to - from) * at;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const easeInOut = (at: number) => (at < 0.5 ? 2 * at * at : 1 - (2 - 2 * at) ** 2 / 2);
export const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Position of a spring released at `from` towards `to`, `time` seconds later. */
export function springAt(time: number, from: number, to: number, velocity: number) {
  const { frequency, damping } = spring;
  const decay = damping * frequency;
  const wave = frequency * Math.sqrt(1 - damping * damping);
  const distance = from - to;
  return to + Math.exp(-decay * time)
    * (distance * Math.cos(wave * time) + ((velocity + decay * distance) / wave) * Math.sin(wave * time));
}

export function useScreenChange(page: Page, onSettled: () => void) {
  /** A new object on each change, so repeating the same one still lays the screens out again. */
  const [other, setOther] = useState<{ page: Page }>();
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const move = useRef<Move>(undefined);
  const layer = (name: Page) => stage.current?.querySelector<HTMLElement>(`:scope > .screen[data-page="${name}"]`);
  const settled = useRef(onSettled);
  settled.current = onSettled;

  function paint(current: Move, progress: number) {
    current.progress = progress;
    const from = layer(current.from);
    const to = layer(current.to);
    if (!from || !to) return;
    const { card } = current;
    if (!card) {
      from.style.transform = `translateX(${-current.direction * progress * 100}%)`;
      to.style.transform = `translateX(${current.direction * (1 - progress) * 100}%)`;
      from.style.opacity = String(clamp(1 - progress));
      to.style.opacity = String(clamp(progress));
      return;
    }
    const [detail, list] = current.direction > 0 ? [to, from] : [from, to];
    const grown = clamp(current.direction > 0 ? progress : 1 - progress);
    const box = stage.current!.getBoundingClientRect();
    const top = mix(card.top, 0, grown);
    const bottom = mix(card.bottom, window.innerHeight, grown);
    const left = mix(card.left, box.left, grown);
    const right = mix(card.right, box.right, grown);
    const radius = mix(24, 0, grown);
    const own = detail.getBoundingClientRect();
    detail.style.clipPath =
      `inset(${top - own.top}px ${own.right - right}px ${own.bottom - bottom}px ${left - own.left}px round ${radius}px)`;
    detail.style.opacity = String(clamp((grown - 0.3) / 0.6));
    list.style.opacity = String(1 - clamp((grown - 0.5) / 0.3));
    card.ghost.style.opacity = String(clamp(1 - grown / 0.4));
    if (surface.current) {
      surface.current.style.clipPath =
        `inset(${top}px ${window.innerWidth - right}px ${window.innerHeight - bottom}px ${left}px round ${radius}px)`;
      // Hands over to the real background at the end, so nothing blinks when the layers go away.
      surface.current.style.opacity = String(1 - clamp((grown - 0.8) / 0.2));
    }
  }

  /** Lays the screen out of the flow over the other, at the scroll position it had (or will have). */
  function place(current: Move) {
    const inFlow = current.held ? "from" : "to";
    const over = current.held ? "to" : "from";
    if (!current.held) window.scrollTo({ top: current.scroll.to, behavior: "instant" });
    const flow = layer(current[inFlow]);
    const out = layer(current[over]);
    if (!flow || !out) return;
    flow.style.position = flow.style.top = "";
    out.style.position = "absolute";
    out.style.top = `${window.scrollY - current.scroll[over]}px`;
    out.style.minHeight = flow.style.minHeight = "100dvh";
    if (current.kind === "grow" && !current.card) findCard(current);
    paint(current, current.progress);
  }

  function findCard(current: Move) {
    const [detail, list] = current.direction > 0 ? [current.to, current.from] : [current.from, current.to];
    const element = layer(list)?.querySelector<HTMLElement>(`[data-opens="${detail}"]`);
    const box = element?.getBoundingClientRect();
    // No card to come from (hidden, or its value is gone): the screens slide instead.
    if (!element || !box?.width || !surface.current) return void (current.kind = "push");
    const ghost = element.cloneNode(true) as HTMLElement;
    ghost.style.cssText =
      `position:absolute;margin:0;top:${box.top}px;left:${box.left}px;width:${box.width}px;height:${box.height}px`;
    surface.current.replaceChildren(ghost);
    current.card = { top: box.top, left: box.left, right: box.right, bottom: box.bottom, ghost };
  }

  function clear(current: Move) {
    cancelAnimationFrame(current.frame);
    for (const name of [current.from, current.to]) {
      const element = layer(name);
      if (element) element.style.cssText = "";
    }
    if (surface.current) {
      surface.current.replaceChildren();
      surface.current.style.cssText = "";
    }
    move.current = undefined;
  }

  function end(current: Move) {
    if (move.current !== current) return;
    clear(current);
    setOther(undefined);
    if (current.goal) settled.current();
  }

  function settle(current: Move) {
    if (current.settling) return;
    current.settling = true;
    const start = current.progress;
    let began: number | undefined;
    const tick = (now: number) => {
      began ??= now;
      const elapsed = now - began;
      if (current.card) {
        const at = Math.min(1, elapsed / (growMs * Math.max(0.4, Math.abs(current.goal - start))));
        paint(current, mix(start, current.goal, easeInOut(at)));
        if (at === 1) return end(current);
      } else {
        const next = springAt(elapsed / 1000, start, current.goal, current.velocity);
        if (elapsed > 450 || (elapsed > 150 && Math.abs(next - current.goal) < 0.001)) return end(current);
        paint(current, next);
      }
      current.frame = requestAnimationFrame(tick);
    };
    current.frame = requestAnimationFrame(tick);
  }

  // Runs before the browser paints the two layers, so the first frame is already in place.
  useLayoutEffect(() => {
    const current = move.current;
    if (!current || !other) return;
    place(current);
    if (!current.held) settle(current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, other]);
  useLayoutEffect(() => () => { if (move.current) cancelAnimationFrame(move.current.frame); }, []);

  const create = (change: Change, toScroll: number, held: boolean): Move => {
    if (move.current) clear(move.current);
    return (move.current = {
      ...change, held, progress: 0, goal: 1, settling: false, velocity: 0, frame: 0,
      scroll: { from: window.scrollY, to: toScroll },
    });
  };

  return {
    stage,
    surface,
    other: other?.page,
    active: () => Boolean(move.current),
    /**
     * Call together with the page change: the screen being left stays until the new one is in place.
     * Without a change the screens just switch.
     */
    start(change: Change | undefined, toScroll: number) {
      const current = move.current;
      if (!change) {
        if (current) clear(current);
        setOther(undefined);
        return;
      }
      // Released from a drag: it carries on from where the finger left it.
      if (current && !current.held && !current.settling && current.to === change.to) return;
      create(change, toScroll, false);
      setOther({ page: change.from });
    },
    /** Shows the next screen beside the current one, following the finger. */
    hold(change: Change, toScroll: number) {
      create(change, toScroll, true);
      setOther({ page: change.to });
    },
    /** `distance` in px along the direction of the change. */
    drag(distance: number) {
      const current = move.current;
      if (current?.held) paint(current, clamp(distance / (stage.current?.clientWidth || window.innerWidth)));
    },
    /** Finger up. Returns whether a screen was being held; when `complete`, change the page too. */
    release(complete: boolean, velocity: number) {
      const current = move.current;
      if (!current?.held) return false;
      current.velocity = velocity / (stage.current?.clientWidth || window.innerWidth);
      if (complete) {
        current.held = false;
        setOther({ page: current.from });
      } else {
        current.goal = 0;
        settle(current);
      }
      return true;
    },
  };
}
