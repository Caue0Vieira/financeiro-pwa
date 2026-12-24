import { useMemo, type CSSProperties } from "react";
import { useBubbleFlight, useBubbleHidden } from "../nix/stage";
import type { Page } from "../types";
import { Nix } from "./Nix";
import "../pages/assistant.css";

/**
 * Floating bubble that opens the assistant from any screen. In the chat it keeps its place, unseen: the chat shrinks back into it.
 * It also steps aside while a Nix scene is on screen (one Nix at a time).
 * Without `onOpen` it is the loading skeleton's stand-in: same place and size, decorative only.
 */
export function AssistantBubble({ page, onOpen }: { page: Page; onOpen?: () => void }) {
  const away = useBubbleHidden();
  // The opening cover's Nix is flying here. Read once per flight, so a bubble that replaces
  // the stand-in mid-flight picks the animation up where it was.
  const flight = useBubbleFlight();
  const since = useMemo(() => (flight ? (performance.now() - flight) / 1000 : 0), [flight]);
  const low = page === "activity" || page === "investments";
  const className = `assistant-bubble${low ? " is-low" : ""}${away ? " is-away" : ""}${flight ? " is-receiving" : ""}`;
  const style = {
    ...(flight ? { "--since": `${since}s` } : null),
    ...(page === "assistant" ? { visibility: "hidden" } : null),
  } as CSSProperties;
  if (!onOpen) {
    return <div className={`${className} is-waiting`} style={style} aria-hidden="true"><Nix /></div>;
  }
  return (
    <button
      type="button"
      className={className}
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
