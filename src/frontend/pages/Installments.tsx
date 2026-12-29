import { useState } from "react";
import type { Dashboard } from "../../contracts";
import { PartError, OldDataNotice } from "../components/BankNumbers";
import { payoffMonth } from "../components/AnalysisTop";
import { Icon, PageHeading } from "../components/common";
import { PanelSkeleton } from "../components/Skeleton";
import { money, monthName } from "../format";
import { useInsights, type InsightSources } from "../useInsights";

const shortMonth = (month: string) => monthName(month).slice(0, 3);
const list = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(", ")} e ${names.at(-1)}` : names[0];
const shown = 4;

/** "Parcelas que acabam": only purchases already made; no forecast of the balance. */
export default function Installments({ data, sources }: { data: Dashboard; sources: InsightSources }) {
  const insights = useInsights(sources, data);
  const [all, setAll] = useState(false);
  const title = <PageHeading title="Parcelas que acabam" description="Só o que você já comprou" />;
  const payoff = insights.payoff;

  let body;
  if (payoff === undefined) {
    body = <div className="screen-stack evo-detail"><PanelSkeleton label="Somando as parcelas…" /></div>;
  } else if (payoff === null) {
    body = (
      <div className="screen-stack evo-detail">
        <section className="panel"><PartError onRetry={insights.retry}>As parcelas não vieram. Não mostro a conta pela metade.</PartError></section>
      </div>
    );
  } else {
    const missing = payoff.missing.length > 0 && (
      <div className="evo-part">
        <strong><Icon name="alert" size={17} /> Faltam parcelas</strong>
        <p>Não vieram todas as parcelas de {list(payoff.missing)}. O que você paga por mês pode ser maior, e o mês em que libera pode ser outro.</p>
      </div>
    );
    if (!payoff.purchases.length) {
      body = (
        <div className="screen-stack evo-detail">
          {missing && <section className="panel">{missing}</section>}
          <section className="panel evo-empty">
            <Icon name="coins" size={28} />
            <h2>Nenhuma parcela em aberto</h2>
            <p>Compras parceladas que o banco mandar aparecem aqui.</p>
          </section>
        </div>
      );
    } else {
      const max = Math.max(...payoff.months.map((item) => item.amount), 1);
      body = (
        <div className="evo-detail evo-cols">
          <div>
            <section className="panel" aria-label="Quando o dinheiro fica livre">
              <span className="evo-label">A partir de {payoffMonth(payoff.freeFrom!)}, ficam livres</span>
              <strong className="evo-big">{payoff.missing.length ? "até " : ""}{money(payoff.base)} <small>por mês</small></strong>
              {missing}
              <ul className="evo-week evo-six" aria-label="Parcelas nos próximos 6 meses, em reais">
                {payoff.months.map((item) => (
                  <li key={item.month} data-top={item.amount === max && item.amount > 0 || undefined}>
                    <span aria-hidden="true"><i style={{ height: `${Math.round((item.amount / max) * 100)}%` }} /></span>
                    <span>{shortMonth(item.month)}</span>
                    <b>{Math.round(item.amount / 100).toLocaleString("pt-BR")}</b>
                  </li>
                ))}
              </ul>
              <p className="evo-source">
                <Icon name="info" size={14} />
                Parcelas já compradas, em reais por mês.{payoff.estimated ? " As próximas foram contadas pelo número da parcela (como 3 de 10)." : ""}
              </p>
            </section>
          </div>
          <div>
            <section className="panel screen-list" aria-labelledby="open-installments">
              <header className="panel-head"><h2 id="open-installments">Em aberto</h2></header>
              {(all ? payoff.purchases : payoff.purchases.slice(0, shown)).map((item) => (
                <div className="transaction" key={item.key}>
                  <span className="transaction-icon" data-tone="mint"><Icon name="coins" size={18} /></span>
                  <span className="transaction-info">
                    <strong>{item.name}</strong>
                    <span>{item.number} de {item.count}{item.later ? ` em ${payoffMonth(item.later)}` : ""} · última em {payoffMonth(item.lastMonth)}</span>
                  </span>
                  <span className="transaction-amount">{money(item.amount)}</span>
                </div>
              ))}
              {payoff.purchases.length > shown && (
                <button type="button" className="text-button evo-link" aria-expanded={all} onClick={() => setAll(!all)}>
                  {all ? "Ver menos" : `Ver todas as ${payoff.purchases.length}`} <Icon name="chevronRight" size={15} />
                </button>
              )}
            </section>
          </div>
        </div>
      );
    }
  }

  return (
    <>
      <OldDataNotice data={data} />
      {title}
      {body}
    </>
  );
}
