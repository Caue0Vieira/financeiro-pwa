import type { Account, Card, NetWorthPoint } from './contracts';

export interface NetWorth {
  total: number;
  /** Money in the connected bank accounts. */
  accounts: number;
  investments: number;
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
  if (!accounts.length && !cards.length && !data.invested) return null;
  const balance = accounts.reduce((sum, account) => sum + account.balance!, 0);
  const owed = cards.reduce((sum, card) => sum + card.billBalance!, 0);
  return {
    total: balance + data.invested - owed,
    accounts: balance,
    investments: data.invested,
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
  /** There is money in a savings pot; the bank's balance doesn't count it. */
  pots?: boolean;
}

export function netWorthGaps(banks: readonly GapSource[] = []) {
  const names = (list: readonly GapSource[]) => [...new Set(list.map(({ name }) => name))];
  return {
    investments: names(banks.filter(({ investments }) => investments === 'reconnect')),
    // A synced portfolio may already hold the pot (a bank's CDB): then nothing is said.
    pots: names(banks.filter(({ pots, investments }) => pots && investments !== 'synced')),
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

export const pointTotal = ({ accounts, investments, cards }: NetWorthPoint) => accounts + investments - cards;

/** The stored days from `from` on, with today's value being the one on screen. */
export function netWorthSeries(history: readonly NetWorthPoint[], now: NetWorth, today: string, from = ''): NetWorthPoint[] {
  return [
    ...history.filter(({ date }) => date >= from && date < today).sort((a, b) => a.date.localeCompare(b.date)),
    { date: today, accounts: now.accounts, investments: now.investments, cards: now.cards },
  ];
}
