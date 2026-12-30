import { useSyncExternalStore } from "react";

/**
 * The photo is saved together with the name. While a new name is on the way, "Trocar foto" waits,
 * on any screen, so the old name is not written over it.
 */
let pending = 0;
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

export async function savingName<T>(task: () => Promise<T>) {
  count(1);
  try {
    return await task();
  } finally {
    count(-1);
  }
}

export const useSavingName = () => useSyncExternalStore(subscribe, isSaving, isSaving);
