import type { FinanceService } from "../contracts";
import { holdUpdate } from "../update.ts";
import type { PanelService } from "./panel";

/**
 * The same service, calling `onWrite` before and after anything that saves, even when it fails
 * halfway: what was read before is old from then on, and so is what was being read meanwhile.
 */
export function watchWrites<S extends FinanceService>(service: S, onWrite: () => void): S {
  const writes = <A extends unknown[], R>(write: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    onWrite();
    const release = holdUpdate();
    try {
      return await write(...args);
    } finally {
      release();
      onWrite();
    }
  };
  const { bankConnections: banks, summaries, subscriptions, receipts, charges } = service;
  const { bankNumbers: numbers } = service as PanelService;
  return {
    ...service,
    mutate: writes(service.mutate),
    confirmImport: writes(service.confirmImport),
    saveProfile: writes(service.saveProfile),
    ...(banks && {
      bankConnections: { ...banks, sync: writes(banks.sync), register: writes(banks.register), remove: writes(banks.remove) },
    }),
    ...(summaries && {
      summaries: { ...summaries, dismiss: writes(summaries.dismiss), generate: writes(summaries.generate) },
    }),
    ...(subscriptions && { subscriptions: { ...subscriptions, decide: writes(subscriptions.decide) } }),
    ...(receipts && { receipts: { ...receipts, add: writes(receipts.add), remove: writes(receipts.remove) } }),
    // A copy per account: what the screens keep against it ends with the account.
    ...(charges && { charges: { ...charges } }),
    ...(numbers && {
      bankNumbers: {
        ...numbers,
        acceptMatch: writes(numbers.acceptMatch),
        rejectMatch: writes(numbers.rejectMatch),
        confirmClosingDay: writes(numbers.confirmClosingDay),
        syncBank: writes(numbers.syncBank),
      },
    }),
  };
}
