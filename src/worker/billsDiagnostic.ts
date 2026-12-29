import type { SupabaseClient } from "@supabase/supabase-js";
import { invoiceMonthOf } from "../date.ts";
import { isAdmin } from "./account.ts";
import { saoPauloDate, type PluggyAccount, type PluggyTransaction } from "./mapping.ts";
import type { Pluggy, PluggyBill, PluggyItem } from "./pluggy.ts";

/**
 * Temporary, one-off and read-only: finds out what the owner's banks send about card invoices
 * (/bills, billId on purchases, finance charges). Writes only counts and filled/empty flags to
 * notification_log (kind "diag_faturas"), which no signed-in user can read: no amounts, dates,
 * descriptions or names. Runs at most once, from the cron (a start row is written before anything
 * else, so a failure or the subrequest limit never repeats it); delete those rows to run it again.
 */
const kind = "diag_faturas";

const tally = (values: (string | null | undefined)[]) => {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  // Enum-like values only (e.g. PAGAMENTO_FATURA, IOF): anything else is not echoed.
  return [...counts].map(([key, count]) => `${/^[A-Z_]{2,60}$/.test(key) ? key : "OUTRO"}=${count}`).sort().join(",") || "-";
};

const filled = (value: unknown) => (value === null || value === undefined || value === "" ? "nao" : "sim");

/** How many purchases with a known bill land in that bill's month, for the best single closing day. */
function bestAgreement(purchases: PluggyTransaction[], bills: PluggyBill[], dueDay: number | null) {
  const month = new Map(bills.map((bill) => [bill.id, saoPauloDate(bill.dueDate).slice(0, 7)]));
  // Each date is converted once: the free plan gives the cron little CPU time.
  const linked = purchases.flatMap((tx) => {
    const target = month.get(tx.creditCardMetadata?.billId ?? "");
    return target ? [{ date: saoPauloDate(tx.date), target }] : [];
  });
  if (!linked.length || !dueDay) return `0/${linked.length}`;
  let best = 0;
  for (let closing = 1; closing <= 31; closing++) {
    const hits = linked.filter((tx) => invoiceMonthOf(tx.date, closing, dueDay) === tx.target).length;
    if (hits > best) best = hits;
  }
  return `${best}/${linked.length}`;
}

function cardLines(tag: string, account: PluggyAccount, transactions: PluggyTransaction[], bills: PluggyBill[] | string, today: string) {
  const pending = transactions.filter((tx) => tx.status === "PENDING");
  const lines = [
    `${tag} fechamentoDoBanco=${filled(account.creditData?.balanceCloseDate)} vencimentoDoBanco=${filled(account.creditData?.balanceDueDate)}`,
    `${tag} compras365=${transactions.length} comBillId=${transactions.filter((tx) => tx.creditCardMetadata?.billId).length}`
    + ` pendentes=${pending.length} pendentesComBillId=${pending.filter((tx) => tx.creditCardMetadata?.billId).length}`
    + ` parceladas=${transactions.filter((tx) => (tx.creditCardMetadata?.totalInstallments ?? 1) > 1).length}`
    + ` futuras=${transactions.filter((tx) => saoPauloDate(tx.date) > today).length}`
    + ` comDataDaCompra=${transactions.filter((tx) => tx.creditCardMetadata?.purchaseDate).length}`,
    `${tag} tiposDeOperacao ${tally(transactions.map((tx) => tx.operationType))}`,
  ];
  if (typeof bills === "string") return [...lines, `${tag} faturas erro=${bills}`];
  const dueDays = bills.map((bill) => Number(saoPauloDate(bill.dueDate).slice(8, 10)));
  const dueDay = account.creditData?.balanceDueDate
    ? Number(saoPauloDate(account.creditData.balanceDueDate).slice(8, 10))
    : dueDays[0] ?? null;
  return [
    ...lines,
    `${tag} faturas=${bills.length} comFechamento=${bills.filter((bill) => bill.billClosingDate).length}`
    + ` comMinimo=${bills.filter((bill) => bill.minimumPaymentAmount != null).length}`
    + ` comEncargos=${bills.filter((bill) => bill.financeCharges?.length).length}`
    + ` comPagamentos=${bills.filter((bill) => bill.payments?.length).length}`
    + ` abertas=${bills.filter((bill) => saoPauloDate(bill.dueDate) > today).length}`
    + ` mesmoDiaDeVencimento=${dueDays.filter((day) => day === dueDay).length}`,
    `${tag} encargos ${tally(bills.flatMap((bill) => (bill.financeCharges ?? []).map((charge) => charge.type)))}`,
    `${tag} pagamentos ${tally(bills.flatMap((bill) => (bill.payments ?? []).map((payment) => payment.valueType)))}`,
    `${tag} comprasNaFaturaPeloMelhorDia=${bestAgreement(transactions, bills, dueDay)}`,
  ];
}

const problem = (failure: unknown) =>
  String((failure as { status?: number }).status ?? (failure instanceof Error ? failure.name : "erro"));

function itemLine(tag: string, item: PluggyItem) {
  const detail = Object.entries(item.statusDetail ?? {})
    .map(([product, state]) => `${product.replace(/[^a-zA-Z]/g, "")}=${state?.isUpdated === false ? "nao" : state ? "sim" : "-"}`).join(",");
  return `${tag} execucao=${/^[A-Z_]{2,40}$/.test(item.executionStatus ?? "") ? item.executionStatus : "-"}`
    + ` atualizadoPeloBanco=${filled(item.lastUpdatedAt)} produtos ${detail || "-"}`;
}

async function inspect(pluggy: Pluggy, bank: number, itemId: string, today: string) {
  const lines: string[] = [];
  const [item, accounts] = await Promise.all([pluggy.item(itemId), pluggy.accounts(itemId)]);
  lines.push(itemLine(`banco${bank}`, item));
  const dateFrom = new Date(Date.now() - 365 * 86_400_000).toISOString().slice(0, 10);
  let cards = 0;
  let others = 0;
  for (const account of accounts) {
    const credit = account.type === "CREDIT";
    const tag = `banco${bank} ${credit ? `cartao${++cards}` : `conta${++others}`}`;
    const transactions = await pluggy.transactions(account.id, { dateFrom });
    if (!credit) {
      lines.push(`${tag} lancamentos365=${transactions.length} tiposDeOperacao ${tally(transactions.map((tx) => tx.operationType))}`);
      continue;
    }
    const bills = await pluggy.bills(account.id).catch(problem);
    lines.push(...cardLines(tag, account, transactions, bills, today));
  }
  return lines;
}

/** notification_log.ref holds up to 200 characters: longer lines are split and numbered in order. */
export function chunks(lines: string[], after = 0) {
  const rows: string[] = [];
  for (const line of lines) {
    for (let at = 0; at < line.length || at === 0; at += 180) {
      rows.push(`${String(after + rows.length + 1).padStart(3, "0")} ${line.slice(at, at + 180)}`);
    }
  }
  return rows;
}

/**
 * Runs the diagnostic once for the owner (ADMIN_EMAILS). Returns true when it ran, so the cron
 * spends that invocation's subrequests only on it.
 */
export async function billsDiagnostic(
  db: SupabaseClient,
  adminEmails: string | undefined,
  appFor: (userId: string, own: boolean) => Promise<Pluggy>,
) {
  if (!adminEmails) return false;
  const done = await db.from("notification_log").select("ref", { count: "exact", head: true }).eq("kind", kind);
  if (done.error || done.count) return false;
  const users = await db.auth.admin.listUsers({ page: 1, perPage: 100 });
  if (users.error) return false;
  const owner = users.data.users.find((user) => isAdmin(user.email, adminEmails));
  if (!owner) return false;
  const items = await db.from("pluggy_items").select("item_id, own_app").eq("user_id", owner.id).order("created_at").limit(5);
  if (items.error) return false;
  const row = (ref: string) => ({ user_id: owner.id, kind, ref });
  // Written first: without it the diagnostic doesn't run and the cron follows its normal schedule.
  const started = await db.from("notification_log").insert(row("000 inicio"));
  if (started.error) {
    console.error("bills diagnostic start", started.error.message);
    return false;
  }
  const today = saoPauloDate(new Date().toISOString());
  // Saved after each connection: if the invocation is cut (CPU or subrequest limit), what was read stays.
  let written = 0;
  const save = async (lines: string[]) => {
    const rows = chunks(lines, written);
    written += rows.length;
    const saved = await db.from("notification_log").insert(rows.map(row));
    if (saved.error) console.error("bills diagnostic", saved.error.message);
  };
  const lines = [`diagnostico conexoes=${items.data.length}`];
  for (const [index, item] of items.data.entries()) {
    try {
      const pluggy = await appFor(owner.id, Boolean(item.own_app));
      lines.push(...await inspect(pluggy, index + 1, item.item_id as string, today));
    } catch (failure) {
      lines.push(`banco${index + 1} erro=${problem(failure)}`);
    }
    await save(lines.splice(0));
  }
  if (lines.length) await save(lines);
  return true;
}
