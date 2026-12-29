/**
 * Months already seen in this opening of the app: going back to one shows it at once. Kept only in
 * memory, one per signed-in service, and dropped whole by any write (edit, import, sync) or
 * explicit refresh, because one change can move several months.
 */
import type { Dashboard, FinanceService, Invoice } from "../contracts";
import { watchWrites } from "./writes.ts";

/** Past this age a remembered month still shows at once, but is read again behind it. */
export const rememberedFor = 60_000;

export type Remembered = { data: Dashboard; at: number };

export function rememberMonths<S extends FinanceService>(service: S, now = Date.now) {
  const months = new Map<string, Remembered>();
  const invoices = new Map<string, { at: number; result: Promise<Invoice[]> }>();
  // A read that started before a change must not be remembered after it.
  let generation = 0;
  const forget = () => {
    generation++;
    months.clear();
    invoices.clear();
  };

  const reading: S = {
    ...service,
    async dashboard(month: string) {
      const started = generation;
      const data = await service.dashboard(month);
      // A panel with a part that failed to load is read again next time.
      if (started === generation && !data.failedParts?.length) months.set(month, { data, at: now() });
      return data;
    },
    invoices(month: string) {
      const known = invoices.get(month);
      if (known && now() - known.at < rememberedFor) return known.result;
      const result = service.invoices(month);
      invoices.set(month, { at: now(), result });
      result.catch(() => {
        if (invoices.get(month)?.result === result) invoices.delete(month);
      });
      return result;
    },
  };

  return { service: watchWrites(reading, forget), forget, month: (month: string) => months.get(month) };
}
