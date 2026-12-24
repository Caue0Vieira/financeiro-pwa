/** The error screen's "Tentar novamente": what a finished dashboard load does to it. */
export type RetryState = "idle" | "trying" | "failed" | "ok";

/**
 * A load that succeeds right after a retry shows the check ("ok"); any other success clears an
 * old failure, so a later loading screen never comes back as an empty error.
 */
export function retryAfter(state: RetryState, loaded: boolean): RetryState {
  if (loaded) return state === "trying" || state === "ok" ? "ok" : "idle";
  return state === "trying" ? "failed" : state;
}
