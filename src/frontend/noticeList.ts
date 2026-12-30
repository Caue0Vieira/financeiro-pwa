/**
 * The list behind the bell: how the notices are grouped, labelled and kept up to date.
 * Pure functions, so they can be tested without a browser.
 */
import type { AppNotice } from "../contracts";
import { idsOf } from "../backend/noticeGroups.ts";
import { addDays, dayInSaoPaulo } from "../date.ts";

/** Days the list opens on; the older ones come with "Ver mais". */
export const recentDays = 7;
/** How many more each "Ver mais" shows. */
export const moreStep = 20;

export type NoticeGroup = { title: string; items: AppNotice[] };

const firstRecentDay = (today: string) => addDays(today, 1 - recentDays);

/** Hoje, Ontem, Esta semana and Antes, in the order the list came (newest first). */
export function groupNotices(items: AppNotice[], today: string): NoticeGroup[] {
  const groups: NoticeGroup[] = [];
  for (const item of items) {
    const day = dayInSaoPaulo(item.createdAt);
    const title = day >= today ? "Hoje" : day === addDays(today, -1) ? "Ontem" : day >= firstRecentDay(today) ? "Esta semana" : "Antes";
    const group = groups.find((known) => known.title === title);
    if (group) group.items.push(item);
    else groups.push({ title, items: [item] });
  }
  return groups;
}

const hour = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const weekday = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", weekday: "long" });

/** The hour today and yesterday, the day of the week in the last days, "dd/mm" before that. */
export function noticeTime(createdAt: string, today: string) {
  const day = dayInSaoPaulo(createdAt);
  if (day >= addDays(today, -1)) return hour.format(new Date(createdAt));
  if (day >= firstRecentDay(today)) return weekday.format(new Date(`${day}T12:00:00Z`)).replace("-feira", "");
  return `${day.slice(8)}/${day.slice(5, 7)}`;
}

type Look = { icon: "receipt" | "card" | "cart" | "budget" | "calendar" | "repeat" | "chart" | "coins" | "bank" | "bell"; tone?: "warn" | "bad" | "calm" };
const looks: Record<AppNotice["kind"], Look> = {
  bill_due: { icon: "receipt", tone: "warn" },
  invoice_closing: { icon: "card", tone: "warn" },
  large_expense: { icon: "cart", tone: "calm" },
  budget: { icon: "budget", tone: "warn" },
  monthly_summary: { icon: "calendar" },
  subscription: { icon: "repeat", tone: "calm" },
  investment_maturity: { icon: "chart" },
  investment_silent: { icon: "chart", tone: "warn" },
  contribution_day: { icon: "coins" },
  bank_stopped: { icon: "bank", tone: "bad" },
};

/** Icon and colour of a notice; a kind this version does not know yet gets the bell. */
export function noticeLook({ kind, title }: Pick<AppNotice, "kind" | "title">): Look {
  if (kind === "budget" && /ultrapassado/i.test(title)) return { icon: "budget", tone: "bad" };
  return looks[kind] ?? { icon: "bell", tone: "calm" };
}

/** The number on the bell; nothing when all is read. */
export const badgeText = (unread: number) => (unread <= 0 ? "" : unread > 9 ? "9+" : String(unread));
export const bellLabel = (unread: number) =>
  unread <= 0 ? "Notificações" : `Notificações, ${unread} não ${unread === 1 ? "lida" : "lidas"}`;

/**
 * The newest page read again over what is in hand: older notices already loaded stay, as long as the
 * two still meet (otherwise there would be a hole between them). A notice read here stays read, even
 * if the server had not saved it yet when it answered.
 */
export function mergeNewest(current: AppNotice[], page: AppNotice[]): { items: AppNotice[]; keptOlder: boolean } {
  const readHere = new Set(current.filter(({ read }) => read).flatMap(idsOf));
  const items = page.map((item) => (!item.read && idsOf(item).every((id) => readHere.has(id)) ? { ...item, read: true } : item));
  const last = page.at(-1);
  const meets = last ? current.findIndex(({ id }) => id === last.id) : -1;
  // A notice of several rows that gained one is on the page under its newest: the one in hand goes.
  const older = meets < 0 ? [] : appendOlder(page, current.slice(meets + 1)).slice(page.length);
  return { items: [...items, ...older], keptOlder: older.length > 0 };
}

/** The next page after what is in hand, without repeating anything. */
export function appendOlder(current: AppNotice[], page: AppNotice[]): AppNotice[] {
  const known = new Set(current.flatMap(idsOf));
  return [...current, ...page.filter(({ id }) => !known.has(id))];
}

/**
 * Touching a notice: goes where it leads and marks it read. When this version of the app does not know
 * the place (a kind that came later), it stays in the list, unread.
 */
export function touchNotice(item: AppNotice, act: {
  /** False when the place is not known. */
  open: (url: string) => boolean;
  markRead: (item: AppNotice) => Promise<void>;
  unknown: () => void;
}) {
  if (!act.open(item.url)) return act.unknown();
  // Going there does not wait for it; if it fails, the notice is unread again.
  void act.markRead(item).catch(() => {});
}

/** Sets `read` on the given notices (or on all of them). */
export const withRead = (items: AppNotice[], ids: ReadonlySet<string>, read: boolean) =>
  items.map((item) => (ids.has(item.id) && item.read !== read ? { ...item, read } : item));

/** How many show at first: the last days. When nothing is that recent, the latest ones. */
export function firstShown(items: AppNotice[], today: string) {
  const recent = items.filter(({ createdAt }) => dayInSaoPaulo(createdAt) >= firstRecentDay(today)).length;
  return recent || Math.min(items.length, moreStep);
}
