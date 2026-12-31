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

const total = (parts: readonly number[]) => parts.reduce((sum, part) => sum + part, 0);

/** Equal but for the cents of yield: R$ 1 or 1%. */
const near = (value: number, target: number) => Math.abs(value - target) <= Math.max(100, Math.abs(target) / 100);

/** Whether the balance counts the reservations; `jump` is the balance jump that says so, not yet or already believed. */
export type Inclusion = { included: boolean; jump: number | null };

/**
 * Whether the balance the bank sends already counts the reservations. It doesn't today. A bank that
 * starts counting them shows as a jump of exactly their total that no entry explains, and that is
 * still unexplained on the bank's next update: an entry that is only late never gets there. Everything
 * that points the other way puts the reservations back in the total, so a real one is never left out
 * for good: none set aside, a balance smaller than them, money moving between the two, or the jump
 * being undone (by the late entry, however late, or by the bank).
 */
export function reservedInBalance(
  before: Inclusion & { balance: number | null; total: number | null },
  now: { balance: number | null; total: number; entered: number | null; told: boolean; newer: boolean },
): Inclusion {
  const clear = { included: false, jump: null };
  const kept = { included: before.included, jump: before.jump };
  if (now.total <= 0 || (now.balance !== null && now.balance < now.total)) return clear;
  if (now.balance === null || before.balance === null || before.total === null) return kept;
  const moved = now.total - before.total;
  if (Math.abs(moved) > 100 && near(now.balance - before.balance, -moved)) return clear;
  if (now.entered === null) return kept;
  const unexplained = now.balance - before.balance - now.entered;
  if (before.jump !== null) {
    if (near(unexplained, -before.jump) || near(unexplained, -now.total)) return clear;
    return !before.included && now.told && now.newer && Math.abs(unexplained) <= 100 ? { included: true, jump: before.jump } : kept;
  }
  return now.told && unexplained === now.total && near(now.total, before.total) ? { included: false, jump: unexplained } : kept;
}

/** What the last sync left on the account's link (absent until the migration is applied). */
export type StoredReserve = {
  balance_cents?: number | string | null;
  reserved_parts?: (number | string)[] | null;
  reserved_at?: string | null;
  reserved_in_balance?: boolean | null;
  reserved_jump?: number | string | null;
};

/** What the closing call of the sync (settle_sync) writes about this account's reservations. */
export function reserveFields(
  item: Pick<PluggyItem, "lastUpdatedAt" | "statusDetail">,
  account: PluggyAccount,
  stored: StoredReserve,
  /** Sum of the entries this run brought to the account; null when it wasn't read. */
  entered: number | null,
  now: string,
) {
  if (account.type !== "BANK") return {};
  const reading = reserveReading(account);
  const late = item.statusDetail?.accounts?.isUpdated === false;
  // A bank that failed to send its accounts this time says nothing new with an empty list.
  const parts = reading.parts && !(late && !reading.parts.length) ? reading.parts : undefined;
  const kept = stored.reserved_parts?.map(Number) ?? null;
  const current = parts ?? kept;
  const readAt = (late ? item.statusDetail?.accounts?.lastUpdatedAt : item.lastUpdatedAt) ?? now;
  // The bank sent the account and nothing about a value it had told: the old one stays, marked.
  const stale = !parts && !late && kept !== null && (total(kept) > 0 || reading.has === true);
  const inclusion = current && reservedInBalance(
    {
      balance: stored.balance_cents == null ? null : Number(stored.balance_cents), total: kept && total(kept),
      included: Boolean(stored.reserved_in_balance), jump: stored.reserved_jump == null ? null : Number(stored.reserved_jump),
    },
    {
      balance: typeof account.balance === "number" ? Math.round(account.balance * 100) : null, total: total(current), entered,
      told: Boolean(parts), newer: !stored.reserved_at || Date.parse(readAt) > Date.parse(stored.reserved_at),
    },
  );
  return {
    ...(reading.has !== undefined && { has_reserve: reading.has }),
    ...(inclusion && { in_balance: inclusion.included, jump: inclusion.jump }),
    ...(parts && { reserved: parts, reserved_at: readAt }),
    ...((parts || stale) && { stale }),
  };
}
