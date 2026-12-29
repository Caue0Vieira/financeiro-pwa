import type { BankConnection, BankConnections } from "../contracts";

/** Where one bank is in a "Sincronizar". */
export type BankSyncStep = {
  itemId: string;
  bank: string;
  status: "waiting" | "syncing" | "done" | "failed";
  /** New entries of this bank, once it is done. */
  inserted?: number;
  /** Done for now, with history still to come in with the server's scheduled sync. */
  partial?: boolean;
};

/** Called with every bank of the run each time one of them moves. */
export type OnBankSync = (steps: BankSyncStep[]) => void;

/** The connections as the app uses them: `sync` can also report how each bank is going. */
export type TrackedBankConnections = Omit<BankConnections, "register" | "sync"> & {
  register(itemId: string): Promise<SyncResult>;
  sync(onProgress?: OnBankSync): Promise<SyncResult>;
  /** A sync is going on; calling `sync` joins it. */
  running?(): boolean;
};

/** `partial`: the connection did not fit in one Worker run, and another call continues it. */
type SyncResult = { inserted: number; warning?: string; partial?: boolean };

/** Most calls made after the first one for the same connection. */
export const syncRepeats = 5;

/**
 * Calls `again` while the server answers `partial`, adding up what came in. A call that fails stops
 * the repeats and comes back as `error`, next to what the earlier calls had already brought.
 */
async function syncRest(first: SyncResult, again: () => Promise<SyncResult>) {
  let { inserted, partial = false } = first;
  const warnings = new Set([first.warning]);
  let error: unknown;
  for (let repeat = 0; partial && repeat < syncRepeats; repeat++) {
    try {
      const next = await again();
      inserted += next.inserted;
      partial = Boolean(next.partial);
      warnings.add(next.warning);
    } catch (failure) {
      error = failure;
      break;
    }
  }
  return { inserted, partial, warning: [...warnings].filter(Boolean).join(" "), error };
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "erro");

/**
 * Links a connection and brings all of its history. Once it is linked, a repeat that fails is a
 * warning about the import, not a failed link.
 */
export async function registerBank(
  link: () => Promise<SyncResult>,
  syncOne: () => Promise<SyncResult>,
): Promise<SyncResult> {
  const { inserted, partial, warning, error } = await syncRest(await link(), syncOne);
  const stopped = error
    ? `A importação parou no meio (${messageOf(error).replace(/\.$/, "")}). Toque em Sincronizar para continuar.`
    : "";
  const warned = [warning, stopped].filter(Boolean).join(" ");
  return { inserted, ...(warned && { warning: warned }), ...(partial && !error && { partial }) };
}

/**
 * One run at a time: asking again while it goes joins it, with its progress, so leaving the screen
 * and coming back can't start a second one.
 */
export function oneAtATime<R>(run: (onProgress: OnBankSync) => Promise<R>) {
  type Flight = { result: Promise<R>; listeners: Set<OnBankSync>; last?: BankSyncStep[] };
  let current: Flight | undefined;
  return {
    start(onProgress?: OnBankSync): Promise<R> {
      if (!current) {
        const flight = { listeners: new Set<OnBankSync>() } as Flight;
        current = flight;
        flight.result = run((steps) => {
          flight.last = steps;
          flight.listeners.forEach((listener) => listener(steps));
        }).finally(() => {
          if (current === flight) current = undefined;
        });
      }
      if (onProgress) {
        current.listeners.add(onProgress);
        if (current.last) onProgress(current.last);
      }
      return current.result;
    },
    /** An import of another kind (linking a bank): until it ends, `start` joins it. */
    follow(task: Promise<R>): Promise<R> {
      const flight = { listeners: new Set<OnBankSync>() } as Flight;
      current = flight;
      flight.result = task.finally(() => {
        if (current === flight) current = undefined;
      });
      return flight.result;
    },
    running: () => Boolean(current),
    /** Another account: what was going on is not joined. */
    reset() {
      current = undefined;
    },
  };
}

/** Banks synced at once. Each one is a request of its own, so each has its own Worker limits. */
export const banksAtOnce = 4;

/**
 * Syncs the banks side by side. One that fails does not stop the others: what came in stays in,
 * and the error at the end names only the banks that failed. Warnings and failures are listed in
 * the order of the connections, not in the order the answers arrived.
 */
export async function syncBanks(
  banks: Pick<BankConnection, "itemId" | "bank">[],
  syncOne: (itemId: string) => Promise<SyncResult>,
  onProgress?: OnBankSync,
  limit = banksAtOnce,
): Promise<SyncResult> {
  const steps: BankSyncStep[] = banks.map(({ itemId, bank }) => ({ itemId, bank, status: "waiting" }));
  const warnings: string[] = [];
  const failures: string[] = [];
  let inserted = 0;
  let next = 0;
  const report = () => onProgress?.(steps.map((step) => ({ ...step })));

  async function worker() {
    while (next < banks.length) {
      const index = next++;
      const { itemId, bank } = banks[index];
      steps[index].status = "syncing";
      report();
      try {
        const result = await syncRest(await syncOne(itemId), () => syncOne(itemId));
        inserted += result.inserted;
        if (result.error) throw result.error;
        steps[index] = { itemId, bank, status: "done", inserted: result.inserted, ...(result.partial && { partial: true }) };
        if (result.warning) warnings[index] = `${bank}: ${result.warning}`;
      } catch (error) {
        steps[index].status = "failed";
        failures[index] = `${bank}: ${messageOf(error)}`;
      }
      report();
    }
  }

  report();
  await Promise.all(Array.from({ length: Math.min(limit, banks.length) }, worker));

  const failed = failures.filter(Boolean);
  const warned = warnings.filter(Boolean);
  if (failed.length) {
    throw new Error(`${inserted} lançamento(s) novo(s). Não foi possível sincronizar ${[...failed, ...warned].join("; ")}`);
  }
  return { inserted, ...(warned.length && { warning: warned.join(" ") }), ...(steps.some((step) => step.partial) && { partial: true }) };
}
