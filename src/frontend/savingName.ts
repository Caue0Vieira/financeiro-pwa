import { useSyncExternalStore } from "react";
import { withLimit } from "./limit.ts";

/**
 * The photo is saved together with the name. While a new name is on the way, "Trocar foto" waits,
 * on any screen, so the old name is not written over it. It never waits longer than the limit.
 */
let pending = 0;
/** A name already stored that the screens have not read back yet. */
let unread: string | undefined;
const listeners = new Set<() => void>();
const count = (change: number) => {
  pending += change;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const isSaving = () => pending > 0;

export async function saveName(name: string, { save, refresh }: {
  save: (signal: AbortSignal) => Promise<void>;
  refresh: () => Promise<void>;
}) {
  count(1);
  try {
    await withLimit(async (signal) => {
      await save(signal);
      unread = name;
      await refresh();
      unread = undefined;
    });
  } finally {
    count(-1);
  }
}

/** The name to send with a photo: the stored one, even if the screen still shows the old. */
export const nameToKeep = (shown: string) => unread ?? shown;

export const useSavingName = () => useSyncExternalStore(subscribe, isSaving, isSaving);
