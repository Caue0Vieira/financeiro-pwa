import type { Page } from "../types";
import { Nix } from "./Nix";
import "../pages/assistant.css";

/** Floating bubble that opens the assistant from any screen. In the chat it keeps its place, unseen: the chat shrinks back into it. */
export function AssistantBubble({ page, onOpen }: { page: Page; onOpen: () => void }) {
  return (
    <button type="button" className="assistant-bubble" style={page === "assistant" ? { visibility: "hidden" } : undefined} onClick={onOpen} aria-label="Falar com o Nix">
      <Nix />
    </button>
  );
}
