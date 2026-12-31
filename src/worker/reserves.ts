import type { PluggyAccount } from "./mapping.ts";
import type { PluggyItem } from "./pluggy.ts";

/**
 * Money the bank keeps set aside in an account (savings pots). The app adds it to the account's
 * balance, so it takes the reserve to be outside `balance`. Read from the accounts answer the sync
 * already asks for. Only what a reading says is written: a failed or silent one keeps the last value,
 * with its date.
 */
export type ReserveReading = { has?: boolean; parts?: number[] };

/** One reservation's value (its remuneration bands added up), or null when it didn't come in reais. */
function reservationCents(entry: unknown) {
  const amounts = (entry as { availableAmounts?: unknown } | null)?.availableAmounts;
  if (!Array.isArray(amounts) || !amounts.length) return null;
  let sum = 0;
  for (const item of amounts as ({ amount?: unknown; currencyCode?: unknown } | null)[]) {
    const amount = item?.amount;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || (item?.currencyCode ?? "BRL") !== "BRL") return null;
    sum += Math.round(amount * 100);
  }
  return sum;
}

export function reserveReading(account: Pick<PluggyAccount, "type" | "bankData">): ReserveReading {
  const data = account.bankData;
  if (account.type !== "BANK" || !data) return {};
  const list = Array.isArray(data.reservedBalances) ? data.reservedBalances : [];
  if (list.length) {
    const parts = list.map(reservationCents);
    // One of them without a value: a partial sum would pass for the whole.
    if (parts.some((part) => part === null)) return { has: true };
    return { has: true, parts: (parts as number[]).filter((part) => part > 0) };
  }
  // "No" is the only empty answer to trust: a bank may flag a reservation and send none, or say nothing.
  if (data.hasReservedBalance === false) return { has: false, parts: [] };
  return data.hasReservedBalance === true ? { has: true } : {};
}

/** What the last sync left on the account's link (absent until the migration is applied). */
export type StoredReserve = { reserved_parts?: (number | string)[] | null };

/** What the closing call of the sync (settle_sync) writes about this account's reservations. */
export function reserveFields(
  item: Pick<PluggyItem, "lastUpdatedAt" | "statusDetail">,
  account: PluggyAccount,
  stored: StoredReserve,
  now: string,
) {
  if (account.type !== "BANK") return {};
  const reading = reserveReading(account);
  const late = item.statusDetail?.accounts?.isUpdated === false;
  // A bank that failed to send its accounts this time says nothing new with an empty list.
  const parts = reading.parts && !(late && !reading.parts.length) ? reading.parts : undefined;
  const kept = stored.reserved_parts?.length;
  const readAt = (late ? item.statusDetail?.accounts?.lastUpdatedAt : item.lastUpdatedAt) ?? now;
  // The bank sent the account and nothing about a value it had told: the old one stays, marked.
  const stale = !parts && !late && kept !== undefined && (kept > 0 || reading.has === true);
  return {
    ...(reading.has !== undefined && { has_reserve: reading.has }),
    ...(parts && { reserved: parts, reserved_at: readAt }),
    ...((parts || stale) && { stale }),
  };
}
