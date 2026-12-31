import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * The one place that hides amounts. A screen inside `HideAmounts` writes every amount with `Amount`
 * (or `useSpokenAmount`, for labels) and the eye does the rest; outside it they always show.
 */
const Hidden = createContext(false);

export function HideAmounts({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  return <Hidden.Provider value={hidden}>{children}</Hidden.Provider>;
}

export const useAmountsHidden = () => useContext(Hidden);

const spoken = "valor oculto";

/** For an `aria-label`: the amount, or that it is hidden. */
export function useSpokenAmount() {
  const hidden = useAmountsHidden();
  return (text: string) => (hidden ? spoken : text);
}

/** Keeps the hidden element as wide as `text` would be there. Returns how to stop. */
export function keepRoom(element: HTMLElement, text: string) {
  // Measured where it is, with that place's font. It comes and goes before anything is drawn or read aloud.
  const fit = () => {
    if (!element.offsetWidth) return; // not shown at this screen size
    element.style.width = "";
    element.dataset.measure = text;
    // Laid out first: WebKit sometimes answers "auto" for a box that is still waiting for it.
    element.getBoundingClientRect();
    const { width, fontSize } = getComputedStyle(element);
    delete element.dataset.measure;
    element.style.width = `${parseFloat(width) / parseFloat(fontSize)}em`;
  };
  element.style.width = ""; // another amount: the old width goes, even where it can't be measured now
  fit();
  // Opened already hidden, the app's font may still be on its way.
  document.fonts.addEventListener("loadingdone", fit);
  // What this screen size doesn't show is measured when another one shows it.
  const shown = new ResizeObserver(() => {
    if (!element.offsetWidth) return;
    shown.disconnect();
    if (!element.style.width) fit();
  });
  shown.observe(element);
  return () => {
    document.fonts.removeEventListener("loadingdone", fit);
    shown.disconnect();
  };
}

/** Takes the very same room as the amount, so nothing on the screen moves. */
function HiddenAmount({ text }: { text: string }) {
  const room = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => keepRoom(room.current!, text), [text]);
  return (
    <span className="amount-hidden" ref={room}>
      <span aria-hidden="true">••••</span>
      <span className="visually-hidden">{spoken}</span>
    </span>
  );
}

/** An amount already formatted. */
export function Amount({ text }: { text: string }) {
  return useAmountsHidden() ? <HiddenAmount text={text} /> : text;
}
