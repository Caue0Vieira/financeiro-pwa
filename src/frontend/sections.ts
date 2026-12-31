import type { Page } from "./types";

/** The tab a screen opened from another one still belongs to. */
export const tabOf = (page: Page): Page =>
  page === "notifications" ? "home" : page.startsWith("settings-") ? "profile" : page;

/** The same for the side menu, which has more items than the tab bar. */
export function sectionOf(page: Page): Page {
  if (page === "commitment-detail") return "commitments";
  if (page === "networth") return "home";
  if (page === "bill") return "cards";
  if (page === "review" || page === "stores" || page === "charges" || page === "installments") return "analytics";
  return tabOf(page);
}

/** The link that opens a screen again (the reload of an update), or the section of one that has no link. */
export function screenLink(page: Page, linkable: Page[], extra?: { bill?: { cardId: string; month: string }; summaries?: boolean }): string {
  if (page === "bill" && extra?.bill) {
    return `/?${new URLSearchParams({ abrir: "commitments", cartao: extra.bill.cardId, mes: extra.bill.month })}`;
  }
  const target = [page, sectionOf(page)].find((candidate) => linkable.includes(candidate)) ?? "home";
  if (target === "home") return "/";
  return `/?abrir=${target}${target === "analytics" && extra?.summaries ? "&aba=resumos" : ""}`;
}
