import { useEffect, useRef, type PointerEvent } from "react";
import { drawTrack, scaleOptics } from "./lib/draw";
import { PRESS, pressedLens, saturate, sliderOptics, stepSpring, type Spring } from "./lib/physics";
import { useGlassView } from "./useGlassView";

// The lib's Switch in its design units (controls/Switch.tsx): a 60-unit-tall track with a 51-unit knob.
const TRACK = { w: 137, h: 60 };
const KNOB = { w: 81, h: 51 };
const PAD = (TRACK.h - KNOB.h) / 2;
const MARGIN = { x: 60, top: 50, bottom: 130 };
const unit = 28 / TRACK.h;
const travel = TRACK.w - KNOB.w - PAD * 2;
const lensScale = 1.55;
/** Let go while the knob still moves this fast (px per ms over the last `window` ms), and it goes that way. */
const flick = { speed: 0.11, window: 80 };

type Drag = { id: number; x: number; from: number; moved: boolean; trail: { x: number; t: number }[] };

/**
 * A native switch that turns into the lib's glass while it is touched or changing. At rest it is the
 * CSS switch (`.gswitch`), the same size and colours as the glass, so nothing jumps and nothing runs.
 */
export function GlassSwitch({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  const wrap = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const sim = useRef({
    pos: { x: checked ? 1 : 0, v: 0 } as Spring,
    press: { x: 0, v: 0 } as Spring,
    pressed: false,
    dragPos: null as number | null,
    live: false,
    on: checked,
    accent: "#096a54",
    track: "#c6c5c9",
  });
  const drag = useRef<Drag>(null);
  /** Where a drag let go, until the click that follows it (or the timer) applies it. */
  const dropped = useRef<boolean>(null);

  const finish = () => {
    const s = sim.current;
    s.live = false;
    s.press = { x: 0, v: 0 };
    s.pos = { x: s.on ? 1 : 0, v: 0 };
    delete wrap.current?.dataset.lens;
  };

  const view = useGlassView(
    canvas,
    () => ({
      width: (TRACK.w + MARGIN.x * 2) * unit,
      height: (TRACK.h + MARGIN.top + MARGIN.bottom) * unit,
      unit,
      step(dt) {
        const s = sim.current;
        if (!s.live) return false;
        const target = s.dragPos ?? (s.on ? 1 : 0);
        // The knob swells into the clear lens while it crosses the track, then settles.
        const travelling = s.dragPos === null && Math.abs(s.pos.x - target) > 0.08;
        const a = s.dragPos !== null ? stepSpring(s.pos, target, 40, 1, dt) : stepSpring(s.pos, target, 15, 0.7, dt);
        const b = stepSpring(s.press, s.pressed || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
        if (a || b || s.pressed) return true;
        finish();
        return false;
      },
      draw(_bg, _fg, _tokens, _theme, paint) {
        const s = sim.current;
        paint(drawTrack, {
          x: MARGIN.x * unit,
          y: (MARGIN.top + TRACK.h / 2) * unit,
          length: TRACK.w * unit,
          height: TRACK.h * unit,
          fillEnd: (MARGIN.x + TRACK.w) * unit,
          track: s.track,
          accent: s.accent,
          fillOpacity: saturate(s.pos.x),
        });
        if (s.live && wrap.current) wrap.current.dataset.lens = "up";
        const k = (KNOB.h * lensScale) / 120;
        const optics = { ...scaleOptics(sliderOptics, k), refraction: 26, cornerRadius: 999 };
        return {
          ...pressedLens(s.press.x, KNOB, { w: KNOB.w * lensScale, h: KNOB.h * lensScale }, 1, optics),
          x: MARGIN.x + PAD + KNOB.w / 2 + s.pos.x * travel,
          y: MARGIN.top + TRACK.h / 2,
          stretchX: 1,
          stretchY: 1,
          shiftX: 0,
          // The resting knob stays a white pill in both themes.
          frostCenter: "#ffffff",
          frostEdge: "#e9ebef",
        };
      },
    }),
    finish,
  );

  /** Puts the glass over the CSS switch, from where that one stands. False: it stays CSS. */
  const lift = (from: boolean) => {
    const s = sim.current;
    if (!view.current || !wrap.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    if (!s.live) {
      const style = getComputedStyle(wrap.current);
      s.accent = style.getPropertyValue("--switch-on").trim() || s.accent;
      s.track = style.getPropertyValue("--switch-off").trim() || s.track;
      // The CSS track sits on the card: the glass shows the same behind itself.
      canvas.current?.style.setProperty("--glass-surface", style.getPropertyValue("--switch-surface").trim());
      s.pos = { x: from ? 1 : 0, v: 0 };
      s.live = true;
    }
    view.current.invalidate();
    return true;
  };

  // A tap, the label, the keyboard or the server changed it: the knob travels there as glass.
  useEffect(() => {
    const s = sim.current;
    if (s.on === checked) return;
    const from = s.on;
    s.on = checked;
    if (!lift(from)) s.pos = { x: checked ? 1 : 0, v: 0 };
  });

  const release = (event: PointerEvent<HTMLInputElement>) => {
    const current = drag.current;
    if (current && event.pointerId !== current.id) return;
    drag.current = null;
    const s = sim.current;
    s.pressed = false;
    if (current?.moved && event.type !== "pointercancel") {
      const first = current.trail[0];
      const span = event.timeStamp - first.t;
      const speed = span > 0 && span <= flick.window * 2 ? (event.clientX - first.x) / span : 0;
      dropped.current = Math.abs(speed) >= flick.speed ? speed > 0 : (s.dragPos ?? 0) > 0.5;
      // Where no click follows the drag, this applies it.
      window.setTimeout(() => {
        const next = dropped.current;
        dropped.current = null;
        if (next !== null && next !== sim.current.on) onChange(next);
      });
    }
    s.dragPos = null;
    view.current?.invalidate();
  };

  return (
    <span className="gswitch" ref={wrap} data-own-gestures>
      <input
        ref={input}
        type="checkbox"
        role="switch"
        className="gswitch-input"
        checked={checked}
        onChange={(event) => {
          const next = dropped.current ?? event.target.checked;
          dropped.current = null;
          if (next !== checked) onChange(next);
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || drag.current || event.currentTarget.matches(":disabled")) return;
          if (!lift(sim.current.on)) return;
          sim.current.pressed = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, x: event.clientX, from: sim.current.on ? 1 : 0, moved: false, trail: [{ x: event.clientX, t: event.timeStamp }] };
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current || event.pointerId !== current.id) return;
          current.trail.push({ x: event.clientX, t: event.timeStamp });
          while (current.trail.length > 2 && event.timeStamp - current.trail[0].t > flick.window) current.trail.shift();
          const dx = event.clientX - current.x;
          if (!current.moved && Math.abs(dx) < 3) return;
          current.moved = true;
          sim.current.dragPos = saturate(current.from + dx / (travel * unit));
          view.current?.invalidate();
        }}
        onPointerUp={release}
        onPointerCancel={release}
      />
      <canvas
        ref={canvas}
        className="gswitch-glass"
        aria-hidden="true"
        style={{
          left: -MARGIN.x * unit,
          top: -MARGIN.top * unit,
          width: (TRACK.w + MARGIN.x * 2) * unit,
          height: (TRACK.h + MARGIN.top + MARGIN.bottom) * unit,
        }}
      />
    </span>
  );
}
