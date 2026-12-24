import { useBubbleHidden } from "../nix/stage";
import type { Page } from "../types";
import { Nix } from "./Nix";
import "../pages/assistant.css";

/**
 * Floating bubble that opens the assistant from any screen. In the chat it keeps its place, unseen: the chat shrinks back into it.
 * It also steps aside while a Nix scene is on screen (one Nix at a time).
 */
export function AssistantBubble({ page, onOpen }: { page: Page; onOpen: () => void }) {
  const away = useBubbleHidden();
  return (
    <button
      type="button"
      className={`assistant-bubble${away ? " is-away" : ""}`}
      style={page === "assistant" ? { visibility: "hidden" } : undefined}
      onClick={onOpen}
      aria-label="Falar com o Nix"
      aria-hidden={away || undefined}
      tabIndex={away ? -1 : undefined}
    >
      <Nix />
    </button>
  );
}
