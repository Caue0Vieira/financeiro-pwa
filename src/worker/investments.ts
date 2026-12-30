import { DatabaseError, errorDetail } from "./connections.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { saoPauloDate } from "./mapping.ts";
import { addDays } from "../date.ts";
import { PluggyError, type Pluggy, type PluggyItem } from "./pluggy.ts";

/**
 * Investments of a connection, read from Pluggy (GET /investments?itemId and
 * GET /investments/{id}/transactions; fields from docs.pluggy.ai/docs/investments). Open Finance
 * sends amountProfit, annualRate, lastMonthRate and lastTwelveMonthsRate as null, and `rate`,
 * `rateType` and `fixedAnnualRate` are the contracted terms, so the yield is worked out by the app
 * (src/investments/).
 */
export type PluggyInvestment = {
  id: string;
  name: string;
  /** Typically the CNPJ of a fund or the ticker of a share. */
  code?: string | null;
  type: string;
  subtype?: string | null;
  /** Date of the balance. */
  date?: string | null;
  quantity?: number | null;
  /** Gross, and net of fees and taxes (the balance). */
  amount?: number | null;
  balance?: number | null;
  amountOriginal?: number | null;
  rate?: number | null;
  rateType?: string | null;
  fixedAnnualRate?: number | null;
  issueDate?: string | null;
  dueDate?: string | null;
  status?: string | null;
  institution?: { name?: string | null } | null;
};

export type PluggyInvestmentTransaction = {
  id: string;
  date: string;
  tradeDate?: string | null;
  type: string;
  movementType?: string | null;
  amount?: number | null;
  netAmount?: number | null;
  /** Units of the operation and the price of each ("value at which it was acquired"). */
  quantity?: number | null;
  value?: number | null;
  expenses?: Record<string, number | null | undefined> | null;
};

/** "later": no room left in this invocation; the next sync reads them. */
export type InvestmentsStatus = "synced" | "none" | "reconnect" | "error" | "later";
type AssetClass = "stock" | "fund" | "fixed_income" | "other";
type Indexer = "cdi" | "selic" | "ipca" | "prefixed" | "other";
type MovementKind = "contribution" | "withdrawal" | "distribution";

const fail = (error: { message: string } | null) => {
  if (error) throw new DatabaseError(error.message);
};
/** Limits of the columns' checks (investment_movements.amount_cents, investments.rate_pct, external_id). */
const maxMovementCents = 10_000_000_000;
const maxBalanceCents = 1e13;
const maxRatePct = 10_000;
const maxIdLength = 100;
/** Most rows one PostgREST answer brings. */
const valuationLimit = 1000;
const cents = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) : null);
const day = (value: string | null | undefined) => (value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null);

/** What the plan screen calls stocks, funds and fixed income; the rest (COE, others) stays "other". */
export function assetClassOf(type: string, subtype?: string | null): AssetClass {
  switch (type) {
    case "FIXED_INCOME": return "fixed_income";
    case "EQUITY": return subtype === "REAL_ESTATE_FUND" ? "fund" : "stock";
    case "ETF":
    case "MUTUAL_FUND":
    case "SECURITY": return "fund";
    default: return "other";
  }
}

/**
 * How the asset yields, from the contracted terms. A rate with no indexer on fixed income is a
 * prefixed rate; an indexer with no rate but an annual rate is worked as prefixed too.
 */
export function yieldTerms(investment: PluggyInvestment, assetClass: AssetClass): { indexer: Indexer | null; ratePct: number | null } {
  const positive = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
  const rate = positive(investment.rate);
  const annual = positive(investment.fixedAnnualRate);
  const kind = (investment.rateType ?? "").toUpperCase();
  const indexed: Indexer | null = kind === "CDI" ? "cdi" : kind === "SELIC" ? "selic" : kind === "IPCA" ? "ipca" : kind ? "other" : null;
  if (indexed === "other") return { indexer: "other", ratePct: rate ?? annual };
  if (indexed && rate !== null) return { indexer: indexed, ratePct: rate };
  if (assetClass !== "fixed_income") return { indexer: null, ratePct: null };
  const fixed = annual ?? (indexed ? null : rate);
  return fixed !== null ? { indexer: "prefixed", ratePct: fixed } : { indexer: null, ratePct: null };
}

/** The app's kind of movement for a Pluggy one; null for taxes and transfers whose direction is unknown. */
export function movementKindOf(transaction: Pick<PluggyInvestmentTransaction, "type" | "movementType">): MovementKind | null {
  switch (transaction.type) {
    case "BUY": return "contribution";
    case "SELL":
    case "AMORTIZATION": return "withdrawal";
    case "INTEREST": return "distribution";
    case "TRANSFER": return transaction.movementType === "CREDIT" ? "contribution" : transaction.movementType === "DEBIT" ? "withdrawal" : null;
    default: return null;
  }
}

export type MappedMovement = {
  external_id: string; occurred_on: string; kind: MovementKind; amount_cents: number;
  /** Pluggy's own type, and what the average price is worked out from; null when not informed. */
  pluggy_type: string; quantity: number | null; unit_price: number | null; gross_cents: number | null; fees_cents: number | null;
};

/** The expenses of a brokerage note that are fees of the operation; income tax, IOF and "other" taxes are not. */
const feeFields = ["brokerageFee", "serviceTax", "tradingAssetsNoticeFee", "maintenanceFee", "settlementFee", "clearingFee", "stockExchangeFee", "custodyFee", "operatingFee"];
/** A finite number, without its sign (a sale may come negative); null otherwise. */
const size = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) ? Math.abs(value) : null);
const withinLimit = (value: number | null) => (value !== null && value > 0 && value <= maxMovementCents ? value : null);

export function mapMovement(transaction: PluggyInvestmentTransaction): MappedMovement | null {
  const kind = movementKindOf(transaction);
  const amount = cents(Math.abs(transaction.netAmount ?? transaction.amount ?? 0));
  const occurredOn = day(transaction.date) ?? day(transaction.tradeDate);
  // Outside the table's checks (amount 1 cent to R$ 100 million, id up to 100 characters) the movement is dropped, not the batch.
  if (!kind || !amount || amount < 1 || amount > maxMovementCents || !occurredOn || !transaction.id || transaction.id.length > maxIdLength) return null;
  const fees = feeFields.reduce((sum, field) => sum + (size(transaction.expenses?.[field]) ?? 0), 0);
  return {
    external_id: transaction.id, occurred_on: occurredOn, kind, amount_cents: amount,
    pluggy_type: transaction.type.slice(0, 40),
    quantity: size(transaction.quantity),
    unit_price: size(transaction.value),
    gross_cents: withinLimit(cents(size(transaction.amount))),
    fees_cents: withinLimit(cents(fees)),
  };
}

/** A purchase, sale or transfer with units that can't be saved (no value, direction or date): a hole in the history. */
export const leavesGap = (transaction: PluggyInvestmentTransaction) =>
  ["BUY", "SELL", "TRANSFER"].includes(transaction.type) && (size(transaction.quantity) ?? 0) > 0 && !mapMovement(transaction);

/** Net applied money from the movements (applications minus redemptions), or null with no application. */
export function appliedFrom(movements: readonly MappedMovement[]) {
  let applied = 0;
  let withdrawn = 0;
  for (const { kind, amount_cents } of movements) {
    if (kind === "contribution") applied += amount_cents;
    else if (kind === "withdrawal") withdrawn += amount_cents;
  }
  return applied > 0 ? Math.max(0, applied - withdrawn) : null;
}

type Valuation = { snapshot_on: string; value_cents: number };

/**
 * Whether the withdrawals around the last balance account for it: from a few days before its date
 * (settlement), at least 80% of the value (taxes and fees come off what is paid out). A withdrawal up
 * to the balance date may already be inside that balance: what the value had dropped by then, seen
 * in the saved valuations, is not counted again.
 */
export function redeemed(
  last: { value_cents: number; as_of: string },
  movements: readonly Pick<MappedMovement, "kind" | "occurred_on" | "amount_cents">[],
  history: readonly Valuation[] = [],
) {
  const from = addDays(last.as_of, -5);
  const value = Number(last.value_cents);
  let paid = 0;
  let upToBalance = 0;
  for (const { kind, occurred_on, amount_cents } of movements) {
    if (kind !== "withdrawal" || occurred_on < from) continue;
    paid += amount_cents;
    if (occurred_on <= last.as_of) upToBalance += amount_cents;
  }
  // The value going into the window: the last one saved before it, or any higher one inside it.
  const before = history.filter((entry) => entry.snapshot_on < from).sort((a, b) => b.snapshot_on.localeCompare(a.snapshot_on))[0];
  const peak = Math.max(Number(before?.value_cents ?? 0),
    ...history.filter((entry) => entry.snapshot_on >= from && entry.snapshot_on <= last.as_of).map((entry) => Number(entry.value_cents)));
  return paid - Math.min(upToBalance, Math.max(0, peak - value)) >= value * 0.8;
}

/** The `investments` row for a Pluggy investment; null when it has no usable balance. */
export function mapInvestment(
  investment: PluggyInvestment,
  context: { userId: string; itemId: string; bankName: string; today: string; contributedCents: number | null },
) {
  const closed = investment.status === "TOTAL_WITHDRAWAL";
  const balance = cents(investment.balance ?? investment.amount);
  const name = investment.name?.trim();
  if (balance === null || balance < 0 || balance > maxBalanceCents || !investment.id || investment.id.length > maxIdLength || !name) return null;
  const assetClass = assetClassOf(investment.type, investment.subtype);
  const terms = yieldTerms(investment, assetClass);
  // A rate the column can't hold is a bad record: the asset is still imported, with no terms to work its yield from.
  const { indexer, ratePct } = terms.ratePct !== null && terms.ratePct >= maxRatePct ? { indexer: null, ratePct: null } : terms;
  const original = cents(investment.amountOriginal);
  // Before taxes, to compare with the CDI (also before taxes). Less than the net balance is a bad record.
  const gross = cents(investment.amount);
  const code = investment.code?.trim();
  const quantity = typeof investment.quantity === "number" && investment.quantity >= 0 && Number.isFinite(investment.quantity) ? investment.quantity : null;
  return {
    user_id: context.userId,
    source: "pluggy" as const,
    external_id: investment.id,
    pluggy_item_id: context.itemId,
    name: name.slice(0, 200),
    institution: investment.institution?.name?.trim() || context.bankName,
    value_cents: closed ? 0 : balance,
    gross_cents: closed ? 0 : gross !== null && gross >= balance && gross <= maxBalanceCents ? gross : null,
    contributed_cents: original && original > 0 && original <= maxBalanceCents ? original : context.contributedCents ?? 0,
    // Only what the bank itself says was applied (contributed_cents may be added up from a partial history).
    bank_cost_cents: original && original > 0 && original <= maxBalanceCents ? original : null,
    as_of: day(investment.date) ?? context.today,
    asset_class: assetClass,
    asset_code: (investment.type === "EQUITY" || investment.type === "ETF") && code && code.length <= 32 ? code : null,
    matures_on: day(investment.dueDate),
    issued_on: day(investment.issueDate),
    pluggy_type: investment.type.slice(0, 40),
    pluggy_subtype: investment.subtype?.slice(0, 40) ?? null,
    indexer,
    rate_pct: ratePct,
    quantity,
    closed,
    synced_at: new Date().toISOString(),
  };
}

type Existing = {
  id: string; external_id: string; contributed_cents: number; movements_synced_at: string | null; closed: boolean;
  value_cents: number; gross_cents: number | null; as_of: string; quantity: number | null; bank_silent_since: string | null;
  name: string; matures_on: string | null; asset_code: string | null; issued_on: string | null;
  bank_cost_cents: number | null; history_gap: boolean | null;
};
/** What tells whether two positions are the same asset. */
type Asset = Pick<Existing, "name" | "matures_on" | "asset_code" | "issued_on" | "quantity" | "value_cents"> & { institution?: string };
const differ = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a !== b);
/** May be the same asset: nothing that identifies it says otherwise. Enough to doubt, never to close. */
const lookalike = (old: Asset, row: Asset) => old.matures_on === row.matures_on
  && (old.name === row.name || Boolean(old.asset_code && old.asset_code === row.asset_code))
  && !differ(old.asset_code, row.asset_code) && !differ(old.issued_on, row.issued_on) && !differ(old.institution, row.institution);
/** Both carry a ticker and a quantity: the bank reports one position per ticker. */
const counted = (old: Asset, row: Asset) => Boolean(old.asset_code) && old.quantity != null && row.quantity != null;
/** Stands for it: shares and real estate funds by quantity, whatever the price; the rest by value. */
const twinOf = (old: Asset, row: Asset) => lookalike(old, row) && (counted(old, row)
  ? Number(old.quantity) === Number(row.quantity)
  : Math.abs(row.value_cents - Number(old.value_cents)) <= Number(old.value_cents) * 0.1);
/** Sure enough to replace a position quiet for days, next to others still informed. */
const certainTwin = (old: Asset, row: Asset) => twinOf(old, row) && (counted(old, row) || Boolean(old.issued_on && old.issued_on === row.issued_on));
/**
 * A quantity or a cost that arrives zeroed (or missing) doesn't erase what was known, while what is
 * held can be taken to be the same. Another quantity without a cost drops the old cost; a balance
 * that moved with no quantity (a partial sale looks like that) drops both: they would give a wrong
 * average and result. Outside shares and ETFs the quantity doesn't show a new application, so a cost
 * only holds for the reading that brought it: a lost number is better than a gain that isn't there.
 */
function keepKnown<Row extends { quantity: number | null; bank_cost_cents: number | null; closed: boolean; value_cents: number; pluggy_type: string }>(
  row: Row, before: Existing | undefined,
): Row {
  if (!before || row.closed) return row;
  if (!row.quantity && row.value_cents > 0 && row.value_cents !== Number(before.value_cents)) return { ...row, quantity: null };
  const known = before.quantity === null ? null : Number(before.quantity);
  const same = !row.quantity || known === null || Math.abs(row.quantity - known) <= 1e-6;
  const tradable = row.pluggy_type === "EQUITY" || row.pluggy_type === "ETF";
  return { ...row, quantity: row.quantity || (known ?? row.quantity), bank_cost_cents: row.bank_cost_cents ?? (tradable && same ? before.bank_cost_cents : null) };
}
/** Listed with nothing in it: no units, no cost and nothing applied to add to any total. */
const withNothing = <Row extends object>(row: Row) => ({ ...row, quantity: null, bank_cost_cents: null, contributed_cents: 0 });
/** A position with money in it: only a redemption the bank also reports takes it to zero. */
const holds = (row: Existing | undefined): row is Existing => Boolean(row && !row.closed && Number(row.value_cents) > 0);

/**
 * Imports the connection's investments (position, terms and movements) into `investments` and
 * `investment_movements`, keyed by Pluggy's id so a repeat updates instead of duplicating, and
 * records on the connection whether it brings investments or must be reconnected once.
 * Never throws: investments must not stop the transactions sync that calls it. Movements are read
 * for a few investments per run (new ones first, then the longest unread), because one Worker
 * invocation has few subrequests; every investment comes around in the next syncs.
 */
export async function syncInvestments(
  db: SupabaseClient,
  pluggy: Pick<Pluggy, "investments" | "investmentTransactions" | "connector">,
  userId: string,
  item: PluggyItem,
  options: { maxMovementReads?: number } = {},
): Promise<{ status: InvestmentsStatus; imported: number; held?: number; error?: string }> {
  try {
    return await run(db, pluggy, userId, item, options.maxMovementReads ?? 6);
  } catch (failure) {
    console.error("pluggy investments", item.id, failure);
    // Best effort: the connection says it had an error reading investments (the status the app already knows).
    try {
      await db.from("pluggy_items").update({ investments_status: "error", investments_synced_at: new Date().toISOString() })
        .eq("item_id", item.id).eq("user_id", userId);
    } catch (marking) {
      console.error("pluggy investments status", item.id, marking);
    }
    return { status: "error", imported: 0, error: errorDetail(failure) };
  }
}

async function run(db: SupabaseClient, pluggy: Pick<Pluggy, "investments" | "investmentTransactions" | "connector">, userId: string, item: PluggyItem, maxReads: number) {
  const today = saoPauloDate(new Date().toISOString());
  const answer = await pluggy.investments(item.id).catch((failure) => {
    // 4xx: the connection has no investments product (or Pluggy refuses it); anything else is retried next sync.
    if (failure instanceof PluggyError && failure.status >= 400 && failure.status < 500 && failure.status !== 401 && failure.status !== 429) return [];
    throw failure;
  });
  // Paging that shifts between pages can repeat an investment; one upsert can't touch the same row twice.
  const list = [...new Map(answer.map((investment) => [investment.id, investment])).values()];
  const markItem = async (status: InvestmentsStatus) => {
    const saved = await db.from("pluggy_items").update({ investments_status: status, investments_synced_at: new Date().toISOString() })
      .eq("item_id", item.id).eq("user_id", userId);
    fail(saved.error);
    return status;
  };

  /** The connection was made without investments at a bank that has them: connecting it once more brings them. */
  const lacksInvestments = async () => {
    if (!Array.isArray(item.products) || item.products.includes("INVESTMENTS")) return false;
    const connector = await pluggy.connector(item.connector.id).catch(() => null);
    return Boolean(connector?.products?.includes("INVESTMENTS"));
  };

  if (!list.length) {
    // Empty: the connection brings none, or it was made without the investments product.
    return { status: await markItem(await lacksInvestments() ? "reconnect" : "none"), imported: 0 };
  }

  const existing = await db.from("investments")
    .select("id, external_id, contributed_cents, movements_synced_at, closed, value_cents, gross_cents, as_of, quantity, bank_silent_since, name, matures_on, asset_code, issued_on, bank_cost_cents, history_gap")
    .eq("user_id", userId).eq("pluggy_item_id", item.id);
  fail(existing.error);
  const known = new Map(((existing.data ?? []) as Existing[]).map((row) => [row.external_id, row]));

  // Gone from the list (sold, or moved). An empty answer never gets here, and neither does a
  // connection that is updating or failing: its list may be partial, and the next healthy sync decides.
  const healthy = item.status === "UPDATED" && (!item.executionStatus || item.executionStatus === "SUCCESS");
  const gone = [...known.values()].filter((row) => !row.closed && (
    (healthy && !list.some((investment) => investment.id === row.external_id))
    // Reported as withdrawn with no balance at all: there is no row to save, so it is decided like the gone ones.
    || list.some((investment) => investment.id === row.external_id && investment.status === "TOTAL_WITHDRAWAL"
      && (investment.balance ?? investment.amount ?? null) === null)));
  // Open positions of every connection: an id new here may be one of them, after connecting the bank again.
  type Open = Asset & { id: string; external_id: string; pluggy_item_id: string; institution: string; bank_silent_since: string | null };
  let open: Open[] = [];
  if (list.some((investment) => !known.has(investment.id))) {
    const found = await db.from("investments")
      .select("id, external_id, pluggy_item_id, institution, name, matures_on, asset_code, issued_on, quantity, value_cents, bank_silent_since")
      .eq("user_id", userId).eq("source", "pluggy").eq("closed", false);
    fail(found.error);
    open = ((found.data ?? []) as Open[]).filter((row) => Number(row.value_cents) > 0);
  }
  /** Ids another connection holds: the same position moving here, not a new one. */
  const elsewhere = new Set(open.map((row) => row.external_id));
  const isNew = (externalId: string) => !known.has(externalId) && !elsewhere.has(externalId);
  /** Held by another connection and sent here with nothing (an old one left behind): that one keeps it. */
  const leftBehind = new Set(list.filter((investment) => !known.has(investment.id) && elsewhere.has(investment.id)
    && (investment.status === "TOTAL_WITHDRAWAL" || (investment.balance ?? investment.amount ?? 0) === 0)).map((investment) => investment.id));
  /** New ids that may end up held are read last: never saved, they would stay first in the queue. */
  const mayWait = new Set(list.filter((investment) => isNew(investment.id)
    && open.some((row) => row.name === investment.name?.trim() && row.matures_on === day(investment.dueDate))).map((investment) => investment.id));
  /** Had money and the bank now says nothing or zero: it needs its movements to know why. */
  const emptied = new Set([
    ...gone.filter(holds).map((row) => row.external_id),
    ...list.filter((investment) => holds(known.get(investment.id))
      && (investment.status === "TOTAL_WITHDRAWAL" || (investment.balance ?? investment.amount) === 0)).map((investment) => investment.id),
  ]);

  // Movements: what was just emptied first, then new investments, then the ones read longest ago.
  const urgent = (id: string) => Number(emptied.has(id) && !known.get(id)?.bank_silent_since);
  const queue = [...new Set([
    ...list.filter((investment) => investment.status !== "TOTAL_WITHDRAWAL" || !known.get(investment.id)?.movements_synced_at)
      .map((investment) => investment.id).filter((id) => !leftBehind.has(id)),
    ...emptied,
  ])]
    .sort((a, b) => urgent(b) - urgent(a) || Number(mayWait.has(a)) - Number(mayWait.has(b))
      || (known.get(a)?.movements_synced_at ?? "").localeCompare(known.get(b)?.movements_synced_at ?? ""))
    .slice(0, maxReads);
  const movements = new Map<string, MappedMovement[]>();
  const listed = new Set(list.map((investment) => investment.id));
  /** Operations with units that this read can't save, by investment. */
  const unsaved = new Map<string, string[]>();
  const read: string[] = [];
  await Promise.all(queue.map(async (id) => {
    try {
      const transactions = await pluggy.investmentTransactions(id);
      movements.set(id, transactions.map(mapMovement).filter((movement) => movement !== null));
      const holes = transactions.filter(leavesGap).map((transaction) => transaction.id);
      // Only a position still listed and not holed yet has something to check: one request less on every sync.
      if (holes.length && listed.has(id) && !known.get(id)?.history_gap) unsaved.set(id, holes);
      read.push(id);
    } catch (failure) {
      if (failure instanceof PluggyError && failure.status >= 400 && failure.status < 500 && failure.status !== 401 && failure.status !== 429) {
        movements.set(id, []);
        read.push(id);
      } else console.error("pluggy investment transactions", id, failure);
    }
  }));
  // Withdrawals saved by earlier syncs count too: the bank may stop sending them along with the balance.
  type Saved = MappedMovement & { id: string; investment_id: string };
  const saved: Saved[] = [];
  const history: (Valuation & { investment_id: string })[] = [];
  if (emptied.size) {
    const emptiedIds = [...emptied].map((id) => known.get(id)!.id);
    // Around the last balance of each one, however long ago the bank stopped informing it.
    const balanceDays = [...emptied].map((id) => known.get(id)!.as_of).sort();
    const [withdrawals, valuations] = await Promise.all([
      db.from("investment_movements").select("id, investment_id, external_id, occurred_on, kind, amount_cents")
        .eq("user_id", userId).eq("kind", "withdrawal").in("investment_id", emptiedIds),
      db.from("investment_valuations").select("investment_id, snapshot_on, value_cents")
        .eq("user_id", userId).in("investment_id", emptiedIds)
        .gte("snapshot_on", addDays(balanceDays[0], -90)).lt("snapshot_on", addDays(balanceDays.at(-1)!, 1))
        .order("snapshot_on", { ascending: false }).limit(valuationLimit),
    ]);
    fail(withdrawals.error);
    fail(valuations.error);
    saved.push(...((withdrawals.data ?? []) as Saved[]).map((row) => ({ ...row, amount_cents: Number(row.amount_cents) })));
    history.push(...(valuations.data ?? []) as typeof history);
  }
  // A bad reread of an operation an earlier sync saved in full is not a hole.
  const gaps = new Set<string>();
  if (unsaved.size) {
    const stored = await db.from("investment_movements").select("external_id, quantity")
      .eq("user_id", userId).in("external_id", [...unsaved.values()].flat().filter(Boolean));
    fail(stored.error);
    const complete = new Set(((stored.data ?? []) as { external_id: string; quantity: number | string | null }[])
      .filter(({ quantity }) => Number(quantity) > 0).map(({ external_id }) => external_id));
    for (const [id, holes] of unsaved) if (holes.some((hole) => !complete.has(hole))) gaps.add(id);
  }
  const isRedeemed = (row: Existing) => {
    const all = [...saved.filter((movement) => movement.investment_id === row.id), ...(movements.get(row.external_id) ?? [])];
    // One per bank id; the ones typed by hand have none and all count.
    const unique = [...new Map(all.map((movement, at) => [movement.external_id ?? at, movement])).values()];
    const values = history.filter((entry) => entry.investment_id === row.id);
    // A full answer may have cut this one's older values off: without them, a withdrawal up to the
    // balance date can't be told apart from one already inside it, so it doesn't count.
    const cut = history.length === valuationLimit && !values.some((entry) => entry.snapshot_on < addDays(row.as_of, -5));
    return redeemed(row, cut ? unique.filter((movement) => movement.occurred_on > row.as_of) : unique, values);
  };

  const mapped = list.map((investment) => mapInvestment(investment, {
    userId, itemId: item.id, bankName: item.connector.name, today,
    contributedCents: appliedFrom(movements.get(investment.id) ?? []) ?? (known.has(investment.id) ? Number(known.get(investment.id)!.contributed_cents) : null),
  })).filter((row) => row !== null);

  // The same asset under a new id (transferred, re-created, or the bank connected again): the old
  // position leaves only when that is clear; in doubt the new one waits, so nothing counts twice.
  const fresh = mapped.filter((row) => isNew(row.external_id) && !row.closed && row.value_cents > 0);
  // A new id stands for an old one only right after the old one goes quiet, or when the bank stopped
  // informing everything the connection had (connected again). Later, next to positions still informed,
  // it takes the same quantity of a ticker or the same issue date.
  const informed = new Set(list.filter((investment) => investment.status !== "TOTAL_WITHDRAWAL"
    && (investment.balance ?? investment.amount ?? 0) > 0).map((investment) => investment.id));
  const allReplaced = healthy && ![...known.values()].some((row) => holds(row) && informed.has(row.external_id));
  /** Had money and this answer says nothing about it (in a partial one, maybe just not yet). */
  const quiet = [...known.values()].filter((row) => holds(row) && !informed.has(row.external_id));
  const matured = (row: Existing) => Boolean(row.matures_on && row.matures_on <= today);
  /** Takes (once) the new position that stands for `old`, unless more old ones claim it than there are to share. */
  const takeTwin = <T extends Asset>(old: T, stands: (old: Asset, row: Asset) => boolean, claimants: Set<T>) => {
    const twin = fresh.findIndex((row) => stands(old, row)
      && [...claimants].filter((other) => twinOf(other, row)).length <= fresh.filter((other) => twinOf(old, other)).length);
    if (twin >= 0) {
      fresh.splice(twin, 1);
      claimants.delete(old);
    }
    return twin >= 0;
  };
  const unexplained = new Set(quiet.filter((row) => !isRedeemed(row) && !matured(row)));
  const settled = new Map<string, boolean>();
  /** What takes a position that had money out of the portfolio: redemption, maturity or its replacement. */
  const isSettled = (row: Existing) => {
    const decided = settled.get(row.id);
    if (decided !== undefined) return decided;
    const justQuiet = !row.bank_silent_since || row.bank_silent_since >= addDays(today, -3);
    // Only a complete answer says what replaced what.
    const out = isRedeemed(row) || matured(row) || (healthy && (justQuiet || allReplaced
      ? takeTwin(row, twinOf, unexplained)
      : !listed.has(row.external_id) && takeTwin(row, certainTwin, unexplained)));
    settled.set(row.id, out);
    return out;
  };
  /** External ids of the old positions that leave in this run. */
  const left = new Set<string>();
  const rows = mapped.map((sentRow) => {
    const before = known.get(sentRow.external_id);
    // Once a hole, always one: the operation may leave Pluggy's window but is still missing here.
    const row = { ...keepKnown(sentRow, before), history_gap: before?.history_gap || gaps.has(sentRow.external_id) || null };
    // A position that already left (a redemption the user confirmed, say) doesn't come back empty.
    if (!holds(before) || row.value_cents > 0) {
      const closed = row.closed || (before?.closed === true && row.value_cents === 0);
      return { ...(row.value_cents > 0 || closed ? row : withNothing(row)), closed, bank_silent_since: null };
    }
    const sent = list.find((investment) => investment.id === row.external_id)!;
    // Withdrawn in full but still carrying a balance: only the redemption itself takes it out.
    const explained = (sent.balance ?? sent.amount ?? 0) > 0 ? isRedeemed(before) : isSettled(before);
    if (explained) {
      left.add(row.external_id);
      return { ...(row.closed ? row : withNothing(row)), bank_silent_since: null };
    }
    // Nothing to explain it: the last value stays, marked with the day the bank stopped informing.
    return {
      ...row, value_cents: before.value_cents, gross_cents: before.gross_cents, as_of: before.as_of, quantity: before.quantity,
      bank_cost_cents: row.bank_cost_cents ?? before.bank_cost_cents,
      closed: false, bank_silent_since: before.bank_silent_since ?? today,
    };
  });
  // Leaves the portfolio (the history stays) when it held nothing or something explains it; otherwise it is only marked.
  const leaving = gone.filter((row) => !holds(row) || isSettled(row));
  for (const row of leaving) left.add(row.external_id);

  // The bank connected again as another connection: what the old one stopped informing moved here.
  const others = open.filter((row) => row.pluggy_item_id !== item.id && !listed.has(row.external_id));
  // Only from a connection that informs nothing anymore.
  const alive = new Set(others.filter((row) => !row.bank_silent_since).map((row) => row.pluggy_item_id));
  const dead = new Set(others.filter((row) => !alive.has(row.pluggy_item_id)));
  const moved = [...dead].filter((row) => takeTwin(row, twinOf, dead));

  // What may still be an asset already counted: a quiet position here, or one of a connection that
  // stopped informing something or asks to be connected again. Its lookalike is not saved yet (Pluggy
  // sends it again in every sync) and nothing is closed because of it.
  const doubtful: Asset[] = quiet.filter((row) => !left.has(row.external_id));
  if (fresh.length && others.length) {
    const links = await db.from("pluggy_items").select("item_id, status").eq("user_id", userId);
    fail(links.error);
    const suspect = new Set([
      ...((links.data ?? []) as { item_id: string; status: string | null }[])
        .filter((link) => /error|waiting|login|outdated/i.test(link.status ?? "")).map((link) => link.item_id),
      ...others.filter((row) => row.bank_silent_since).map((row) => row.pluggy_item_id),
    ]);
    doubtful.push(...others.filter((row) => suspect.has(row.pluggy_item_id) && !moved.includes(row)));
  }
  const waiting = fresh.filter((row) => doubtful.some((old) => lookalike(old, row)));
  const held = new Set(waiting.map((row) => row.external_id));
  const kept = rows.filter((row) => !held.has(row.external_id) && !leftBehind.has(row.external_id));

  // Old out before new in: a failure in between leaves a gap the next sync fills, never both counted.
  const closing = [...leaving, ...moved].map((row) => row.id);
  if (closing.length) {
    const closed = await db.from("investments")
      .update({ closed: true, value_cents: 0, gross_cents: 0, as_of: today, bank_silent_since: null, synced_at: new Date().toISOString() })
      .eq("user_id", userId).in("id", closing);
    fail(closed.error);
  }
  const ids = new Map([...known].map(([externalId, row]) => [externalId, row.id]));
  for (let i = 0; i < kept.length; i += 200) {
    const upserted = await db.from("investments").upsert(kept.slice(i, i + 200), { onConflict: "user_id,external_id" }).select("id, external_id");
    fail(upserted.error);
    for (const { id, external_id } of (upserted.data ?? []) as { id: string; external_id: string }[]) ids.set(external_id, id);
  }
  // A partial answer that brought the lookalike of a position it left out: that one is marked too, so
  // it shows even if the connection never completes.
  const unheard = healthy ? [] : quiet.filter((old) => !listed.has(old.external_id) && waiting.some((row) => lookalike(old, row)));
  const silent = [...gone.filter((row) => !leaving.includes(row)), ...unheard].filter((row) => !row.bank_silent_since);
  if (silent.length) {
    const marked = await db.from("investments").update({ bank_silent_since: today })
      .eq("user_id", userId).in("id", silent.map((row) => row.id));
    fail(marked.error);
  }

  const movementRows = [...new Map([...movements].flatMap(([externalId, mapped]) => {
    const investmentId = ids.get(externalId);
    return investmentId
      ? mapped.map((movement) => [movement.external_id, { ...movement, user_id: userId, investment_id: investmentId, source: "pluggy" as const }] as const)
      : [];
  })).values()];
  for (let i = 0; i < movementRows.length; i += 500) {
    const saved = await db.from("investment_movements").upsert(movementRows.slice(i, i + 500), { onConflict: "user_id,external_id" });
    fail(saved.error);
  }
  const readIds = read.map((externalId) => ids.get(externalId)).filter((id): id is string => Boolean(id));
  if (readIds.length) {
    const stamped = await db.from("investments").update({ movements_synced_at: new Date().toISOString() }).eq("user_id", userId).in("id", readIds);
    fail(stamped.error);
  }
  // Everything it still lists came without a balance and it doesn't collect investments: connect it again.
  return {
    status: await markItem(!informed.size && await lacksInvestments() ? "reconnect" : "synced"),
    imported: kept.length,
    ...(held.size && { held: held.size }),
  };
}
