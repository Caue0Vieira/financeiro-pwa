import type { Dashboard, Entry } from "../../contracts";
import { todayInSaoPaulo } from "../../date";
import { PartError, OldDataNotice } from "../components/BankNumbers";
import { Icon, PageHeading } from "../components/common";
import { PanelSkeleton } from "../components/Skeleton";
import { StoreList, storesNote } from "../components/StoreList";
import { monthStores } from "../insights/purchases";
import { monthName } from "../format";
import { useInsights, type InsightSources } from "../useInsights";

/** Every shop of the month: "Ver todas as lojas". */
export default function Stores({ data, sources, placeholder, openEditor }: {
  data: Dashboard;
  sources: InsightSources;
  /** Set while the month chosen is not here yet. */
  placeholder?: React.ReactNode;
  openEditor: (entry: Entry) => void;
}) {
  const insights = useInsights(sources, data);
  const title = <PageHeading title="Onde vai, por loja" description={monthName(data.month)} />;
  if (placeholder) return <>{title}{placeholder}</>;
  const result = insights.entries && monthStores(insights.entries, data.recurrences, data.month, todayInSaoPaulo());
  return (
    <>
      <OldDataNotice data={data} />
      {title}
      <div className="screen-stack evo-detail">
        {insights.entries === undefined ? <PanelSkeleton label="Juntando as compras…" />
          : !result ? (
            <section className="panel"><PartError onRetry={insights.retry}>As compras deste mês não vieram inteiras.</PartError></section>
          ) : !result.stores.length ? (
            <section className="panel evo-empty">
              <Icon name="store" size={28} />
              <h2>Nenhuma compra no mês</h2>
              <p>As lojas aparecem quando o banco mandar as compras.</p>
            </section>
          ) : (
            <>
              <section className="panel screen-list"><StoreList data={data} result={result} openEditor={openEditor} /></section>
              <p className="evo-source"><Icon name="info" size={14} /> {storesNote(result)}</p>
            </>
          )}
      </div>
    </>
  );
}
