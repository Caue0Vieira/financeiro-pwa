import { useState } from "react";
import type { AnalysisPeriod, Dashboard, Entry } from "../../contracts";
import { todayInSaoPaulo } from "../../date";
import { money } from "../format";
import { useInsights, type InsightSources } from "../useInsights";
import { PartError } from "./BankNumbers";
import { categoryAppearance, Icon } from "./common";
import { PanelSkeleton } from "./Skeleton";
import { StoreList, storesNote } from "./StoreList";
import { monthStores } from "../insights/purchases";

const shown = 4;
/** Coming back from "Ver todas as lojas" lands on the same side of the switch. */
let grouping: "category" | "store" = "category";

/** "Onde vai": by category (the period chosen) or by shop (the month, against the one before). */
export function WhereItGoes({ data, period, categories, sources, openEditor, onAllStores, onMonthView }: {
  data: Dashboard;
  period: AnalysisPeriod;
  categories: { name: string; amount: number }[];
  sources: InsightSources;
  openEditor: (entry: Entry) => void;
  onAllStores: () => void;
  onMonthView: () => void;
}) {
  const [by, setBy] = useState(grouping);
  const [all, setAll] = useState(false);
  const insights = useInsights(sources, data);
  const total = categories.reduce((sum, { amount }) => sum + amount, 0);
  const result = by === "store" && period === "month" && insights.entries ? monthStores(insights.entries, data.recurrences, data.month, todayInSaoPaulo()) : undefined;
  const choose = (next: typeof grouping) => {
    grouping = next;
    setBy(next);
  };

  return (
    <section className="panel screen-list" aria-labelledby="where-it-goes">
      <header className="panel-head"><h2 id="where-it-goes">Onde vai</h2></header>
      <div className="segmented period-tabs evo-catseg" role="group" aria-label="Agrupar por">
        <button type="button" className="evo-tap" aria-pressed={by === "category"} onClick={() => choose("category")}>Categoria</button>
        <button type="button" className="evo-tap" aria-pressed={by === "store"} onClick={() => choose("store")}>Loja</button>
      </div>
      {by === "category" ? (
        <>
          {categories.length === 0 && <p className="empty">Nenhuma despesa por categoria neste período.</p>}
          {categories.slice(0, all ? undefined : shown).map(({ name, amount }) => {
            const appearance = categoryAppearance(name);
            return (
              <div className="transaction" key={name}>
                <span className="transaction-icon" data-category={appearance.tone}>
                  <Icon name={appearance.icon} />
                </span>
                <div className="transaction-info">
                  <strong>{name}</strong>
                </div>
                <span className="category-percent">{Math.round((amount / total) * 100)}%</span>
                <strong className="transaction-amount">{money(amount)}</strong>
              </div>
            );
          })}
          {categories.length > shown && (
            <button type="button" className="text-button evo-link" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? "Ver menos" : "Ver todas as categorias"} <Icon name="chevronRight" size={15} />
            </button>
          )}
        </>
      ) : period !== "month" ? (
        <>
          <p className="empty">A comparação por loja é de um mês com o outro.</p>
          <button type="button" className="text-button evo-link" onClick={onMonthView}>Ver o mês <Icon name="chevronRight" size={15} /></button>
        </>
      ) : insights.entries === undefined ? (
        <PanelSkeleton rows={4} label="Juntando as compras…" />
      ) : !result ? (
        <PartError onRetry={insights.retry}>As compras deste mês não vieram inteiras. Não mostro o ranking pela metade.</PartError>
      ) : (
        <>
          {result.stores.length === 0 && <p className="empty">Nenhuma compra com nome de loja neste mês.</p>}
          <StoreList data={data} result={result} limit={shown} openEditor={openEditor} />
          {result.stores.length > shown && (
            <button type="button" className="text-button evo-link" onClick={onAllStores}>
              Ver todas as lojas <Icon name="chevronRight" size={15} />
            </button>
          )}
          <p className="evo-source"><Icon name="info" size={14} /> {storesNote(result)}</p>
        </>
      )}
    </section>
  );
}
