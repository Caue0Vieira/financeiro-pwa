/**
 * "Já paguei": the screen answers at once and offers "Desfazer"; the link is only written after it,
 * the same rule as the questions about payments (useMatchActions).
 */
import type { Invoice } from "../contracts.ts";
import { spareLinks } from "./invoiceAmounts.ts";

export type Answered = ReadonlyMap<string, { before: number; amount: number }>;

type Link = ReturnType<typeof spareLinks>[number];
type Deps = {
  write: (link: Link) => Promise<unknown>;
  refresh: () => Promise<unknown>;
  notify: (message: string, kind?: "success" | "error", undo?: () => void) => void;
  /** The invoices the screens show as already answered. */
  changed: (answered: Answered) => void;
};

const keyOf = (invoice: Pick<Invoice, "cardId" | "month">) => `${invoice.cardId}:${invoice.month}`;

export function paidQueue(deps: () => Deps, wait: number) {
  const waiting = new Map<string, { timer: ReturnType<typeof setTimeout>; links: Link[] }>();
  const answered = new Map<string, { before: number; amount: number }>();
  const forget = (key: string) => {
    if (answered.delete(key)) deps().changed(new Map(answered));
  };

  async function send(key: string) {
    const item = waiting.get(key);
    if (!item) return;
    clearTimeout(item.timer);
    waiting.delete(key);
    try {
      for (const link of item.links) await deps().write(link);
    } catch (error) {
      forget(key);
      deps().notify(error instanceof Error && error.message ? error.message : "Não foi possível anotar o pagamento. Tente de novo.", "error");
      // Part of it may have been written: the panel says what is true.
      await deps().refresh().catch(() => {});
      return;
    }
    try {
      await deps().refresh();
      forget(key);
    } catch {
      // It is written: the screen keeps the answer until a panel brings the new number.
    }
  }

  return {
    confirm(invoice: Invoice) {
      const key = keyOf(invoice);
      const links = spareLinks(invoice);
      // A second tap, or one while it is being written, does nothing.
      if (answered.has(key) || !links.length) return;
      answered.set(key, { before: invoice.paid, amount: links.reduce((sum, link) => sum + link.amount, 0) });
      waiting.set(key, { links, timer: setTimeout(() => void send(key), wait) });
      deps().changed(new Map(answered));
      deps().notify("Pagamento anotado.", "success", () => {
        const item = waiting.get(key);
        if (!item) return;
        clearTimeout(item.timer);
        waiting.delete(key);
        forget(key);
      });
    },
    /** Leaving sends what was still waiting for "Desfazer". */
    flush() {
      for (const key of [...waiting.keys()]) void send(key);
    },
  };
}

/** The panel with the answered invoices as they will be once written; the same object otherwise. */
export function withAnswered<T extends { invoices: Invoice[] }>(data: T, answered: Answered): T {
  let changed = false;
  const invoices = data.invoices.map((invoice) => {
    const item = answered.get(keyOf(invoice));
    // Once the panel brings another number, that one is the truth.
    if (!item || invoice.paid !== item.before) return invoice;
    changed = true;
    return { ...invoice, paid: invoice.paid + item.amount, spare: undefined };
  });
  return changed ? { ...data, invoices } : data;
}
