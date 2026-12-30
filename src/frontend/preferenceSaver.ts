import type { PushPreferences } from "../contracts.ts";

type Change = Partial<PushPreferences>;

/**
 * Saves notice preferences one change at a time, so each one is kept or dropped on its own:
 * a failure takes back its own change only, never a newer one or one already saved.
 */
export function preferenceSaver({ initial, save, read, show, fail }: {
  initial: PushPreferences;
  save: (preferences: PushPreferences) => Promise<void>;
  /** What is stored, asked again after a failure. */
  read: () => Promise<PushPreferences | null>;
  /** What the screen shows: what is stored plus the changes still on the way. */
  show: (preferences: PushPreferences) => void;
  fail: (change: Change) => void;
}) {
  let saved = initial;
  let queue = Promise.resolve();
  const sending: Change[] = [];
  /** Typed, waiting for the typing to stop. */
  let typed: { change: Change; timer: ReturnType<typeof setTimeout> } | undefined;
  const view = (): PushPreferences => Object.assign({}, saved, ...sending, typed?.change);

  function send(change: Change) {
    sending.push(change);
    queue = queue.then(async () => {
      let failed = false;
      try {
        const next = { ...saved, ...change };
        await save(next);
        saved = next;
      } catch {
        failed = true;
        saved = (await read().catch(() => null)) ?? saved;
      }
      sending.shift();
      if (failed) fail(change);
      show(view());
    });
  }

  function stopWaiting() {
    clearTimeout(typed?.timer);
    typed = undefined;
  }

  /** Sends now what is waiting for the typing to stop. */
  function flush() {
    if (!typed) return;
    const { change } = typed;
    stopWaiting();
    send(change);
  }

  return {
    change(change: Change, delay = 0) {
      if (delay) {
        stopWaiting();
        typed = { change, timer: setTimeout(flush, delay) };
      } else send(change);
      show(view());
    },
    flush,
    /** Resolves once nothing is on the way. */
    settled: () => queue,
  };
}

/**
 * Turns the notices of a device off. Once the browser drops the subscription nothing else arrives,
 * so the screen says so even if removing it from the server fails afterwards.
 */
export async function turnOff({ unsubscribe, remove, off }: {
  unsubscribe?: () => Promise<unknown>;
  remove: () => Promise<void>;
  off: () => void;
}) {
  if (unsubscribe) {
    await unsubscribe();
    off();
  }
  await remove();
  off();
}
