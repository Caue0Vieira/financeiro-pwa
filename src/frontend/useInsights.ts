import { useEffect, useState } from "react";
import type { ChargeAnswer, ChargeStore, Dashboard, Entry, FinanceService, ForeignCharge } from "../contracts";
import { addDays, currentMonth, shiftMonth, todayInSaoPaulo } from "../date";
import { merchantKey } from "../subscriptions";
import { readCharges } from "./insights/answers";
import { strangeCharges, type ChargeCase } from "./insights/charges";
import { installmentPayoff, type Payoff } from "./insights/payoff";
import { billPayees } from "./insights/purchases";
import { failed } from "./numbers";

/**
 * What "Análise" reads besides the panel: a year of entries (and the installments ahead), the
 * subscriptions already known and the answers given about charges. Read once per panel and shared by
 * the screens that show it.
 */

export type InsightSources = Partial<Pick<FinanceService, "entries" | "subscriptions">> & { charges?: ChargeStore };

type Read = {
  /** null: the read failed. */
  entries: Entry[] | null;
  /** Merchant keys of the subscriptions and bills the app knows; null when they could not be read. */
  known: Set<string> | null;
  store: { answers: Map<string, ChargeAnswer>; foreign: ForeignCharge[]; saves: boolean } | null;
};

const reading = new WeakMap<Dashboard, Promise<Read>>();
const done = new WeakMap<Dashboard, Read>();
async function read(sources: InsightSources, data: Dashboard): Promise<Read> {
  const today = todayInSaoPaulo();
  const first = data.month < currentMonth() ? data.month : currentMonth();
  const [entries, subscriptions, store] = await Promise.all([
    // A year back for the comparisons; far ahead for the installments already announced.
    sources.entries!(`${shiftMonth(first, -12)}-01`, addDays(today, 1500)).catch(() => null),
    sources.subscriptions ? sources.subscriptions.list().catch(() => null) : Promise.resolve([]),
    sources.charges
      ? readCharges(sources.charges).catch(() => null)
      : Promise.resolve({ answers: new Map<string, ChargeAnswer>(), foreign: [], saves: false }),
  ]);
  const known = subscriptions && !failed(data, "recurrences")
    ? new Set([
        ...subscriptions.map((item) => item.key),
        ...data.recurrences.filter((rule) => rule.kind === "expense").map((rule) => merchantKey(rule.description)),
      ].filter(Boolean))
    : null;
  return { entries, known, store };
}

export type Insights = {
  /** undefined while loading; null when the read failed. */
  entries: Entry[] | null | undefined;
  /** null: the purchases could not be compared, which is not the same as nothing to ask. */
  cases: ChargeCase[] | null | undefined;
  /** Too little history to say a shop is new. */
  shortHistory: boolean;
  payoff: Payoff | null | undefined;
  /** false: answers only last while the app is open. */
  saves: boolean;
  answer: (key: string, answer: ChargeAnswer | null) => Promise<void>;
  retry: () => Promise<void>;
};

export function useInsights(sources: InsightSources | undefined, data: Dashboard): Insights {
  const [loaded, setLoaded] = useState<{ month: string; value: Read } | undefined>(() => {
    const value = done.get(data);
    return value && { month: data.month, value };
  });
  const [version, setVersion] = useState(0);
  const load = () => {
    if (!sources?.entries) return undefined;
    let pending = reading.get(data);
    if (!pending) {
      pending = read(sources, data).then((value) => {
        done.set(data, value);
        return value;
      });
      reading.set(data, pending);
    }
    return pending;
  };
  useEffect(() => {
    let live = true;
    void load()?.then((value) => {
      if (live) setLoaded({ month: data.month, value });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, version]);

  // While a refreshed panel is read again, the same month keeps what was on screen.
  const value = done.get(data) ?? (loaded?.month === data.month ? loaded.value : undefined);
  const today = todayInSaoPaulo();
  const result = value && value.entries && value.known && value.store
    ? strangeCharges({
        entries: value.entries,
        foreign: value.store.foreign,
        known: value.known,
        bills: billPayees(data.recurrences),
        answers: value.store.answers,
        cards: data.cards,
        today,
      })
    : undefined;

  return {
    entries: value?.entries,
    cases: value ? result?.cases ?? null : undefined,
    shortHistory: Boolean(result?.shortHistory),
    payoff: value ? value.entries && installmentPayoff(value.entries, data.cards, today) : undefined,
    saves: Boolean(value?.store?.saves),
    async answer(key, answer) {
      const store = value?.store;
      if (!store) return;
      if (store.saves) await sources!.charges!.answer(key, answer);
      if (answer) store.answers.set(key, answer);
      else store.answers.delete(key);
      setVersion((current) => current + 1);
    },
    async retry() {
      reading.delete(data);
      done.delete(data);
      setLoaded(undefined);
      setVersion((current) => current + 1);
    },
  };
}
