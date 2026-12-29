import { useEffect, useState } from "react";
import type { FinanceService } from "../../contracts";
import type { PanelDashboard } from "../../backend/panel";
import { currentMonth, todayInSaoPaulo, addDays } from "../../date";
import { PartError, OldDataNotice } from "../components/BankNumbers";
import { BankIcon } from "../components/BankIcon";
import { EntryBadge, Icon, PageHeading } from "../components/common";
import { Difference } from "../components/Difference";
import { PanelSkeleton } from "../components/Skeleton";
import { billSituation } from "../bill";
import { money } from "../format";
import { attention } from "../insights/attention";
import { monthPace, paceFrom, type Pace } from "../insights/pace";
import { dayName, markReviewSeen, reviewWeek, shortDayName, weekHistoryFrom, weekLabel, weekReview } from "../insights/week";
import type { InvoiceAlert } from "../invoiceAlerts";
import { failed, isIncomeMatch, matchName, questions } from "../numbers";
import type { OpenEditor, Page } from "../types";
import { useEntries } from "../useEntries";
import { useInsights, type InsightSources } from "../useInsights";

/** "Revisão da semana": what went out, how the month is going and what asks for attention. */
export default function WeekReview({
  data,
  entries,
  alerts,
  hidden,
  openEditor,
  openBill,
  navigate,
  refresh,
  sources,
}: {
  /** What "Cobrança estranha" reads. */
  sources?: InsightSources;
  data: PanelDashboard;
  entries: FinanceService["entries"];
  alerts: InvoiceAlert[];
  /** Suggestions already answered, as the other screens know them. */
  hidden: ReadonlySet<string>;
  openEditor: OpenEditor;
  openBill: (cardId: string, month: string) => void;
  navigate: (page: Page) => void;
  refresh: () => Promise<unknown>;
}) {
  const today = todayInSaoPaulo();
  const latest = reviewWeek(today).end;
  const [end, setEnd] = useState(latest);
  const [listing, setListing] = useState(false);
  const week = useEntries(entries, weekHistoryFrom(end), end, data);
  const history = useEntries(entries, paceFrom(end), end, data);
  const review = week.entries ? weekReview(week.entries, end) : undefined;
  const { cases } = useInsights(sources, data);
  const start = addDays(end, -6);

  useEffect(() => markReviewSeen(latest), [latest]);

  const items = end === latest ? attention({
    question: questions(data, hidden)[0],
    invoices: alerts,
    charges: cases?.filter((item) => !item.unknown).length,
    // The limits are those of the month on screen.
    budgets: data.month === currentMonth() ? data.categoryBudgets : [],
    categories: data.categories,
  }) : [];
  const invoiceOf = (alert: InvoiceAlert) => data.invoices.find((invoice) => invoice.cardId === alert.cardId && invoice.month === alert.month);

  // Without the invoices none is listed (the alerts come empty); say so instead of looking clear.
  const invoicesMissing = end === latest && failed(data, "invoices");
  const attentionPanel = (items.length > 0 || invoicesMissing) && (
    <section className="panel screen-list" aria-labelledby="week-attention">
      <header className="panel-head"><h2 id="week-attention">Pede atenção</h2></header>
      {items.map((item) => {
        if (item.kind === "question") {
          return (
            <button type="button" className="transaction card-row" key="question" onClick={() => navigate("commitments")}>
              <span className="transaction-icon" data-tone="rose"><Icon name="receipt" size={18} /></span>
              <span className="transaction-info"><strong>{matchName(data, item.question)} {isIncomeMatch(data, item.question) ? "já caiu?" : "foi paga?"}</strong><span>Um toque para confirmar</span></span>
              <Icon name="chevronRight" size={16} />
            </button>
          );
        }
        if (item.kind === "invoice") {
          const { cardId, month, dueDate, remaining } = item.alert;
          const card = data.cards.find(({ id }) => id === cardId);
          const invoice = invoiceOf(item.alert);
          const when = invoice && billSituation(invoice, today).unsure ? "Fatura sem confirmação de pagamento"
            : dueDate < today ? `Fatura venceu ${dayName(dueDate)}`
            : dueDate === today ? "Fatura vence hoje"
            : dueDate === addDays(today, 1) ? "Fatura vence amanhã"
            : `Fatura vence ${dayName(dueDate)}`;
          return (
            <button type="button" className="transaction card-row" key={`${cardId}:${month}`} data-opens="bill" onClick={() => openBill(cardId, month)}>
              <BankIcon bank={data.accounts.find(({ id }) => id === card?.accountId)?.name} />
              <span className="transaction-info"><strong>{card?.name ?? "Cartão"}</strong><span>{when}</span></span>
              <span className="transaction-amount">{money(remaining)}</span>
              <Icon name="chevronRight" size={16} />
            </button>
          );
        }
        if (item.kind === "charges") {
          return (
            <button type="button" className="transaction card-row" key="charges" onClick={() => navigate("charges")}>
              <span className="transaction-icon" data-tone="peach"><Icon name="search" size={18} /></span>
              <span className="transaction-info"><strong>Cobrança estranha</strong><span>{item.count} para conferir</span></span>
              <Icon name="chevronRight" size={16} />
            </button>
          );
        }
        return (
          <button type="button" className="transaction card-row" key={item.category} onClick={() => navigate("analytics")}>
            <span className="transaction-icon" data-tone="lavender"><Icon name="alert" size={18} /></span>
            <span className="transaction-info">
              <strong>{item.category} passou do limite</strong>
              <span>{money(item.spent)} de {money(item.limit)}</span>
            </span>
            <Icon name="chevronRight" size={16} />
          </button>
        );
      })}
      {invoicesMissing && <PartError onRetry={refresh}>As faturas não vieram, então não aparecem aqui.</PartError>}
    </section>
  );

  const earlier = review && review.earlier.length > 0 && (
    <>
      <button type="button" className="text-button evo-link" aria-expanded={listing} onClick={() => setListing(!listing)}>
        Semanas anteriores <Icon name="chevronRight" size={15} />
      </button>
      {listing && (
        <section className="panel screen-list" aria-label="Semanas anteriores">
          {review.earlier.map((item) => (
            <button type="button" className="transaction card-row" key={item.end} onClick={() => { setEnd(item.end); setListing(false); window.scrollTo(0, 0); }}>
              <span className="transaction-info"><strong>{weekLabel(item.start, item.end)}</strong></span>
              <span className="transaction-amount">{money(item.total)}</span>
              <Icon name="chevronRight" size={16} />
            </button>
          ))}
        </section>
      )}
    </>
  );

  const back = end !== latest && (
    <button type="button" className="text-button evo-link" onClick={() => setEnd(latest)}>
      Voltar para a semana mais recente
    </button>
  );

  let body;
  if (week.entries === undefined) {
    body = <div className="screen-stack evo-detail"><PanelSkeleton label="Montando a revisão…" /></div>;
  } else if (!review) {
    body = (
      <div className="screen-stack evo-detail">
        <section className="panel"><PartError onRetry={week.reload}>O gasto da semana não veio.</PartError></section>
        {attentionPanel}
      </div>
    );
  } else if (!review.spentAnything) {
    body = (
      <div className="screen-stack evo-detail">
        <section className="panel evo-empty">
          <Icon name="calendar" size={28} />
          <h2>Nenhum gasto na semana</h2>
          <p>Se você comprou algo, o banco ainda pode não ter mandado.</p>
          <button type="button" className="text-button evo-tap" onClick={() => navigate("cards")}>Ver quando o banco atualizou</button>
        </section>
        {attentionPanel}
        {back}
        {earlier}
      </div>
    );
  } else {
    const max = Math.max(...review.days.map((day) => day.amount), 1);
    body = (
      <div className="evo-detail evo-cols">
        <div>
          <section className="panel" aria-label="Gasto da semana">
            <span className="evo-label">Saiu na semana</span>
            <strong className="evo-big">{money(review.total)}</strong>
            {review.difference === null
              ? <span className="evo-chip" data-kind="neutral"><Icon name="info" size={13} /> Comparação a partir de 4 semanas de histórico</span>
              : <Difference value={review.difference} less="a menos que o normal" more="a mais que o normal" />}
            <ul className="evo-week" aria-label="Gasto por dia, em reais">
              {review.days.map((day) => (
                <li key={day.date} data-top={day.amount === max || undefined}>
                  <span aria-hidden="true"><i style={{ height: `${Math.round((Math.max(day.amount, 0) / max) * 100)}%` }} /></span>
                  <span>{shortDayName(day.date)}</span>
                  <b>{Math.round(day.amount / 100).toLocaleString("pt-BR")}</b>
                </li>
              ))}
            </ul>
            {review.normal !== null && (
              <p className="evo-source">
                <Icon name="info" size={14} />
                Normal é a média das {review.earlier.length} semanas anteriores: {money(review.normal)}.
              </p>
            )}
          </section>
          {review.normal !== null && (
            history.entries === undefined ? <PanelSkeleton rows={2} label="Comparando os meses…" />
              : history.entries === null ? (
                <section className="panel">
                  <header className="panel-head"><h2>Ritmo do mês</h2></header>
                  <PartError onRetry={history.reload}>A comparação com os meses anteriores não veio. O gasto da semana está certo.</PartError>
                </section>
              ) : <Rhythm pace={monthPace(history.entries, end)} />
          )}
        </div>
        <div>
          {review.biggest.length > 0 && (
            <section className="panel screen-list" aria-labelledby="week-biggest">
              <header className="panel-head"><h2 id="week-biggest">{review.biggest.length === 1 ? "Maior gasto" : `${review.biggest.length} maiores`}</h2></header>
              {review.biggest.map((entry) => (
                <button type="button" className="transaction card-row" key={entry.id} onClick={() => openEditor({ type: "entry", item: entry })}>
                  <EntryBadge entry={entry} />
                  <span className="transaction-info"><strong>{entry.description}</strong><span>{dayName(entry.date)}</span></span>
                  <span className="transaction-amount">{money(-entry.amount)}</span>
                </button>
              ))}
            </section>
          )}
          {attentionPanel}
          {back}
          {earlier}
        </div>
      </div>
    );
  }

  return (
    <>
      <OldDataNotice data={data} />
      <PageHeading title="Revisão da semana" description={weekLabel(start, end)} />
      {body}
    </>
  );
}

/** "Ritmo do mês": the running total of this month against the usual, both stopping at the reviewed day. */
function Rhythm({ pace }: { pace: Pace }) {
  if (pace.usual === null || pace.difference === null) return null;
  const points = pace.points.slice(0, pace.day);
  const top = Math.max(...points.map((point) => Math.max(point.spent ?? 0, point.usual ?? 0)), 1) * 1.08;
  const x = (day: number) => 8 + ((day - 1) / (pace.points.length - 1)) * 344;
  const y = (value: number) => 128 - (value / top) * 118;
  const line = (value: (point: (typeof points)[number]) => number) =>
    points.map((point) => `${x(point.day).toFixed(1)},${y(value(point)).toFixed(1)}`).join(" ");
  return (
    <section className="panel" aria-labelledby="week-rhythm">
      <header className="panel-head">
        <h2 id="week-rhythm">Ritmo do mês</h2>
        <Difference value={pace.difference} less="abaixo" more="acima" />
      </header>
      <p className="subtle">
        Até o dia {pace.day} saíram <strong>{money(pace.spent)}</strong>. No costume, {money(pace.usual)}.
      </p>
      <svg
        className="evo-rhythm"
        viewBox="0 0 360 150"
        role="img"
        aria-label={`Gasto acumulado até o dia ${pace.day}: ${money(pace.spent)}. No costume, ${money(pace.usual)} até o mesmo dia.`}
      >
        <line x1="8" y1="128" x2="352" y2="128" stroke="var(--line)" />
        <polyline points={line((point) => point.usual ?? 0)} fill="none" stroke="var(--muted)" strokeWidth="2" strokeDasharray="4 4" strokeLinejoin="round" />
        <polyline points={line((point) => point.spent ?? 0)} fill="none" stroke="var(--primary)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={x(pace.day)} cy={y(pace.spent)} r="4.5" fill="var(--primary)" />
        {pace.day >= 6 && <text x="8" y="144">dia 1</text>}
        <text x={x(pace.day)} y="144" textAnchor={pace.day < 6 ? "start" : pace.day > 27 ? "end" : "middle"}>dia {pace.day}</text>
      </svg>
      <div className="evo-legend">
        <span><i />Este mês</span>
        <span><i className="ref" />Costume ({pace.compared.length} {pace.compared.length === 1 ? "mês" : "meses"}, mesmo dia)</span>
      </div>
    </section>
  );
}
