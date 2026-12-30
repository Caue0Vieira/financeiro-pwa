import type { CSSProperties, ReactNode } from "react";
import type { PanelDashboard as DashboardData } from "../../backend/panel";
import { MatchQuestion, OldDataNotice, PartError } from "../components/BankNumbers";
import { failed, matchFor, missingText, oldBank, paidByItself, partialBanks, questions, toPayNow, totalDoubts } from "../numbers";
import type { MatchActions } from "../useMatchActions";
import { useOnline } from "../useOnline";
import { Avatar, Entries, EntryBadge, EntryRow, Icon, type IconName } from "../components/common";
import { HomeCardArt } from "../components/HomeCardArt";
import { bankConnected, dueSoon } from "../commitments";
import { SummaryCard } from "../components/SummaryCard";
import { addDays, todayInSaoPaulo } from "../../date";
import { dateLabel, money } from "../format";
import { NetWorthCard } from "../components/NetWorthCard";
import type { OpenEditor, Page } from "../types";

export default function Dashboard({
  data,
  placeholder,
  monthControl,
  invoiceReminders,
  openEditor,
  navigate,
  matchActions,
  refresh,
  balanceVisible,
  onToggleBalance,
  onDismissSummary,
  onSummaryHistory,
  review,
}: {
  data: DashboardData;
  /** Set while `data` is not the month chosen: shown in place of its numbers. */
  placeholder?: ReactNode;
  monthControl: ReactNode;
  invoiceReminders: ReactNode;
  openEditor: OpenEditor;
  navigate: (page: Page) => void;
  matchActions: MatchActions;
  refresh: () => Promise<void>;
  balanceVisible: boolean;
  onToggleBalance: () => void;
  onDismissSummary: (month: string) => void;
  onSummaryHistory: () => void;
  /** "Revisão da semana": shown only when nothing else has the highlight. */
  review: ReactNode;
}) {
  const name = data.profile.name.trim();
  const hour = Number(
    new Intl.DateTimeFormat("pt-BR", {
      hour: "2-digit",
      hourCycle: "h23",
      timeZone: "America/Fortaleza",
    }).format(),
  );
  const greeting = hour < 12 ? "Bom dia" : hour < 18 ? "Boa tarde" : "Boa noite";
  const editEntry = (item: DashboardData["recent"][number]) => openEditor({ type: "entry", item });
  // New entries go through the "Novo" button (tab bar / top bar); these are shortcuts to screens.
  const actions: { icon: IconName; label: string; page: Page }[] = [
    { icon: "chart", label: "Investir", page: "investments" },
    { icon: "receipt", label: "Contas", page: "commitments" },
    { icon: "bank", label: "Bancos", page: "cards" },
    { icon: "more", label: "Mais", page: "more" },
  ];
  const confirmedBalance = data.received - data.expenses;
  const balanceText = balanceVisible ? money(data.projectedSurplus) : "••••••";
  const today = todayInSaoPaulo();
  const yesterday = addDays(today, -1);
  const online = useOnline();
  const question = questions(data, matchActions.hidden)[0];
  const toPay = toPayNow(data);
  const doubts = totalDoubts(data);
  // The projected balance also counts what is to come in.
  const balanceDoubts = totalDoubts(data, { income: true });
  const paidAlone = paidByItself(data);
  // Old data and no internet already have their own band on top: the line is only for a partial update.
  const partial = online && !oldBank(data.banks) ? partialBanks(data.banks) : [];

  const heading = (
    <header className="home-heading">
      <div>
        <p>{greeting}</p>
        <h1 tabIndex={-1}>{name || "Visão geral"}</h1>
      </div>
      <div className="home-heading-actions">
        <div className="home-period">{monthControl}</div>
        <button
          className="profile-action home-avatar"
          onClick={() => navigate("profile")}
          aria-label="Abrir perfil"
        >
          <Avatar profile={data.profile} />
        </button>
      </div>
    </header>
  );
  // The empty first slot is the place of the old-data notice: the month selector stays where it is
  // in the tree while a month loads, so the keyboard focus stays on it.
  if (placeholder) return <>{null}{heading}{placeholder}</>;

  // Nothing came yet: say how the numbers arrive instead of showing zeros.
  const nothingYet = !data.failedParts?.length && !data.accounts.length && !data.cards.length
    && !data.recent.length && !data.upcoming.length && !data.investments.length;

  if (nothingYet) {
    return (
      <>
        {null}
        {heading}
        <section className="panel evo-empty">
          <Icon name="bank" size={28} />
          <strong>Ainda não há números</strong>
          <span>Conecte um banco no Open Finance. Contas, faturas e gastos aparecem sozinhos.</span>
          <button type="button" className="button evo-tap" onClick={() => navigate("connections")}>Conectar banco</button>
        </section>
      </>
    );
  }

  return (
    <>
      <OldDataNotice data={data} />
      {heading}
      <div className="home-layout">
        <div className="home-hero-stack">
          <section className="home-balance" aria-label="Saldo do mês">
            <div className="home-balance-content">
              <span className="home-balance-label">Saldo previsto</span>
              <div className="home-balance-amount">
                <strong style={{ "--amount-chars": balanceText.length } as CSSProperties}>{balanceText}</strong>
                <button
                  type="button"
                  onClick={onToggleBalance}
                  aria-label={balanceVisible ? "Ocultar saldo previsto" : "Mostrar saldo previsto"}
                >
                  <Icon name={balanceVisible ? "eye" : "eyeOff"} size={16} />
                </button>
              </div>
              {balanceVisible && (
                <p className="home-confirmed">
                  <Icon name={confirmedBalance >= 0 ? "arrowUp" : "arrowDown"} size={14} />
                  <strong>
                    {confirmedBalance > 0 ? "+" : ""}
                    {money(confirmedBalance)}
                  </strong>{" "}
                  confirmado no mês
                </p>
              )}
              {balanceDoubts && <p className={balanceDoubts === doubts ? "home-doubt home-doubt-repeated" : "home-doubt"}>{balanceDoubts}</p>}
            </div>
            <HomeCardArt data={data} />
          </section>
          <div className="home-quick-actions" aria-label="Ações rápidas">
            {actions.map(({ icon, label, page }) => (
              <button key={label} onClick={() => navigate(page)}>
                <span>
                  <Icon name={icon} size={22} />
                </span>
                {label}
              </button>
            ))}
          </div>
          {partial.length > 0 && (
            <button type="button" className="evo-fresh" onClick={() => navigate("cards")}>
              <i aria-hidden="true" />
              <span>{partial.length === 1
                ? `${partial[0].name}: ${missingText(partial[0].stale).toLocaleLowerCase("pt-BR")} nesta atualização`
                : `${partial.length} bancos atualizaram só em parte`}</span>
              <Icon name="chevronRight" size={15} />
            </button>
          )}
        </div>
        <section className="panel home-summary" aria-label="Resumo mensal">
          <h2>Neste mês</h2>
          <dl>
            <div>
              <dt>Recebido</dt>
              <dd className="income">{money(data.received)}</dd>
            </div>
            <div>
              <dt>Despesas</dt>
              <dd>{money(data.expenses)}</dd>
            </div>
            <div>
              <dt>A pagar</dt>
              <dd>{toPay.incomplete ? "incompleto" : money(toPay.value)}</dd>
            </div>
          </dl>
          {doubts && <small className="evo-warn">{doubts}</small>}
          {paidAlone > 0 && (
            <button type="button" className="text-button evo-link" onClick={() => navigate("commitments")}>
              <Icon name="checkCircle" size={15} /> {paidAlone === 1 ? "1 conta paga sozinha" : `${paidAlone} contas pagas sozinhas`}
            </button>
          )}
          <button className="text-button" onClick={() => navigate("analytics")}>
            Ver análise <Icon name="arrowRight" size={15} />
          </button>
        </section>
        <div className="screen-stack home-main-stack">
          {question ? (
            <MatchQuestion data={data} match={question} actions={matchActions} hideValues={!balanceVisible} />
          ) : data.summary && !data.summary.dismissed ? (
            <SummaryCard
              summary={data.summary}
              onDismiss={() => onDismissSummary(data.summary!.month)}
              onHistory={onSummaryHistory}
              onSetGoal={() => openEditor({ type: "goal" })}
            />
          ) : review}
          {invoiceReminders}
          <section className="panel recent-panel screen-list">
            <header className="panel-head">
              <h2>Transações recentes</h2>
              <button className="text-button" onClick={() => navigate("activity")}>
                Ver todas <Icon name="arrowRight" size={15} />
              </button>
            </header>
            {data.recent.length ? (
              data.recent
                .slice(0, 4)
                .map((entry) => (
                  <EntryRow
                    key={entry.id}
                    entry={entry}
                    onEdit={editEntry}
                    compact
                    dateText={
                      entry.date === today
                        ? "Hoje"
                        : entry.date === yesterday
                          ? "Ontem"
                          : dateLabel(entry.date)
                    }
                  />
                ))
            ) : (
              <Entries entries={[]} onEdit={editEntry}
                empty={bankConnected(data) ? "Os lançamentos aparecem sozinhos quando o banco manda." : undefined} />
            )}
          </section>
        </div>
        <aside className="screen-stack home-aside" aria-label="Patrimônio e vencimentos">
          {/* A total without the banks would look right and be wrong. */}
          {!failed(data, "banks") && <NetWorthCard data={data} visible={balanceVisible} onOpen={() => navigate("networth")} />}
          {failed(data, "banks") && (
            <section className="panel">
              <PartError onRetry={refresh}>Os bancos não vieram. O patrimônio fica escondido até voltar.</PartError>
            </section>
          )}
          <section className="panel upcoming-panel">
            <header className="panel-head">
              <h2>Próximos vencimentos</h2>
              <button className="text-button" onClick={() => navigate("commitments")}>
                Ver contas a pagar <Icon name="arrowRight" size={15} />
              </button>
            </header>
            {dueSoon(data.upcoming).slice(0, 3).map((entry) => (
              entry.recurrenceId && matchFor(data, { ruleId: entry.recurrenceId }, "suggested")
                && !matchActions.hidden.has(matchFor(data, { ruleId: entry.recurrenceId }, "suggested")!.id) ? (
                <button type="button" className="transaction card-row" key={entry.id} onClick={() => navigate("commitments")}>
                  <EntryBadge entry={entry} />
                  <span className="transaction-info">
                    <strong>{entry.description}</strong>
                    <span className="evo-warn">{entry.kind === "income" ? "Parece recebida" : "Parece paga"} · confirmar</span>
                  </span>
                  <span className="transaction-amount">{balanceVisible ? money(Math.abs(entry.amount)) : "••••"}</span>
                </button>
              ) : (
                <EntryRow key={entry.id} entry={entry} onEdit={editEntry} />
              )
            ))}
            {!dueSoon(data.upcoming).length && <p className="empty">Nenhuma conta prevista neste mês.</p>}
          </section>
        </aside>
      </div>
    </>
  );
}
