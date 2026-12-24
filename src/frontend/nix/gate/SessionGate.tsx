import { Component, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { NixSvg } from "../NixBody";
import { ending, endingStart, gateMessage, LATE_AFTER, SKIP_UNDER, ENTRY, type GateOutcome, type GatePhase } from "../gate";
import { hideBubble, prefersReducedMotion } from "../stage";
import { GateArt } from "./Lanterna";
import "../nix.css";
import "./gate.css";

/** Seconds after an ending starts at which the flying Nix reaches the bubble (--fd + --fl). */
const LANDING = 0.66;

/**
 * Cover shown while the session is being checked. Purely visual: `outcome` comes from the
 * real check, and the screen below is mounted by the app as soon as it answers.
 * The cover never decides access; it only finishes its ending on top, then calls `onDone`.
 */
export function SessionGate(props: GateProps) {
  return (
    <GateBoundary onFail={props.onDone}>
      <Gate {...props} />
    </GateBoundary>
  );
}

/** `answeredAfter`: seconds from the start of the session check to its answer (measured by the app). */
type GateProps = { outcome: GateOutcome | null; answeredAfter: number; onDone: () => void };

function Gate({ outcome, answeredAfter, onDone }: GateProps) {
  const [phase, setPhase] = useState<GatePhase>("espera");
  const [late, setLate] = useState(false);
  const [flight, setFlight] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  const started = useRef(performance.now());
  const done = useRef(onDone);
  done.current = onDone;

  // While checking: wake up after the skip window, then loop; say so if it takes long.
  useEffect(() => {
    const release = hideBubble();
    const timers = [
      setTimeout(() => setPhase((p) => (p === "espera" ? (prefersReducedMotion() ? "verificando" : "entrada") : p)), SKIP_UNDER * 1000),
      setTimeout(() => setPhase((p) => (p === "entrada" ? "verificando" : p)), (SKIP_UNDER + ENTRY) * 1000),
      setTimeout(() => setLate(true), LATE_AFTER * 1000),
    ];
    return () => { timers.forEach(clearTimeout); release(); };
  }, []);

  useEffect(() => {
    if (!outcome) return;
    const reduced = prefersReducedMotion();
    const answeredAt = Math.max(0, answeredAfter);
    if (answeredAt < SKIP_UNDER) { done.current(); return; }
    const now = (performance.now() - started.current) / 1000;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let release: (() => void) | undefined;
    const finish = () => { release?.(); done.current(); };
    timers.push(setTimeout(() => {
      const target = outcome === "signed-in" ? bubbleNix() : null;
      const next = ending(outcome, Boolean(target), reduced);
      if (next.phase === "aprovado" && target) {
        const from = root.current?.querySelector(".nix-gate-fig")?.getBoundingClientRect();
        const to = target.getBoundingClientRect();
        if (from && from.width) {
          setFlight({ "--fdx": `${to.left - from.left}px`, "--fdy": `${to.top - from.top}px`, "--fs": to.width / from.width } as CSSProperties);
        }
        // Keep the bubble hidden until he lands in it, so there is one Nix on screen.
        release = hideBubble();
        timers.push(setTimeout(() => { release?.(); release = undefined; }, LANDING * 1000));
      }
      setPhase(next.phase);
      timers.push(setTimeout(finish, next.length * 1000));
    }, Math.max(0, endingStart(answeredAt, reduced) - now) * 1000));
    return () => { timers.forEach(clearTimeout); release?.(); };
  }, [outcome]);

  const message = gateMessage(phase, late ? LATE_AFTER : 0);
  return (
    <div className="nix-gate" data-ph={phase} ref={root} style={flight}>
      <div className="boot nix-gate-veil" />
      <div className="nix-gate-stage">
        <div className="nix-gate-fig">
          <div className="nix-gate-fx"><div className="nix-gate-fy"><div className="nix-gate-fs">
            <NixSvg viewBox="0 0 32 21"><GateArt /></NixSvg>
          </div></div></div>
        </div>
        <p className="nix-gate-msg" role="status">{message}</p>
      </div>
    </div>
  );
}

/** The Nix inside the assistant bubble, when the next screen has one and it is laid out. */
function bubbleNix(): HTMLElement | null {
  const nix = document.querySelector<HTMLElement>(".assistant-bubble .nix");
  return nix && nix.getBoundingClientRect().width > 0 ? nix : null;
}

/** If the art ever fails, the app opens the same way. */
class GateBoundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFail(); }
  render() { return this.state.failed ? null : this.props.children; }
}
