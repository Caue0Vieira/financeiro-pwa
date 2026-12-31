import type { SupabaseClient } from "@supabase/supabase-js";
import { isAdmin } from "./account.ts";
import { PluggyError, type Pluggy } from "./pluggy.ts";

/**
 * Temporary, one-off and read-only: whether the bank says money is set aside (savings pots) or
 * invested by itself in the owner's accounts, and whether `balance` already counts it. One GET of
 * the accounts per connection, no change there or in the app. Writes only yes/no, comparisons and
 * counts to notification_log (kind "diag_cofrinho"), which no signed-in user can read: never ids,
 * names, amounts or answers. Runs at most once: a start row is written before anything else, so a
 * failure never repeats it. Remove this file and its call once the result was read.
 */
const kind = "diag_cofrinho";
/** With every request refused and retried once (401), six connections still fit in one invocation. */
const maxConnections = 6;

/**
 * Odd hours in São Paulo send the notices, so the bank sync never loses its turn. Not 9h and 19h,
 * when the notice lists go first, nor 21h, the day's last run for most notices.
 */
export const potsReadingHour = (hour: number) => hour % 2 === 1 && ![9, 19, 21].includes(hour);

/** What is read of an account; everything is optional, since this is here to find out what comes. */
type Read = {
  type?: unknown;
  subtype?: unknown;
  balance?: unknown;
  bankData?: {
    closingBalance?: unknown;
    automaticallyInvestedBalance?: unknown;
    hasReservedBalance?: unknown;
    reservedBalances?: unknown;
  } | null;
};

const cents = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) : null);
const yesNo = (value: unknown) => (value === true ? "sim" : value === false ? "nao" : "-");
const subtype = (value: unknown) => (value === "CHECKING_ACCOUNT" || value === "SAVINGS_ACCOUNT" ? value : "OUTRO");
/** How the balance stands against an amount, when there is something to compare. */
const against = (balance: number | null, amount: number | null) =>
  balance === null || !amount || amount < 0 ? "-" : balance < amount ? "menor" : balance === amount ? "igual" : "maior";

/** The sum of one reservation's amounts, or null when the bank sent none. */
function reservedCents(entry: unknown) {
  const amounts = (entry as { availableAmounts?: unknown } | null)?.availableAmounts;
  if (!Array.isArray(amounts)) return null;
  const values = amounts.map((item) => cents((item as { amount?: unknown } | null)?.amount)).filter((value) => value !== null);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}

/** One account as words: never the amounts themselves. */
export function potsLine(account: Read) {
  const data = account.bankData;
  const balance = cents(account.balance);
  const closing = cents(data?.closingBalance);
  const invested = cents(data?.automaticallyInvestedBalance);
  const entries = Array.isArray(data?.reservedBalances) ? data.reservedBalances.map(reservedCents) : null;
  const reserved = entries?.reduce<number>((sum, value) => sum + (value ?? 0), 0) ?? null;
  // What the accounting balance (closingBalance) has beyond `balance` tells what `balance` left out.
  const beyond = closing === null || balance === null ? null : closing - balance;
  const closingIs = beyond === null ? "-" : beyond === 0 ? "igual"
    : beyond === invested ? "mais_aplicado" : beyond === reserved ? "mais_reserva"
    : beyond === (invested ?? 0) + (reserved ?? 0) ? "mais_ambos" : "outro";
  /** "sim" or "nao" only when the numbers settle it; "incerto" otherwise. */
  const counted = (amount: number | null, leftOut: string) => {
    const compared = against(balance, amount);
    if (compared === "-") return "-";
    if (compared === "menor" || closingIs === leftOut || closingIs === "mais_ambos") return "nao";
    return compared === "igual" ? "sim" : "incerto";
  };
  return [
    `tipo=${subtype(account.subtype)}`,
    `dados=${data ? "sim" : "nao"}`,
    `reserva=${yesNo(data?.hasReservedBalance)}`,
    `reservas=${entries?.length ?? "-"}`,
    `com_valor=${entries ? entries.filter((value) => value !== null && value > 0).length : "-"}`,
    `aplicado=${invested === null ? "-" : invested > 0 ? "sim" : "nao"}`,
    `saldo_x_aplicado=${against(balance, invested)}`,
    `saldo_x_reserva=${against(balance, reserved)}`,
    `fechamento=${closingIs}`,
    `inclui_aplicado=${counted(invested, "mais_aplicado")}`,
    `inclui_reserva=${counted(reserved, "mais_reserva")}`,
  ].join(" ");
}

/** The HTTP code, or the kind of error when there was no answer: never its message. */
const problem = (failure: unknown) => (failure instanceof PluggyError ? String(failure.status) : failure instanceof Error && /^[A-Za-z]{2,40}$/.test(failure.name) ? failure.name : "erro");

/** notification_log.ref holds up to 200 characters: longer lines are split, and all numbered in order. */
function chunks(lines: string[], after: number) {
  const pieces = lines.flatMap((line) => line.match(/.{1,180}/g) ?? []);
  return pieces.map((piece, index) => `${String(after + index + 1).padStart(3, "0")} ${piece}`);
}

/**
 * Reads the owner's accounts once (ADMIN_EMAILS). Returns true when it ran, so the cron spends
 * that invocation's subrequests only on it.
 */
export async function readPotsOnce(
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
  const items = await db.from("pluggy_items").select("item_id, own_app").eq("user_id", owner.id).order("created_at").limit(maxConnections);
  if (items.error || !items.data.length) return false;
  const row = (ref: string) => ({ user_id: owner.id, kind, ref });
  // Written first: without it nothing is read and the cron follows its normal schedule.
  const started = await db.from("notification_log").insert(row("000 inicio"));
  if (started.error) return false;
  let written = 0;
  for (const [index, item] of items.data.entries()) {
    const tag = `conexao${index + 1}`;
    let lines: string[];
    try {
      const pluggy = await appFor(owner.id, Boolean(item.own_app));
      const accounts = ((await pluggy.accounts(item.item_id as string)) as Read[]).filter((account) => account.type === "BANK");
      lines = [`${tag} contas=${accounts.length}`, ...accounts.map((account, n) => `${tag} conta${n + 1} ${potsLine(account)}`)];
    } catch (failure) {
      lines = [`${tag} falha=${problem(failure)}`];
    }
    // Saved after each connection: if the invocation is cut, what was read stays.
    const rows = chunks(lines, written);
    written += rows.length;
    const saved = await db.from("notification_log").insert(rows.map(row));
    if (saved.error) console.error("pots reading", saved.error.code);
  }
  return true;
}
