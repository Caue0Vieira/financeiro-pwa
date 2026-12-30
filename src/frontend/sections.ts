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
