import type { ReactNode } from "react";
import type { Dashboard } from "../../contracts";
import { currentMonth, shiftMonth, todayInSaoPaulo } from "../../date";
import { money, monthName } from "../format";
import { reviewWeek, weekLabel, weekReview } from "../insights/week";
import type { Payoff } from "../insights/payoff";
import { useInsights, type InsightSources } from "../useInsights";
import { Icon } from "./common";

/** "abril", or "abril de 2028" when it is more than a year away. */
export function payoffMonth(month: string) {
  return month <= shiftMonth(currentMonth(), 11) ? monthName(month).split(" de ")[0] : monthName(month);
}

/** What the row of "Parcelas que acabam" says. */
export function payoffLine(payoff: Payoff | null | undefined) {
  if (payoff === undefined) return "Calculando…";
  if (payoff === null) return "As parcelas não vieram";
  if (!payoff.freeFrom || !payoff.base) return payoff.missing.length ? "Faltam parcelas do banco" : "Nenhuma parcela em aberto";
  return `Em ${payoffMonth(payoff.freeFrom)} libera ${payoff.missing.length ? "até " : ""}${money(payoff.base)} por mês`;
}

/** The three rows on top of "Análise". */
export function AnalysisTop({ data, sources, onReview, onCharges, onInstallments }: {
  data: Dashboard;
  sources: InsightSources;
  onReview: () => void;
  onCharges: () => void;
  onInstallments: () => void;
}) {
  const insights = useInsights(sources, data);
  const today = todayInSaoPaulo();
  const week = reviewWeek(today);
  const review = insights.entries ? weekReview(insights.entries.filter((entry) => entry.date <= week.end), week.end) : undefined;
  const marked = insights.cases?.filter((item) => item.unknown).length ?? 0;
  const count = (insights.cases?.length ?? 0) - marked;
  const row = (opens: string, icon: "calendar" | "search" | "coins", tone: string, title: string, line: ReactNode, onClick: () => void) => (
    <button type="button" className="transaction card-row" data-row={opens} onClick={onClick}>
      <span className={`transaction-icon tone-${tone}`} data-tone={tone}><Icon name={icon} size={18} /></span>
      <span className="transaction-info">
        <strong>{title}</strong>
        <span>{line}</span>
      </span>
      <Icon name="chevronRight" size={16} />
    </button>
  );

  return (
    <section className="panel screen-list evo-top" aria-label="Para você ver">
      {row("review", "calendar", "mint", "Revisão da semana",
        `${weekLabel(week.start, week.end)}${review?.spentAnything ? ` · ${money(review.total)}` : ""}`, onReview)}
      {/* Gone only when the comparison ran and found nothing; a failed one says so. */}
      {insights.cases !== undefined && (insights.cases === null || count + marked > 0) && row("charges", "search", "peach", "Cobrança estranha",
        insights.cases === null ? "Não consegui comparar agora"
          : count > 0 ? <span className="evo-warn">{count} para conferir</span> : `${marked} que você não reconheceu`, onCharges)}
      {row("installments", "coins", "teal", "Parcelas que acabam", payoffLine(insights.payoff), onInstallments)}
    </section>
  );
}
