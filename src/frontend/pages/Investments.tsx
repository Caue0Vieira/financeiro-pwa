import { useEffect, useId, useState } from "react";
import type { BankConnection, Dashboard, InvestmentMovement, InvestmentPlan, Valuation } from "../../contracts";
import type { MonthlyReturn } from "../../investments/analysis";
import { signedPercent, termsLabel } from "../../investments/labels";
import { addDays, shiftMonth, todayInSaoPaulo } from "../../date";
import { Icon, PageHeading } from "../components/common";
import { dateLabel, money, monthName } from "../format";
import type { FinanceCommands, OpenEditor } from "../types";
import { movementLabel, portfolioAllocation, portfolioMovementSummary } from "../assistantContext";

const ranges = [
  [1, "1M"],
  [3, "3M"],
  [6, "6M"],
  [12, "1A"],
  [0, "Tudo"],
] as const;

function PortfolioChart({ series }: { series: Valuation[] }) {
  const gradient = useId();
  if (series.length < 2)
    return <p className="empty">Registre avaliações em datas diferentes para ver a evolução.</p>;
  const values = series.map(({ value }) => value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const timeline = series.map(({ date }) => Date.parse(date + "T00:00:00Z"));
  const first = timeline[0];
  const duration = timeline.at(-1)! - first;
  const points = series.map(({ value }, index) => ({
    x: 2 + ((timeline[index] - first) / Math.max(1, duration)) * 314,
    y: 87 - ((value - low) / Math.max(1, high - low)) * 67,
  }));
  const polyline = points.map(({ x, y }) => `${x},${y}`).join(" ");
  const latest = points.at(-1)!;
  return (
    <figure className="portfolio-chart">
      <svg
        viewBox="0 0 320 104"
        role="img"
        aria-label={`Patrimônio de ${money(values[0])} a ${money(values.at(-1)!)} no período`}
      >
        <defs>
          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--portfolio-line)" stopOpacity=".26" />
            <stop offset="1" stopColor="var(--portfolio-line)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <polygon fill={`url(#${gradient})`} points={`2,104 ${polyline} 316,104`} />
        <polyline
          points={polyline}
          fill="none"
          stroke="var(--portfolio-line)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        <circle cx={latest.x} cy={latest.y} r="3" fill="var(--portfolio-line)" />
      </svg>
      <figcaption>
        <span>{dateLabel(series[0].date)}</span>
        <span>{dateLabel(series.at(-1)!.date)}</span>
      </figcaption>
    </figure>
  );
}

const percent = (value: number) => value.toLocaleString("pt-BR", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });

export default function Investments({ data, setModal, commands, onConnections }: {
  data: Dashboard; setModal: OpenEditor; onConnections?: () => void;
  commands: Pick<FinanceCommands, "investmentMovements" | "investmentPlan" | "investmentPerformance" | "bankConnections" | "mutate">;
}) {
  const [range, setRange] = useState<(typeof ranges)[number][0]>(1);
  const contributed = data.investments.reduce((sum, item) => sum + item.contributed, 0);
  const allocation = portfolioAllocation(data);
  const today = todayInSaoPaulo();
  const from = range ? shiftMonth(today.slice(0, 7), 1 - range) + "-01" : "";
  const series = data.valuations.filter(({ date }) => date >= from);
  const [activity, setActivity] = useState<{ key: string; rows: InvestmentMovement[]; error?: string }>();
  const [plan, setPlan] = useState<InvestmentPlan | null>();
  const [planFailed, setPlanFailed] = useState(false);
  const [selectedMovement, setSelectedMovement] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [revision, setRevision] = useState(0);
  const [performance, setPerformance] = useState<MonthlyReturn[]>([]);
  const [reconnect, setReconnect] = useState<BankConnection[]>([]);
  const activityFrom = from || "1900-01-01";
  const activityKey = activityFrom + ":" + today;
  const movements = activity?.key === activityKey ? activity.rows : [];
  const movementSummary = movements.length ? portfolioMovementSummary(series, movements) : null;
  const upcomingMaturities = data.investments.filter(({ maturesOn }) => maturesOn && maturesOn >= today && maturesOn <= addDays(today, 30))
    .sort((left, right) => left.maturesOn!.localeCompare(right.maturesOn!));
  useEffect(() => {
    let active = true;
    commands.investmentMovements(activityFrom, today).then((rows) => {
      if (active) setActivity({ key: activityKey, rows });
    }).catch(() => {
      if (active) setActivity({ key: activityKey, rows: [], error: "Não consegui carregar as movimentações." });
    });
    return () => { active = false; };
  }, [commands.investmentMovements, data, activityFrom, today, activityKey, revision]);
  useEffect(() => {
    let active = true;
    commands.investmentPerformance().then((rows) => {
      if (active) setPerformance(rows);
    }).catch(() => {
      if (active) setPerformance([]);
    });
    return () => { active = false; };
  }, [commands.investmentPerformance, data]);
  // A connection made before investments were read is asked to reconnect once, by the app itself.
  useEffect(() => {
    let active = true;
    commands.bankConnections?.list().then((items) => {
      if (active) setReconnect(items.filter(({ investments }) => investments === "reconnect"));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [commands.bankConnections, data]);
  useEffect(() => {
    let active = true;
    commands.investmentPlan().then((value) => {
      if (active) { setPlan(value); setPlanFailed(false); }
    }).catch(() => {
      if (active) setPlanFailed(true);
    });
    return () => { active = false; };
  }, [commands.investmentPlan, data]);

  async function deleteMovement(id: string) {
    if (deleting) return;
    setDeleting(true);
    try {
      await commands.mutate({ type: "deleteInvestmentMovement", id });
      setSelectedMovement("");
      setRevision((value) => value + 1);
    } catch {
      setActivity((current) => current && { ...current, error: "Não consegui excluir a movimentação." });
    } finally {
      setDeleting(false);
    }
  }
  const startValue = series[0]?.value ?? 0;
  const movement = series.length > 1 ? series.at(-1)!.value - startValue : undefined;
  return (
    <>
      <PageHeading
        title="Investimentos"
        action={
          <button className="icon-button" onClick={() => setRange(0)} aria-label="Ver todo o histórico">
            <Icon name="chart" size={20} />
          </button>
        }
      />
      <section className="panel portfolio-overview">
        <header className="analysis-total">
          <span>Patrimônio investido</span>
          <strong>{money(data.invested)}</strong>
          {movement !== undefined ? (
            <p className={movement >= 0 ? "income" : "expense-change"}>
              <Icon name={movement >= 0 ? "arrowUp" : "arrowDown"} size={15} />
              {movement > 0 ? "+" : ""}
              {money(movement)}
              {startValue > 0
                ? ` (${(movement / startValue).toLocaleString("pt-BR", { style: "percent", maximumFractionDigits: 1 })})`
                : ""}{" "}
              no período
            </p>
          ) : (
            contributed > 0 && (
              <p className={data.invested >= contributed ? "income" : "expense-change"}>
                {money(data.invested - contributed)} sobre o valor aplicado
              </p>
            )
          )}
        </header>
        <PortfolioChart series={series} />
        {movementSummary && (
          <p className="empty">Fluxo líquido registrado entre avaliações {money(movementSummary.cashIn)} ·
            Resultado estimado após movimentações {money(movementSummary.result)}. Confira se o histórico está completo.</p>
        )}
      </section>
      <div className="segmented period-tabs portfolio-tabs" role="group" aria-label="Período da carteira">
        {ranges.map(([value, label]) => (
          <button
            key={value}
            aria-label={value ? `${value} ${value === 1 ? "mês" : "meses"}` : "Tudo"}
            aria-pressed={range === value}
            onClick={() => setRange(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <section className="panel screen-list portfolio-list">
        <header className="panel-head">
          <h2>Sua carteira</h2>
          {allocation.some(({ label }) => label !== "Sem classe") && (
            <span>{allocation.map(({ label, share }) =>
              label + " " + share.toLocaleString("pt-BR", { style: "percent", maximumFractionDigits: 1 })
            ).join(" · ")}</span>
          )}
        </header>
        {reconnect.length > 0 && (
          <p className="empty" role="status">
            Para trazer seus investimentos sozinho, reconecte {reconnect.map(({ bank }) => bank).join(", ")} uma vez.{" "}
            {onConnections && <button className="text-button" onClick={onConnections}>Reconectar</button>}
          </p>
        )}
        {data.investments.length === 0 ? (
          <p className="empty">
            Seus investimentos aparecem aqui sozinhos assim que um banco ou corretora conectado trouxer as posições.
            {onConnections && <> <button className="text-button" onClick={onConnections}>Conectar</button></>}
          </p>
        ) : (
          data.investments.map((item, index) => {
            const imported = item.source === "pluggy";
            const terms = termsLabel(item.indexer, item.ratePct);
            const analysis = item.analysis;
            const body = (
              <>
              <span className="transaction-icon" data-portfolio-tone={index % 3}>
                <Icon name={index % 3 === 0 ? "chart" : index % 3 === 1 ? "piggy" : "wallet"} />
              </span>
              <span className="transaction-info">
                <strong>{item.name}{imported && <> <span className="badge">Automático</span></>}</strong>
                <span>{[terms, item.assetCode, item.institution, item.maturesOn && `Vence em ${dateLabel(item.maturesOn)}`]
                  .filter(Boolean).join(" · ") || "Instituição não informada"}</span>
                {analysis?.profit !== undefined && imported && (
                  <span>
                    Resultado {money(analysis.profit)}
                    {analysis.cdiShare !== undefined && ` · rende ${Math.round(analysis.cdiShare)}% do CDI`}
                    {analysis.basis === "market" && ` · preço do Tesouro de ${dateLabel(analysis.market!.date)}`}
                    {analysis.estimated && analysis.basis === "curve" && " · atualizado na curva até hoje"}
                  </span>
                )}
              </span>
              <span className="portfolio-value">
                <strong className="transaction-amount">{money(item.value)}</strong>
                {item.contributed > 0 && (
                  <small className={item.value >= item.contributed ? "income" : "expense-change"}>
                    {percent((item.value - item.contributed) / item.contributed)}
                  </small>
                )}
              </span>
              </>
            );
            // What came from Open Finance is kept up to date by the app: nothing to edit by hand.
            return imported ? (
              <div key={item.id} className="transaction portfolio-row">{body}</div>
            ) : (
              <button key={item.id} className="transaction portfolio-row" onClick={() => setModal({ type: "investment", item })}
                aria-label={`Editar ${item.name}`}>{body}</button>
            );
          })
        )}
      </section>
      <button className="button reference-investment-cta" onClick={() => setModal({ type: "investment" })}>
        Adicionar investimento <Icon name="arrowRight" size={17} />
      </button>
      <section className="panel screen-list">
        <header className="panel-head">
          <h2>Plano de investimentos</h2>
          {plan !== undefined && !planFailed && <button className="button secondary"
            onClick={() => setModal({ type: "investment-plan", item: plan ?? undefined })}>{plan ? "Editar" : "Criar plano"}</button>}
        </header>
        {planFailed ? <p className="empty" role="status">Plano de investimentos indisponível.</p> : plan &&
          <p className="empty">{plan.objective} · {plan.horizonMonths} meses · {plan.allocation.stock}% ações ·
            {" "}{plan.allocation.fund}% fundos e ETFs · {plan.allocation.fixed_income}% renda fixa
            {plan.watchlist.length ? ` · Acompanhando ${plan.watchlist.join(", ")}` : ""}</p>}
      </section>
      {performance.length > 0 && <section className="panel screen-list" aria-label="Rentabilidade mês a mês">
        <header className="panel-head">
          <h2>Rentabilidade mês a mês</h2>
          <span>Carteira {signedPercent(performance.at(-1)!.accumulatedPct)}
            {performance.at(-1)!.cdiAccumulatedPct !== null && ` · CDI ${signedPercent(performance.at(-1)!.cdiAccumulatedPct!)}`} no acumulado</span>
        </header>
        {performance.slice(-6).reverse().map((month) => <div className="transaction" key={month.month}>
          <span className="transaction-info">
            <strong>{monthName(month.month)}</strong>
            <span>{month.cdiPct !== null ? `CDI ${signedPercent(month.cdiPct)}` : "CDI indisponível"}
              {month.month === today.slice(0, 7) && " · mês em andamento"}</span>
          </span>
          <span className="portfolio-value">
            <strong className={`transaction-amount ${month.returnPct >= 0 ? "income" : "expense-change"}`}>{signedPercent(month.returnPct)}</strong>
            {month.cdiPct !== null && month.cdiPct > 0 && <small>{Math.round((month.returnPct / month.cdiPct) * 100)}% do CDI</small>}
          </span>
        </div>)}
        <p className="empty">Calculado sozinho com o saldo de cada dia: aplicar ou resgatar não conta como ganho ou perda.</p>
      </section>}
      {upcomingMaturities.length > 0 && <section className="panel screen-list">
        <header className="panel-head"><h2>Vencimentos em até 30 dias</h2></header>
        {upcomingMaturities.map((item) => <p className="transaction" key={item.id}>{item.name} · {dateLabel(item.maturesOn!)}</p>)}
      </section>}
      {data.investments.length > 0 && <section className="panel screen-list">
        <header className="panel-head">
          <h2>Movimentações</h2>
          <button className="button secondary" onClick={() => setModal({ type: "investment-movement" })}>Registrar</button>
        </header>
        {activity?.key === activityKey && activity.error && <p className="empty" role="status">{activity.error}</p>}
        {activity?.key === activityKey && !activity.error && !movements.length && <p className="empty">Nenhuma movimentação nesse período.</p>}
        {movements.slice(0, 30).map((item) => <div className="transaction" key={item.id}>
          <span className="transaction-info"><strong>{movementLabel[item.kind]} · {money(item.amount)}</strong>
            <span>{data.investments.find(({ id }) => id === item.investmentId)?.name} · {dateLabel(item.date)}</span>
          </span>
          {item.source === "pluggy" ? <span className="badge">Automático</span> : selectedMovement === item.id ? <>
            <button className="button secondary" disabled={deleting} onClick={() => setSelectedMovement("")}>Voltar</button>
            <button className="button" disabled={deleting} onClick={() => void deleteMovement(item.id)}>Confirmar exclusão</button>
          </> : <button className="button secondary" disabled={deleting} onClick={() => setSelectedMovement(item.id)}>Excluir</button>}
        </div>)}
        {movements.length > 30 && <p className="empty">Mostrando as 30 movimentações mais recentes do período.</p>}
      </section>}
    </>
  );
}
