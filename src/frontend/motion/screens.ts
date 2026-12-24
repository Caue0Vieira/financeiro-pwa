import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Page } from "../types";

/**
 * Animated change between screens. While it runs they are all on the page, each in its own `.screen`
 * layer: one in the flow and the others laid over it.
 * - "push": the new screen comes from the side and pushes the current one out (Smooth UI, Motion Switch "page").
 * - "grow": what was tapped (a card, shortcut or row marked with `data-opens`) grows into the screen and shrinks back on leaving
 *   (Cult UI, Expandable Screen).
 * A finger and the release use the same `paint`, so the screens follow the drag and settle from there.
 * A change asked for while another runs carries on from where the screens are: a push takes the new
 * destination and keeps what is in sight; going back halfway through a grow plays it backwards.
 */
export type Change = {
  from: Page;
  to: Page;
  kind: "push" | "grow";
  direction: 1 | -1;
  /** Which of the `data-opens` elements for that screen it grows from; without it, the Nix bubble. */
  opener?: number;
};
type Move = Change & {
  /** Place of each screen on a strip, in screen widths (grow: 0 is the one leaving, 1 the one arriving). */
  at: Places;
  /** Where the view is on that strip, and where it is heading. */
  position: number;
  goal: number;
  /** Scroll of each screen: the ones leaving keep their place, and a card is found again where it was. */
  scroll: Map<Page, number>;
  /** Finger still down: the screen only changes on release. */
  held: boolean;
  heldAt: number;
  settling: boolean;
  /** Screen widths per second. */
  velocity: number;
  frame: number;
  card?: { top: number; left: number; right: number; bottom: number; radius: number; ghost: HTMLElement };
};

type Places = Map<Page, number>;

const growMs = 300;
/** Longest time one frame may advance the animation: a slow frame delays it instead of skipping it. */
const maxStepMs = 34;
/** The first step comes right after the frame that draws the new screen, however long that one took. */
const firstStepMs = 17;
/** A device that cannot keep up still gets there: past this, in real time, the change just finishes. */
const maxChangeMs = 700;
/** Spring of the original (250 ms, bounce .1): damping ratio .9 at 34 rad/s. */
const spring = { frequency: 34, damping: 0.9 };

const mix = (from: number, to: number, at: number) => from + (to - from) * at;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const easeInOut = (at: number) => (at < 0.5 ? 2 * at * at : 1 - (2 - 2 * at) ** 2 / 2);
const easeOut = (at: number) => 1 - (1 - at) ** 2;
export const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What the copy of the card needs to look the same away from the styles of its screen. */
const copiedStyles = [
  "display", "position", "inset", "box-sizing", "width", "height", "margin", "padding", "gap", "flex", "flex-direction",
  "grid-template-columns", "grid-template-rows", "grid-area", "align-items", "align-content", "align-self",
  "justify-items", "justify-content", "justify-self", "place-items", "color", "background", "border", "border-radius",
  "box-shadow", "font", "letter-spacing", "text-align", "white-space", "overflow", "opacity", "transform",
  "fill", "stroke", "stroke-width",
];

function copyOf(element: HTMLElement) {
  const copy = element.cloneNode(true) as HTMLElement;
  const originals = [element, ...element.querySelectorAll<HTMLElement | SVGElement>("*")];
  const copies = [copy, ...copy.querySelectorAll<HTMLElement | SVGElement>("*")];
  // A long card (a list) fades too fast for the details to matter: only its first pieces are copied.
  originals.slice(0, 60).forEach((original, index) => {
    const style = getComputedStyle(original);
    for (const name of copiedStyles) copies[index].style.setProperty(name, style.getPropertyValue(name));
  });
  return copy;
}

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

export function useScreenChange(page: Page, onSettled: () => void) {
  /** The screens on the page while a change runs; a new object each time, so they are laid out again. */
  const [shown, setShown] = useState<{ pages: Page[] }>();
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const move = useRef<Move>(undefined);
  const layer = (name: Page) => stage.current?.querySelector<HTMLElement>(`:scope > .screen[data-page="${name}"]`);
  const settled = useRef(onSettled);
  settled.current = onSettled;

  /** The screen that stays in the flow: the destination, or the current one while the finger is down. */
  const inFlow = (current: Move) => (current.held ? current.from : current.to);
  /** Which way a drag towards the new screen walks the strip. */
  const heading = (current: Move) => (current.kind === "grow" ? 1 : current.direction);
  const width = () => stage.current?.clientWidth || window.innerWidth;

  function paint(current: Move) {
    // The screens on top stay put even if the other one scrolls itself (the chat goes to its last message).
    for (const [name, place] of current.at) {
      const element = layer(name);
      if (!element) continue;
      if (name !== inFlow(current)) element.style.top = `${window.scrollY - (current.scroll.get(name) ?? 0)}px`;
      if (current.card) continue;
      const offset = place - current.position;
      element.style.transform = `translateX(${offset * 100}%)`;
      element.style.opacity = String(clamp(1 - Math.abs(offset)));
    }
    const { card } = current;
    const from = layer(current.from);
    const to = layer(current.to);
    if (!card || !from || !to) return;
    const [detail, list] = current.direction > 0 ? [to, from] : [from, to];
    const grown = clamp(current.direction > 0 ? current.position : 1 - current.position);
    const box = stage.current!.getBoundingClientRect();
    const top = mix(card.top, 0, grown);
    const bottom = mix(card.bottom, window.innerHeight, grown);
    const left = mix(card.left, box.left, grown);
    const right = mix(card.right, box.right, grown);
    const radius = mix(card.radius, 0, grown);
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

  /** Lays the other screens over the one in the flow, at the scroll position they had (or will have). */
  function place(current: Move) {
    const stays = inFlow(current);
    if (!current.held) window.scrollTo({ top: current.scroll.get(current.to) ?? 0, behavior: "instant" });
    const flow = layer(stays);
    if (!flow) return;
    flow.style.position = flow.style.top = "";
    for (const name of current.at.keys()) {
      const element = layer(name);
      if (!element) continue;
      if (name !== stays) element.style.position = "absolute";
      element.style.minHeight = "100dvh";
    }
    if (current.kind === "grow" && !current.card) findCard(current);
    // Only while sliding: a transformed layer would drag along the fixed bar of the chat.
    for (const name of current.at.keys()) {
      const element = layer(name);
      if (element) element.style.willChange = current.card ? "opacity" : "transform, opacity";
    }
    paint(current);
  }

  function findCard(current: Move) {
    const [detail, list] = current.direction > 0 ? [current.to, current.from] : [current.from, current.to];
    const opener = current.opener === undefined
      ? document.querySelector<HTMLElement>(".assistant-bubble")
      : layer(list)?.querySelectorAll<HTMLElement>(`[data-opens="${detail}"]`)[current.opener];
    const element = opener?.querySelector<HTMLElement>("[data-grows]") ?? opener;
    const box = element?.getBoundingClientRect();
    // Nothing to come from (closed section, or gone since then): the screens slide instead.
    if (!element || !box?.width || box.bottom < 0 || box.top > window.innerHeight || !surface.current) {
      current.kind = "push";
      current.at.set(current.to, current.direction);
      current.goal = current.direction;
      return;
    }
    const ghost = copyOf(element);
    Object.assign(ghost.style, {
      position: "absolute", inset: "auto", margin: "0", visibility: "visible",
      top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px`, height: `${box.height}px`,
    });
    surface.current.replaceChildren(ghost);
    const corner = getComputedStyle(element).borderTopLeftRadius;
    const radius = corner.endsWith("%") ? (parseFloat(corner) / 100) * box.width : parseFloat(corner);
    current.card = {
      top: box.top, left: box.left, right: box.right, bottom: box.bottom, ghost,
      radius: Math.min(radius || 0, box.width / 2, box.height / 2),
    };
    layer(detail)!.style.zIndex = "2";
  }

  function clear(current: Move) {
    cancelAnimationFrame(current.frame);
    for (const name of current.at.keys()) {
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
        current.frame = requestAnimationFrame(tick);
        return;
      }
      const step = Math.min(Math.max(now - last, 0), elapsed ? maxStepMs : firstStepMs);
      last = now;
      elapsed += step;
      const before = current.position;
      let done: boolean;
      if (current.card) {
        const at = Math.min(1, elapsed / (growMs * Math.max(0.4, Math.abs(current.goal - start))));
        // Picked up halfway (finger or reversal) it is already moving, so it only slows down.
        const ease = start > 0 && start < 1 ? easeOut : easeInOut;
        current.position = mix(start, current.goal, ease(at));
        done = at === 1;
      } else {
        current.position = springAt(elapsed / 1000, start, current.goal, velocity);
        done = elapsed > 450 || (elapsed > 150 && Math.abs(current.position - current.goal) < 0.001);
      }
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
  function begin(change: Change, toScroll: number, held: boolean) {
    let current = move.current;
    const reversal = current?.card && change.kind === "grow" && change.direction !== current.direction
      && change.from === current.to && change.to === current.from;
    if (current && (reversal || (current.kind === "push" && change.kind === "push"))) {
      cancelAnimationFrame(current.frame);
      current.scroll.set(change.from, window.scrollY);
      if (reversal) {
        current.at.set(change.from, 0).set(change.to, 1);
        current.position = 1 - current.position;
        current.velocity = -current.velocity;
        current.goal = 1;
      } else {
        current.at = redirected(current.at, current.position, change.to, change.direction, held ? change.from : undefined);
        current.goal = current.at.get(change.to)!;
        // A screen still in sight stays at the scroll it was drawn with.
        for (const name of current.scroll.keys()) if (!current.at.has(name)) current.scroll.delete(name);
      }
      if (!current.scroll.has(change.to)) current.scroll.set(change.to, toScroll);
      Object.assign(current, { from: change.from, to: change.to, direction: change.direction, opener: change.opener });
      Object.assign(current, { held, heldAt: current.position, settling: false });
    } else {
      if (current) clear(current);
      const goal = change.kind === "grow" ? 1 : change.direction;
      current = move.current = {
        ...change, held, heldAt: 0, position: 0, goal, settling: false, velocity: 0, frame: 0,
        at: new Map([[change.from, 0], [change.to, goal]]),
        scroll: new Map([[change.from, window.scrollY], [change.to, toScroll]]),
      };
    }
    setShown({ pages: [...current.at.keys()] });
  }

  return {
    stage,
    surface,
    pages: shown?.pages,
    active: () => Boolean(move.current),
    /**
     * Call together with the page change: the screen being left stays until the new one is in place.
     * Without a change the screens just switch.
     */
    start(change: Change | undefined, toScroll: number) {
      const current = move.current;
      if (!change) {
        if (current) clear(current);
        setShown(undefined);
        return;
      }
      // Released from a drag: it carries on from where the finger left it.
      if (current && !current.held && !current.settling && current.to === change.to) return;
      begin(change, toScroll, false);
    },
    /** Shows the next screen beside the current one, following the finger. */
    hold(change: Change, toScroll: number) {
      begin(change, toScroll, true);
    },
    /** `distance` in px along the direction of the change. */
    drag(distance: number) {
      const current = move.current;
      if (!current?.held) return;
      const next = current.heldAt + (heading(current) * distance) / width();
      current.position = Math.min(Math.max(next, Math.min(current.heldAt, current.goal)), Math.max(current.heldAt, current.goal));
      paint(current);
    },
    /** Finger up. Returns the screen that was being held; when `complete`, change the page to it too. */
    release(complete: boolean, velocity: number) {
      const current = move.current;
      if (!current?.held) return undefined;
      current.velocity = (heading(current) * velocity) / width();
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
