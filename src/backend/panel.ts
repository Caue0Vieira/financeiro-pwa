/**
 * What the screens read besides the contract's Dashboard: recognised bank entries and the state of
 * each bank connection. Every field is optional, so a plain Dashboard (or an older kept panel) is
 * also a PanelDashboard. Candidates to move into src/contracts.ts.
 */
import type { BankMatch, BankMatchReason, BankProduct, CardBill, Dashboard, DashboardPart, Entry, FinanceService } from '../contracts';

/** A bank_matches row with the bank entry it points to. */
export interface PanelMatch extends BankMatch {
  entry: { date: string; description: string; /** Cents, signed. */ amount: number; accountId?: string };
}

export interface PanelBank {
  itemId: string;
  name: string;
  /** App accounts fed by this connection (its bank accounts and the accounts of its cards). */
  accountIds: string[];
  /** When the bank last sent data. */
  bankUpdatedAt: string | null;
  /** Day of the newest entry this connection has from its bank. */
  lastEntryOn?: string | null;
  /** Products the last bank update did not bring. */
  stale: BankProduct[];
  /** A sync failed after the last one that went through. */
  failed?: boolean;
  /** pluggy_items.investments_status. */
  investments?: string | null;
  /** There is money set aside at the bank and the app doesn't have its value. */
  pots?: boolean;
  /** The bank's last answer came without what is set aside: the value in the total is an older one. */
  old?: boolean;
}

/** A failure still matters while it is newer than the last sync that went through. */
export const failedSince = (at: string | null | undefined, lastSynced: string | null | undefined) =>
  Boolean(at) && (!lastSynced || Date.parse(at!) > Date.parse(lastSynced));

export interface PanelDashboard extends Dashboard {
  matches?: PanelMatch[];
  banks?: PanelBank[];
}

export interface BankNumbers {
  /** "Sim, é" on a suggestion, "Está certo" on an applied match or "Era esse mesmo" on a rejected one. */
  acceptMatch(id: string): Promise<void>;
  /** "Não é" or "Desfazer". */
  rejectMatch(id: string): Promise<void>;
  confirmClosingDay(cardId: string, day: number): Promise<void>;
  /** Reads again what Pluggy already has for one connection; resolves with what is still missing and the server's warning. */
  syncBank(itemId: string): Promise<{ stale: BankProduct[]; warning?: string }>;
  /** The year's official bills and the entries the bank marks as charges. Absent until the server keeps bills (F1). */
  charges?(year: string): Promise<{ bills: CardBill[]; entries: Entry[] }>;
}

export type PanelService = FinanceService & { bankNumbers?: BankNumbers };

/** Whether the server never answered (or a gateway answered for it), as opposed to refusing the request. */
export function serverDidNotAnswer(error: unknown) {
  const { code, message = '' } = (error ?? {}) as { code?: string; message?: string };
  if (/failed to fetch|fetch failed|networkerror|load failed|network request|timed? ?out|aborted/i.test(message)) return true;
  return !code && /bad gateway|service unavailable|gateway time|<html/i.test(message);
}

type DbError = { code?: string } | null | undefined;
/** The table or column does not exist yet (migration not applied): the same as having nothing. */
export const notMigrated = (error: DbError) =>
  ['42P01', '42703', 'PGRST200', 'PGRST202', 'PGRST204', 'PGRST205'].includes(error?.code ?? '');

type MatchRow = {
  id: string; kind: BankMatch['kind']; status: BankMatch['status']; transaction_id: string;
  card_id: string | null; recurring_rule_id: string | null; month: string; reason: BankMatchReason;
  confirmed_at: string | null; created_at: string;
  transactions: { occurred_on: string; description: string; amount_cents: number | string; account_id: string | null } | null;
};
type ItemRow = { item_id: string; connector_name: string; bank_updated_at: string | null; stale_products: string[] | null; last_synced_at?: string | null; investments_status?: string | null };
/** Newest first (table sync_errors). */
export type ErrorRow = { item_id: string; stage: string; code: string; created_at: string };
export type LinkRow = { item_id?: string | null; account_id: string | null; card_id: string | null };
type Read<T> = { data: T[] | null; error: DbError };

export const matchColumns = 'id, kind, status, transaction_id, card_id, recurring_rule_id, month, reason, confirmed_at, created_at, '
  + 'transactions(occurred_on, description, amount_cents, account_id)';
export const itemColumns = 'item_id, connector_name, bank_updated_at, stale_products, last_synced_at, investments_status';
export const errorColumns = 'item_id, stage, code, created_at';

export function matchFromRow(row: MatchRow): PanelMatch | null {
  if (!row.transactions) return null;
  return {
    id: row.id, kind: row.kind, status: row.status, transactionId: row.transaction_id,
    ...(row.card_id && { cardId: row.card_id }),
    ...(row.recurring_rule_id && { recurrenceId: row.recurring_rule_id }),
    month: row.month.slice(0, 7), reason: row.reason, confirmedAt: row.confirmed_at, createdAt: row.created_at,
    entry: {
      date: row.transactions.occurred_on, description: row.transactions.description,
      amount: Number(row.transactions.amount_cents),
      ...(row.transactions.account_id && { accountId: row.transactions.account_id }),
    },
  };
}

/** Turns the three reads into what the screens use, and names the parts that could not be read. */
export function panelExtras({ matches, items, links, cards, errors }: {
  matches: Read<unknown>;
  items: Read<unknown>;
  links: Read<LinkRow>;
  cards: { id: string; account_id?: string | null }[];
  /** Without it (or before the migration) no bank is marked as failed. */
  errors?: Read<ErrorRow>;
}): { matches: PanelMatch[]; banks: PanelBank[]; failed: DashboardPart[] } {
  const failed: DashboardPart[] = [];
  if (matches.error && !notMigrated(matches.error)) failed.push('matches');
  if (links.error || (items.error && !notMigrated(items.error))) failed.push('banks');
  const accountOfCard = new Map(cards.map((card) => [card.id, card.account_id ?? undefined]));
  const banks = (items.error || links.error ? [] : (items.data ?? []) as ItemRow[]).map((item) => ({
    itemId: item.item_id,
    name: item.connector_name,
    accountIds: [...new Set((links.data ?? []).filter((link) => link.item_id === item.item_id)
      .map((link) => link.account_id ?? accountOfCard.get(link.card_id ?? ''))
      .filter((id): id is string => Boolean(id)))],
    bankUpdatedAt: item.bank_updated_at,
    stale: (item.stale_products ?? []) as BankProduct[],
    ...(item.investments_status && { investments: item.investments_status }),
    ...(failedSince(errors?.data?.find((row) => row.item_id === item.item_id)?.created_at, item.last_synced_at) && { failed: true }),
  }));
  return {
    matches: matches.error ? [] : ((matches.data ?? []) as MatchRow[]).map(matchFromRow).filter((match) => match !== null),
    banks,
    failed,
  };
}
