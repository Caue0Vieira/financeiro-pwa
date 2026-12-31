import type { PluggyAccount } from "./mapping.ts";
import type { PluggyItem } from "./pluggy.ts";

/**
 * Money the bank keeps set aside in an account (savings pots), which `balance` doesn't count. Read
 * from the accounts answer the sync already asks for. Only what a reading says is written: a failed
 * or silent one keeps the last value, with its date.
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

/**
 * Whether the balance the bank sends already counts the reservations. It doesn't today: a balance
 * smaller than them proves it. A bank that starts counting them shows as a jump of exactly their
 * total, with the reservations about the same and no new entry to explain it; the opposite jump
 * undoes it.
 */
export function reservedInBalance(
  before: { balance: number | null; total: number | null; included: boolean },
  now: { balance: number | null; total: number; entered: number | null },
) {
  if (now.balance === null || now.total <= 0) return before.included;
  if (now.balance < now.total) return false;
  if (now.entered === null || before.balance === null || before.total === null) return before.included;
  if (Math.abs(now.total - before.total) > Math.max(100, before.total / 100)) return before.included;
  const unexplained = now.balance - before.balance - now.entered;
  if (unexplained === now.total) return true;
  return unexplained === -now.total ? false : before.included;
}

/** What the last sync left on the account's link (absent until the migration is applied). */
export type StoredReserve = {
  balance_cents?: number | string | null;
  reserved_parts?: (number | string)[] | null;
  reserved_in_balance?: boolean | null;
};

const total = (parts: readonly number[]) => parts.reduce((sum, part) => sum + part, 0);

/** What the closing call of the sync (settle_sync) writes about this account's reservations. */
export function reserveFields(
  item: Pick<PluggyItem, "lastUpdatedAt" | "statusDetail">,
  account: PluggyAccount,
  stored: StoredReserve,
  /** Sum of the entries this run brought to the account; null when it wasn't read. */
  entered: number | null,
  now: string,
) {
  const reading = reserveReading(account);
  if (reading.has === undefined) return {};
  const late = item.statusDetail?.accounts?.isUpdated === false;
  // A bank that failed to send its accounts this time says nothing new with an empty list.
  const parts = reading.parts && !(late && !reading.parts.length) ? reading.parts : undefined;
  const kept = stored.reserved_parts?.map(Number) ?? null;
  const current = parts ?? kept;
  return {
    has_reserve: reading.has,
    ...(current && {
      in_balance: reservedInBalance(
        { balance: stored.balance_cents == null ? null : Number(stored.balance_cents), total: kept && total(kept), included: Boolean(stored.reserved_in_balance) },
        { balance: typeof account.balance === "number" ? Math.round(account.balance * 100) : null, total: total(current), entered },
      ),
    }),
    ...(parts && { reserved: parts, reserved_at: (late ? item.statusDetail?.accounts?.lastUpdatedAt : item.lastUpdatedAt) ?? now }),
  };
}
