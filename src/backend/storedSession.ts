import type { Session } from "../contracts";

/** Where supabase-js keeps the session: its own default, named here because the app reads it too. */
export const sessionKeyFor = (url: string) => `sb-${new URL(url).hostname.split(".")[0]}-auth-token`;

/**
 * Who is signed in on this device, read without the network: the access token may be expired.
 * Enough to know whose data is kept here, never to read anything from the server.
 */
export function readStoredSession(store: Pick<Storage, "getItem"> | null | undefined, key: string): Session | null {
  try {
    const user = JSON.parse(store?.getItem(key) ?? "null")?.user;
    return user?.id && user.email ? { id: user.id, email: user.email } : null;
  } catch {
    return null;
  }
}
