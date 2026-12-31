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

/** Takes the very same room as the amount, so nothing on the screen moves. */
function HiddenAmount({ text }: { text: string }) {
  const room = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = room.current!;
    // Measured where it is, with that place's font. It comes and goes before anything is drawn or read aloud.
    const fit = () => {
      element.style.width = "";
      element.dataset.measure = text;
      // Laid out first: WebKit sometimes answers "auto" for a box that is still waiting for it.
      element.getBoundingClientRect();
      const { width, fontSize } = getComputedStyle(element);
      delete element.dataset.measure;
      element.style.width = `${parseFloat(width) / parseFloat(fontSize)}em`;
    };
    fit();
    // Opened already hidden, the app's font may still be on its way.
    document.fonts.addEventListener("loadingdone", fit);
    // What this screen size doesn't show has no width yet: it is measured when a wider one shows it.
    const fitMissing = () => { if (!element.style.width) fit(); };
    window.addEventListener("resize", fitMissing);
    return () => {
      document.fonts.removeEventListener("loadingdone", fit);
      window.removeEventListener("resize", fitMissing);
    };
  }, [text]);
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
