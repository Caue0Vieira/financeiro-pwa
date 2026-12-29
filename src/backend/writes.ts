import type { FinanceService } from "../contracts";

/**
 * The same service, calling `onWrite` before and after anything that saves, even when it fails
 * halfway: what was read before is old from then on, and so is what was being read meanwhile.
 */
export function watchWrites(service: FinanceService, onWrite: () => void): FinanceService {
  const writes = <A extends unknown[], R>(write: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    onWrite();
    try {
      return await write(...args);
    } finally {
      onWrite();
    }
  };
  const { bankConnections: banks, summaries, subscriptions, receipts } = service;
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
  };
}
