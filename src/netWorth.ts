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

export const pointTotal = ({ accounts, investments, cards }: NetWorthPoint) => accounts + investments - cards;

/** The stored days from `from` on, with today's value being the one on screen. */
export function netWorthSeries(history: readonly NetWorthPoint[], now: NetWorth, today: string, from = ''): NetWorthPoint[] {
  return [
    ...history.filter(({ date }) => date >= from && date < today).sort((a, b) => a.date.localeCompare(b.date)),
    { date: today, accounts: now.accounts, investments: now.investments, cards: now.cards },
  ];
}
