import { Fragment, useEffect, useMemo, useState } from "react";
import type { BankConnection, Dashboard, FinanceService, InvestmentMovement, InvestmentPlan } from "../../contracts";
import { periodGain, type MonthlyReturn } from "../../investments/analysis";
import { signedPercent, termsLabel } from "../../investments/labels";
import { addDays, shiftMonth, todayInSaoPaulo } from "../../date";
import { useOnline } from "../useOnline";
import { Icon, PageHeading } from "../components/common";
import { HistoryChart } from "../components/HistoryChart";
import { staleLabel } from "../../investments/totals";
import { dateLabel, money, monthName } from "../format";
import type { FinanceCommands, OpenEditor } from "../types";
import { movementLabel, portfolioAllocation } from "../assistantContext";

const ranges = [
  [1, "1M"],
  [3, "3M"],
  [6, "6M"],
  [12, "1A"],
  [0, "Tudo"],
] as const;

const percent = (value: number) => value.toLocaleString("pt-BR", { style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero" });

type View = "portfolio" | "returns" | "movements";

export default function Investments({ data, setModal, commands, onConnections, onChanged }: {
  data: Dashboard; setModal: OpenEditor; onConnections?: () => void;
  /** Reloads the dashboard after a position is confirmed as redeemed, or brought back. */
  onChanged: () => Promise<unknown>;
  commands: Pick<FinanceCommands, "investmentMovements" | "investmentPlan" | "investmentPerformance" | "investmentHistory" | "bankConnections" | "mutate">;
}) {
  const [range, setRange] = useState<(typeof ranges)[number][0]>(1);
  const [view, setView] = useState<View>("portfolio");
  const [openAsset, setOpenAsset] = useState("");
  const [allMonths, setAllMonths] = useState(false);
  const [allMovements, setAllMovements] = useState(false);
  const contributed = data.investments.reduce((sum, item) => sum + item.contributed, 0);
  const stale = staleLabel(data.investments, money, dateLabel);
  const silent = data.investments.filter(({ bankSilentSince }) => bankSilentSince).length;
  const [saving, setSaving] = useState("");
  /** What could not be saved, shown next to the position that was touched. */
  const [redeemError, setRedeemError] = useState<{ id: string; text: string }>();
  /** The button pressed leaves the screen: focus goes to the one that takes its place. */
  const [focusNext, setFocusNext] = useState("");
  /** Undos the database already refused: the button stops asking to be tapped. */
  const [refused, setRefused] = useState<string[]>([]);
  const online = useOnline();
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
  /** Undefined while it loads, null when it could not be read. */
  const [history, setHistory] = useState<Awaited<ReturnType<FinanceService["investmentHistory"]>> | null>();
  const [reconnect, setReconnect] = useState<BankConnection[]>([]);
  const activityFrom = from || "1900-01-01";
  const activityKey = activityFrom + ":" + today;
  const movements = activity?.key === activityKey ? activity.rows : [];
  const yielded = useMemo(() => history && periodGain(history.valuations, history.flows, from), [history, from]);
  const upcomingMaturities = data.investments.filter(({ maturesOn, value }) => value > 0 && maturesOn && maturesOn >= today && maturesOn <= addDays(today, 30))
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
  useEffect(() => {
    let active = true;
    commands.investmentHistory().then((value) => {
      if (active) setHistory(value);
    }).catch(() => {
      if (active) setHistory(null);
    });
    return () => { active = false; };
  }, [commands.investmentHistory, data, revision]);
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

  useEffect(() => {
    if (!focusNext || saving) return;
    // In order of preference: the first one still on the screen.
    const next = focusNext.split(" ").map((key) => document.querySelector<HTMLButtonElement>(`[data-focus="${key}"]`)).find(Boolean);
    if (!next) return;
    next.focus();
    setFocusNext("");
  }, [focusNext, saving, data]);

  async function redeem(type: "confirmInvestmentRedeemed" | "undoInvestmentRedeemed", id: string) {
    if (saving) return;
    setSaving(id);
    setRedeemError(undefined);
    setFocusNext("");
    try {
      await commands.mutate({ type, id });
      setFocusNext(type === "confirmInvestmentRedeemed" ? `undo:${id}` : `redeem:${id} position:${id}`);
    } catch (error) {
      setRedeemError({ id, text: error instanceof Error ? error.message : "Não consegui salvar. Tente de novo." });
      // CT001: another position took its place, so asking again can't work.
      if ((error as { code?: string }).code === "CT001") setRefused((current) => [...current, id]);
      // Back to the button that was pressed (or to the position, if it left the screen).
      setFocusNext(type === "confirmInvestmentRedeemed" ? `redeem:${id} position:${id}` : `undo:${id} redeem:${id} position:${id}`);
    }
    // Also after a failure: the bank may have informed the position again in the meantime.
    await onChanged().catch(() => setRedeemError((current) => current ?? { id, text: "Não consegui atualizar a tela. Recarregue o app." }));
    setRevision((value) => value + 1);
    // The rows just moved: for a second, a tap aimed at the old place must not press anything.
    setTimeout(() => setSaving(""), 1000);
  }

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
  const redeemed = data.redeemedInvestments ?? [];
  const errorOf = (id: string, className = "portfolio-note portfolio-error") => redeemError?.id === id && <p className={className} role="alert">{redeemError.text}</p>;
  // The position (or its undo line) may be gone by the time the answer arrives.
  const looseError = redeemError && ![...data.investments, ...redeemed].some(({ id }) => id === redeemError.id);
  const redeemButton = (item: { id: string; name: string }) => (
    <button className="button secondary" data-focus={`redeem:${item.id}`} aria-label={`Já resgatei ${item.name}`}
      disabled={!online || saving !== ""} onClick={() => void redeem("confirmInvestmentRedeemed", item.id)}>Já resgatei</button>
  );
  // One list at a time keeps the screen short; a tab only exists when it has something to show.
  const views: [View, string][] = [["portfolio", "Carteira"],
    ...(performance.length ? [["returns", "Rentabilidade"] as [View, string]] : []),
    ...(data.investments.length ? [["movements", "Movimentações"] as [View, string]] : [])];
  const current: View = views.some(([value]) => value === view) ? view : "portfolio";
  const months = performance.slice(allMonths ? -12 : -3).reverse();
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
          {history === undefined ? <p aria-hidden="true">&nbsp;</p> : yielded ? (
            <p className={yielded.gain >= 0 ? "income" : "expense-change"}>
              <Icon name={yielded.gain >= 0 ? "arrowUp" : "arrowDown"} size={15} />
              {yielded.gain > 0 ? "+" : ""}
              {money(yielded.gain)}
              {yielded.gainPct !== undefined && ` (${percent(yielded.gainPct / 100)})`}{" "}
              de rendimento
            </p>
          ) : (
            !stale && contributed > 0 && (
              <p className={data.invested >= contributed ? "income" : "expense-change"}>
                {money(data.invested - contributed)} sobre o valor aplicado
              </p>
            )
          )}
          {stale && <p className="stale-total">{stale}</p>}
        </header>
        <HistoryChart series={series} name="Patrimônio" empty="Registre avaliações em datas diferentes para ver a evolução." />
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
      {views.length > 1 && (
        <div className="segmented period-tabs portfolio-tabs" role="group" aria-label="O que ver">
          {views.map(([value, label]) => (
            <button key={value} aria-pressed={current === value} onClick={() => setView(value)}>{label}</button>
          ))}
        </div>
      )}
      {current === "portfolio" && <section className="panel screen-list portfolio-list">
        <header className="panel-head">
          <h2>Sua carteira</h2>
          <button className="button secondary" onClick={() => setModal({ type: "investment" })}><Icon name="plus" size={16} /> Adicionar</button>
        </header>
        {allocation.some(({ label }) => label !== "Sem classe") && (
          <p className="portfolio-note">{allocation.map(({ label, share }) =>
            label + " " + share.toLocaleString("pt-BR", { style: "percent", maximumFractionDigits: 1 })
          ).join(" · ")}</p>
        )}
        {reconnect.length > 0 && (
          <>
            <p className="portfolio-note" role="status">
              A conexão com {reconnect.map(({ bank }) => bank).join(", ")} não está trazendo seus investimentos. Atualize no Pluggy Passport e toque em Sincronizar.
            </p>
            {onConnections && <button className="button secondary portfolio-connect" onClick={onConnections}><Icon name="bank" size={16} /> Abrir Open Finance</button>}
          </>
        )}
        {silent > 1 && <p className="portfolio-note">O banco parou de informar algumas posições. O valor de cada uma é o último que veio.</p>}
        {redeemed.map((item) => (
          <Fragment key={item.id}>
            <div className="silent-action redeemed">
              <span role="status">{item.name}: marcado como resgatado.</span>
              <button className="button secondary" data-focus={`undo:${item.id}`} aria-label={`Desfazer o resgate de ${item.name}`}
                disabled={!online || saving !== ""} aria-disabled={refused.includes(item.id) || undefined}
                onClick={() => { if (!refused.includes(item.id)) void redeem("undoInvestmentRedeemed", item.id); }}>Desfazer</button>
            </div>
            {errorOf(item.id)}
          </Fragment>
        ))}
        {looseError && <p className="portfolio-note portfolio-error" role="alert">{redeemError.text}</p>}
        {data.investments.length === 0 ? (
          <>
            <p className="portfolio-note">Seus investimentos aparecem aqui sozinhos assim que um banco ou corretora conectado trouxer as posições.</p>
            {onConnections && <button className="button secondary portfolio-connect" onClick={onConnections}><Icon name="bank" size={16} /> Conectar</button>}
          </>
        ) : (
          data.investments.map((item, index) => {
            const imported = item.source === "pluggy";
            const analysis = item.analysis;
            const terms = [termsLabel(item.indexer, item.ratePct), item.assetCode, item.maturesOn && `Vence em ${dateLabel(item.maturesOn)}`]
              .filter(Boolean).join(" · ");
            const shortLine = terms || item.institution || "Instituição não informada";
            const expanded = imported && openAsset === item.id;
            // With three or more stopped, a button on each row makes the screen long: it waits inside the details.
            const tucked = silent >= 3 && imported && Boolean(item.bankSilentSince);
            const body = (
              <>
                <span className="transaction-icon" data-portfolio-tone={index % 3}>
                  <Icon name={index % 3 === 0 ? "chart" : index % 3 === 1 ? "piggy" : "wallet"} />
                </span>
                <span className="transaction-info">
                  <strong className="portfolio-name"><span>{item.name}</span>{imported && <span className="badge">Automático</span>}</strong>
                  <span className="portfolio-short">{tucked ? `Parado desde ${dateLabel(item.updatedOn)}` : shortLine}</span>
                </span>
                <span className="portfolio-value">
                  <strong className="transaction-amount">{money(item.value)}</strong>
                  {item.contributed > 0 && !item.bankSilentSince && (
                    <small className={item.value >= item.contributed ? "income" : "expense-change"}>
                      {percent((item.value - item.contributed) / item.contributed)}
                    </small>
                  )}
                </span>
              </>
            );
            return (
              <Fragment key={item.id}>
                {imported ? (
                  // Open Finance keeps it up to date: nothing to edit, the details open instead.
                  <button className="transaction portfolio-row" aria-expanded={expanded}
                    data-focus={`position:${item.id}`}
                    onClick={() => setOpenAsset(expanded ? "" : item.id)}>{body}</button>
                ) : (
                  <button className="transaction portfolio-row" onClick={() => setModal({ type: "investment", item })}
                    aria-label={`Editar ${item.name}`}>{body}</button>
                )}
                {item.bankSilentSince && !tucked && (
                  <div className="silent-action">
                    <span>{silent > 1 ? `Sem informação desde ${dateLabel(item.updatedOn)}`
                      : `O banco parou de informar desde ${dateLabel(item.updatedOn)}. Este é o último valor.`}</span>
                    {redeemButton(item)}
                  </div>
                )}
                {expanded && tucked && <div className="silent-action">
                  <span>{terms ? `Este é o último valor. ${terms}` : "Este é o último valor."}</span>
                  {redeemButton(item)}
                </div>}
                {errorOf(item.id, "portfolio-note portfolio-error indented")}
                {expanded && analysis && (
                  <div className="portfolio-detail">
                    <span>{item.name} · {item.institution}{item.quantity ? ` · ${item.quantity.toLocaleString("pt-BR", { maximumFractionDigits: 4 })} cotas` : ""}</span>
                    {analysis.profit !== undefined && <span>
                      Resultado {money(analysis.profit)}
                      {analysis.profitPct !== undefined && ` (${signedPercent(analysis.profitPct)})`}
                      {analysis.cdiShare !== undefined && ` · rende ${Math.round(analysis.cdiShare)}% do CDI antes do imposto`}
                    </span>}
                    {analysis.curve && <span>Na curva contratada: {money(analysis.curve.gross)} bruto, {money(analysis.curve.net)} líquido de IR</span>}
                    <span>
                      {analysis.basis === "market" ? `Preço de venda do Tesouro de ${dateLabel(analysis.market!.date)}`
                        : analysis.estimated ? `Saldo de ${dateLabel(item.updatedOn)} atualizado na curva até hoje`
                        : `Saldo informado em ${dateLabel(item.updatedOn)}`}
                    </span>
                  </div>
                )}
              </Fragment>
            );
          })
        )}
        <div className="transaction portfolio-plan">
          <span className="transaction-info">
            <strong>Plano de investimentos</strong>
            <span className="portfolio-short">{planFailed ? "Indisponível agora" : plan
              ? `${plan.objective} · ${plan.horizonMonths} meses · ${plan.allocation.stock}/${plan.allocation.fund}/${plan.allocation.fixed_income}%`
              : "Defina objetivo e prazo para o Nix sugerir aportes"}</span>
          </span>
          {plan !== undefined && !planFailed && <button className="button secondary"
            onClick={() => setModal({ type: "investment-plan", item: plan ?? undefined })}>{plan ? "Editar" : "Criar plano"}</button>}
        </div>
        {upcomingMaturities.length > 0 && <p className="portfolio-note">
          Vencem em até 30 dias: {upcomingMaturities.map((item) => `${item.name} (${dateLabel(item.maturesOn!)})`).join(", ")}
        </p>}
      </section>}
      {current === "returns" && <section className="panel screen-list" aria-label="Rentabilidade mês a mês">
        <header className="panel-head">
          <h2>Rentabilidade mês a mês</h2>
          {performance.length > 3 && <button className="text-button" aria-expanded={allMonths} onClick={() => setAllMonths(!allMonths)}>
            {allMonths ? "Ver menos" : `Ver todos (${Math.min(performance.length, 12)})`}
          </button>}
        </header>
        <p className="portfolio-note">Acumulado: carteira {signedPercent(performance.at(-1)!.accumulatedPct)}
          {performance.at(-1)!.cdiAccumulatedPct !== null && ` · CDI ${signedPercent(performance.at(-1)!.cdiAccumulatedPct!)}`}.
          Aplicar ou resgatar não conta como ganho ou perda.</p>
        {months.map((month) => <div className="transaction" key={month.month}>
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
      </section>}
      {current === "movements" && <section className="panel screen-list">
        <header className="panel-head">
          <h2>Movimentações</h2>
          <button className="button secondary" onClick={() => setModal({ type: "investment-movement" })}><Icon name="plus" size={16} /> Registrar</button>
        </header>
        {yielded && movements.length > 0 && (
          <p className="portfolio-note">Fluxo líquido registrado entre avaliações {money(yielded.cashIn)} ·
            resultado estimado após movimentações {money(yielded.gain)}. Confira se o histórico está completo.</p>
        )}
        {activity?.key === activityKey && activity.error && <p className="portfolio-note" role="status">{activity.error}</p>}
        {activity?.key === activityKey && !activity.error && !movements.length && <p className="portfolio-note">Nenhuma movimentação nesse período.</p>}
        {movements.slice(0, allMovements ? 30 : 5).map((item) => <div className="transaction" key={item.id}>
          <span className="transaction-info"><strong>{movementLabel[item.kind]} · {money(item.amount)}</strong>
            <span>{[[...data.investments, ...redeemed].find(({ id }) => id === item.investmentId)?.name, dateLabel(item.date)].filter(Boolean).join(" · ")}</span>
          </span>
          {item.source === "pluggy" ? <span className="badge">Automático</span> : selectedMovement === item.id ? <>
            <button className="button secondary" disabled={deleting} onClick={() => setSelectedMovement("")}>Voltar</button>
            <button className="button" disabled={deleting} onClick={() => void deleteMovement(item.id)}>Confirmar exclusão</button>
          </> : <button className="button secondary" disabled={deleting} onClick={() => setSelectedMovement(item.id)}>Excluir</button>}
        </div>)}
        {movements.length > 5 && <button className="text-button" aria-expanded={allMovements} onClick={() => setAllMovements(!allMovements)}>
          {allMovements ? "Ver menos" : `Ver todas (${Math.min(movements.length, 30)})`}
        </button>}
        {allMovements && movements.length > 30 && <p className="portfolio-note">Mostrando as 30 movimentações mais recentes do período.</p>}
      </section>}
    </>
  );
}
