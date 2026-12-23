import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Valuation } from "../../contracts";
import { dateLabel, money } from "../format";

/** Points of the series in a `width` × `height` box; the days keep their real distance. */
export function linePoints(series: readonly Valuation[], width: number, top: number, bottom: number) {
  const values = series.map(({ value }) => value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const days = series.map(({ date }) => Date.parse(date + "T00:00:00Z"));
  const duration = Math.max(1, days.at(-1)! - days[0]);
  return series.map(({ value }, index) => ({
    x: 2 + ((days[index] - days[0]) / duration) * (width - 6),
    y: high === low ? (top + bottom) / 2 : bottom - ((value - low) / (high - low)) * (bottom - top),
  }));
}

/** Value over time. The day under the pointer (or chosen with the arrows) shows its date and amount. */
export function HistoryChart({ series, name, empty }: { series: readonly Valuation[]; name: string; empty: string }) {
  const gradient = useId();
  const [chosen, setChosen] = useState<number>();
  if (series.length < 2) return <p className="empty">{empty}</p>;
  const points = linePoints(series, 320, 20, 87);
  const last = series.length - 1;
  const index = chosen === undefined ? undefined : Math.min(chosen, last);
  const mark = points[index ?? last];
  const polyline = points.map(({ x, y }) => `${x},${y}`).join(" ");
  const label = (at: number) => `${dateLabel(series[at].date)}: ${money(series[at].value)}`;

  function choose(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * 320;
    let nearest = 0;
    points.forEach((point, at) => { if (Math.abs(point.x - x) < Math.abs(points[nearest].x - x)) nearest = at; });
    setChosen(nearest);
  }
  function walk(event: KeyboardEvent) {
    const from = index ?? last;
    const target = { ArrowLeft: from - 1, ArrowDown: from - 1, ArrowRight: from + 1, ArrowUp: from + 1, Home: 0, End: last }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    setChosen(Math.max(0, Math.min(last, target)));
  }

  return (
    <figure className="portfolio-chart">
      <div
        className="history-plot"
        role="slider"
        data-own-swipe
        tabIndex={0}
        aria-label={`${name} por dia, de ${money(series[0].value)} a ${money(series[last].value)} no período`}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={index ?? last}
        aria-valuetext={label(index ?? last)}
        onPointerDown={choose}
        onPointerMove={choose}
        onPointerLeave={() => setChosen(undefined)}
        onPointerCancel={() => setChosen(undefined)}
        onBlur={() => setChosen(undefined)}
        onKeyDown={walk}
      >
        <svg viewBox="0 0 320 104" preserveAspectRatio="none" aria-hidden="true">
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
        </svg>
        {index !== undefined && <span className="history-cursor" style={{ left: `${(mark.x / 320) * 100}%` }} />}
        <span className="history-dot" style={{ left: `${(mark.x / 320) * 100}%`, top: `${(mark.y / 104) * 100}%` }} />
        {index !== undefined && (
          <span className="history-tip" data-side={mark.x < 90 ? "start" : mark.x > 230 ? "end" : undefined}
            style={{ left: `${(mark.x / 320) * 100}%` }}>
            <strong>{money(series[index].value)}</strong> {dateLabel(series[index].date)}
          </span>
        )}
      </div>
      <figcaption>
        <span>{dateLabel(series[0].date)}</span>
        <span>{dateLabel(series[last].date)}</span>
      </figcaption>
    </figure>
  );
}
