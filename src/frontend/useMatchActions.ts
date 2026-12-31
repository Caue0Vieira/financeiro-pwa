/** The answers about recognised payments, each one with a way back. */
import { useEffect, useRef, useState } from "react";
import type { BankNumbers, PanelMatch } from "../backend/panel";
import { holdUpdate } from "../update";

/** How long "Desfazer" stays on screen; "Não é" is only sent after it. */
export const undoMs = 6000;

export type ShowUndo = (message: string, kind?: "success" | "error", undo?: () => void) => void;

export function useMatchActions(numbers: BankNumbers | undefined, refresh: () => Promise<void>, notify: ShowUndo) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const waiting = useRef(new Map<string, number>());
  const latest = useRef({ numbers, refresh, notify });
  latest.current = { numbers, refresh, notify };

  const hide = (id: string, on: boolean) => setHidden((current) => {
    const next = new Set(current);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  });

  /** Writes, says what happened and reads the panel again. */
  async function write(action: (numbers: BankNumbers) => Promise<void>, done?: () => void) {
    const { numbers, refresh, notify } = latest.current;
    if (!numbers) return false;
    setBusy(true);
    try {
      await action(numbers);
    } catch (error) {
      notify(error instanceof Error && error.message ? error.message : "Não foi possível salvar. Tente de novo.", "error");
      return false;
    } finally {
      setBusy(false);
    }
    done?.();
    try {
      await refresh();
    } catch {
      // The app shell exposes the refresh failure and retry.
    }
    return true;
  }

  async function send(id: string) {
    window.clearTimeout(waiting.current.get(id));
    if (!waiting.current.delete(id)) return;
    if (!await write((numbers) => numbers.rejectMatch(id))) hide(id, false);
  }

  // Leaving (closing the app or signing out) sends what was still waiting for "Desfazer".
  useEffect(() => {
    const flush = () => { for (const id of [...waiting.current.keys()]) void send(id); };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  const reject = (id: string) => write((numbers) => numbers.rejectMatch(id));
  const accept = (id: string) => write((numbers) => numbers.acceptMatch(id));
  // An invoice payment may not cover the whole bill: it is noted, not called paid.
  const noted = (match: PanelMatch, name: string, income: boolean) => (match.kind === "invoice_payment"
    ? `Pagamento da ${name} anotado.` : `${name}: marcado como ${income ? "recebido" : "pago"}.`);

  return {
    hidden,
    busy,
    accept: (match: PanelMatch, name: string, income = false) => write(
      (numbers) => numbers.acceptMatch(match.id),
      () => latest.current.notify(noted(match, name, income), "success", () => void reject(match.id)),
    ),
    deny(match: PanelMatch, income = false) {
      hide(match.id, true);
      // Until the answer is sent; from there on the save itself holds it.
      window.setTimeout(holdUpdate(), undoMs + 1000);
      waiting.current.set(match.id, window.setTimeout(() => void send(match.id), undoMs));
      latest.current.notify(`Certo, segue a ${income ? "receber" : "pagar"}.`, "success", () => {
        window.clearTimeout(waiting.current.get(match.id));
        // Already sent: the way back is "Era esse mesmo", on the bill itself.
        if (waiting.current.delete(match.id)) hide(match.id, false);
      });
    },
    undo: (match: PanelMatch, name: string, income = false) => write(
      (numbers) => numbers.rejectMatch(match.id),
      () => latest.current.notify(`Desfeito. ${name} voltou para a ${income ? "receber" : "pagar"}.`, "success", () => void accept(match.id)),
    ),
    async confirm(match: PanelMatch) {
      if (!match.confirmedAt) await write((numbers) => numbers.acceptMatch(match.id), () => latest.current.notify("Anotado.", "success"));
    },
    redo: (match: PanelMatch, name: string, income = false) => write(
      (numbers) => numbers.acceptMatch(match.id),
      () => latest.current.notify(noted(match, name, income), "success", () => void reject(match.id)),
    ),
  };
}

export type MatchActions = ReturnType<typeof useMatchActions>;
