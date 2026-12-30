import type { Dashboard } from "../../contracts";
import { shiftMonth, todayInSaoPaulo } from "../../date";
import type { PanelDashboard } from "../../backend/panel";
import { netWorth, netWorthGaps, netWorthSeries, pointTotal } from "../../netWorth";
import { staleLabel } from "../../investments/totals";
import { dateLabel, money } from "../format";
import { Icon } from "./common";
import { linePoints } from "./HistoryChart";

/** Net worth on the home screen: total, how it moved in the last month and its line. Opens the full screen. */
export function NetWorthCard({ data, visible, onOpen }: { data: Dashboard & Pick<PanelDashboard, "banks">; visible: boolean; onOpen: () => void }) {
  const now = netWorth(data);
  if (!now) return null;
  const today = todayInSaoPaulo();
  const series = netWorthSeries(data.netWorthHistory, now, today, shiftMonth(today.slice(0, 7), -1) + today.slice(7));
  const change = now.total - pointTotal(series[0]);
  const stale = staleLabel(data.investments, money, dateLabel);
  const gaps = netWorthGaps(data.banks);
  // Short: the card keeps one line. The screen it opens says which banks.
  const missing = gaps.investments.length && gaps.pots.length ? "faltam dados"
    : gaps.investments.length ? "sem investimentos" : gaps.pots.length ? "sem cofrinhos" : "";
  const line = series.length > 1 && linePoints(series.map((point) => ({ date: point.date, value: pointTotal(point) })), 96, 4, 36);
  return (
    <button className="panel networth-card" onClick={onOpen}>
      <span className="networth-card-text">
        <span className="networth-card-label">Patrimônio total</span>
        <strong>{visible ? money(now.total) : "••••••"}</strong>
        <small>
          {!visible ? "Valor oculto"
            : missing ? `Incompleto: ${missing}`
            : stale ? stale
            : line ? `${change > 0 ? "+" : ""}${money(change)} desde ${dateLabel(series[0].date)}`
            : "Contas e investimentos, menos os cartões"}
        </small>
      </span>
      {line && visible && (
        <svg viewBox="0 0 96 40" aria-hidden="true">
          <polyline
            points={line.map(({ x, y }) => `${x},${y}`).join(" ")}
            fill="none" stroke="var(--portfolio-line)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
          />
        </svg>
      )}
      <Icon name="chevronRight" size={16} />
    </button>
  );
}
