import type { Recurrence } from "../../contracts";
import { dateLabel, dateWithYear, money } from "../format";
import { isSubscription } from "../commitments";
import { useOnline } from "../useOnline";
import { Overlay } from "./Overlay";

/** What the "it is not one" button and notices call each kind of detected item. */
export const detectedKind = (rule: Pick<Recurrence, "kind" | "category">) =>
  rule.kind === "income" ? "receita fixa" : isSubscription(rule.category) ? "assinatura" : "conta fixa";

/** One item found in the bank's history: what it is based on and the one answer the app takes. */
export function DetectedSheet({
  title,
  amount,
  note,
  charges,
  kind,
  yearly,
  busy,
  onDismiss,
  onCancel,
  onClose,
}: {
  title: string;
  /** "R$ 90,00 por mês". */
  amount: string;
  note: string;
  /** Newest first. */
  charges: { date: string; amount: number }[];
  kind: string;
  yearly?: boolean;
  busy: boolean;
  onDismiss: () => void;
  /** Subscriptions only: the user ended the service (it leaves the totals; a new charge is flagged). */
  onCancel?: () => void;
  onClose: () => void;
}) {
  const online = useOnline();
  return (
    <Overlay title={title} onClose={onClose}>
      <p className="detected-amount">{amount}</p>
      <p className="subtle">{note}</p>
      {charges.length > 0 && (
        <ul className="detected-charges" aria-label="Últimos lançamentos do banco">
          {charges.map((charge) => (
            <li key={charge.date + charge.amount}>
              <span>{(yearly ? dateWithYear : dateLabel)(charge.date)}</span>
              <strong>{money(charge.amount)}</strong>
            </li>
          ))}
        </ul>
      )}
      <div className="evo-actions">
        <button type="button" className="button secondary" disabled={busy || !online} onClick={onDismiss}>
          Não é {kind}
        </button>
        <button type="button" className="button" onClick={onClose}>Fechar</button>
      </div>
      {onCancel && (
        <button type="button" className="text-button detected-cancel" disabled={busy || !online} onClick={onCancel}>
          Cancelei
        </button>
      )}
    </Overlay>
  );
}
