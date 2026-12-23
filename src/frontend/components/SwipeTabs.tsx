import { animate, motion, useMotionValue, useReducedMotion, type AnimationPlaybackControls } from "motion/react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { iosSpring } from "../motion/liquid";

/** Finger travel before deciding between a horizontal swipe and a vertical scroll. */
const slop = 8;
/** Release speed (px/ms) that switches tabs even on a short swipe. */
const flick = 0.3;
/** Share of the width that switches tabs on a slow drag. */
const distance = 0.2;
/** Tap on a tab: a soft ease-out of about 280 ms. */
const tap = { duration: 0.28, ease: [0.32, 0.72, 0, 1] } as const;

type Drag = { pointer: number; x: number; y: number; locked: boolean; base: number; lastX: number; lastT: number; velocity: number };

/**
 * Tabs whose panels sit side by side in a track: a tap slides to the other panel, a finger drags it
 * (horizontal swipe, short drags snap back and the vertical scroll is left alone), and the active tab's
 * pill slides to its new place. Only transform and opacity move; the height of the area follows the
 * active panel with its own transition, so the page never jumps nor scrolls sideways. Under
 * prefers-reduced-motion the panels just switch. All panels are mounted at once (so a panel that loads
 * data is ready, and the height does not jump on the first visit); `lazy` mounts each on its first visit.
 */
export function SwipeTabs<T extends string>({
  tabs,
  selected,
  onSelect,
  ariaLabel,
  renderPanel,
  lazy = false,
}: {
  tabs: ReadonlyArray<{ id: T; label: string }>;
  selected: T;
  onSelect: (id: T) => void;
  ariaLabel: string;
  renderPanel: (id: T) => ReactNode;
  lazy?: boolean;
}) {
  const id = useId();
  const reduceMotion = useReducedMotion();
  const count = tabs.length;
  const indexOf = (tab: T) => Math.max(0, tabs.findIndex((item) => item.id === tab));
  const [moving, setMoving] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<T>>(() => new Set(lazy ? [selected] : tabs.map((item) => item.id)));
  const [height, setHeight] = useState<number>();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const track = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>(undefined);
  const swiped = useRef(false);
  const slide = useRef<AnimationPlaybackControls>(undefined);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const x = useMotionValue(0);

  /** Distance between two panels (panel width). */
  const step = () => {
    const panels = track.current?.children;
    if (!panels || panels.length < 2) return 0;
    return (panels[1] as HTMLElement).offsetLeft - (panels[0] as HTMLElement).offsetLeft;
  };
  const offsetOf = (tab: T) => -indexOf(tab) * step();

  useLayoutEffect(() => {
    x.set(offsetOf(selectedRef.current));
    const element = track.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (!slide.current && !drag.current?.locked) x.set(offsetOf(selectedRef.current));
    });
    observer.observe(element);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The area is as tall as the active panel (measured), and animates to the next one's height.
  useLayoutEffect(() => {
    const panel = track.current?.children[indexOf(selected)] as HTMLElement | undefined;
    if (!panel) return;
    const measure = () => setHeight(panel.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, opened]);

  useEffect(() => () => slide.current?.stop(), []);

  // Once the swipe is horizontal, keep the browser from taking the gesture over as a vertical
  // scroll (which would cancel the pointer mid-swipe). Needs a non-passive listener.
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const onTouchMove = (event: TouchEvent) => {
      if (drag.current?.locked && event.cancelable) event.preventDefault();
    };
    element.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => element.removeEventListener("touchmove", onTouchMove);
  }, []);

  function settle(tab: T, velocity = 0) {
    slide.current?.stop();
    const target = offsetOf(tab);
    if (reduceMotion || x.get() === target) {
      slide.current = undefined;
      x.set(target);
      setMoving(false);
      return;
    }
    setMoving(true);
    const controls = animate(x, target, {
      ...(velocity ? { ...iosSpring, velocity } : tap),
      restDelta: 0.5,
      onComplete: () => {
        if (slide.current !== controls) return;
        slide.current = undefined;
        setMoving(false);
      },
    });
    slide.current = controls;
  }

  // The parent can change the tab too (a link to the other one): slide there as well.
  useEffect(() => {
    if (opened.has(selected)) settle(selected);
    else setOpened((current) => new Set(current).add(selected));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  useEffect(() => {
    if (opened.has(selected)) settle(selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);

  function choose(tab: T, focus = false, velocity = 0) {
    if (focus) buttons.current[indexOf(tab)]?.focus({ preventScroll: true });
    if (tab === selected) {
      settle(tab, velocity);
      return;
    }
    setOpened((current) => new Set(current).add(tab));
    onSelect(tab);
  }

  function release(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    drag.current = undefined;
    if (!current.locked) return;
    swiped.current = true;
    // A finger that stopped before lifting carries no flick.
    const velocity = event.timeStamp - current.lastT > 100 ? 0 : current.velocity;
    const moved = (x.get() - offsetOf(selected)) / (step() || 1);
    let next = indexOf(selected);
    if (velocity < -flick || (velocity <= flick && moved < -distance)) next += 1;
    else if (velocity > flick || (velocity >= -flick && moved > distance)) next -= 1;
    next = Math.min(count - 1, Math.max(0, next));
    choose(tabs[next].id, event.currentTarget.contains(document.activeElement), velocity * 1000);
  }

  const tabId = (tab: T) => `${id}-tab-${tab}`;
  const panelId = (tab: T) => `${id}-panel-${tab}`;
  return (
    <>
      <div
        className="swipe-tabs"
        role="tablist"
        aria-label={ariaLabel}
        onKeyDown={(event) => {
          const at = indexOf(selected);
          let next: number;
          switch (event.key) {
            case "ArrowLeft": next = at - 1; break;
            case "ArrowRight": next = at + 1; break;
            case "Home": next = 0; break;
            case "End": next = count - 1; break;
            default: return;
          }
          event.preventDefault();
          choose(tabs[(next + count) % count].id, true);
        }}
      >
        {tabs.map(({ id: tab, label }, index) => (
          <button
            key={tab}
            ref={(element) => { buttons.current[index] = element; }}
            type="button"
            role="tab"
            id={tabId(tab)}
            aria-selected={selected === tab}
            aria-controls={panelId(tab)}
            tabIndex={selected === tab ? 0 : -1}
            onClick={() => choose(tab)}
          >
            {selected === tab && <motion.span className="swipe-tab-pill" layoutId={`${id}-pill`} transition={iosSpring} aria-hidden="true" />}
            <span className="swipe-tab-label">{label}</span>
          </button>
        ))}
      </div>
      <div
        ref={viewport}
        className="swipe-panels"
        data-own-swipe=""
        data-moving={moving || undefined}
        style={height === undefined ? undefined : { height }}
        onPointerDown={(event) => {
          swiped.current = false;
          // Mouse users have the tabs; a field being edited keeps its own touches (caret, text selection).
          const target = event.target as HTMLElement;
          if (!event.isPrimary || event.pointerType === "mouse" || (target.matches("input, textarea, select") && target === document.activeElement)) {
            drag.current = undefined;
            return;
          }
          drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, locked: false, base: 0, lastX: event.clientX, lastT: event.timeStamp, velocity: 0 };
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (current?.pointer !== event.pointerId) return;
          const dx = event.clientX - current.x;
          if (!current.locked) {
            const dy = event.clientY - current.y;
            if (Math.max(Math.abs(dx), Math.abs(dy)) < slop) return;
            if (Math.abs(dx) < Math.abs(dy)) {
              drag.current = undefined;
              return;
            }
            current.locked = true;
            current.base = x.get() - dx;
            slide.current?.stop();
            slide.current = undefined;
            try {
              event.currentTarget.setPointerCapture(event.pointerId);
            } catch {
              // The pointer may already be gone; the drag still works without capture.
            }
            setOpened(new Set(tabs.map((item) => item.id)));
            setMoving(true);
          }
          const elapsed = event.timeStamp - current.lastT;
          if (elapsed > 0) {
            const instant = (event.clientX - current.lastX) / elapsed;
            current.velocity = current.velocity * 0.3 + instant * 0.7;
          }
          current.lastX = event.clientX;
          current.lastT = event.timeStamp;
          // Follows the finger; resists past the first and last tab.
          const min = -step() * (count - 1);
          let next = current.base + dx;
          if (next > 0) next *= 0.35;
          else if (next < min) next = min + (next - min) * 0.35;
          x.set(next);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onClickCapture={(event) => {
          if (!swiped.current || event.detail === 0) return;
          swiped.current = false;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <motion.div ref={track} className="swipe-track" style={{ x }}>
          {tabs.map(({ id: tab }) => (
            <div
              key={tab}
              className="swipe-panel"
              data-active={selected === tab || undefined}
              role="tabpanel"
              id={panelId(tab)}
              aria-labelledby={tabId(tab)}
              tabIndex={selected === tab ? 0 : -1}
              inert={selected !== tab}
            >
              {opened.has(tab) && renderPanel(tab)}
            </div>
          ))}
        </motion.div>
      </div>
    </>
  );
}
