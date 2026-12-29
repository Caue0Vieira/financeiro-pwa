import type { BankConnection, BankConnections } from "../contracts";

/** Where one bank is in a "Sincronizar". */
export type BankSyncStep = {
  itemId: string;
  bank: string;
  status: "waiting" | "syncing" | "done" | "failed";
  /** New entries of this bank, once it is done. */
  inserted?: number;
};

/** Called with every bank of the run each time one of them moves. */
export type OnBankSync = (steps: BankSyncStep[]) => void;

/** The connections as the app uses them: `sync` can also report how each bank is going. */
export type TrackedBankConnections = BankConnections & {
  sync(onProgress?: OnBankSync): ReturnType<BankConnections["sync"]>;
};

type SyncResult = { inserted: number; warning?: string };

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
        const result = await syncOne(itemId);
        inserted += result.inserted;
        steps[index] = { itemId, bank, status: "done", inserted: result.inserted };
        if (result.warning) warnings[index] = `${bank}: ${result.warning}`;
      } catch (error) {
        steps[index].status = "failed";
        failures[index] = `${bank}: ${error instanceof Error ? error.message : "erro"}`;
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
  return { inserted, ...(warned.length && { warning: warned.join(" ") }) };
}
