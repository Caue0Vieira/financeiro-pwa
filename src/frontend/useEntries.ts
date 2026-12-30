import { useCallback, useEffect, useRef, useState } from "react";
import type { Entry, FinanceService } from "../contracts";

/**
 * The entries between two dates, read again when `revision` changes. `entries` is undefined while
 * loading and null when the read failed; without `from` nothing is read.
 */
export function useEntries(load: FinanceService["entries"], from: string | undefined, to: string, revision: unknown) {
  const [result, setResult] = useState<{ key: string; entries: Entry[] | null }>();
  const key = `${from}:${to}`;
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!from) return;
    const request = ++latest.current;
    try {
      const entries = await load(from, to);
      if (request === latest.current) setResult({ key: `${from}:${to}`, entries });
    } catch (error) {
      if (request === latest.current) setResult({ key: `${from}:${to}`, entries: null });
      throw error;
    }
  }, [load, from, to]);

  useEffect(() => {
    void reload().catch(() => {});
  }, [reload, revision]);

  return { entries: result?.key === key ? result.entries : undefined, reload };
}
