import type { Page } from "../types";
import { Nix } from "./Nix";
import "../pages/assistant.css";

/** Floating bubble that opens the assistant from any screen. */
export function AssistantBubble({ page, onOpen }: { page: Page; onOpen: () => void }) {
  if (page === "assistant") return null;
  return (
    <button type="button" className="assistant-bubble" onClick={onOpen} aria-label="Falar com o Nix">
      <Nix />
    </button>
  );
}
