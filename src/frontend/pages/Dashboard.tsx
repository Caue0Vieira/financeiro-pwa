import type { CSSProperties, ReactNode } from "react";
import type { PanelDashboard as DashboardData } from "../../backend/panel";
import { MatchQuestion, OldDataNotice, PartError } from "../components/BankNumbers";
import { failed, matchFor, missingText, oldBank, paidByItself, partialBanks, questions, toPayNow, totalDoubts } from "../numbers";
import type { MatchActions } from "../useMatchActions";
import { useOnline } from "../useOnline";
import { Amount, HideAmounts } from "../components/Amount";
import { AskNix } from "../components/AskNix";
import { Bell } from "../components/Bell";
import { Avatar, Entries, EntryBadge, EntryRow, Icon, MonthInput, type IconName } from "../components/common";
import { HomeCardArt } from "../components/HomeCardArt";
import { bankConnected, dueSoon } from "../commitments";
import { SummaryLine } from "../components/SummaryCard";
import { addDays, currentMonth, todayInSaoPaulo } from "../../date";
import { monthLabel, monthOnly } from "../../summary";
import { dateLabel, money } from "../format";
import { NetWorthCard } from "../components/NetWorthCard";
import type { OpenEditor, Page } from "../types";

export default function Dashboard({
  data,
  placeholder,
  monthFailed = false,
  monthControl,
  month,
  onMonth,
  unread,
  onAskNix,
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
  /** The month chosen is not coming (the placeholder says why): nothing on screen looks like loading. */
  monthFailed?: boolean;
  monthControl: ReactNode;
  /** The month chosen, which can be ahead of `data.month` while it loads. */
  month: string;
  onMonth: (month: string) => void;
  /** Notices not read yet, for the bell. */
  unread: number;
  /** Opens the chat with the keyboard; runs inside the tap. */
  onAskNix: () => void;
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
  const balanceText = money(data.projectedSurplus);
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
    <header className="ic-top">
      <div className="ic-me">
        <Avatar profile={data.profile} />
        <span>
          <small>{greeting}</small>
          <h1 tabIndex={-1}>{name || "Visão geral"}</h1>
        </span>
        {/* Over the whole block, so the title stays a title for screen readers. */}
        <button type="button" onClick={() => navigate("profile")} aria-label="Abrir perfil" />
      </div>
      <div className="home-period">{monthControl}</div>
      <Bell className="home-bell" size={21} unread={unread} onOpen={() => navigate("notifications")} />
    </header>
  );

  // Nothing came yet: say how the numbers arrive instead of showing zeros.
  const nothingYet = !placeholder && !data.failedParts?.length && !data.accounts.length && !data.cards.length
    && !data.recent.length && !data.upcoming.length && !data.investments.length;

  if (nothingYet) {
    return (
      <>
        {null}
        {heading}
        <AskNix onAsk={onAskNix} />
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
    <HideAmounts hidden={!balanceVisible}>
      {placeholder ? null : <OldDataNotice data={data} />}
      {heading}
      <div className="home-layout">
        {/* The field and the month stay where they are in the tree while a month loads: the focus (and the
            iPhone's month wheel) stays on them. The numbers of another month never show. */}
        <div className="home-hero-stack">
          <AskNix onAsk={onAskNix} />
          <section className="home-balance" aria-label="Sobra do mês">
            <div className="home-balance-content">
              <span className="home-balance-label">Sobra do mês</span>
              <label className="ic-month">
                <span aria-live="polite">
                  Sobra de {month.slice(0, 4) === currentMonth().slice(0, 4) ? monthOnly(month) : monthLabel(month)}
                  <Icon name="chevronDown" size={14} />
                </span>
                <MonthInput month={month} onMonth={onMonth} label="Escolher o mês" />
              </label>
              {placeholder ? monthFailed
                ? <p className="home-balance-none">Sobra indisponível</p>
                : <div className="home-balance-wait" aria-hidden="true" /> : <>
              <div className="home-balance-amount">
                <strong style={{ "--amount-chars": balanceText.length } as CSSProperties}><Amount text={balanceText} /></strong>
                <button
                  type="button"
                  onClick={onToggleBalance}
                  aria-label={balanceVisible ? "Ocultar valores" : "Mostrar valores"}
                >
                  <Icon name={balanceVisible ? "eye" : "eyeOff"} size={16} />
                </button>
              </div>
              <p className="home-confirmed">
                {/* The arrow would tell whether the month is short. */}
                <Icon name={!balanceVisible ? "eyeOff" : confirmedBalance >= 0 ? "arrowUp" : "arrowDown"} size={14} />
                <strong><Amount text={`${confirmedBalance > 0 ? "+" : ""}${money(confirmedBalance)}`} /></strong>{" "}
                confirmado no mês
              </p>
              {balanceDoubts && <p className={balanceDoubts === doubts ? "home-doubt home-doubt-repeated" : "home-doubt"}>{balanceDoubts}</p>}
              </>}
              <p className="home-explain">Entradas menos gastos do mês. Não é o saldo do banco.</p>
            </div>
            {!placeholder && <HomeCardArt data={data} />}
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
          {!placeholder && partial.length > 0 && (
            <button type="button" className="evo-fresh" onClick={() => navigate("cards")}>
              <i aria-hidden="true" />
              <span>{partial.length === 1
                ? `${partial[0].name}: ${missingText(partial[0].stale).toLocaleLowerCase("pt-BR")} nesta atualização`
                : `${partial.length} bancos atualizaram só em parte`}</span>
              <Icon name="chevronRight" size={15} />
            </button>
          )}
        </div>
        {placeholder ? <div className="home-pending">{placeholder}</div> : <>
        <section className="panel home-summary" aria-label="Resumo mensal">
          <h2>Neste mês</h2>
          <dl>
            <div>
              <dt>Recebido</dt>
              <dd className="income"><Amount text={money(data.received)} /></dd>
            </div>
            <div>
              <dt>Despesas</dt>
              <dd><Amount text={money(data.expenses)} /></dd>
            </div>
            <div>
              <dt>A pagar</dt>
              <dd>{toPay.incomplete ? "incompleto" : <Amount text={money(toPay.value)} />}</dd>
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
            <MatchQuestion data={data} match={question} actions={matchActions} />
          ) : data.summary && !data.summary.dismissed ? (
            <SummaryLine
              summary={data.summary}
              onOpen={onSummaryHistory}
              onDismiss={() => onDismissSummary(data.summary!.month)}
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
          {!failed(data, "banks") && <NetWorthCard data={data} onOpen={() => navigate("networth")} />}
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
                  <span className="transaction-amount"><Amount text={money(Math.abs(entry.amount))} /></span>
                </button>
              ) : (
                <EntryRow key={entry.id} entry={entry} onEdit={editEntry} />
              )
            ))}
            {!dueSoon(data.upcoming).length && <p className="empty">Nenhuma conta prevista neste mês.</p>}
          </section>
        </aside>
        </>}
      </div>
    </HideAmounts>
  );
}
