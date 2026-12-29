/**
 * Months already seen in this opening of the app: going back to one shows it at once. Kept only in
 * memory, one per signed-in service, and dropped whole by any write (edit, import, sync) or
 * explicit refresh, because one change can move several months.
 */
import type { Dashboard, FinanceService, Invoice } from "../contracts";
import type { PanelService } from "./panel";

/** Past this age a remembered month still shows at once, but is read again behind it. */
export const rememberedFor = 60_000;

export type Remembered = { data: Dashboard; at: number };

export function rememberMonths(service: PanelService, now = Date.now) {
  const months = new Map<string, Remembered>();
  const invoices = new Map<string, { at: number; result: Promise<Invoice[]> }>();
  // A read that started before a change must not be remembered after it.
  let generation = 0;
  const forget = () => {
    generation++;
    months.clear();
    invoices.clear();
  };
  /** Forgets before (what is on screen stops being trusted) and after, even when the write fails halfway. */
  const writes = <A extends unknown[], R>(write: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    forget();
    try {
      return await write(...args);
    } finally {
      forget();
    }
  };
  const banks = service.bankConnections;
  const summaries = service.summaries;
  const numbers = service.bankNumbers;

  const remembering: PanelService = {
    ...service,
    async dashboard(month) {
      const started = generation;
      const data = await service.dashboard(month);
      // A panel with a part that failed to load is read again next time.
      if (started === generation && !data.failedParts?.length) months.set(month, { data, at: now() });
      return data;
    },
    invoices(month) {
      const known = invoices.get(month);
      if (known && now() - known.at < rememberedFor) return known.result;
      const result = service.invoices(month);
      invoices.set(month, { at: now(), result });
      result.catch(() => {
        if (invoices.get(month)?.result === result) invoices.delete(month);
      });
      return result;
    },
    mutate: writes(service.mutate),
    confirmImport: writes(service.confirmImport),
    saveProfile: writes(service.saveProfile),
    ...(banks && {
      bankConnections: { ...banks, sync: writes(banks.sync), register: writes(banks.register), remove: writes(banks.remove) },
    }),
    ...(numbers && {
      bankNumbers: {
        ...numbers,
        acceptMatch: writes(numbers.acceptMatch),
        rejectMatch: writes(numbers.rejectMatch),
        confirmClosingDay: writes(numbers.confirmClosingDay),
        syncBank: writes(numbers.syncBank),
      },
    }),
    ...(summaries && {
      summaries: { ...summaries, dismiss: writes(summaries.dismiss), generate: writes(summaries.generate) },
    }),
  };

  return { service: remembering, forget, month: (month: string) => months.get(month) };
}
