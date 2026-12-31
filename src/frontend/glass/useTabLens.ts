import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { gestureClick } from "./gestureClick";
import { roundRect, scaleOptics } from "./lib/draw";
import { pressedLens, saturate, sliderOptics, type LensState } from "./lib/physics";
import type { GlassViewSpec } from "./lib/runtime";
import { createTabBarMotion, type TabBarFrame, type TabBarSize, type TabSlot } from "./lib/tabBarMotion";
import { useGlassView } from "./useGlassView";

/** CSS px per design unit of the lens (the lib's shader measures in design units). */
const unit = 0.5;
/** Finger travel (px) that turns a press into a drag. */
const dragDistance = 6;
/** A press this long (ms) selects on release itself: iOS may not send the click. */
const holdTime = 400;
/** How far above or below the row the finger can leave and still pick a tab. */
const cancelDistance = 56;
/** Room around the row for the lifted lens and its shadow. */
const room = { bar: { x: 32, top: 20, bottom: 44 }, pill: { x: 14, top: 14, bottom: 30 } };

type Shape = { path: Path2D; x: number; y: number; scale: number; stroke: number };
type Item = {
  icon?: Shape;
  orb?: { x: number; y: number; r: number; color: string };
  text: string;
  x: number;
  y: number;
  font: string;
  spacing: string;
};
type Scene = {
  items: Item[];
  width: number;
  height: number;
  /** The resting pill's height, and the middle of the row. */
  pill: number;
  middle: number;
  motion: TabBarSize;
  ink: string;
  inkOn: string;
  pillColor: string;
};

/** The geometry of a lucide icon (24 x 24), so the canvas draws the same strokes as the page. */
function shapeOf(svg: SVGSVGElement): Path2D {
  const path = new Path2D();
  const n = (el: Element, name: string) => Number(el.getAttribute(name) ?? 0);
  for (const el of svg.children) {
    if (el.tagName === "path") path.addPath(new Path2D(el.getAttribute("d") ?? ""));
    else if (el.tagName === "circle") {
      path.moveTo(n(el, "cx") + n(el, "r"), n(el, "cy"));
      path.arc(n(el, "cx"), n(el, "cy"), n(el, "r"), 0, Math.PI * 2);
    } else if (el.tagName === "rect") path.roundRect(n(el, "x"), n(el, "y"), n(el, "width"), n(el, "height"), n(el, "rx"));
    else if (el.tagName === "line") {
      path.moveTo(n(el, "x1"), n(el, "y1"));
      path.lineTo(n(el, "x2"), n(el, "y2"));
    }
  }
  return path;
}

/** The lib's shader takes its backdrop colour only as hex; the theme's is a color-mix. */
function hexOf(color: string) {
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  return `#${[...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Where each item of the row is, from the row's left. */
const slotsOf = (nodes: HTMLElement[], box: DOMRect): TabSlot[] =>
  nodes.map((node) => {
    const rect = node.getBoundingClientRect();
    return { x: rect.left - box.left + rect.width / 2, w: rect.width, off: node.dataset.lensItem === "off" };
  });

/** The item nearest to a point of the row. */
const nearest = (slots: TabSlot[], x: number) => slots.reduce((best, slot, i) => (Math.abs(slot.x - x) < Math.abs(slots[best].x - x) ? i : best), 0);

/** Reads the row once, at the press: only its own icons and names, never anything behind it. */
function readScene(host: HTMLElement, canvas: HTMLCanvasElement, look: "bar" | "pill"): Scene | null {
  const box = host.getBoundingClientRect();
  const nodes = [...host.querySelectorAll<HTMLElement>("[data-lens-item]")];
  if (!box.width || !nodes.length) return null;
  const pad = room[look];
  const at = (rect: DOMRect) => ({ x: rect.left - box.left + rect.width / 2 + pad.x, y: rect.top - box.top + rect.height / 2 + pad.top });
  const items = nodes.map((node): Item => {
    const label = node.querySelector<HTMLElement>("[data-lens-label]") ?? node;
    const style = getComputedStyle(label);
    const svg = node.querySelector("svg");
    const orb = node.querySelector<HTMLElement>("[data-lens-orb]");
    const size = svg?.getBoundingClientRect();
    return {
      icon: svg && size
        ? { path: shapeOf(svg), ...at(size), scale: size.width / 24, stroke: parseFloat(getComputedStyle(svg).strokeWidth) || 2 }
        : undefined,
      orb: orb ? { ...at(orb.getBoundingClientRect()), r: orb.offsetWidth / 2, color: getComputedStyle(orb).backgroundColor } : undefined,
      text: label.textContent ?? "",
      ...at(label.getBoundingClientRect()),
      font: `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
      spacing: style.letterSpacing === "normal" ? "0px" : style.letterSpacing,
    };
  });
  const first = nodes[0].getBoundingClientRect();
  const style = getComputedStyle(canvas);
  const width = box.width + pad.x * 2;
  const height = box.height + pad.top + pad.bottom;
  const surface = look === "bar" ? `;--glass-surface:${hexOf(style.borderBottomColor)}` : "";
  canvas.style.cssText = `left:${-pad.x}px;top:${-pad.top}px;width:${width}px;height:${height}px${surface}`;
  return {
    items,
    width,
    height,
    pill: first.height,
    middle: first.top - box.top + first.height / 2 + pad.top,
    motion: {
      w: box.width,
      h: first.height + 8,
      slots: slotsOf(nodes, box),
    },
    ink: getComputedStyle(host).color,
    inkOn: style.color,
    pillColor: style.borderTopColor,
  };
}

function drawItems(ctx: CanvasRenderingContext2D, items: Item[], color: string) {
  for (const { icon, orb, text, x, y, font, spacing } of items) {
    if (orb) {
      ctx.beginPath();
      ctx.arc(orb.x, orb.y, orb.r, 0, Math.PI * 2);
      ctx.fillStyle = orb.color;
      ctx.fill();
    }
    if (icon) {
      ctx.save();
      ctx.translate(icon.x, icon.y);
      ctx.scale(icon.scale, icon.scale);
      ctx.translate(-12, -12);
      ctx.strokeStyle = orb ? "#fff" : color;
      ctx.lineWidth = orb ? 2.4 : icon.stroke;
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.stroke(icon.path);
      ctx.restore();
    }
    ctx.font = font;
    if ("letterSpacing" in ctx) ctx.letterSpacing = spacing;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }
}

type Values = { scene: number; x: number; y: number; w: number; h: number; up: number };

type Options = {
  look: "bar" | "pill";
  /** Index of the selected item, or -1 when the page has none. */
  selected: number;
  /** A drag or a long press let go on that item (a tap is the item's own click). */
  pick: (index: number) => void;
};

/**
 * The glass lens of a row of tabs: it lifts under a press, follows the finger and lands on a tab,
 * with the motion of the lib's GlassTabBar. At rest nothing of it shows and nothing runs: the row is
 * plain HTML and CSS, with its own roles and keyboard. With no glass to draw (switched off, still
 * loading, lost, less motion) the bar takes the same drag and its CSS marking follows the finger. Items are marked `data-lens-item` ("off" for
 * an action that is never selected) and the row's direct child `<canvas>` takes the handlers' host.
 */
export function useTabLens<H extends HTMLElement>({ look, selected, pick }: Options) {
  const host = useRef<H>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Scene>(null);
  const version = useRef(0);
  const motion = useRef<ReturnType<typeof createTabBarMotion>>(null);
  const frame = useRef<TabBarFrame>(null);
  /** `plain`: a drag with no glass, on the items as they were at the press. */
  const gesture = useRef<{ id: number; x: number; y: number; time: number; dragging: boolean; box: DOMRect; plain?: { slots: TabSlot[]; from: number; over: number } }>(null);
  const tail = useRef(gestureClick()).current;

  const finish = () => {
    motion.current = frame.current = gesture.current = null;
    const row = host.current;
    if (!row) return;
    delete row.dataset.lens;
    row.style.translate = row.style.scale = "";
  };

  // The values alone decide what is painted, so a resting lens uploads nothing.
  const layer = (ctx: CanvasRenderingContext2D, { x, y, w, h, up }: Values): [number, number, number, number] => {
    const now = scene.current!;
    const lens = () => roundRect(ctx, x - w / 2, y - h / 2, w, h, h / 2);
    ctx.save();
    // Outside the lens, the row as it is.
    ctx.beginPath();
    ctx.rect(0, 0, now.width, now.height);
    ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
    ctx.clip("evenodd");
    drawItems(ctx, now.items, now.ink);
    ctx.restore();
    ctx.save();
    lens();
    ctx.clip();
    // Under it, the pill (the bar's fades as the glass clears) and the row in the selected ink.
    ctx.globalAlpha = look === "bar" ? 1 - up : 1;
    lens();
    ctx.fillStyle = now.pillColor;
    ctx.fill();
    ctx.globalAlpha = 1;
    drawItems(ctx, now.items, now.inkOn);
    ctx.restore();
    return [0, 0, now.width, now.height];
  };

  const spec = (): GlassViewSpec => ({
    width: scene.current?.width ?? 1,
    height: scene.current?.height ?? 1,
    unit,
    step(dt) {
      if (!motion.current) return false;
      const next = motion.current.step(dt);
      frame.current = next;
      if (look === "bar" && host.current) {
        host.current.style.translate = `${next.bar.x}px ${next.bar.y}px`;
        host.current.style.scale = `${next.bar.sx} ${next.bar.sy}`;
      }
      if (next.moving || motion.current.held) return true;
      finish();
      return false;
    },
    draw(_bg, _fg, _tokens, _theme, paint): LensState {
      const now = scene.current;
      const at = frame.current;
      const hidden = { x: 0, y: 0, hx: 1, hy: 1, stretchX: 1, stretchY: 1, shiftX: 0 };
      if (!now || !at) return { ...pressedLens(0, { w: 2, h: 2 }, { w: 2, h: 2 }, 0), ...hidden, visible: false };
      const w = at.lens.w;
      const h = (now.pill + at.lens.grow) * at.lens.sy;
      const x = room[look].x + at.lens.x;
      const y = now.middle;
      const up = saturate(at.up);
      paint(layer, { scene: version.current, x, y, w, h, up });
      // The style sheet shows the canvas with this: with its first picture, in the same frame.
      if (host.current) host.current.dataset.lens = "up";
      const size = { w: w / unit, h: h / unit };
      // The slider's optics at this size, bending and shading less: here there are names to read.
      const base = scaleOptics(sliderOptics, size.h / 120);
      const optics = { ...base, refraction: size.h * 0.17, topReflection: base.topReflection * 0.5, innerShading: base.innerShading * 0.6, cornerRadius: 999 };
      const lens = pressedLens(at.up, size, size, 0, optics);
      // At rest the lens is not there at all, so lifting it never jumps from the CSS pill.
      return {
        ...lens,
        refract: lens.refract * up,
        disp: lens.disp * up,
        rim: lens.rim * up,
        caustic: lens.caustic * up,
        inner: lens.inner * up,
        topRefl: lens.topRefl * up,
        shadowOpacity: lens.shadowOpacity * up,
        blurCenter: lens.blurCenter * up,
        blurEdge: lens.blurEdge * up,
        mag: 0.16 * up,
        x: x / unit,
        y: y / unit,
        stretchX: 1,
        stretchY: 1,
        shiftX: 0,
      };
    },
  });

  const view = useGlassView(canvas, spec, finish);

  // Chosen from outside (keyboard, a link) while the glass is up: it goes there too.
  useEffect(() => {
    motion.current?.select(selected);
    view.current?.invalidate();
  }, [selected, view]);

  const local = (event: PointerEvent, box: DOMRect) => ({ x: event.clientX - box.left, y: event.clientY - box.top });
  const onRow = (event: PointerEvent, box: DOMRect) =>
    event.clientY > box.top - cancelDistance && event.clientY < box.bottom + cancelDistance;

  /** The CSS marking of a plain drag: the pill and the selected ink on that item; -1, back on the page's. */
  const mark = (over: number) => {
    const row = host.current;
    if (!row) return;
    row.toggleAttribute("data-drag", over >= 0);
    row.querySelectorAll("[data-lens-item]").forEach((node, i) => node.toggleAttribute("data-over", i === over));
    row.style.setProperty("--slot", String(over >= 0 ? over : selected));
  };

  const end = (event: PointerEvent, choose: boolean) => {
    const current = gesture.current;
    const moving = motion.current;
    if (!current || current.id !== event.pointerId) return;
    const { plain } = current;
    if (!plain && !moving) return;
    gesture.current = null;
    const over = plain ? plain.over : moving!.over;
    const off = (plain?.slots ?? scene.current?.motion.slots)?.[over]?.off;
    const picked = choose && onRow(event, current.box) && !off;
    if (plain) mark(-1);
    else {
      moving!.release(picked);
      view.current?.invalidate();
    }
    // A quick tap is chosen by the item's own click.
    if (!current.dragging && !(picked && event.timeStamp - current.time > holdTime)) return;
    // A finger that slid without leaving "Novo" still means to press it.
    if (off && over === plain?.from) return;
    tail.expect();
    if (picked) pick(over);
  };

  return {
    host,
    canvas,
    handlers: {
      onPointerDown(event: PointerEvent<H>) {
        if (!event.isPrimary || event.button !== 0 || !canvas.current || !host.current) return;
        if (!view.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          // Period tabs are tapped, as before the glass.
          if (look !== "bar") return;
          const box = host.current.getBoundingClientRect();
          const slots = slotsOf([...host.current.querySelectorAll<HTMLElement>("[data-lens-item]")], box);
          if (!box.width || !slots.length) return;
          const from = nearest(slots, event.clientX - box.left);
          gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, dragging: false, box, plain: { slots, from, over: from } };
          return;
        }
        // Pressed again while the glass is still up: the same lens goes on from where it is.
        if (!motion.current) {
          const read = readScene(host.current, canvas.current, look);
          if (!read) return;
          scene.current = read;
          version.current += 1;
          motion.current = createTabBarMotion(read.motion, selected);
          motion.current.rest(selected);
        }
        const box = gesture.current?.box ?? host.current.getBoundingClientRect();
        if (!motion.current.press(local(event, box))) {
          if (!frame.current) motion.current = null;
          return;
        }
        gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, dragging: false, box };
        view.current.invalidate();
      },
      onPointerMove(event: PointerEvent<H>) {
        const current = gesture.current;
        if (!current || current.id !== event.pointerId) return;
        if (!current.dragging) {
          if (Math.abs(event.clientX - current.x) < dragDistance) return;
          current.dragging = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        const { plain } = current;
        if (plain) mark((plain.over = nearest(plain.slots, event.clientX - current.box.left)));
        else {
          motion.current?.move(local(event, current.box));
          view.current?.invalidate();
        }
      },
      onPointerUp(event: PointerEvent<H>) {
        end(event, true);
      },
      onPointerCancel(event: PointerEvent<H>) {
        end(event, false);
      },
      onLostPointerCapture(event: PointerEvent<H>) {
        // Buttons also lose their implicit touch capture when the drag starts.
        if (event.target === event.currentTarget) end(event, false);
      },
      onClickCapture(event: MouseEvent) {
        if (!tail.take(event.nativeEvent)) return;
        event.preventDefault();
        event.stopPropagation();
      },
      onContextMenu(event: MouseEvent) {
        event.preventDefault();
      },
    },
  };
}
