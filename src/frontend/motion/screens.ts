import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Page } from "../types";

/**
 * Animated change between screens: the new one comes from the side and pushes the current one out
 * (Smooth UI, Motion Switch "page"). While it runs they are all on the page, each in its own `.screen`
 * layer: one in the flow and the others laid over it.
 * A finger and the release use the same `paint`, so the screens follow the drag and settle from there.
 * A change asked for while another runs carries on from where the screens are: it takes the new
 * destination and keeps what is in sight.
 */
export type Change = {
  from: Page;
  to: Page;
  /** 1 comes in from the right (forward), -1 from the left (back). */
  direction: 1 | -1;
  /** Where the destination is scrolled to when it shows up. */
  scroll: number;
};
/** Where a screen was opened from, and how far that one was scrolled. */
export type Origin = { from: Page; scroll: number };
type Move = Change & {
  /** Place of each screen on a strip, in screen widths. */
  at: Places;
  /** Where the view is on that strip, and where it is heading. */
  position: number;
  goal: number;
  /** Scroll of each screen: the ones leaving keep their place. */
  scrolls: Map<Page, number>;
  /** Finger still down: the screen only changes on release. */
  held: boolean;
  heldAt: number;
  settling: boolean;
  /** Screen widths per second. */
  velocity: number;
  frame: number;
};

type Places = Map<Page, number>;

/** Longest time one frame may advance the animation: a slow frame delays it instead of skipping it. */
const maxStepMs = 34;
/** The first step comes right after the frame that draws the new screen, however long that one took. */
const firstStepMs = 17;
/** A device that cannot keep up still gets there: past this, in real time, the change just finishes. */
const maxChangeMs = 700;
/** Spring of the original (250 ms, bounce .1): damping ratio .9 at 34 rad/s. */
const spring = { frequency: 34, damping: 0.9 };

const clamp = (value: number) => Math.min(1, Math.max(0, value));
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

/**
 * The strip of a push that takes a new destination halfway: what is in sight stays where it is, what
 * already left goes away, and a screen that was not there comes in past the last one on that side.
 */
export function redirected(at: Places, position: number, to: Page, direction: 1 | -1, keep?: Page): Places {
  const places: Places = new Map(
    [...at].filter(([name, place]) => name === to || name === keep || Math.abs(place - position) < 0.999),
  );
  if (!places.has(to)) {
    const taken = places.size ? [...places.values()] : [position];
    places.set(to, direction > 0 ? Math.max(...taken) + 1 : Math.min(...taken) - 1);
  }
  return places;
}

/**
 * Which way to slide and where to land. The tabs follow the order of the tab bar; elsewhere a screen
 * comes in from the right and leaves to the right on the way back. Going back to the screen this one
 * was opened from lands where that one was left; `origin` is where the current screen was opened from.
 */
export function changeBetween(
  from: Page, to: Page, back: boolean, tabs: readonly Page[], origin?: Origin,
): Change {
  const [start, end] = [tabs.indexOf(from), tabs.indexOf(to)];
  const tabbed = start >= 0 && end >= 0;
  // The home tab and leaving the chat also count as going back when they lead to where it came from.
  const returning = origin?.from === to && (back || (!tabbed && (to === "home" || from === "assistant")));
  const forward = tabbed ? end > start : !(back || returning || to === "home");
  return { from, to, direction: forward ? 1 : -1, scroll: returning ? origin.scroll : 0 };
}

/**
 * Puts `flow` in the page with the other layers laid over it, and only then scrolls to `scroll`: while
 * `flow` is still over another screen, the page takes that one's height and cuts the position short.
 */
export function layOver(flow: HTMLElement, layers: readonly HTMLElement[], scroll: number | undefined) {
  flow.style.position = flow.style.top = "";
  for (const element of layers) {
    if (element !== flow) element.style.position = "absolute";
    element.style.minHeight = "100dvh";
    element.style.willChange = "transform, opacity";
  }
  if (scroll !== undefined) window.scrollTo({ top: scroll, behavior: "instant" });
}

export function useScreenChange(page: Page, onSettled: () => void) {
  /** The screens on the page while a change runs; a new object each time, so they are laid out again. */
  const [shown, setShown] = useState<{ pages: Page[] }>();
  const stage = useRef<HTMLDivElement>(null);
  const move = useRef<Move>(undefined);
  const layer = (name: Page) => stage.current?.querySelector<HTMLElement>(`:scope > .screen[data-page="${name}"]`);
  const settled = useRef(onSettled);
  settled.current = onSettled;

  /** The screen that stays in the flow: the destination, or the current one while the finger is down. */
  const inFlow = (current: Move) => (current.held ? current.from : current.to);
  const width = () => stage.current?.clientWidth || window.innerWidth;

  function paint(current: Move) {
    const box = stage.current?.getBoundingClientRect();
    if (!box) return;
    // The screens on top stay put even if the other one scrolls itself (the chat goes to its last message).
    for (const [name, place] of current.at) {
      const element = layer(name);
      if (!element) continue;
      if (name !== inFlow(current)) element.style.top = `${window.scrollY - (current.scrolls.get(name) ?? 0)}px`;
      const offset = place - current.position;
      element.style.transform = `translateX(${offset * 100}%)`;
      element.style.opacity = String(clamp(1 - Math.abs(offset)));
      // A sliding layer holds its fixed children (the message box of the chat): how far its edges are
      // from those of the window, so they stay where they are on the screen (screen-change.css).
      element.style.setProperty("--pin-left", `${-box.left}px`);
      element.style.setProperty("--pin-right", `${box.right - document.documentElement.clientWidth}px`);
      element.style.setProperty("--pin-bottom", `${element.getBoundingClientRect().bottom - window.innerHeight}px`);
    }
  }

  /** Lays the other screens over the one in the flow, at the scroll position they had (or will have). */
  function place(current: Move) {
    const flow = layer(inFlow(current));
    if (!flow) return;
    const layers = [...current.at.keys()].flatMap((name) => layer(name) ?? []);
    layOver(flow, layers, current.held ? undefined : current.scrolls.get(current.to) ?? 0);
    paint(current);
  }

  function clear(current: Move) {
    cancelAnimationFrame(current.frame);
    for (const name of current.at.keys()) {
      const element = layer(name);
      if (element) element.style.cssText = "";
    }
    move.current = undefined;
  }

  function end(current: Move) {
    if (move.current !== current) return;
    const arrived = current.goal === current.at.get(current.to);
    // The screens left behind go first: without their styles they would show up again for a frame.
    flushSync(() => setShown(undefined));
    clear(current);
    if (arrived) settled.current();
  }

  function settle(current: Move) {
    if (current.settling) return;
    current.settling = true;
    const start = current.position;
    const velocity = current.velocity;
    let last: number | undefined;
    let elapsed = 0;
    let began = 0;
    const tick = (now: number) => {
      // The first frame only starts the clock: the screens are still being drawn where they are.
      if (last === undefined) {
        began = last = now;
        // The screen may have scrolled itself since it was laid out.
        paint(current);
        current.frame = requestAnimationFrame(tick);
        return;
      }
      const step = Math.min(Math.max(now - last, 0), elapsed ? maxStepMs : firstStepMs);
      last = now;
      elapsed += step;
      const before = current.position;
      current.position = springAt(elapsed / 1000, start, current.goal, velocity);
      const done = elapsed > 450 || (elapsed > 150 && Math.abs(current.position - current.goal) < 0.001);
      if (done || now - began > maxChangeMs) return end(current);
      if (step) current.velocity = ((current.position - before) / step) * 1000;
      paint(current);
      current.frame = requestAnimationFrame(tick);
    };
    current.frame = requestAnimationFrame(tick);
  }

  // Runs before the browser paints the layers, so the first frame is already in place.
  useLayoutEffect(() => {
    const current = move.current;
    if (!current || !shown) return;
    place(current);
    if (!current.held) settle(current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, shown]);
  useLayoutEffect(() => () => { if (move.current) cancelAnimationFrame(move.current.frame); }, []);

  /** Starts a change, or turns the one running into it without moving what is on the screen. */
  function begin(change: Change, held: boolean) {
    let current = move.current;
    if (current) {
      cancelAnimationFrame(current.frame);
      current.scrolls.set(change.from, window.scrollY);
      current.at = redirected(current.at, current.position, change.to, change.direction, held ? change.from : undefined);
      current.goal = current.at.get(change.to)!;
      // A screen still in sight stays at the scroll it was drawn with.
      for (const name of current.scrolls.keys()) if (!current.at.has(name)) current.scrolls.delete(name);
      if (!current.scrolls.has(change.to)) current.scrolls.set(change.to, change.scroll);
      Object.assign(current, change, { held, heldAt: current.position, settling: false });
    } else {
      current = move.current = {
        ...change, held, heldAt: 0, position: 0, goal: change.direction, settling: false, velocity: 0, frame: 0,
        at: new Map([[change.from, 0], [change.to, change.direction]]),
        scrolls: new Map([[change.from, window.scrollY], [change.to, change.scroll]]),
      };
    }
    setShown({ pages: [...current.at.keys()] });
  }

  return {
    stage,
    pages: shown?.pages,
    active: () => Boolean(move.current),
    /**
     * Call together with the page change: the screen being left stays until the new one is in place.
     * Without a change the screens just switch.
     */
    start(change: Change | undefined) {
      const current = move.current;
      if (!change) {
        if (current) clear(current);
        setShown(undefined);
        return;
      }
      // Released from a drag: it carries on from where the finger left it.
      if (current && !current.held && !current.settling && current.to === change.to) return;
      begin(change, false);
    },
    /** Shows the next screen beside the current one, following the finger. */
    hold(change: Change) {
      begin(change, true);
    },
    /** `distance` in px along the direction of the change. */
    drag(distance: number) {
      const current = move.current;
      if (!current?.held) return;
      const next = current.heldAt + (current.direction * distance) / width();
      current.position = Math.min(Math.max(next, Math.min(current.heldAt, current.goal)), Math.max(current.heldAt, current.goal));
      paint(current);
    },
    /** Finger up. Returns the screen that was being held; when `complete`, change the page to it too. */
    release(complete: boolean, velocity: number) {
      const current = move.current;
      if (!current?.held) return undefined;
      current.velocity = (current.direction * velocity) / width();
      if (complete) {
        current.held = false;
        setShown({ pages: [...current.at.keys()] });
      } else {
        current.goal = current.at.get(current.from)!;
        settle(current);
      }
      return current.to;
    },
  };
}
