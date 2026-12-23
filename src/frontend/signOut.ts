/**
 * What this device forgets when someone signs out, so the next person to use it sees nothing of the
 * previous account: the Nix chat kept in localStorage and this device's push subscription (on the
 * server and in the browser). Every step is best effort with a time limit: signing out must work
 * even offline or when the server doesn't answer.
 */

/** Prefix of the Nix chat history in localStorage (one key per account: `${prefix}:${account}`). */
export const nixHistoryPrefix = "financeiro-assistente";

type Storage = Pick<globalThis.Storage, "length" | "key" | "removeItem">;
type Subscription = { endpoint: string; unsubscribe(): Promise<boolean> };

export type DeviceCleanup = {
  storage?: Storage | null;
  /** This device's current push subscription, if any. */
  subscription?: () => Promise<Subscription | null | undefined>;
  /** Deletes the subscription row on the server (still signed in, so RLS allows it). */
  removeSubscription?: (endpoint: string) => Promise<void>;
  timeoutMs?: number;
};

const within = <T>(work: Promise<T>, ms: number) =>
  Promise.race([work, new Promise<undefined>((resolve) => setTimeout(resolve, ms))]);

export function forgetNixHistory(storage: Storage | null | undefined) {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key === nixHistoryPrefix || key?.startsWith(`${nixHistoryPrefix}:`)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Storage blocked (private mode): nothing was kept.
  }
}

/**
 * Ends the session on the server with a time limit; when it fails or takes too long, forgets the
 * session on this device only (`local` makes no request), so the screen always signs out.
 */
export async function endSession(
  remote: () => Promise<{ error: unknown } | void>,
  local: () => Promise<unknown>,
  timeoutMs = 5000,
) {
  const result = await within(remote().then((r) => (r && r.error ? "failed" : "ok"), () => "failed"), timeoutMs);
  if (result !== "ok") await local().catch(() => undefined);
}

/** Never throws and never takes much longer than `timeoutMs`. */
export async function forgetDevice({ storage, subscription, removeSubscription, timeoutMs = 3000 }: DeviceCleanup) {
  forgetNixHistory(storage);
  if (!subscription) return;
  await within((async () => {
    const current = await subscription().catch(() => null);
    if (!current) return;
    // Server first (needs the session), then the browser, which works offline too.
    if (removeSubscription) await within(removeSubscription(current.endpoint).catch(() => undefined), timeoutMs);
    await current.unsubscribe().catch(() => false);
  })().catch(() => undefined), timeoutMs * 2);
}
