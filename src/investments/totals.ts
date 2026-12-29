/**
 * What the total may say about positions the bank stopped informing: they still count, with an old value.
 */
import type { Investment } from "../contracts";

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
