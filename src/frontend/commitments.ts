import type { Dashboard, DetectedSubscription, Entry, Recurrence } from "../contracts.ts";
import { shiftMonth } from "../date.ts";
import { sameBill } from "../detected.ts";
import { invoicesSummary } from "./invoiceAmounts.ts";

/**
 * With a bank connected the app finds the bills by itself: typing one stays possible, out of the way.
 */
export const bankConnected = (data: Pick<Dashboard, "accounts" | "cards"> & { banks?: unknown[] }) =>
  Boolean(data.banks?.length) || data.accounts.some((account) => account.balance !== undefined) || data.cards.some((card) => card.connected);

/** Subscriptions are recurring expenses in the "Assinaturas" category, the same one merchants and imports use. */
export const SUBSCRIPTION_CATEGORY = "Assinaturas";
export const isSubscription = (category: string) =>
  category.trim().toLocaleLowerCase("pt-BR") === SUBSCRIPTION_CATEGORY.toLocaleLowerCase("pt-BR");

/**
 * What the subscriptions screen lists as running, the same the bills count: the typed ones and, of
 * those found at the bank, the ones no typed bill covers (never twice). A yearly plan paid in
 * installments is listed only there: the bills show its installments.
 */
export function listedSubscriptions(
  found: DetectedSubscription[],
  rules: Recurrence[],
  counted: string[] | undefined,
  month: string,
) {
  const running = rules.filter((rule) => !rule.detected && (!rule.endMonth || rule.endMonth >= month));
  return {
    typed: running.filter((rule) => rule.kind === "expense" && isSubscription(rule.category)),
    found: found.filter((item) => (item.status === "suggested" || item.status === "confirmed")
      // The bills already say which ones they count; without them (and for yearly plans) the names say it.
      && (counted && !item.installments ? counted.includes(item.key) : !running.some((rule) => sameBill(rule, {
        name: item.name, kind: "expense", amount: item.amount, day: Number(item.lastDate.slice(8, 10)), category: SUBSCRIPTION_CATEGORY,
      }) === "same"))),
  };
}

const isOutflow = (entry: Entry) => entry.kind === "expense" || entry.kind === "refund";

type RecurringGroup = "fixed" | "subscriptions" | "income";

export interface RecurringItem {
  rule: Recurrence;
  /** This month's occurrence while it is still planned; absent once it was paid or received. */
  pending?: Entry;
  /** False when the rule only starts in a later month. */
  started: boolean;
}

/** Recurring rules still running in `month`, split into fixed bills, subscriptions and income. */
export function recurringGroups(data: Pick<Dashboard, "recurrences" | "upcoming">, month: string) {
  const groups: Record<RecurringGroup, RecurringItem[]> = { fixed: [], subscriptions: [], income: [] };
  for (const rule of data.recurrences) {
    if (rule.endMonth && rule.endMonth < month) continue;
    const group: RecurringGroup =
      rule.kind === "income" ? "income" : isSubscription(rule.category) ? "subscriptions" : "fixed";
    groups[group].push({
      rule,
      pending: data.upcoming.find((entry) => entry.recurrenceId === rule.id),
      started: rule.startMonth <= month,
    });
  }
  for (const items of Object.values(groups)) items.sort((a, b) => a.rule.day - b.rule.day);
  return groups;
}

/** What is listed as coming up: an income with nothing left to receive only shows in the fixed ones. */
export const dueSoon = (upcoming: Entry[]) => upcoming.filter((entry) => entry.amount !== 0);

/** Monthly cost of the rules already running in the month (positive cents). */
export const monthlyTotal = (items: RecurringItem[]) =>
  items.reduce((sum, { rule, started }) => sum + (started ? Math.abs(rule.amount) : 0), 0);

export interface InstallmentPlan {
  entry: Entry;
  number: number;
  count: number;
  /** This month's installment (positive cents). */
  amount: number;
  /** Installments after this month's one, and what they add up to. */
  left: number;
  leftAmount: number;
  lastMonth: string;
}

/** One plan per purchase: each month holds a single installment of it, so this month's entry is enough. */
/**
 * The bills screen has no row at all this month: nothing pending, paid or billed. Only then does
 * the empty-box scene show; a paid bill that is still listed keeps just the "nothing pending" text.
 */
export function nothingListed(data: Pick<Dashboard, "recurrences" | "upcoming" | "installments" | "invoices">, month: string) {
  const { fixed, subscriptions, income } = recurringGroups(data, month);
  return ![...fixed, ...subscriptions, ...income].some((item) => item.started)
    && !installmentPlans(data.installments).length
    && !oneOffEntries(data.upcoming).length
    && !data.invoices.length
    // Other card purchases only show as a count inside the invoices section.
    && !data.upcoming.some((entry) => entry.cardId && !entry.installmentCount && !entry.recurrenceId);
}

export function installmentPlans(installments: Entry[]): InstallmentPlan[] {
  return installments
    .filter((entry) => entry.installmentCount && entry.installmentNumber)
    .map((entry) => {
      const count = entry.installmentCount!;
      const number = Math.min(entry.installmentNumber!, count);
      const amount = Math.abs(entry.amount);
      const left = count - number;
      const month = (entry.invoiceMonth ?? entry.date).slice(0, 7);
      return { entry, number, count, amount, left, leftAmount: left * amount, lastMonth: shiftMonth(month, left) };
    })
    .sort((a, b) => a.left - b.left || b.amount - a.amount);
}

export interface MonthBreakdown {
  fixed: number;
  subscriptions: number;
  oneOff: number;
  invoices: number;
}

/** Splits what is still to pay in the month (the same total as `toPay`) by kind of commitment. */
export function monthBreakdown(data: Pick<Dashboard, "upcoming" | "invoices">): MonthBreakdown {
  const parts: MonthBreakdown = { fixed: 0, subscriptions: 0, oneOff: 0, invoices: 0 };
  for (const entry of data.upcoming) {
    if (entry.cardId || !isOutflow(entry)) continue;
    const part = !entry.recurrenceId ? "oneOff" : isSubscription(entry.category) ? "subscriptions" : "fixed";
    parts[part] -= entry.amount;
  }
  parts.invoices = invoicesSummary(data.invoices).left;
  return parts;
}

/** Planned entries that happen once: not part of a rule, a card invoice or an installment plan. */
export const oneOffEntries = (upcoming: Entry[]) =>
  upcoming
    .filter((entry) => !entry.cardId && !entry.recurrenceId && !entry.installmentCount)
    .sort((a, b) => a.date.localeCompare(b.date));
