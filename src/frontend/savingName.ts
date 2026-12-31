import { useSyncExternalStore } from "react";
import { withLimit } from "./limit.ts";

/**
 * While a new name is being written, "Salvar" and "Trocar foto" wait, on any screen.
 * They never wait longer than the limit.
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

export async function saveName({ save, refresh }: {
  save: (signal: AbortSignal) => Promise<void>;
  refresh: () => Promise<void>;
}) {
  count(1);
  try {
    await withLimit(save);
  } finally {
    count(-1);
  }
  // The panel is read again on its own: slow or failing, the name is stored all the same.
  void refresh().catch(() => {});
}

export const useSavingName = () => useSyncExternalStore(subscribe, isSaving, isSaving);
