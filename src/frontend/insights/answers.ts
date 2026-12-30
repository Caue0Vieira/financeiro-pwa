import type { ChargeAnswer, ChargeStore } from "../../contracts";

/** Answers the database cannot keep yet: they last while the app is open, not only until a reload. */
const unsaved = new WeakMap<ChargeStore, Map<string, ChargeAnswer>>();

/** What is kept about charges; when nothing can be saved, the answers given stay with the store. */
export async function readCharges(store: ChargeStore) {
  const { answers, foreign, saves } = await store.load();
  const kept = saves ? undefined : unsaved.get(store);
  const value = { answers: kept ?? new Map(answers), foreign, saves };
  if (!saves) unsaved.set(store, value.answers);
  return value;
}
