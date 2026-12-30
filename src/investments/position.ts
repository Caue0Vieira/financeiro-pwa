/**
 * What a position cost, worked out from the movements Open Finance brought (nothing typed). It is
 * never guessed: when the movements don't explain what the bank says is held, the bank's own figure
 * is used, and without one the history is called incomplete. Cents throughout.
 *
 * The rules, for shares, real estate funds and ETFs (`tradable`):
 * - A purchase adds its value plus the fees Pluggy details (income tax is not a fee) and
 *   recalculates the weighted average: average = total cost / quantity.
 * - A sale lowers the quantity and leaves the average as it was. Selling everything starts over.
 * - Amortisation gives principal back: it lowers the total cost, not the quantity.
 * - Dividends, interest on capital, fund income and taxes change neither.
 * - A transfer out leaves like a sale. A transfer in carries no purchase price, so the history
 *   no longer explains the average.
 * - Bonus shares, splits and reverse splits are not reported by Pluggy: the quantity stops
 *   matching and the history is incomplete. They are never inferred.
 *
 * The history explains the position only when every operation has its quantity and they add up to
 * exactly what the bank holds today (Open Finance brings about a year of it). It is not used when an
 * operation is missing (no value), when something was bought and sold on the same day (the order is
 * unknown) or when it is more than 1% away from the cost the bank informs.
 *
 * Fixed income and funds have no average price. What was applied is the bank's own figure; without
 * it, only the applications since the day the asset was issued (nothing could have been bought before
 * that) with no redemption. Adding up to the quantity proves nothing there: it is often just 1.
 *
 * In doubt, the history is called incomplete.
 */
import { dayNumber } from "./calendar.ts";

export type PositionMovement = {
  date: string;
  kind: "contribution" | "withdrawal" | "distribution";
  /** Cents as paid or received (never negative). */
  amount: number;
  /** Pluggy's own type: BUY, SELL, TRANSFER, AMORTIZATION, INTEREST. */
  type?: string | null;
  quantity?: number | null;
  /** Reais per unit, as Pluggy informs it. */
  unitPrice?: number | null;
  /** Cents before fees, and the fees Pluggy details. */
  gross?: number | null;
  fees?: number | null;
};

export type Trade = {
  date: string;
  side: "buy" | "sell" | "transfer_in" | "transfer_out" | "amortization";
  quantity: number | null;
  /** Cents per unit (may have fractions of a cent); null when there is no quantity to divide by. */
  unitPrice: number | null;
  /** Cents of the operation, before fees. */
  total: number;
};

export type Position = {
  /** "history": the movements explain it. "bank": the bank's figure. "incomplete": neither. */
  basis: "history" | "bank" | "incomplete";
  /** Cents applied in what is held today. */
  cost?: number;
  /** Cents per unit; only for tradable assets. */
  average?: number;
  gain?: number;
  gainPct?: number;
  /** Newest first. */
  trades: Trade[];
};

export type PositionInput = {
  tradable: boolean;
  quantity?: number | null;
  /** Cents today. */
  value: number;
  /** Cents the bank says were applied (Pluggy's amountOriginal). */
  bankCost?: number | null;
  /** The bank stopped informing this position: the value is an old one. */
  stale?: boolean;
  /** An operation is known to be missing from the movements. */
  gap?: boolean;
  issuedOn?: string | null;
};

const positive = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
/** Quantities come with up to eight decimals; floating sums may differ in the last ones. */
const same = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-9);

function sideOf({ type, kind }: PositionMovement): Trade["side"] | null {
  if (type === "AMORTIZATION") return "amortization";
  if (type === "TRANSFER") return kind === "contribution" ? "transfer_in" : "transfer_out";
  if (kind === "distribution") return null;
  return kind === "contribution" ? "buy" : "sell";
}

export function tradeOf(movement: PositionMovement): Trade | null {
  const side = sideOf(movement);
  if (!side) return null;
  const quantity = side !== "amortization" && positive(movement.quantity) ? movement.quantity : null;
  const informed = positive(movement.unitPrice) ? movement.unitPrice * 100 : null;
  const total = positive(movement.gross) ? movement.gross
    : quantity && informed ? Math.round(quantity * informed)
    : movement.amount;
  // The informed price is shown when it matches the total; otherwise (lot factors) total / quantity is what was paid.
  const unitPrice = !quantity ? null : informed && Math.abs(informed * quantity - total) <= total * 0.01 ? informed : total / quantity;
  return { date: movement.date, side, quantity, unitPrice, total };
}

/** Quantity and cost left after every operation, or null when they can't be followed. */
function replay(entries: readonly { trade: Trade; fees: number }[]) {
  let quantity = 0;
  let cost = 0;
  for (const { trade, fees } of entries) {
    if (trade.side === "amortization") {
      cost = Math.max(0, cost - trade.total);
      continue;
    }
    if (trade.quantity === null || trade.side === "transfer_in") return null;
    if (trade.side === "buy") {
      quantity += trade.quantity;
      cost += trade.total + fees;
      continue;
    }
    if (trade.quantity > quantity && !same(trade.quantity, quantity)) return null;
    const left = same(trade.quantity, quantity) ? 0 : quantity - trade.quantity;
    cost = left ? cost * (left / quantity) : 0;
    quantity = left;
  }
  return { quantity, cost };
}

export function positionOf(input: PositionInput, movements: readonly PositionMovement[]): Position {
  const entries = movements
    .map((movement) => ({ trade: tradeOf(movement), fees: movement.fees ?? 0 }))
    .filter((entry): entry is { trade: Trade; fees: number } => entry.trade !== null)
    // Oldest first; in one day purchases before the rest (only shown in this order: see sameDay).
    .sort((a, b) => a.trade.date.localeCompare(b.trade.date) || Number(b.trade.side === "buy") - Number(a.trade.side === "buy"));
  const trades = entries.map(({ trade }) => trade).reverse();
  const quantity = positive(input.quantity) ? input.quantity : null;

  const result = (basis: "history" | "bank", cost: number): Position => {
    // With an old or zeroed value only the cost is still true: no average and no result from it.
    const current = !input.stale && input.value > 0;
    const gain = input.value - cost;
    return {
      basis,
      cost: Math.round(cost),
      ...(current && input.tradable && quantity && { average: cost / quantity }),
      ...(current && { gain: Math.round(gain), gainPct: (gain / cost) * 100 }),
      trades,
    };
  };

  const replayed = quantity && entries.length ? replay(entries) : null;
  const bank = positive(input.bankCost) ? input.bankCost : null;
  // Bought and sold on one day: which came first changes the average, and it is not informed.
  const sameDay = entries.some(({ trade }) => (trade.side === "sell" || trade.side === "transfer_out")
    && entries.some((other) => other.trade.side === "buy" && other.trade.date === trade.date));
  const explains = !input.gap && replayed && replayed.cost > 0 && same(replayed.quantity, quantity!);
  const history = explains && !sameDay && (bank === null || Math.abs(replayed.cost - bank) <= bank * 0.01) ? replayed.cost : null;

  if (input.tradable) {
    if (history !== null) return result("history", history);
    // The movements close the quantity but disagree with the bank: no telling which one is right.
    if (explains && !sameDay && bank !== null) return { basis: "incomplete", trades };
    // Without a quantity there is no position to price, whatever the bank says was applied.
    if (bank !== null && quantity !== null) return result("bank", bank);
    return { basis: "incomplete", trades };
  }
  if (bank !== null) return result("bank", bank);
  const first = entries[0]?.trade;
  // Quantities that don't add up still tell something is missing.
  const short = replayed && !same(replayed.quantity, quantity!);
  if (!input.gap && !short && first && input.issuedOn && Math.abs(dayNumber(first.date) - dayNumber(input.issuedOn)) <= 5 && entries.every(({ trade }) => trade.side === "buy")) {
    return result("history", entries.reduce((sum, { trade, fees }) => sum + trade.total + fees, 0));
  }
  return { basis: "incomplete", trades };
}

/** Shares, real estate funds and ETFs have units with a price; the rest has an amount applied. */
export const isTradable = (pluggyType?: string | null) => pluggyType === "EQUITY" || pluggyType === "ETF";
