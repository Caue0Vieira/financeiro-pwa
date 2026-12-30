/**
 * The newest page of the list behind the bell, kept on this device to be read without internet.
 * Same rules as the last panel (lastPanel.ts): of one account, only read back for that account, and
 * deleted on sign-out and when another account shows up.
 */
import type { AppNotice } from "../contracts";
import { noticePage } from "./notices.ts";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const lastNoticesKey = "cintila-ultimos-avisos";

/** Changes with the code in a build: a list saved by another version is not read back. */
const appVersion = import.meta.url;

export function readLastNotices(store: Store | null | undefined, owner: string): AppNotice[] | null {
  if (!store) return null;
  try {
    const raw = store.getItem(lastNoticesKey);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { version?: string; owner?: string; items?: AppNotice[] };
    if (saved.owner === owner && saved.version === appVersion && Array.isArray(saved.items)) return saved.items;
  } catch {
    // Unreadable: deleted below.
  }
  forgetLastNotices(store);
  return null;
}

/** Best effort: without room on the device, the list just needs the internet. */
export function saveLastNotices(store: Store | null | undefined, owner: string, items: AppNotice[]) {
  if (!store) return;
  try {
    store.setItem(lastNoticesKey, JSON.stringify({ version: appVersion, owner, items: items.slice(0, noticePage) }));
  } catch {
    forgetLastNotices(store);
  }
}

export function forgetLastNotices(store: Store | null | undefined) {
  try {
    store?.removeItem(lastNoticesKey);
  } catch {
    // Storage blocked (private mode): nothing was kept.
  }
}
