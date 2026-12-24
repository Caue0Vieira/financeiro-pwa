/**
 * "Meta batida" fires once per goal, and only when a deposit crosses the target while the
 * app is open. Goals already complete when first seen (including all goals completed before
 * this version) are marked silently, so opening the app never throws a party for all of them.
 */
export type GoalLike = { id: string; saved: number; amount: number };
export type GoalMarks = { has(id: string): boolean; add(id: string): void };

export const markKey = (id: string) => `nix-meta:${id}`;

const reached = (goal: GoalLike) => goal.amount > 0 && goal.saved >= goal.amount;

/** Returns the goals to celebrate now; updates `seen` (last saved per goal) and `marks`. */
export function goalCrossings(goals: readonly GoalLike[], seen: Map<string, number>, marks: GoalMarks): string[] {
  const party: string[] = [];
  for (const goal of goals) {
    const before = seen.get(goal.id);
    seen.set(goal.id, goal.saved);
    if (!reached(goal) || marks.has(goal.id)) continue;
    marks.add(goal.id);
    if (before !== undefined && before < goal.amount) party.push(goal.id);
  }
  return party;
}

export function storageMarks(storage: Pick<Storage, "getItem" | "setItem">): GoalMarks {
  return {
    has: (id) => storage.getItem(markKey(id)) !== null,
    add: (id) => { try { storage.setItem(markKey(id), "1"); } catch { /* private mode: at worst it shows again */ } },
  };
}

/* App-wide: the dashboard is observed wherever the deposit was made; the Goals screen plays it. */
const seen = new Map<string, number>();
const pending = new Set<string>();

export function observeGoals(goals: readonly GoalLike[], marks: GoalMarks = storageMarks(localStorage)) {
  for (const id of goalCrossings(goals, seen, marks)) pending.add(id);
}

/** Takes the goals waiting for their party (each one is handed out once). */
export function takeCelebrations(ids: readonly string[]): string[] {
  const out = ids.filter((id) => pending.has(id));
  out.forEach((id) => pending.delete(id));
  return out;
}
