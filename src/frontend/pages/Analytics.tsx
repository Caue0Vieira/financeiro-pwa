import { useEffect, useState } from "react";
import type { AnalysisPeriod, Dashboard, Entry, FinanceService, SpendingAnalysis, Summaries } from "../../contracts";
import { currentMonth, dateInMonth, shiftMonth, todayInSaoPaulo } from "../../date";
import { Icon } from "../components/common";
import { AnalyticsSkeleton } from "../components/Skeleton";
import { SummaryHistory } from "../components/SummaryCard";
import { WhereItGoes } from "../components/WhereItGoes";
import type { InsightSources } from "../useInsights";
import { useTabLens } from "../glass/useTabLens";
import { dateLabel, money, monthName } from "../format";

const periods = [
  ["week", "Semana"],
  ["month", "Mês"],
  ["year", "Ano"],
] as const;
const monthShort = new Intl.DateTimeFormat("pt-BR", { month: "short", timeZone: "UTC" });
const axisMoney = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });

export default function Analytics({
  month,
  analyze,
  revision,
  summaries,
  sources,
  openEditor,
  onAllStores,
  onSetGoal,
}: {
  summaries?: Summaries;
  month: string;
  analyze: FinanceService["analysis"];
  revision: Dashboard;
  sources: InsightSources;
  openEditor: (entry: Entry) => void;
  onAllStores: () => void;
  onSetGoal: () => void;
}) {
  const [period, setPeriod] = useState<AnalysisPeriod>("month");
  const [analysis, setAnalysis] = useState<SpendingAnalysis>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [activeDate, setActiveDate] = useState<string>();
  const lens = useTabLens<HTMLDivElement>({
    look: "pill",
    selected: periods.findIndex(([value]) => value === period),
    pick: (index) => setPeriod(periods[index][0]),
  });
  const anchor = month === currentMonth() ? todayInSaoPaulo() : dateInMonth(month, 31);

  useEffect(() => {
    let current = true;
    setAnalysis(undefined);
    setError(false);
    setActiveDate(undefined);
    void analyze(anchor, period)
      .then((result) => {
        if (current) setAnalysis(result);
      })
      .catch(() => {
        if (current) setError(true);
      });
    return () => {
      current = false;
    };
  }, [analyze, anchor, period, attempt, revision]);

  const points =
    period === "month"
      ? Array.from({ length: 6 }, (_, index) => {
          const itemMonth = shiftMonth(month, index - 5);
          return {
            date: itemMonth + "-01",
            amount: revision.trend.find((point) => point.month === itemMonth)?.expenses ?? 0,
          };
        })
      : (analysis?.points ?? []);
  const point =
    points.find(({ date }) => date === activeDate) ??
    points.findLast(({ date }) => date <= anchor) ??
    points[0];
  const peak = Math.max(1, ...points.map(({ amount }) => amount));
  const step = 10 ** Math.floor(Math.log10(peak));
  const max = Math.max(10000, Math.ceil(peak / step) * step);
  const change =
    analysis && analysis.previous > 0
      ? ((analysis.total - analysis.previous) / analysis.previous) * 100
      : undefined;
  const spending = analysis?.categories.filter(({ amount }) => amount > 0) ?? [];

  return (
    <>
      <div
        className="segmented period-tabs period-glass"
        role="group"
        aria-label="Período da análise"
        data-own-gestures
        ref={lens.host}
        {...lens.handlers}
      >
        {periods.map(([value, label]) => (
          <button key={value} data-lens-item aria-pressed={period === value} onClick={() => setPeriod(value)}>
            {label}
          </button>
        ))}
        <canvas ref={lens.canvas} className="lens-glass" aria-hidden="true" />
      </div>
      {error && (
        <div className="panel">
          <p role="alert">Não foi possível carregar a análise.</p>
          <button className="button secondary" onClick={() => setAttempt((n) => n + 1)}>
            Tentar novamente
          </button>
        </div>
      )}
      {!analysis && !error && <AnalyticsSkeleton />}
      {analysis && (
        <div className="analytics-layout">
          <section className="panel analysis-chart">
            <header className="analysis-total">
              <span>Total gasto</span>
              <strong>{money(analysis.total)}</strong>
              {change !== undefined && (
                <p className={change <= 0 ? "income" : "expense-change"}>
                  <Icon name={change <= 0 ? "arrowDown" : "arrowUp"} size={15} />
                  {change === 0
                    ? "Igual ao período anterior"
                    : `${Math.abs(change).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% a ${change < 0 ? "menos" : "mais"} que no período anterior`}
                </p>
              )}
            </header>
            <div className="spend-chart">
              <div className="spend-axis" aria-hidden="true">
                {[1, 0.75, 0.5, 0.25, 0].map((fraction) => (
                  <span key={fraction}>{axisMoney.format((max * fraction) / 100)}</span>
                ))}
              </div>
              <div className="spend-plot">
                <div className="chart-lines" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </div>
                {points.map(({ date, amount }) => {
                  const label =
                    period === "week"
                      ? date.slice(8)
                      : monthShort.format(new Date(date + "T12:00:00Z")).slice(0, 3);
                  const height = (Math.max(0, amount) / max) * 100;
                  return (
                    <button
                      key={date}
                      type="button"
                      aria-label={`${period === "week" ? dateLabel(date) : monthName(date.slice(0, 7))}, ${money(amount)}`}
                      aria-pressed={point?.date === date}
                      onClick={() => setActiveDate(date)}
                    >
                      <span className="spend-bar-track" aria-hidden="true">
                        <i style={{ height: `${height}%` }} />
                        {point?.date === date && (
                          <span className="spend-pop" style={{ bottom: `calc(${height}% + 8px)` }}>
                            {money(amount)}
                          </span>
                        )}
                      </span>
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
          <WhereItGoes
            data={revision}
            period={period}
            categories={spending}
            sources={sources}
            openEditor={openEditor}
            onAllStores={onAllStores}
            onMonthView={() => setPeriod("month")}
          />
        </div>
      )}
      {analysis && analysis.tags.length > 0 && (
        <section className="panel screen-list tag-totals" aria-labelledby="tag-totals-title">
          <header className="panel-head">
            <h2 id="tag-totals-title">Gastos por tag no período</h2>
          </header>
          {analysis.tags.map(({ name, amount }) => (
            <div className="transaction" key={name}>
              <div className="transaction-info">
                <strong>#{name}</strong>
              </div>
              <strong className="transaction-amount">{money(amount)}</strong>
            </div>
          ))}
        </section>
      )}
      {summaries && <SummaryHistory summaries={summaries} onSetGoal={onSetGoal} />}
    </>
  );
}
