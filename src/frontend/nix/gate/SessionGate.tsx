import { Component, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { NixSvg } from "../NixBody";
import { ending, gateMessage, gateStep, LATE_AFTER, wakeSteps, type GatePhase, type GateState } from "../gate";
import { flyToBubble, hideBubble, prefersReducedMotion, raiseCover } from "../stage";
import { GateArt } from "./Lanterna";
import "../nix.css";
import "./gate.css";

/**
 * Cover shown while the app opens: session check, then the first dashboard load (capped).
 * Purely visual: `state` comes from the real app, which mounts the screen below on its own.
 * The cover never decides access and never delays a request; it only leaves on top.
 */
export function SessionGate(props: GateProps) {
  return (
    <GateBoundary onFail={props.onDone}>
      <Gate {...props} />
    </GateBoundary>
  );
}

type GateProps = {
  state: GateState;
  /** Seconds from the start of the session check to its answer, and to the current state. */
  answeredAfter: number;
  changedAfter: number;
  /** The panel came from the device: leave at once, without the flight to the bubble. */
  brief?: boolean;
  onDone: () => void;
};

function Gate({ state, answeredAfter, changedAfter, brief = false, onDone }: GateProps) {
  const [phase, setPhase] = useState<GatePhase>("espera");
  const [late, setLate] = useState(false);
  const [flight, setFlight] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  const started = useRef(performance.now());
  const done = useRef(onDone);
  done.current = onDone;
  const leaving = useRef(false);
  const endTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const release = useRef<() => void>(undefined);

  // While waiting: wake up after the skip window, then loop; say so if it takes long.
  useEffect(() => {
    release.current = hideBubble();
    const uncover = raiseCover();
    const timers = [
      ...wakeSteps(prefersReducedMotion()).map(([next, at]) =>
        setTimeout(() => setPhase((p) => (p === "espera" || p === "entrada" ? next : p)), at * 1000)),
      setTimeout(() => setLate(true), LATE_AFTER * 1000),
    ];
    return () => { timers.forEach(clearTimeout); clearTimeout(endTimer.current); release.current?.(); uncover(); };
  }, []);

  /** Plays the ending over whatever is mounted below right now. */
  function leave(from: GateState) {
    leaving.current = true;
    // An empty screen shows its own Nix in the box, so there is no bubble to fly to.
    const target = !brief && (from === "panel" || from === "loading") && !document.querySelector(".nix-empty") ? bubbleNix() : null;
    const next = ending(from, Boolean(target), prefersReducedMotion());
    if (next.phase === "aprovado" && target) {
      const fig = root.current?.querySelector(".nix-gate-fig")?.getBoundingClientRect();
      const to = target.getBoundingClientRect();
      if (fig && fig.width) {
        setFlight({ "--fdx": `${to.left - fig.left}px`, "--fdy": `${to.top - fig.top}px`, "--fs": to.width / fig.width } as CSSProperties);
      }
      // The bubble's circle comes in under him and shows its Nix when he lands.
      flyToBubble();
      release.current?.();
    }
    setPhase(next.phase);
    endTimer.current = setTimeout(() => done.current(), next.length * 1000);
  }

  useEffect(() => {
    if (leaving.current || state === "checking") return;
    const step = gateStep(state, answeredAfter, changedAfter, prefersReducedMotion(), brief);
    if (step.skip) { leaving.current = true; done.current(); return; }
    const elapsed = (performance.now() - started.current) / 1000;
    const timer = setTimeout(() => leave(state), Math.max(0, step.at - elapsed) * 1000);
    return () => clearTimeout(timer);
  }, [state]);

  const message = gateMessage(phase, state, late);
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

/** The Nix inside the assistant bubble (real or the skeleton's), when it is laid out and visible. */
function bubbleNix(): HTMLElement | null {
  const nix = document.querySelector<HTMLElement>(".assistant-bubble .nix");
  return nix && nix.getBoundingClientRect().width > 0 && getComputedStyle(nix).visibility !== "hidden" ? nix : null;
}

/** If the art ever fails, the app opens the same way. */
class GateBoundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFail(); }
  render() { return this.state.failed ? null : this.props.children; }
}
