import type { SupabaseClient } from "@supabase/supabase-js";
import { bankNameFor, dayOf, invoiceMonthFor, mapTransaction, purchasesAreNegative, saoPauloDate, spreadInstallments, type PluggyAccount } from "./mapping.ts";
import { inferCategory } from "../frontend/merchants.ts";
import { descriptionKey, loadRules } from "./categorize.ts";
import type { Pluggy, PluggyItem } from "./pluggy.ts";
import { syncInvestments } from "./investments.ts";
import { DatabaseError, errorDetail } from "./connections.ts";

type Link = { pluggy_account_id: string; account_id: string | null; card_id: string | null };

const fail = (error: { message: string } | null) => {
  if (error) throw new DatabaseError(error.message);
};
/**
 * A failure of one named step of the sync, so the app can say what failed ("Falhou ao importar
 * lançamentos de Conta: …") instead of a generic message. `cause` keeps the original error.
 */
export class SyncError extends Error {
  readonly stage: string;
  constructor(stage: string, cause: unknown) {
    super(`Falhou ao ${stage}: ${errorDetail(cause)}`, { cause });
    this.stage = stage;
  }
}
async function step<T>(stage: string, task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (failure) {
    throw failure instanceof SyncError ? failure : new SyncError(stage, failure);
  }
}

/** Unique violation: another sync of the same item (webhook, cron, "Sincronizar") got there first. */
const duplicate = (error: { code?: string } | null) => error?.code === "23505";
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/**
 * The app account named after the bank (e.g. "Banco Inter"), created when missing. Two syncs of
 * a new connection can run at once (the app's registration and the item/created webhook), so
 * after creating it the oldest account with that name wins and a duplicate made here is removed.
 */
async function bankAccount(db: SupabaseClient, userId: string, bankName: string) {
  const same = ({ name }: { name: string }) => name.trim().toLowerCase() === bankName.trim().toLowerCase();
  const named = async () => {
    const { data, error } = await db.from("accounts").select("id, name, created_at").eq("user_id", userId);
    fail(error);
    return ((data ?? []) as { id: string; name: string; created_at: string }[]).filter(same)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  };
  const existing = (await named())[0];
  if (existing) return existing.id;
  const created = await db.from("accounts").insert({ user_id: userId, name: bankName }).select("id").single();
  fail(created.error);
  const id = created.data!.id as string;
  const winner = (await named())[0]?.id ?? id;
  if (winner !== id) {
    const removed = await db.from("accounts").delete().eq("id", id).eq("user_id", userId);
    if (removed.error) console.error("duplicate bank account", id, removed.error.message);
  }
  return winner;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A card of this bank with this name that no Pluggy account is linked to: the one an earlier
 * connection left behind (disconnecting only removes the link, the card and its purchases stay).
 * A new connection to the same bank takes it over instead of opening an empty twin, so the purchases
 * already there are seen when the new item's history is imported. The oldest one wins.
 */
async function orphanCard(db: SupabaseClient, userId: string, bankId: string, name: string) {
  const [cards, linked] = await Promise.all([
    db.from("cards").select("id, name, created_at").eq("user_id", userId).eq("account_id", bankId),
    db.from("pluggy_accounts").select("card_id").eq("user_id", userId),
  ]);
  fail(cards.error);
  fail(linked.error);
  const taken = new Set(((linked.data ?? []) as { card_id: string | null }[]).map(({ card_id }) => card_id));
  const free = ((cards.data ?? []) as { id: string; name: string; created_at: string }[])
    .filter((card) => !taken.has(card.id) && sameName(card.name, name))
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return free[0]?.id ?? null;
}

/** Links each Pluggy account to an app account (BANK) or card (CREDIT), creating them once. */
async function linkAccounts(db: SupabaseClient, userId: string, item: PluggyItem, accounts: PluggyAccount[]) {
  const { data, error } = await db.from("pluggy_accounts").select("pluggy_account_id, account_id, card_id").eq("item_id", item.id);
  fail(error);
  const links = new Map((data as Link[]).map((link) => [link.pluggy_account_id, link]));
  for (const account of accounts) {
    if (links.has(account.id)) continue;
    const bankId = await bankAccount(db, userId, bankNameFor(item.connector.name, accounts));
    let link: Link;
    let madeCard = false;
    if (account.type === "CREDIT") {
      const name = account.marketingName || account.name;
      let cardId = await orphanCard(db, userId, bankId, name);
      if (!cardId) {
        const card = await db.from("cards").insert({
          user_id: userId,
          name,
          account_id: bankId,
          closing_day: dayOf(account.creditData?.balanceCloseDate),
          due_day: dayOf(account.creditData?.balanceDueDate),
        }).select("id").single();
        fail(card.error);
        cardId = card.data!.id as string;
        madeCard = true;
      }
      link = { pluggy_account_id: account.id, account_id: null, card_id: cardId };
    } else {
      link = { pluggy_account_id: account.id, account_id: bankId, card_id: null };
    }
    const saved = await db.from("pluggy_accounts").insert({ ...link, user_id: userId, item_id: item.id });
    if (duplicate(saved.error)) {
      // A concurrent sync linked this account first: use its link and drop the card made here
      // (never one taken over from an earlier connection: it has the user's history).
      if (link.card_id && madeCard) {
        const removed = await db.from("cards").delete().eq("id", link.card_id).eq("user_id", userId);
        if (removed.error) console.error("duplicate card", link.card_id, removed.error.message);
      }
      const { data: winner, error: reread } = await db.from("pluggy_accounts")
        .select("pluggy_account_id, account_id, card_id").eq("pluggy_account_id", account.id).single();
      fail(reread);
      link = winner as Link;
    } else {
      fail(saved.error);
    }
    links.set(account.id, link);
  }
  return links;
}

/** Categories the app chose by itself; rows with any other category were set by the user. */
const automaticCategories = new Set(["Sem categoria", "Transferências", "Investimentos", "Receitas"]);
/** Pluggy keeps about 12 months of history. */
const historyDays = 365;
const cents = (value: number | null | undefined) => (typeof value === "number" ? Math.round(value * 100) : null);

/**
 * Imports the item's transactions since `dateFrom` (default: a margin before the last sync, or
 * 12 months the first time an item is synced). Rows already imported are skipped by external id,
 * except that transfers between the user's own accounts, savings-pot moves and yields that an
 * older version recorded as expense or income are corrected (unless the user chose a category).
 * Categories come from the user's learned rules first, then the built-in merchant patterns.
 * Card limits and the open invoice balance are copied to the card. The connection's investments
 * (positions and movements) are imported at the end, without ever failing the transactions sync.
 */
export async function syncItem(
  db: SupabaseClient,
  pluggy: Pluggy,
  userId: string,
  itemId: string,
  options: { dateFrom?: string; maxMovementReads?: number } = {},
) {
  const [item, accounts] = await step("ler a conexão e as contas na Pluggy", () => Promise.all([
    pluggy.item(itemId),
    pluggy.accounts(itemId),
  ]));
  const [stored, rules] = await step("ler os dados da conexão no banco", async () => {
    const [row, learnedRules] = await Promise.all([
      db.from("pluggy_items").select("last_synced_at, history_synced_at").eq("item_id", itemId).eq("user_id", userId).single(),
      loadRules(db, userId),
    ]);
    fail(row.error);
    return [row, learnedRules] as const;
  });
  const learned = (description: string) => rules.get(descriptionKey(description));
  const categorize = (description: string) => learned(description) ?? inferCategory(description);
  const lastSync = stored.data?.last_synced_at as string | null;
  const fullHistory = !stored.data?.history_synced_at;
  const dateFrom = options.dateFrom ?? (fullHistory || !lastSync
    ? daysAgo(historyDays)
    : daysAgo(Math.ceil((Date.now() - Date.parse(lastSync)) / 86_400_000) + 10));
  const links = await step("vincular as contas e os cartões", () => linkAccounts(db, userId, item, accounts));
  const today = saoPauloDate(new Date().toISOString());

  // Each account's transactions are read once, also when a sibling account asks for them first.
  const reads = new Map<string, ReturnType<Pluggy["transactions"]>>();
  const read = (accountId: string) =>
    reads.get(accountId) ?? reads.set(accountId, pluggy.transactions(accountId, { dateFrom })).get(accountId)!;

  let inserted = 0;
  for (const account of accounts) {
    try {
      const link = links.get(account.id)!;
      const target = link.card_id ? { column: "card_id", id: link.card_id } : { column: "account_id", id: link.account_id! };
      // Few round trips per account: the Workers free plan allows 50 subrequests per invocation.
      let closingDay: number | null = null;
      let dueDay: number | null = null;
      if (link.card_id) {
        const card = await db.from("cards").update({
          bill_balance_cents: cents(account.balance),
          credit_limit_cents: cents(account.creditData?.creditLimit),
          available_limit_cents: cents(account.creditData?.availableCreditLimit),
          limits_synced_at: new Date().toISOString(),
        }).eq("id", link.card_id).eq("user_id", userId).select("closing_day, due_day").single();
        fail(card.error);
        closingDay = card.data!.closing_day;
        dueDay = card.data!.due_day;
      } else {
        // Bank balance today, shown on the Bancos screen next to the bank.
        const saved = await db.from("pluggy_accounts")
          .update({ balance_cents: cents(account.balance), balance_synced_at: new Date().toISOString() })
          .eq("pluggy_account_id", account.id).eq("user_id", userId);
        if (saved.error) console.error("bank balance", account.id, saved.error.message);
      }
      const transactions = await read(account.id);
      if (!transactions.length) continue;

      const purchasesNegative = account.type === "CREDIT" && purchasesAreNegative(transactions);
      const rows = spreadInstallments(transactions
        .map((tx) => mapTransaction(tx, account, { closingDay, dueDay, purchasesNegative, categorize, today }))
        .filter((row) => row !== null));

      // Everything this account already imported in the window (dates in São Paulo can be a day
      // before Pluggy's UTC date, hence the margin).
      const known = new Map<string, { kind: string; category: string }>();
      const imported: (Fingerprinted & { external_id: string })[] = [];
      const since = new Date(Date.parse(dateFrom) - 3 * 86_400_000).toISOString().slice(0, 10);
      for (let from = 0; ; from += 1000) {
        const { data, error } = await db.from("transactions").select("external_id, kind, category, occurred_on, amount_cents, description")
          .eq("user_id", userId).eq(target.column, target.id).eq("source", "pluggy").gte("occurred_on", since)
          .order("id").range(from, from + 999);
        fail(error);
        for (const row of data ?? []) {
          known.set(row.external_id, { kind: row.kind, category: row.category });
          imported.push(row);
        }
        if ((data?.length ?? 0) < 1000) break;
      }

      const corrections = new Map<string, string[]>();
      for (const row of rows) {
        const old = known.get(row.external_id);
        if (!old || !(row.kind === "transfer" || row.category === "Rendimentos")) continue;
        if ((old.kind === row.kind && old.category === row.category) || !automaticCategories.has(old.category)) continue;
        const key = `${row.kind}\u0000${row.category}`;
        corrections.set(key, [...(corrections.get(key) ?? []), row.external_id]);
      }
      for (const [key, ids] of corrections) {
        const [kind, category] = key.split("\u0000");
        const { error } = await db.from("transactions").update({ kind, category })
          .eq("user_id", userId).eq(target.column, target.id).eq("source", "pluggy").in("external_id", ids);
        fail(error);
      }

      let fresh = rows.filter((row) => !known.has(row.external_id));
      if (fresh.length) {
        const own = new Set(rows.map((row) => row.external_id));
        if (fullHistory) {
          fresh = skipAlreadyThere(fresh, await heldBy(db, userId, target, since, own));
        } else {
          // A reconnected bank sends the same entries under new ids, on every read: what the bank brought
          // before under an id it no longer sends counts as already there. Typed and imported entries only
          // count on the first read.
          const gone = () => imported.filter((row) => !own.has(row.external_id));
          if (skipAlreadyThere(fresh, gone()).length < fresh.length) {
            // Another Pluggy account may feed the same account: its entries are still being sent.
            for (const other of accounts) {
              const { card_id, account_id } = links.get(other.id)!;
              if (other.id === account.id || (card_id ?? account_id) !== target.id) continue;
              for (const tx of await read(other.id)) own.add(tx.id);
            }
            fresh = skipAlreadyThere(fresh, gone());
          }
        }
      }
      const toInsert = fresh
        .map((row) => ({
          ...row,
          user_id: userId,
          [target.column]: target.id,
          category_source: learned(row.description) === row.category ? "rule" : null,
        }));
      for (let i = 0; i < toInsert.length; i += 500) {
        inserted += await insertNew(db, userId, target, toInsert.slice(i, i + 500));
      }
    } catch (failure) {
      throw failure instanceof SyncError ? failure : new SyncError(`importar os lançamentos de ${account.marketingName || account.name}`, failure);
    }
  }

  const updated = await db.from("pluggy_items")
    .update({
      last_synced_at: new Date().toISOString(),
      ...(fullHistory && !options.dateFrom && { history_synced_at: new Date().toISOString() }),
      status: item.status ?? null,
      connector_name: bankNameFor(item.connector.name, accounts),
    })
    .eq("item_id", itemId).eq("user_id", userId);
  // The transactions are in. A failure to save the connection's status or to read its investments is
  // reported next to the result, but does not undo or fail the import (the next sync picks it up).
  const warnings: string[] = [];
  if (updated.error) {
    console.error("pluggy item status", itemId, updated.error.message);
    warnings.push(`Lançamentos importados, mas falhou ao gravar o status da conexão: ${errorDetail(updated.error)}`);
  }
  const investments = await syncInvestments(db, pluggy, userId, item, { maxMovementReads: options.maxMovementReads });
  if (investments.status === "error") {
    warnings.push(`Lançamentos importados, mas falhou ao ler os investimentos${investments.error ? `: ${investments.error}` : ""}`);
  }
  // Said on every sync while it lasts: it would otherwise be missing from the portfolio in silence.
  if (investments.held) {
    warnings.push(`${investments.held === 1 ? "1 investimento ficou" : `${investments.held} investimentos ficaram`} fora da soma para não contar em dobro: `
      + "o banco pode estar repetindo o que já está na carteira sem atualização. Nada foi apagado.");
  }
  return { inserted, investments, ...(warnings.length && { warning: warnings.join(" ") }) };
}

type Target = { column: string; id: string };

const fingerprint = (row: { occurred_on: string; amount_cents: number; description: string }) =>
  `${row.occurred_on}\u0000${row.amount_cents}\u0000${row.description.trim().replace(/\s+/g, " ").toLowerCase()}`;

/**
 * A connection that lands on an account or card that already has history (the bank was connected
 * before through another item, or its statement was imported): Pluggy gives the new item new
 * transaction ids, so the external id can't tell what is already there. Skips as many rows per
 * (date, amount, description) as the target already holds, so two identical purchases of one day
 * still come in twice when only one was there. `existing` must not include rows whose external id
 * is in this very response, or an earlier run of the same item would eat its own rows.
 */
type Fingerprinted = { occurred_on: string; amount_cents: number; description: string };
export function skipAlreadyThere<T extends Fingerprinted>(fresh: T[], existing: Fingerprinted[]) {
  const held = new Map<string, number>();
  for (const row of existing) held.set(fingerprint(row), (held.get(fingerprint(row)) ?? 0) + 1);
  return fresh.filter((row) => {
    const key = fingerprint(row);
    const left = held.get(key) ?? 0;
    if (left > 0) {
      held.set(key, left - 1);
      return false;
    }
    return true;
  });
}

/** What the target holds in the import window, from any source, except the item's own rows. */
async function heldBy(db: SupabaseClient, userId: string, target: Target, since: string, ownIds: Set<string>) {
  const held: { occurred_on: string; amount_cents: number; description: string }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("transactions").select("external_id, occurred_on, amount_cents, description")
      .eq("user_id", userId).eq(target.column, target.id).gte("occurred_on", since).order("id").range(from, from + 999);
    fail(error);
    for (const row of (data ?? []) as { external_id: string | null; occurred_on: string; amount_cents: number; description: string }[]) {
      if (!row.external_id || !ownIds.has(row.external_id)) held.push(row);
    }
    if ((data?.length ?? 0) < 1000) break;
  }
  return held;
}

/**
 * Inserts rows not imported yet. When a concurrent sync of the same item inserted some of them
 * first, the batch fails on the unique external id; the rows already there are then skipped.
 */
async function insertNew(db: SupabaseClient, userId: string, target: Target, rows: { external_id: string }[]) {
  const first = await db.from("transactions").insert(rows);
  if (!duplicate(first.error)) {
    fail(first.error);
    return rows.length;
  }
  const { data, error } = await db.from("transactions").select("external_id")
    .eq("user_id", userId).eq(target.column, target.id).in("external_id", rows.map((row) => row.external_id));
  fail(error);
  const there = new Set((data ?? []).map(({ external_id }) => external_id as string));
  const rest = rows.filter((row) => !there.has(row.external_id));
  if (!rest.length) return 0;
  const retry = await db.from("transactions").insert(rest);
  fail(retry.error);
  return rest.length;
}

/**
 * Removes transactions Pluggy reported as deleted (webhook transactions/deleted). A bill payment
 * already allocated to an invoice stays: deleting it would undo the user's settlement (and the
 * invoice payment's foreign key refuses it).
 */
export async function deleteTransactions(db: SupabaseClient, userId: string, ids: string[]) {
  if (!ids.length) return { deleted: 0, kept: 0 };
  const { data, error } = await db.from("transactions").select("id")
    .eq("user_id", userId).eq("source", "pluggy").in("external_id", ids);
  fail(error);
  const rows = (data ?? []).map(({ id }) => id as string);
  if (!rows.length) return { deleted: 0, kept: 0 };
  const paid = await db.from("invoice_payments").select("transaction_id").eq("user_id", userId).in("transaction_id", rows);
  fail(paid.error);
  const allocated = new Set((paid.data ?? []).map(({ transaction_id }) => transaction_id as string));
  const removable = rows.filter((id) => !allocated.has(id));
  if (allocated.size) console.warn("pluggy deleted allocated payments, kept", [...allocated]);
  if (removable.length) {
    const removed = await db.from("transactions").delete().eq("user_id", userId).in("id", removable);
    fail(removed.error);
  }
  return { deleted: removable.length, kept: allocated.size };
}

export type ChangedTransactions = { itemId?: string; accountId?: string; transactionIds?: string[] };

/**
 * Webhook transactions/updated: re-reads the changed transactions and updates date, description
 * and amount, keeping what the app decided on import: the category, the sign (expense or credit)
 * and, for installments, the month each one was moved to. A new date also moves a card charge to
 * the invoice of that date.
 */
export async function updateTransactions(db: SupabaseClient, pluggy: Pluggy, userId: string, event: ChangedTransactions) {
  if (!event.itemId || !event.accountId || !event.transactionIds?.length) return 0;
  const ids = event.transactionIds.slice(0, 500);
  const { data: existing, error } = await db.from("transactions")
    .select("id, external_id, card_id, occurred_on, description, amount_cents, installment_count, invoice_month")
    .eq("user_id", userId).eq("source", "pluggy").in("external_id", ids);
  fail(error);
  type Stored = { id: string; external_id: string; card_id: string | null; occurred_on: string; description: string; amount_cents: number; installment_count: number | null; invoice_month: string | null };
  const stored = new Map(((existing ?? []) as Stored[]).map((row) => [row.external_id, row]));
  if (!stored.size) return 0;

  const cardIds = [...new Set([...stored.values()].map((row) => row.card_id).filter((id): id is string => Boolean(id)))];
  const cards = new Map<string, { closing_day: number | null; due_day: number | null }>();
  if (cardIds.length) {
    const { data, error: cardError } = await db.from("cards").select("id, closing_day, due_day").eq("user_id", userId).in("id", cardIds);
    fail(cardError);
    for (const card of data ?? []) cards.set(card.id, card);
  }

  let updated = 0;
  for (const tx of await pluggy.transactions(event.accountId, { ids })) {
    const old = stored.get(tx.id);
    const cents = Math.round(Math.abs(tx.amount) * 100);
    if (!old || !cents) continue;
    const change: Record<string, unknown> = {};
    const description = tx.description.trim() || "Lançamento";
    if (description !== old.description) change.description = description;
    const amount = Math.sign(old.amount_cents) * cents;
    if (amount !== old.amount_cents) change.amount_cents = amount;
    // Installments keep the month they were spread to (see spreadInstallments).
    const date = saoPauloDate(tx.date);
    if ((old.installment_count ?? 1) < 2 && date !== old.occurred_on) {
      change.occurred_on = date;
      const card = old.card_id ? cards.get(old.card_id) : undefined;
      if (card) change.invoice_month = invoiceMonthFor(date, card.closing_day, card.due_day) ?? old.invoice_month;
    }
    if (!Object.keys(change).length) continue;
    const saved = await db.from("transactions").update(change).eq("id", old.id).eq("user_id", userId);
    fail(saved.error);
    updated++;
  }
  return updated;
}
