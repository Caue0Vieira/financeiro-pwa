import { createContext } from "react";
import { useBubbleHidden } from "../nix/stage";
import { Nix } from "./Nix";

/** Opens the chat from the heading of the screens; null where Nix has no button (Início and the chat). */
export const NixNavigation = createContext<(() => void) | null>(null);

/** He steps aside while a Nix scene is on screen (one Nix at a time). */
const spot = (away: boolean) => `nix-spot${away ? " is-away" : ""}`;

/** Round button at the end of a screen's heading. Without `onOpen` it is the loading skeleton's stand-in. */
export function NixButton({ onOpen }: { onOpen?: () => void }) {
  const away = useBubbleHidden();
  if (!onOpen) return <span className={`ic-nixbtn ${spot(away)}`} aria-hidden="true"><Nix /></span>;
  return (
    <button
      type="button"
      className={`ic-nixbtn ${spot(away)}`}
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
  const away = useBubbleHidden();
  const content = (
    <>
      <span className={spot(away)}><Nix /></span>
      <span>Pergunte ao Nix</span>
    </>
  );
  return onAsk
    ? <button type="button" className="ic-ask" onClick={onAsk}>{content}</button>
    : <div className="ic-ask" aria-hidden="true">{content}</div>;
}
