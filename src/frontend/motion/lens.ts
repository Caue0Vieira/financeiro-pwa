import { useEffect, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import {
  animate,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useSpring,
  useTransform,
  useVelocity,
} from "motion/react";
import { iosSpring } from "./liquid";

/** Finger travel (px) that turns a press into a drag. */
const dragDistance = 6;
/** A press this long (ms) selects on release itself: iOS may not send the click. */
const holdTime = 400;
/** How far above or below the bar the finger can leave and still pick a tab. */
const cancelDistance = 56;
/** How much the lens grows (px) while held, and how much it magnifies. */
const liftWidth = 24;
const liftHeight = 30;
const liftZoom = 0.34;

const followSpring = { type: "spring", stiffness: 620, damping: 42, mass: 0.7 } as const;
const liftSpring = { type: "spring", stiffness: 420, damping: 24, mass: 0.7 } as const;

type Slot = { center: number };

/**
 * Liquid Glass lens of the phone tab bar: press to lift it, drag to carry it
 * across the tabs (it stretches with speed and magnifies what is under it),
 * release to pick the nearest tab. Everything is written straight to the DOM,
 * so dragging never re-renders React.
 */
export function useGlassLens({
  activeSlot,
  isTab,
  onSelect,
}: {
  /** Slot of the current page, or -1 when the page has no tab. */
  activeSlot: number;
  /** Whether releasing a drag on that slot selects it. */
  isTab: (slot: number) => boolean;
  onSelect: (slot: number) => void;
}) {
  const bar = useRef<HTMLElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const lens = useRef<HTMLSpanElement>(null);
  const zoom = useRef<HTMLDivElement>(null);
  const metrics = useRef<{ slots: Slot[]; width: number; height: number; middle: number }>(null);
  const active = useRef(activeSlot);
  const gesture = useRef<{ id: number; x: number; time: number; slot: number; dragging: boolean }>(null);
  const ignoreClick = useRef(false);
  const reduced = useReducedMotion();

  const x = useMotionValue(0);
  const lift = useMotionValue(0);
  const speed = useVelocity(x);
  const stretch = useSpring(
    useTransform(speed, (value) => Math.min(Math.abs(value) / 3200, 0.24)),
    { stiffness: 600, damping: 30 },
  );

  const paint = () => {
    const size = metrics.current;
    const nodes = { bar: bar.current, row: row.current, lens: lens.current, zoom: zoom.current };
    if (!size || !nodes.bar || !nodes.row || !nodes.lens || !nodes.zoom) return;
    const raised = lift.get();
    const pull = reduced ? 0 : stretch.get();
    const width = (size.width + liftWidth * raised) * (1 + pull);
    const height = (size.height + liftHeight * raised) * (1 - pull * 0.45);
    const center = x.get();
    const left = center - width / 2;
    const scale = 1 + liftZoom * raised;
    // A page without a tab only shows the lens while the finger is on the bar.
    const visible = active.current >= 0 ? 1 : Math.min(Math.max(raised, 0), 1);

    nodes.lens.style.width = `${width}px`;
    nodes.lens.style.height = `${height}px`;
    nodes.lens.style.transform = `translate3d(${left}px, ${size.middle - height / 2}px, 0)`;
    nodes.lens.style.opacity = String(visible);
    // The copy inside the lens is scaled around the lens centre.
    nodes.zoom.style.transform = `translate3d(${width / 2 - center * scale}px, ${height / 2 - size.middle * scale}px, 0) scale(${scale})`;
    nodes.bar.style.setProperty("--lift", String(Math.min(Math.max(raised, 0), 1)));
    // Cut the lens area out of the row below, so icons are never seen twice.
    nodes.row.style.setProperty("--cut-left", `${visible > 0.01 ? left : 0}px`);
    nodes.row.style.setProperty("--cut-right", `${visible > 0.01 ? left + width : 0}px`);
  };

  useMotionValueEvent(x, "change", paint);
  useMotionValueEvent(lift, "change", paint);
  useMotionValueEvent(stretch, "change", paint);

  const measure = () => {
    const nav = bar.current;
    const items = row.current?.children;
    if (!nav || !items?.length || !nav.clientWidth) return false;
    const first = items[0] as HTMLElement;
    metrics.current = {
      slots: Array.from(items as HTMLCollectionOf<HTMLElement>, (item) => ({
        center: item.offsetLeft + item.offsetWidth / 2,
      })),
      width: first.offsetWidth,
      height: first.offsetHeight,
      middle: nav.clientHeight / 2,
    };
    if (zoom.current) {
      zoom.current.style.width = `${nav.clientWidth}px`;
      zoom.current.style.height = `${nav.clientHeight}px`;
    }
    return true;
  };

  const centerOf = (slot: number) => metrics.current?.slots[slot]?.center;

  const moveTo = (target: number, spring: typeof followSpring | typeof iosSpring) => {
    if (reduced) x.jump(target);
    else animate(x, target, spring);
    paint();
  };

  const raise = (value: 0 | 1) => {
    if (reduced) lift.jump(0);
    else animate(lift, value, liftSpring);
    paint();
  };

  /** Pointer position in the bar's own pixels (the bar grows a little while held). */
  const localX = (clientX: number) => {
    const nav = bar.current!;
    const box = nav.getBoundingClientRect();
    return ((clientX - box.left) * nav.offsetWidth) / box.width;
  };

  const slotAt = (position: number) => {
    const slots = metrics.current!.slots;
    let best = 0;
    for (let index = 1; index < slots.length; index += 1) {
      if (Math.abs(slots[index].center - position) < Math.abs(slots[best].center - position)) best = index;
    }
    return best;
  };

  /** Past the first and last tab the lens follows with resistance. */
  const resist = (position: number) => {
    const slots = metrics.current!.slots;
    const min = slots[0].center;
    const max = slots[slots.length - 1].center;
    if (position < min) return min + (position - min) * 0.2;
    if (position > max) return max + (position - max) * 0.2;
    return position;
  };

  const settle = (slot: number) => {
    raise(0);
    const target = centerOf(slot);
    if (target !== undefined) moveTo(target, iosSpring);
  };

  // The page changed: slide the lens to its tab.
  useLayoutEffect(() => {
    const had = active.current >= 0;
    active.current = activeSlot;
    if (!metrics.current && !measure()) return;
    const target = centerOf(activeSlot);
    if (!gesture.current && target !== undefined) {
      if (had) moveTo(target, iosSpring);
      else x.jump(target);
    }
    paint();
  }, [activeSlot]);

  // Rotation, window resize, or the bar showing up again after a screen that hides it.
  useEffect(() => {
    const nav = bar.current;
    if (!nav) return;
    const observer = new ResizeObserver(() => {
      if (!measure()) return;
      const target = centerOf(active.current);
      if (!gesture.current && target !== undefined) x.jump(target);
      paint();
    });
    observer.observe(nav);
    return () => observer.disconnect();
  }, []);

  const release = (event: PointerEvent<HTMLElement>) => {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    gesture.current = null;
    const box = event.currentTarget.getBoundingClientRect();
    const onBar = event.clientY > box.top - cancelDistance && event.clientY < box.bottom + cancelDistance;
    const slot = current.dragging ? slotAt(localX(event.clientX)) : current.slot;
    // A quick tap is selected by the button's own click.
    const held = event.timeStamp - current.time > holdTime;
    const picked = onBar && isTab(slot);
    settle(picked ? slot : active.current);
    if (!current.dragging && !(held && picked)) return;
    ignoreClick.current = true;
    window.setTimeout(() => { ignoreClick.current = false; }, 0);
    if (picked) onSelect(slot);
  };

  const abort = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current?.id !== event.pointerId) return;
    gesture.current = null;
    settle(active.current);
  };

  return {
    refs: { bar, row, lens, zoom },
    handlers: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (!event.isPrimary || event.button !== 0 || !measure()) return;
        const slot = slotAt(localX(event.clientX));
        gesture.current = { id: event.pointerId, x: event.clientX, time: event.timeStamp, slot, dragging: false };
        const target = centerOf(slot)!;
        if (active.current < 0) x.jump(target);
        else moveTo(target, iosSpring);
        raise(1);
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        const current = gesture.current;
        if (!current || current.id !== event.pointerId) return;
        if (!current.dragging) {
          if (Math.abs(event.clientX - current.x) < dragDistance) return;
          current.dragging = true;
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        moveTo(resist(localX(event.clientX)), followSpring);
      },
      onPointerUp: release,
      onPointerCancel: abort,
      onLostPointerCapture(event: PointerEvent<HTMLElement>) {
        // Buttons also lose their implicit touch capture when the drag starts.
        if (event.target === event.currentTarget) abort(event);
      },
      onClickCapture(event: MouseEvent) {
        if (!ignoreClick.current) return;
        event.preventDefault();
        event.stopPropagation();
      },
      onContextMenu(event: MouseEvent) {
        event.preventDefault();
      },
    },
  };
}
