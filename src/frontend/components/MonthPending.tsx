import { monthName } from "../format";
import { PageSkeleton } from "./Skeleton";

/** Why the chosen month is not coming: no internet, or the read failed. Neither: still loading. */
export type MonthProblem = "offline" | "failed";

/**
 * Stands where a month's numbers would be while the ones in hand are another month's: the selector
 * stays on the month chosen, and no number shows under a name that is not its own.
 */
export function MonthPending({ month, last, problem, onBack, onRetry }: {
  /** The month chosen. */
  month: string;
  /** The month of the numbers in hand, to go back to. */
  last: string;
  problem?: MonthProblem;
  onBack: () => void;
  onRetry: () => void;
}) {
  if (!problem) return <PageSkeleton label={`Carregando ${monthName(month)}…`} rows={4} />;
  return (
    <section className="panel month-pending">
      <p role="status">
        {problem === "offline"
          ? `Sem internet. Os dados de ${monthName(month)} não estão guardados neste aparelho.`
          : `Não foi possível carregar os dados de ${monthName(month)}.`}
      </p>
      <button type="button" className="button" onClick={onBack}>Voltar para {monthName(last)}</button>
      {problem === "failed" && <button type="button" className="text-button" onClick={onRetry}>Tentar de novo</button>}
    </section>
  );
}
