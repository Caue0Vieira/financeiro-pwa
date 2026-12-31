import type { Dashboard } from "../../contracts";
import { shiftMonth, todayInSaoPaulo } from "../../date";
import type { PanelDashboard } from "../../backend/panel";
import { netWorth, netWorthGaps, netWorthSeries, pointTotal, reserveArrival } from "../../netWorth";
import { staleTotal } from "../../investments/totals";
import { dateLabel, money } from "../format";
import { Amount, useAmountsHidden } from "./Amount";
import { Icon } from "./common";
import { linePoints } from "./HistoryChart";

/** Net worth on the home screen: total, how it moved in the last month and its line. Opens the full screen. */
export function NetWorthCard({ data, onOpen }: { data: Dashboard & Pick<PanelDashboard, "banks">; onOpen: () => void }) {
  const hidden = useAmountsHidden();
  const now = netWorth(data);
  if (!now) return null;
  const today = todayInSaoPaulo();
  const series = netWorthSeries(data.netWorthHistory, now, today, shiftMonth(today.slice(0, 7), -1) + today.slice(7));
  // Money set aside that started counting inside the month is left out of the change and of the line.
  const arrival = reserveArrival(series);
  const change = now.total - pointTotal(series[0]) - (arrival?.value ?? 0);
  const stale = staleTotal(data.investments);
  const gaps = netWorthGaps(data.banks);
  // Short: the card keeps one line. The screen it opens says which banks.
  const missing = gaps.investments.length && gaps.pots.length ? "faltam dados"
    : gaps.investments.length ? "sem investimentos" : gaps.pots.length ? "sem cofrinhos" : "";
  const line = series.length > 1 && linePoints(series.map((point) => ({
    date: point.date,
    value: pointTotal(point) - (arrival && point.reserved !== undefined ? arrival.value : 0),
  })), 96, 4, 36);
  return (
    <button className="panel networth-card" onClick={onOpen}>
      <span className="networth-card-text">
        <span className="networth-card-label">Patrimônio total</span>
        <strong><Amount text={money(now.total)} /></strong>
        <small>
          {missing ? `Incompleto: ${missing}`
            : stale ? <><Amount text={money(stale.value)} /> sem atualização desde {dateLabel(stale.since)}</>
            : line ? <><Amount text={`${change > 0 ? "+" : ""}${money(change)}`} /> desde {dateLabel(series[0].date)}</>
            : "Contas e investimentos, menos os cartões"}
        </small>
      </span>
      {line && (
        <svg viewBox="0 0 96 40" aria-hidden="true">
          {/* Hidden, only its room stays: the line tells whether the money went up or down. */}
          {!hidden && (
            <polyline
              points={line.map(({ x, y }) => `${x},${y}`).join(" ")}
              fill="none" stroke="var(--portfolio-line)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            />
          )}
        </svg>
      )}
      <Icon name="chevronRight" size={16} />
    </button>
  );
}
