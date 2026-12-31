import type { Account, Card, NetWorthPoint, ReserveArrival } from './contracts';

export interface NetWorth {
  total: number;
  /** Money in the connected bank accounts. */
  accounts: number;
  investments: number;
  /** Money set aside at the banks, outside their balances; absent while none told a value. */
  reserved?: number;
  /** Already spent on the cards and not paid yet (every open invoice and coming installment). */
  cards: number;
  /** Banks and cards without a live connection: their amounts are unknown or stopped, so they stay out. */
  leftOut: string[];
}

/**
 * What the user has minus what the cards already owe, only with numbers the banks keep up to date.
 * Same rule as `record_net_worth` in the database, which stores one point per day.
 * Null when there is nothing to add up.
 */
export function netWorth(data: { accounts: readonly Account[]; cards: readonly Card[]; invested: number }): NetWorth | null {
  const accounts = data.accounts.filter(({ balance }) => balance !== undefined);
  const active = data.cards.filter(({ archived }) => !archived);
  const cards = active.filter(({ connected, billBalance }) => connected && billBalance !== undefined);
  const kept = data.accounts.flatMap(({ reserve }) => reserve ? [reserve.counted] : []);
  const reserved = kept.reduce((sum, value) => sum + value, 0);
  if (!accounts.length && !cards.length && !data.invested && !reserved) return null;
  const balance = accounts.reduce((sum, account) => sum + account.balance!, 0);
  const owed = cards.reduce((sum, card) => sum + card.billBalance!, 0);
  return {
    total: balance + data.invested + reserved - owed,
    accounts: balance,
    investments: data.invested,
    ...(kept.length > 0 && { reserved }),
    cards: owed,
    leftOut: active.filter((card) => !cards.includes(card)).map(({ name }) => name),
  };
}

/** What a bank connection leaves out of the total, as far as the app can tell. */
export interface GapSource {
  name: string;
  /** How the connection's investments came. "reconnect" means they are not coming; "error" is one
   * failed read, and what was read before is still in the total. */
  investments?: string | null;
  /** There is money set aside there, outside the balance, and the app doesn't have its value. */
  pots?: boolean;
  /** The bank last sent the account without what is set aside: the value counted is an older one. */
  old?: boolean;
}

export function netWorthGaps(banks: readonly GapSource[] = []) {
  const names = (list: readonly GapSource[]) => [...new Set(list.map(({ name }) => name))];
  return {
    investments: names(banks.filter(({ investments }) => investments === 'reconnect')),
    // A synced portfolio may already hold the pot (a bank's CDB): then nothing is said.
    pots: names(banks.filter(({ pots, investments }) => pots && investments !== 'synced')),
    old: names(banks.filter(({ old }) => old)),
  };
}

/** Whether more went from these accounts into savings pots than came back, in the history that was read. */
export function moneyInPots(
  accountIds: readonly string[],
  entries: readonly { category: string; accountId?: string; amount: number }[],
) {
  return entries.reduce((kept, entry) =>
    entry.category === 'Cofrinho' && accountIds.includes(entry.accountId ?? '') ? kept - entry.amount : kept, 0) > 0;
}

export const pointTotal = ({ accounts, investments, reserved = 0, cards }: NetWorthPoint) => accounts + investments + reserved - cards;

/**
 * How the total moved along the series. What each connection had set aside on the day the app first
 * knew it was already there, so a period that starts before that day doesn't take it for a gain. Only
 * connections still in the account are listed: one that left takes nothing with it.
 */
export function netWorthChange(series: readonly NetWorthPoint[], arrivals: readonly ReserveArrival[] = []) {
  const first = series[0];
  const last = series[series.length - 1];
  const days = new Map<string, number>();
  for (const { date, value } of arrivals) {
    if (date > first.date && date <= last.date && value) days.set(date, (days.get(date) ?? 0) + value);
  }
  const arrived = [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value }));
  const by = (day: string) => arrived.reduce((sum, arrival) => (arrival.date <= day ? sum + arrival.value : sum), 0);
  return {
    change: pointTotal(last) - pointTotal(first) - by(last.date),
    arrived,
    /** Everything that arrived inside the period. */
    total: by(last.date),
    /** Each day without it, for a line that only goes up when the money did. */
    line: series.map((point) => ({ date: point.date, value: pointTotal(point) - by(point.date) })),
  };
}

/** The stored days from `from` on, with today's value being the one on screen. */
export function netWorthSeries(history: readonly NetWorthPoint[], now: NetWorth, today: string, from = ''): NetWorthPoint[] {
  return [
    ...history.filter(({ date }) => date >= from && date < today).sort((a, b) => a.date.localeCompare(b.date)),
    { date: today, accounts: now.accounts, investments: now.investments, cards: now.cards, ...(now.reserved !== undefined && { reserved: now.reserved }) },
  ];
}
