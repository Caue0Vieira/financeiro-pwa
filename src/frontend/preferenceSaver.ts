import type { PushPreferences } from "../contracts.ts";
import { withLimit } from "./limit.ts";

type Change = Partial<PushPreferences>;
type Screen = { show: (preferences: PushPreferences) => void; fail: (change: Change) => void };

/**
 * Saves notice preferences with one request at a time: what changes meanwhile goes in the next one.
 * A failure takes back only what that request carried. No request is waited for longer than the limit.
 */
export function preferenceSaver({ initial, save, read }: {
  initial: PushPreferences;
  save: (preferences: PushPreferences, signal: AbortSignal) => Promise<void>;
  /** What is stored, asked again after a failure. */
  read: (signal: AbortSignal) => Promise<PushPreferences | null>;
}) {
  let saved = initial;
  let screen: Screen = { show: () => {}, fail: () => {} };
  let sending: Change | undefined;
  let waiting: Change | undefined;
  /** Typed, waiting for the typing to stop. */
  let typed: { change: Change; timer: ReturnType<typeof setTimeout> } | undefined;
  let request = new AbortController();
  let stopped = false;
  let running = Promise.resolve();
  const view = (): PushPreferences => Object.assign({}, saved, sending, waiting, typed?.change);

  async function run() {
    while (waiting && !stopped) {
      const change = (sending = waiting);
      waiting = undefined;
      const next = { ...saved, ...change };
      let failed = false;
      try {
        await withLimit((signal) => save(next, signal), (request = new AbortController()));
        saved = next;
      } catch {
        failed = true;
        if (!stopped) saved = (await withLimit(read, (request = new AbortController())).catch(() => null)) ?? saved;
      }
      sending = undefined;
      if (stopped) return;
      if (failed) screen.fail(change);
      screen.show(view());
    }
  }

  function send(change: Change) {
    waiting = { ...waiting, ...change };
    if (!sending) running = run();
  }

  function stopTyping() {
    clearTimeout(typed?.timer);
    typed = undefined;
  }

  /** Sends now what is waiting for the typing to stop. */
  function flush() {
    if (!typed) return;
    const { change } = typed;
    stopTyping();
    send(change);
  }

  return {
    change(change: Change, delay = 0) {
      if (delay) {
        stopTyping();
        typed = { change, timer: setTimeout(flush, delay) };
      } else send(change);
      screen.show(view());
    },
    flush,
    /** Who hears about it: the screen that is open now. */
    watch(next: Screen) {
      screen = next;
    },
    view,
    busy: () => Boolean(sending || waiting || typed),
    /** Resolves once nothing is on the way. */
    settled: () => running,
    /** Notices turned off: cancels the request on the way and sends nothing else. */
    stop() {
      stopped = true;
      stopTyping();
      waiting = undefined;
      request.abort();
    },
  };
}

/**
 * Turns the notices of a device off. Once the browser drops the subscription nothing else arrives:
 * removing it from the server is not waited for, and failing to asks nothing of the person
 * (the server drops a dead subscription by itself).
 */
export async function turnOff({ unsubscribe, remove, off }: {
  /** Absent in the demo, where the device has no subscription of its own. */
  unsubscribe?: () => Promise<boolean>;
  remove: () => Promise<void>;
  off: () => void;
}) {
  if (!unsubscribe) {
    await remove();
    off();
    return;
  }
  if (!(await unsubscribe())) throw new Error("");
  off();
  void remove().catch(() => {});
}
