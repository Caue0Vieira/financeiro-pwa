/**
 * Positions the owner marked "Já resgatei" and can still bring back: the server keeps what they were
 * worth for 7 days (column investments.redeemed_undo). Outside the contract's Dashboard.
 */
import { addDays } from "../date.ts";

export type Redemption = { id: string; name: string };
export type WithRedemptions = { redeemedInvestments?: Redemption[] };

type Row = { id: string; name: string; closed?: boolean | null; redeemed_undo?: { redeemed_on?: string } | null };

export function redemptionsOf(rows: Row[], today: string): WithRedemptions {
  const since = addDays(today, -7);
  const redeemedInvestments = rows
    .filter((row) => row.closed && (row.redeemed_undo?.redeemed_on ?? "") >= since)
    .map(({ id, name }) => ({ id, name }));
  return redeemedInvestments.length ? { redeemedInvestments } : {};
}
