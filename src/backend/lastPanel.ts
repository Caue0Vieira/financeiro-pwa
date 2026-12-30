/**
 * The last panel, kept on this device so the app can show it at once on the next opening (and
 * without internet). One panel, of one account: it carries the owner's id, is only read back for
 * that id, and is deleted on sign-out and when another account shows up.
 */
import type { Dashboard } from "../contracts";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const lastPanelKey = "cintila-ultimo-painel";

/**
 * In a build this file's address carries a hash of the code, so a panel saved by another version
 * of the app (with other fields) is never read back.
 */
const appVersion = import.meta.url;

type Saved = { version: string; owner: string; at: number; data: Dashboard };
export type LastPanel = { data: Dashboard; at: number };

/** The panel saved for this account. Anything else found there is deleted. */
export function readLastPanel(store: Store | null | undefined, owner: string): LastPanel | null {
  if (!store) return null;
  try {
    const raw = store.getItem(lastPanelKey);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Partial<Saved>;
    if (saved.owner === owner && saved.version === appVersion && typeof saved.at === "number" && saved.data?.month) {
      return { data: saved.data, at: saved.at };
    }
    store.removeItem(lastPanelKey);
  } catch {
    forgetLastPanel(store);
  }
  return null;
}

/** Best effort: a full or blocked storage only means the next opening loads as before. */
export function saveLastPanel(store: Store | null | undefined, owner: string, data: Dashboard, at = Date.now()) {
  if (!store) return;
  // The photo's address is signed and expires within the hour: it is asked for again.
  const { avatarUrl: _expires, ...profile } = data.profile;
  try {
    const saved: Saved = { version: appVersion, owner, at, data: { ...data, profile } };
    store.setItem(lastPanelKey, JSON.stringify(saved));
  } catch {
    // An older panel must not stay behind as if it were the last one.
    forgetLastPanel(store);
  }
}

export function forgetLastPanel(store: Store | null | undefined) {
  try {
    store?.removeItem(lastPanelKey);
  } catch {
    // Storage blocked (private mode): nothing was kept.
  }
}

/** localStorage, or nothing where the browser blocks it. */
export function deviceStore(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
