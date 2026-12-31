import { createContext, useContext, type ReactNode } from "react";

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

/**
 * An amount already formatted. Hidden, it takes the very same room (its digits become zeros, which are
 * as wide, and nobody sees or hears them), so nothing on the screen moves.
 */
export function Amount({ text }: { text: string }) {
  if (!useAmountsHidden()) return text;
  return (
    <span className="amount-hidden" data-room={text.replace(/\d/g, "0")}>
      <span aria-hidden="true">••••</span>
      <span className="visually-hidden">{spoken}</span>
    </span>
  );
}
