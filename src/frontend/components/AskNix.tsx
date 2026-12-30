import { createContext, useMemo, type CSSProperties } from "react";
import { useBubbleFlight, useBubbleHidden } from "../nix/stage";
import { Nix } from "./Nix";

/** Opens the chat from the heading of the screens; null where Nix has no button (Início and the chat). */
export const NixNavigation = createContext<(() => void) | null>(null);

/**
 * Where the opening cover's Nix lands (nix/gate): he shows up here when the flight ends. He also steps
 * aside while a Nix scene is on screen (one Nix at a time).
 */
function useNixSpot() {
  const away = useBubbleHidden();
  const flight = useBubbleFlight();
  // Read once per flight, so a spot that replaces the skeleton's mid-flight picks the animation up where it was.
  const since = useMemo(() => (flight ? (performance.now() - flight) / 1000 : 0), [flight]);
  return {
    away,
    className: `nix-spot${away ? " is-away" : ""}${flight ? " is-receiving" : ""}`,
    style: (flight ? { "--since": `${since}s` } : {}) as CSSProperties,
  };
}

/** Round button at the end of a screen's heading. Without `onOpen` it is the loading skeleton's stand-in. */
export function NixButton({ onOpen }: { onOpen?: () => void }) {
  const { away, className, style } = useNixSpot();
  if (!onOpen) return <span className={`ic-nixbtn ${className}`} style={style} aria-hidden="true"><Nix /></span>;
  return (
    <button
      type="button"
      className={`ic-nixbtn ${className}`}
      style={style}
      onClick={onOpen}
      aria-label="Falar com o Nix"
      aria-hidden={away || undefined}
      tabIndex={away ? -1 : undefined}
    >
      <Nix />
    </button>
  );
}

/** "Pergunte ao Nix": a button that looks like a field and opens the chat ready to type. */
export function AskNix({ onAsk }: { onAsk?: () => void }) {
  const { className, style } = useNixSpot();
  const content = (
    <>
      <span className={className} style={style}><Nix /></span>
      <span>Pergunte ao Nix</span>
    </>
  );
  return onAsk
    ? <button type="button" className="ic-ask" onClick={onAsk}>{content}</button>
    : <div className="ic-ask" aria-hidden="true">{content}</div>;
}
