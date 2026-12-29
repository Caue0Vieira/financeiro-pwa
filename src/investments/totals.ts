/**
 * What the totals may say about the whole portfolio. A position the bank stopped informing keeps an
 * old value, and one with nothing in it has no result: neither is compared with what was applied.
 */
import type { Investment } from "../contracts";

/** Listed with nothing in it (sold, or zeroed by the bank with nothing to keep). */
const nothing = (item: Investment) => item.source === "pluggy" && item.value <= 0 && !item.bankSilentSince;

/** Cents applied in what is there today; null when any part is unknown or old. */
export function appliedTotal(items: readonly Investment[]) {
  const held = items.filter((item) => !nothing(item));
  if (held.some((item) => item.source === "pluggy" && (item.bankSilentSince || item.position?.basis === "incomplete"))) return null;
  return held.reduce((sum, item) => sum + item.contributed, 0);
}

/** The money the bank stopped informing and the date of the oldest of those values; null when none. */
export function staleTotal(items: readonly Investment[]) {
  const silent = items.filter((item) => item.source === "pluggy" && item.bankSilentSince);
  if (!silent.length) return null;
  return {
    value: silent.reduce((sum, item) => sum + item.value, 0),
    since: silent.map((item) => item.updatedOn).sort()[0],
  };
}

/** "R$ 10,00 sem atualização desde 25 de dez", or nothing. */
export function staleLabel(items: readonly Investment[], money: (cents: number) => string, date: (day: string) => string) {
  const stale = staleTotal(items);
  return stale ? `${money(stale.value)} sem atualização desde ${date(stale.since)}` : "";
}
