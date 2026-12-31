import { useState } from "react";
import type { PanelDashboard } from "../../backend/panel";
import type { Dashboard, NetWorthPoint } from "../../contracts";
import { shiftMonth, todayInSaoPaulo } from "../../date";
import { netWorth, netWorthChange, netWorthGaps, netWorthSeries, pointTotal } from "../../netWorth";
import { staleLabel } from "../../investments/totals";
import { Amount, HideAmounts } from "../components/Amount";
import { HistoryChart } from "../components/HistoryChart";
import { Icon, PageHeading, type IconName } from "../components/common";
import { dateLabel, money } from "../format";
import { bankMoment } from "../numbers";
import type { Page } from "../types";
import "./networth.css";

const ranges = [[1, "1M"], [3, "3M"], [6, "6M"], [12, "1A"], [0, "Tudo"]] as const;
const signed = (value: number) => `${value > 0 ? "+" : ""}${money(value)}`;

/** Everything the user has minus what the cards owe, how it moved and what moved it. */
export default function NetWorth({ data, navigate, hidden = false }: {
  data: Dashboard & Pick<PanelDashboard, "banks">;
  navigate: (page: Page) => void;
  /** The eye on Início: here it hides only what is set aside at the banks. */
  hidden?: boolean;
}) {
  const [range, setRange] = useState<(typeof ranges)[number][0]>(3);
  const now = netWorth(data);
  if (!now) {
    return (
      <>
        <PageHeading title="Patrimônio" />
        <section className="panel">
          <p className="empty">Conecte um banco para o app somar suas contas, investimentos e cartões aqui.</p>
          <button className="button" onClick={() => navigate("connections")}>Conectar banco</button>
        </section>
      </>
    );
  }
  const today = todayInSaoPaulo();
  const series = netWorthSeries(data.netWorthHistory, now, today, range ? shiftMonth(today.slice(0, 7), -range) + today.slice(7) : "");
  const first = series[0];
  const evolved = series.length > 1;
  const { change, arrived, total: newlySeen } = netWorthChange(series, data.reserveArrivals);
  // What a bank had set aside when the app first saw it counts as already there, so the parts add up to the change.
  const kept = now.reserved ?? 0;
  const keptBefore = evolved ? (first.reserved ?? 0) + newlySeen : kept;
  const reserving = data.accounts.filter((account) => account.reserve?.counted);
  const toldAt = reserving.map((account) => account.reserve!.at).filter((at): at is string => !!at).sort()[0];
  const gaps = netWorthGaps(data.banks);
  const listed = (names: string[]) => new Intl.ListFormat("pt-BR").format(names);
  const parts: { icon: IconName; label: string; detail: string; value: number; before: number; page: Page }[] = [
    { icon: "bank", label: "Contas", detail: "Saldo informado pelos bancos", value: now.accounts, before: first.accounts, page: "cards" },
    { icon: "chart", label: "Investimentos", detail: staleLabel(data.investments, money, dateLabel) || "Valor atual da carteira", value: now.investments, before: first.investments, page: "investments" },
    ...(kept || keptBefore ? [{
      icon: "piggy" as const, label: "Cofrinho",
      detail: reserving.length ? `${listed(reserving.map(({ name }) => name))}${toldAt ? `, ${bankMoment(toldAt)}` : ""}` : "Nada no cofrinho agora",
      value: kept, before: keptBefore, page: "cards" as const,
    }] : []),
    { icon: "card", label: "Cartões", detail: "Já gasto e ainda não pago, com parcelas futuras", value: -now.cards, before: -first.cards, page: "cards" },
  ];
  const values = series.map((point: NetWorthPoint) => ({ date: point.date, value: pointTotal(point) }));
  return (
    <>
      <PageHeading title="Patrimônio" />
      <section className="panel portfolio-overview">
        <header className="analysis-total">
          <span>Patrimônio total</span>
          <strong>{money(now.total)}</strong>
          {evolved && (
            <p className={change >= 0 ? "income" : "expense-change"}>
              <Icon name={change >= 0 ? "arrowUp" : "arrowDown"} size={15} />
              {signed(change)} desde {dateLabel(first.date)}
            </p>
          )}
        </header>
        {(gaps.investments.length > 0 || gaps.pots.length > 0 || gaps.old.length > 0) && (
          <p className="networth-gaps">
            <strong>Total incompleto.</strong>
            {gaps.investments.length > 0 && ` O app não recebe os investimentos de ${listed(gaps.investments)}.`}
            {gaps.pots.length > 0 && ` O dinheiro nos cofrinhos do ${listed(gaps.pots)} não entra.`}
            {gaps.old.length > 0 && ` O cofrinho do ${listed(gaps.old)} não veio agora: vale o último valor.`}
          </p>
        )}
        <HistoryChart series={values} name="Patrimônio"
          empty="A evolução aparece a partir de amanhã: o app guarda o total de cada dia quando os bancos atualizam." />
        {arrived.map(({ date, value }) => (
          <p className="portfolio-note" key={date}>
            O salto de {dateLabel(date)} é o cofrinho (<HideAmounts hidden={hidden}><Amount text={money(value)} /></HideAmounts>), que o app passou a ver. Não é ganho.
          </p>
        ))}
      </section>
      {data.netWorthHistory.some(({ date }) => date < today) && (
        <div className="segmented period-tabs networth-tabs" role="group" aria-label="Período do patrimônio">
          {ranges.map(([value, label]) => (
            <button key={value} aria-label={value ? `${value} ${value === 1 ? "mês" : "meses"}` : "Tudo"}
              aria-pressed={range === value} onClick={() => setRange(value)}>{label}</button>
          ))}
        </div>
      )}
      <section className="panel screen-list networth-parts">
        <header className="panel-head"><h2>De onde vem</h2></header>
        {parts.map(({ icon, label, detail, value, before, page }) => (
          <HideAmounts key={label} hidden={hidden && label === "Cofrinho"}>
            <button className="transaction portfolio-row" onClick={() => navigate(page)}>
              <span className="transaction-icon"><Icon name={icon} /></span>
              <span className="transaction-info"><strong>{label}</strong><span>{detail}</span></span>
              <span className="portfolio-value">
                <strong className="transaction-amount"><Amount text={money(value)} /></strong>
                {evolved && value !== before && <small><Amount text={signed(value - before)} /></small>}
              </span>
              <Icon name="chevronRight" size={16} />
            </button>
          </HideAmounts>
        ))}
        {now.leftOut.length > 0 && (
          <p className="portfolio-note">
            Fora da soma, por não {now.leftOut.length > 1 ? "terem" : "ter"} valor atualizado pelo banco: {now.leftOut.join(", ")}.
          </p>
        )}
      </section>
    </>
  );
}
