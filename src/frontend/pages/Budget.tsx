import type { Dashboard } from "../../contracts";
import { PartError } from "../components/BankNumbers";
import { Spending } from "../components/charts";
import { money, monthName } from "../format";
import { Icon } from "../components/common";
import { fold } from "../../search";
import type { OpenEditor } from "../types";

export default function Budget({
  data,
  openEditor,
  onRetry,
}: {
  data: Dashboard;
  openEditor: OpenEditor;
  onRetry: () => Promise<void>;
}) {
  const spent = Math.max(0, data.expenses);
  const remaining = data.budget - spent;
  const used = data.budget > 0 ? (spent / data.budget) * 100 : 0;
  const source = data.budgetSource;
  // Said when the user did not set it for this month.
  const unread = data.failedParts?.includes("budget");
  const origin = unread ? null
    : source?.kind === "estimate" ? `Calculado pelo app: gasto típico dos últimos ${source.months} meses completos.`
      : source?.kind === "carried" ? `Repetido de ${monthName(source.month)}, o último que você definiu.`
        : source?.kind === "removed" ? `Você tirou o limite em ${monthName(source.month)}.`
          : source?.kind === "unrecorded" ? "O app não guardou o limite mostrado neste mês."
          : !data.budget ? "Aparece quando houver três meses completos de gastos no banco." : null;
  const title = data.budget ? money(data.budget)
    : unread ? "—" : source?.kind === "removed" ? "Sem limite"
      : source?.kind === "unrecorded" ? "Sem limite registrado" : "Sem histórico suficiente";

  return (
    <div className="screen-stack budget-layout">
      <section className="feature-card budget-card">
        <div className="panel-head">
          <div>
            <span>Planejamento e limite do mês</span>
            <strong>{title}</strong>
            {origin && <small>{origin}</small>}
          </div>
          <button className="feature-button" onClick={() => openEditor({ type: "budget" })}>
            {data.budget ? "Editar" : "Definir"}
          </button>
        </div>
        {unread && <PartError onRetry={onRetry}>O limite deste mês não veio.</PartError>}
        {data.budget > 0 && (
          <>
            <progress aria-label="Limite mensal usado" value={Math.min(100, used)} max={100} />
            <div className="split">
              <span>{money(spent)} gastos</span>
              <span>
                {money(Math.abs(remaining))} {remaining < 0 ? "acima do limite" : "restantes"}
              </span>
            </div>
          </>
        )}
      </section>
      <CategoryLimits data={data} openEditor={openEditor} />
      <Spending categories={data.categories} total={data.expenses} />
    </div>
  );
}

/** Limits per category (the same every month); the push notice comes at 80% and 100%. */
function CategoryLimits({ data, openEditor }: { data: Dashboard; openEditor: OpenEditor }) {
  const spentOf = (category: string) =>
    data.categories.filter(({ name }) => fold(name) === fold(category)).reduce((sum, { amount }) => sum + amount, 0);
  return (
    <section className="panel category-limits" aria-labelledby="category-limits-title">
      <header className="panel-head">
        <div>
          <h2 id="category-limits-title">Limites por categoria</h2>
          <p>Valem para todos os meses. Você recebe um aviso aos 80% e aos 100%.</p>
        </div>
        <button className="button secondary" onClick={() => openEditor({ type: "category-budget" })}>
          <Icon name="plus" size={15} /> Adicionar
        </button>
      </header>
      {data.categoryBudgets.length === 0 ? (
        <p className="empty">Nenhum limite por categoria. Defina um para acompanhar as categorias que mais pesam.</p>
      ) : (
        <ul className="category-limit-list">
          {data.categoryBudgets.map((item) => {
            const spent = Math.max(0, spentOf(item.category));
            const used = Math.round((spent / item.amount) * 100);
            return (
              <li key={item.category}>
                <button type="button" onClick={() => openEditor({ type: "category-budget", item })} aria-label={`Editar limite de ${item.category}`}>
                  <span className="category-limit-head">
                    <strong>{item.category}</strong>
                    <span data-level={used >= 100 ? "over" : used >= 80 ? "near" : undefined}>{used}%</span>
                  </span>
                  <progress value={Math.min(100, used)} max={100} aria-hidden="true" />
                  <small>{money(spent)} de {money(item.amount)}</small>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
