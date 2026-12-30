import { useState, type ReactNode } from "react";
import type { Invoice, SameBill } from "../../contracts";
import type { PanelDashboard as Dashboard } from "../../backend/panel";
import { MatchQuestion, MatchSheets, OldDataNotice, PartError, type MatchSheet } from "../components/BankNumbers";
import { failed, matchFor, paidBills, questions, shortDay, toPayNow, totalDoubts } from "../numbers";
import type { MatchActions } from "../useMatchActions";
import { useOnline } from "../useOnline";
import { BankIcon } from "../components/BankIcon";
import { billSituation } from "../bill";
import { invoiceAmounts, invoicesSummary, linkable } from "../invoiceAmounts";
import { EntryBadge, Entries, Icon, LeftOfTotal, PageHeading } from "../components/common";
import {
  bankConnected,
  installmentPlans,
  monthBreakdown,
  monthlyTotal,
  nothingListed,
  oneOffEntries,
  recurringGroups,
  type InstallmentPlan,
  type MonthBreakdown,
  type RecurringItem,
} from "../commitments";
import { cardLabel, dateLabel, money, monthName } from "../format";
import { todayInSaoPaulo } from "../../date";
import type { CommitmentMode, CommitmentView, OpenEditor } from "../types";
import { EmptyScene } from "../nix/scenes/PageScenes";

const parts: { id: keyof MonthBreakdown; label: string }[] = [
  { id: "fixed", label: "Contas fixas" },
  { id: "subscriptions", label: "Assinaturas" },
  { id: "invoices", label: "Faturas do cartão" },
  { id: "oneOff", label: "Outras contas" },
];

const views: Record<CommitmentView, { title: string; all: string; addLabel?: string; mode?: CommitmentMode }> = {
  fixed: { title: "Contas fixas", all: "Ver todas as contas fixas", addLabel: "Adicionar conta fixa", mode: "monthly" },
  subscriptions: { title: "Assinaturas", all: "Ver todas as assinaturas", addLabel: "Adicionar assinatura", mode: "subscription" },
  installments: { title: "Compras parceladas", all: "Ver todas as parcelas", addLabel: "Adicionar compra parcelada", mode: "installments" },
  invoices: { title: "Faturas do cartão", all: "Ver todas as faturas" },
  oneOff: { title: "Contas avulsas", all: "Ver todas as contas avulsas", addLabel: "Adicionar conta avulsa", mode: "once" },
  income: { title: "Receitas fixas", all: "Ver todas as receitas fixas" },
};

const monthOnly = (month: string) =>
  new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1)
    .toLocaleDateString("pt-BR", { month: "short" })
    .replace(".", "");

const shortMonth = (month: string) =>
  new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1)
    .toLocaleDateString("pt-BR", { month: "short", year: "numeric" })
    .replace(".", "")
    .replace(" de ", " ");

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Everything the screens need, computed once per render. */
function commitmentData(data: Dashboard) {
  const groups = recurringGroups(data, data.month);
  const plans = installmentPlans(data.installments);
  const oneOff = oneOffEntries(data.upcoming);
  // Installments and recurring card charges already have their own sections.
  const otherCardEntries = data.upcoming.filter(
    (entry) => entry.cardId && !entry.installmentCount && !entry.recurrenceId,
  );
  return { groups, plans, oneOff, otherCardEntries };
}

/** Month view: one collapsed section per kind, showing only what falls in the month. */
export default function Commitments({
  data,
  placeholder,
  monthControl,
  setModal,
  openView,
  matchActions,
  refresh,
  openBill,
  confirmPaid,
}: {
  data: Dashboard;
  /** Set while `data` is not the month chosen: shown in place of its numbers. */
  placeholder?: ReactNode;
  monthControl: ReactNode;
  setModal: OpenEditor;
  openView: (view: CommitmentView) => void;
  matchActions: MatchActions;
  refresh: () => Promise<void>;
  openBill: OpenBill;
  confirmPaid: ConfirmPaid;
}) {
  const online = useOnline();
  const [sheet, setSheet] = useState<MatchSheet | null>(null);
  const { groups, plans, oneOff, otherCardEntries } = commitmentData(data);
  const invoicesFailed = failed(data, "invoices");
  const billsFailed = failed(data, "recurrences");
  const toPay = toPayNow(data);
  const doubts = totalDoubts(data);
  const bills = paidBills(data);
  const connected = bankConnected(data);
  const paidTotal = bills.reduce((sum, bill) => sum + bill.amount, 0);
  const question = questions(data, matchActions.hidden)[0];
  const breakdown = { ...monthBreakdown(data), ...(invoicesFailed && { invoices: 0 }) };
  const breakdownTotal = parts.reduce((sum, { id }) => sum + breakdown[id], 0);
  // The selector keeps its place in the tree, here and below, so the keyboard focus stays on it.
  if (placeholder) return (
    <>
      {null}
      <PageHeading title="Contas a pagar" />
      <div className="screen-stack commitments">
        <section className="panel commitments-summary" aria-label="Resumo do mês">
          <div><h2>A pagar no mês</h2></div>
          {monthControl}
        </section>
        {placeholder}
      </div>
    </>
  );
  const rows = rowRenderers(data, setModal, { open: setSheet, hidden: matchActions.hidden }, openBill, confirmPaid, online);
  // Open when there is something to look at: paid by itself, to confirm or undone.
  const hasMatches = data.matches?.some((match) => match.month === data.month && match.recurrenceId);
  // Rules that only start in a later month are left for the full screen.
  const started = (items: RecurringItem[]) => items.filter((item) => item.started);
  const fixed = started(groups.fixed);
  const subscriptions = started(groups.subscriptions);
  const income = started(groups.income);
  const invoices = invoicesSummary(data.invoices);

  return (
    <>
      <OldDataNotice data={data} />
      <PageHeading
        title="Contas a pagar"
        action={connected ? undefined : (
          <button className="button screen-heading-action" disabled={!online} onClick={() => setModal({ type: "commitment" })} aria-label="Nova conta">
            <Icon name="plus" size={16} /> <span>Nova conta</span>
          </button>
        )}
      />
      <div className="screen-stack commitments">
        <section className="panel commitments-summary" aria-label="Resumo do mês">
          <div>
            <h2>{toPay.title}</h2>
            <strong>{money(toPay.value)}</strong>
            {doubts && <small className="evo-warn">{doubts}</small>}
          </div>
          {monthControl}
          {breakdownTotal > 0 ? (
            <div className="commitments-breakdown">
              <div className="commitments-bar" aria-hidden="true">
                {parts.map(({ id }, index) =>
                  breakdown[id] > 0 ? (
                    <i
                      key={id}
                      style={{
                        flexGrow: breakdown[id],
                        background: `var(--chart-category-${index + 1})`,
                      }}
                    />
                  ) : null,
                )}
              </div>
              <ul>
                {parts.map(({ id, label }, index) =>
                  breakdown[id] > 0 ? (
                    <li key={id}>
                      <i style={{ background: `var(--chart-category-${index + 1})` }} aria-hidden="true" />
                      <span>{label}</span>
                      <strong>{money(breakdown[id])}</strong>
                    </li>
                  ) : null,
                )}
              </ul>
            </div>
          ) : nothingListed(data, data.month) && !toPay.incomplete ? (
            <EmptyScene kind="con"><p className="commitments-clear">Nada pendente neste mês. Contas e faturas aparecem sozinhas quando o banco manda os lançamentos.</p></EmptyScene>
          ) : toPay.incomplete ? null : (
            <p className="commitments-clear">Nada pendente neste mês.</p>
          )}
          {bills.length > 0 && (
            <button type="button" className="text-button evo-link" onClick={() => setSheet({ kind: "paid" })}>
              <Icon name="checkCircle" size={16} /> Já pago: {money(paidTotal)} <Icon name="chevronRight" size={15} />
            </button>
          )}
        </section>

        {failed(data, "matches") && (
          <section className="panel">
            <PartError onRetry={refresh}>Não deu para ver o que o banco já mostra como pago. Os totais seguem certos.</PartError>
          </section>
        )}
        {question && <MatchQuestion data={data} match={question} actions={matchActions} />}
        {failed(data, "detected") && (
          <section className="panel">
            <PartError onRetry={refresh}>O histórico do banco não veio. As contas que o app acha sozinho ficaram de fora do total.</PartError>
          </section>
        )}

        {billsFailed ? (
          <section className="panel commitment-section">
            <PartError onRetry={refresh}>As contas fixas e assinaturas não vieram. O total acima não inclui elas.</PartError>
          </section>
        ) : (
          <>
            <Collapsible
              view="fixed"
              amount={monthlyTotal(fixed)}
              detail={count(fixed.length, "conta", "contas")}
              openView={openView}
              open={hasMatches}
            >
              {fixed.length ? rows.recurring(fixed, true) : <p className="empty">Nenhuma conta fixa neste mês.</p>}
            </Collapsible>

            <Collapsible
              view="subscriptions"
              amount={monthlyTotal(subscriptions)}
              detail={count(subscriptions.length, "assinatura", "assinaturas")}
              openView={openView}
            >
              {subscriptions.length ? rows.recurring(subscriptions, true) : <p className="empty">Nenhuma assinatura neste mês.</p>}
            </Collapsible>
          </>
        )}

        <Collapsible
          view="installments"
          amount={plans.reduce((sum, plan) => sum + plan.amount, 0)}
          detail={count(plans.length, "parcela", "parcelas")}
          openView={openView}
        >
          {plans.length ? rows.installments(plans, true) : <p className="empty">Nenhuma parcela neste mês.</p>}
        </Collapsible>

        {invoicesFailed ? (
          <section className="panel commitment-section">
            <PartError onRetry={refresh}>As faturas do cartão não vieram. O total acima não inclui faturas.</PartError>
          </section>
        ) : (
          <Collapsible
            view="invoices"
            amount={invoices.left}
            detail={count(invoices.valued.length, "fatura", "faturas")}
            note={invoices.paid > 0 ? ` · ${money(invoices.paid)} já pago` : undefined}
            openView={openView}
          >
            {invoices.valued.length ? rows.invoices(invoices.valued, true) : <p className="empty">Nenhuma fatura neste mês.</p>}
            {otherCardEntries.length > 0 && (
              <p className="commitment-note">
                {count(otherCardEntries.length, "outra compra prevista", "outras compras previstas")} no cartão
              </p>
            )}
          </Collapsible>
        )}

        <Collapsible
          view="oneOff"
          amount={oneOff.reduce((sum, entry) => sum + Math.abs(entry.amount), 0)}
          detail={count(oneOff.length, "conta", "contas")}
          openView={openView}
        >
          <Entries
            entries={oneOff}
            onEdit={(item) => setModal({ type: "entry", item })}
            empty="Nenhuma conta avulsa neste mês."
          />
        </Collapsible>

        {income.length > 0 && (
          <Collapsible
            view="income"
            amount={monthlyTotal(income)}
            detail={count(income.length, "receita", "receitas")}
            openView={openView}
            income
          >
            {rows.recurring(income, true)}
          </Collapsible>
        )}

        {connected && (
          <button type="button" className="text-button commitment-by-hand" disabled={!online} onClick={() => setModal({ type: "commitment" })}>
            Cadastrar uma conta à mão
          </button>
        )}
      </div>
      <MatchSheets data={data} sheet={sheet} bills={bills} actions={matchActions} open={setSheet} />
    </>
  );
}

/** Full screen for one kind of commitment: every rule, totals per year and the actions. */
export function CommitmentDetail({
  view,
  data,
  placeholder,
  monthControl,
  setModal,
  matchActions,
  openBill,
  refresh,
  confirmPaid,
  onRestore,
  onSeparate,
}: {
  view: CommitmentView;
  data: Dashboard;
  /** Set while `data` is not the month chosen: shown in place of its numbers. */
  placeholder?: ReactNode;
  monthControl: ReactNode;
  setModal: OpenEditor;
  matchActions: MatchActions;
  openBill: OpenBill;
  refresh: () => Promise<void>;
  confirmPaid: ConfirmPaid;
  /** Counts again something the user had said is not a fixed bill or income. */
  onRestore: (key: string, name: string) => void;
  /** A typed bill and a found one counted once are in fact two. */
  onSeparate: (pair: SameBill) => void;
}) {
  const online = useOnline();
  const [sheet, setSheet] = useState<MatchSheet | null>(null);
  const { groups, plans, oneOff, otherCardEntries } = commitmentData(data);
  const rows = rowRenderers(data, setModal, { open: setSheet, hidden: matchActions.hidden }, openBill, confirmPaid, online);
  const { title, addLabel, mode } = views[view];
  // Typing one by hand leaves the top of the screen when the bank already brings them.
  const byHand = mode && view !== "oneOff" && bankConnected(data);
  const dismissed = view === "fixed" || view === "income"
    ? (data.dismissedBills ?? []).filter((item) => item.income === (view === "income")) : [];
  const together = view === "fixed" || view === "subscriptions" || view === "income"
    ? (data.together ?? []).filter((pair) => (pair.income ? "income" : pair.subscription ? "subscriptions" : "fixed") === view) : [];
  if (placeholder) return (
    <>
      <PageHeading title={title} />
      <div className="screen-stack commitments">
        <div className="commitment-detail-month">{monthControl}</div>
        {placeholder}
      </div>
    </>
  );

  let detail: string | undefined;
  let body: ReactNode;
  if (view === "fixed" || view === "subscriptions" || view === "income") {
    const items = groups[view];
    const monthly = monthlyTotal(items);
    // A yearly charge counts whole in its month; the average per month is on the subscriptions screen.
    detail = items.length
      ? view === "subscriptions" ? `${money(monthly)} neste mês` : `${money(monthly)} por mês`
      : undefined;
    body = items.length ? rows.recurring(items) : (
      <p className="empty">
        {view === "fixed"
          ? "Aluguel, luz, internet: o que se repete no banco aparece aqui sozinho, depois de uns três meses."
          : view === "subscriptions"
            ? "Streaming, apps e clubes aparecem aqui sozinhos quando o banco mostra a cobrança se repetindo."
            : "Salário e outras receitas que se repetem no banco aparecem aqui sozinhos."}
      </p>
    );
  } else if (view === "installments") {
    const monthly = plans.reduce((sum, plan) => sum + plan.amount, 0);
    const left = plans.reduce((sum, plan) => sum + plan.leftAmount, 0);
    detail = plans.length ? `${money(monthly)} neste mês${left ? ` · faltam ${money(left)}` : ""}` : undefined;
    body = plans.length ? rows.installments(plans) : (
      <p className="empty">Nenhuma parcela neste mês. Compras parceladas importadas da fatura também aparecem aqui.</p>
    );
  } else if (view === "invoices") {
    const { valued, left, paid } = invoicesSummary(data.invoices);
    detail = valued.length && !failed(data, "invoices") ? `${money(left)} a pagar${paid > 0 ? ` · ${money(paid)} já pago` : ""}` : undefined;
    body = failed(data, "invoices") ? <PartError onRetry={refresh}>As faturas do cartão não vieram.</PartError> : (
      <>
        {data.invoices.length ? rows.invoices(data.invoices) : <div className="empty">Nenhuma fatura neste mês.</div>}
        {otherCardEntries.length > 0 && (
          <details className="form-details">
            <summary>Outras compras previstas no cartão ({otherCardEntries.length})</summary>
            <Entries entries={otherCardEntries} onEdit={(item) => setModal({ type: "entry", item })} />
          </details>
        )}
      </>
    );
  } else {
    detail = oneOff.length ? "Vencem só neste mês" : undefined;
    body = (
      <Entries
        entries={oneOff}
        onEdit={(item) => setModal({ type: "entry", item })}
        empty="Boletos e contas que vencem uma única vez, como IPVA ou matrícula."
      />
    );
  }

  return (
    <>
      <PageHeading
        title={title}
        description={detail}
        action={
          mode && !byHand && (
            <button className="button screen-heading-action" onClick={() => setModal({ type: "commitment", mode })} aria-label={addLabel}>
              <Icon name="plus" size={16} /> <span>Adicionar</span>
            </button>
          )
        }
      />
      <div className="screen-stack commitments">
        <div className="commitment-detail-month">{monthControl}</div>
        {failed(data, "detected") && (
          <section className="panel">
            <PartError onRetry={refresh}>O histórico do banco não veio: o que o app acha sozinho não está na lista.</PartError>
          </section>
        )}
        <section className="panel screen-list commitment-section">{body}</section>
        {together.length > 0 && (
          <details className="panel commitment-dismissed">
            <summary>Somadas uma vez só ({together.length})</summary>
            <p className="subtle">Parecem a mesma conta pelo valor e pelo dia, então entram uma vez no total.</p>
            <ul>
              {together.map((pair) => (
                <li key={pair.key}>
                  <span>{pair.ruleName} (cadastrada) e {pair.name} (banco, {money(pair.amount)})</span>
                  <button type="button" className="text-button" disabled={!online} onClick={() => onSeparate(pair)}>
                    São duas contas
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {dismissed.length > 0 && (
          <details className="panel commitment-dismissed">
            <summary>Não contadas ({dismissed.length})</summary>
            <ul>
              {dismissed.map((item) => (
                <li key={item.key}>
                  <span>{item.name}</span>
                  <button type="button" className="text-button" disabled={!online} onClick={() => onRestore(item.key, item.name)}>
                    Voltar a contar
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {byHand && (
          <button type="button" className="text-button commitment-by-hand" disabled={!online}
            onClick={() => setModal({ type: "commitment", mode })} aria-label={addLabel}>
            Cadastrar à mão
          </button>
        )}
      </div>
      <MatchSheets data={data} sheet={sheet} bills={paidBills(data)} actions={matchActions} open={setSheet} />
    </>
  );
}

type Matches = { open: (sheet: MatchSheet) => void; hidden: ReadonlySet<string> };
type OpenBill = (cardId: string, month: string) => void;
type ConfirmPaid = (invoice: Invoice) => void;

/** What the bank says about one bill of the month: paid by itself, to confirm or undone. */
function billState(data: Dashboard, item: RecurringItem, matches: Matches) {
  const target = { ruleId: item.rule.id };
  if (!item.started) return null;
  if (!item.pending) {
    const applied = matchFor(data, target, "applied");
    return applied ? { kind: "paid" as const, match: applied } : null;
  }
  const suggested = matchFor(data, target, "suggested");
  if (suggested && !matches.hidden.has(suggested.id)) return { kind: "ask" as const, match: suggested };
  const rejected = matchFor(data, target, "rejected");
  return rejected ? { kind: "undone" as const, match: rejected } : null;
}

function rowRenderers(data: Dashboard, setModal: OpenEditor, matches: Matches, openBill: OpenBill, confirmPaid: ConfirmPaid, online: boolean) {
  const cardName = (id?: string) => data.cards.find((card) => card.id === id)?.name;
  return {
    /** On "Contas a pagar" (`proof`) a paid or undone bill opens what happened; elsewhere, the editor. */
    recurring: (items: RecurringItem[], proof = false) =>
      items.map((item) => {
        const state = billState(data, item, matches);
        const sheet = proof && state && state.kind !== "ask"
          ? { kind: state.kind === "paid" ? "receipt" as const : "undone" as const, id: state.match.id }
          : null;
        return (
          <RecurringRow
            key={item.rule.id}
            item={item}
            cardName={cardName(item.rule.cardId)}
            month={data.month}
            joined={data.together?.filter((pair) => pair.ruleId === item.rule.id).map((pair) => pair.name)}
            state={state}
            proof={Boolean(sheet)}
            onOpen={() => (sheet ? matches.open(sheet) : setModal({ type: "recurrence", item: item.rule }))}
          />
        );
      }),
    installments: (plans: InstallmentPlan[], compact = false) =>
      plans.map((plan) => (
        <InstallmentRow
          key={plan.entry.id}
          plan={plan}
          compact={compact}
          cardName={cardName(plan.entry.cardId)}
          onOpen={() => setModal({ type: "entry", item: plan.entry })}
        />
      )),
    invoices: (invoices: Invoice[], compact = false) =>
      invoices.map((i) => {
        const card = data.cards.find(({ id }) => id === i.cardId);
        const bank = data.accounts.find(({ id }) => id === card?.accountId)?.name;
        const applied = matchFor(data, { cardId: i.cardId }, "applied");
        const suggested = matchFor(data, { cardId: i.cardId }, "suggested");
        const amounts = invoiceAmounts(i);
        const settled = amounts.total > 0 && amounts.left === 0 && amounts.unconfirmed === 0;
        const unsure = billSituation(i, todayInSaoPaulo()).unsure;
        const paidAlone = applied && settled;
        const estimated = card?.closingDaySource === "estimate" && !i.adjusted;
        const row = (
          <>
            <BankIcon bank={bank} />
            <div className="transaction-info">
              <strong>{card?.name || "Cartão"}</strong>
              {paidAlone ? (
                <span className="evo-ok"><Icon name="check" size={13} /> Paga sozinha em {shortDay(applied.entry.date)}</span>
              ) : settled ? (
                <span className="evo-ok">
                  <Icon name="check" size={13} /> Paga{amounts.paid > amounts.total && ` · pago ${money(amounts.paid)}`}
                </span>
              ) : suggested && !matches.hidden.has(suggested.id) ? (
                <span className="evo-warn">Parece paga · confirmar acima</span>
              ) : (
                <span>
                  {[
                    card?.archived && "Cartão excluído",
                    !compact && i.closingDate && `Fecha ${dateLabel(i.closingDate)}${estimated ? " (estimado)" : ""}`,
                    amounts.unconfirmed > 0 ? `Sem confirmação de ${money(amounts.unconfirmed)}`
                      : unsure ? "Sem confirmação" : i.dueDate && `Vence ${dateLabel(i.dueDate)}`,
                    !compact && i.adjusted && "Datas ajustadas",
                    amounts.paid > 0 && `${money(amounts.paid)} já pago`,
                  ].filter(Boolean).join(" · ")}
                </span>
              )}
            </div>
            <LeftOfTotal left={amounts.left} total={amounts.total} />
          </>
        );
        return (
          <div className="commitment-invoice" key={i.cardId + i.month}>
            <button type="button" className="transaction card-row" onClick={() => openBill(i.cardId, i.month)}>{row}</button>
            {!compact && (
              <div className="commitment-invoice-actions">
                {!card?.archived && (
                  <button className="button secondary" onClick={() => setModal({ type: "invoice-dates", item: i })}>
                    <Icon name="calendar" size={15} /> Editar datas
                  </button>
                )}
                {amounts.unconfirmed > 0 && linkable(i) > 0 && (
                  <button className="button secondary" disabled={!online} onClick={() => confirmPaid(i)}>
                    <Icon name="check" size={15} /> Já paguei
                  </button>
                )}
                {amounts.left > 0 && linkable(i) > 0 && (
                  <button className="button secondary" onClick={() => setModal({ type: "settle", item: i })}>
                    Vincular pagamento
                  </button>
                )}
              </div>
            )}
          </div>
        );
      }),
  };
}

function Collapsible({
  view,
  amount,
  detail,
  note = " no mês",
  income = false,
  open,
  openView,
  children,
}: {
  open?: boolean;
  view: CommitmentView;
  amount: number;
  detail: string;
  /** Follows `detail`. */
  note?: string;
  income?: boolean;
  openView: (view: CommitmentView) => void;
  children: ReactNode;
}) {
  const { title, all } = views[view];
  return (
    <details className="panel commitment-section commitment-collapsible" open={open}>
      <summary>
        <span className="commitment-collapsible-title">
          <strong>{title}</strong>
          <small>{detail}{note}</small>
        </span>
        <span className={`commitment-collapsible-amount${income ? " income" : ""}`}>
          {income && amount ? "+ " : ""}
          {money(amount)}
        </span>
        <Icon name="chevronRight" size={16} />
      </summary>
      <div className="commitment-collapsible-body screen-list">
        {children}
        <button className="text-button commitment-see-all" onClick={() => openView(view)}>
          {all} <Icon name="arrowRight" size={15} />
        </button>
      </div>
    </details>
  );
}

function RecurringRow({
  item,
  cardName,
  month,
  joined,
  state,
  proof,
  onOpen,
}: {
  item: RecurringItem;
  cardName?: string;
  month: string;
  /** Bills found at the bank that this typed one is counted together with. */
  joined?: string[];
  state: ReturnType<typeof billState>;
  /** The tap opens what happened, not the editor. */
  proof: boolean;
  onOpen: () => void;
}) {
  const { rule, pending, started } = item;
  const income = rule.kind === "income";
  const status = !started
    ? `Começa em ${monthName(rule.startMonth)}`
    : pending
      ? `${income ? "Entra" : rule.cardId ? "Cobra" : "Vence"} ${dateLabel(pending.date)}`
      : income ? "Recebido neste mês" : rule.cardId ? "Lançado na fatura" : "Pago neste mês";
  // After the closing day, the charge is billed in a later invoice: say which one.
  const laterInvoice = pending?.invoiceMonth && pending.invoiceMonth !== month ? pending.invoiceMonth : undefined;
  const detail = [
    rule.cardId && (cardName ? cardLabel(cardName) : "Cartão excluído"),
    status,
    pending && rule.detected?.variable && "valor estimado",
    rule.detected?.cadence === "yearly" && "anual",
    pending && rule.autoRecord && "lança sozinho",
    laterInvoice && `fatura de ${monthOnly(laterInvoice)}`,
    rule.endMonth && `até ${shortMonth(rule.endMonth)}`,
    joined?.length && `somada uma vez com ${joined.join(" e ")}`,
  ].filter(Boolean).join(" · ");
  // A payment that may be this bill: said on the row, and it stays to pay.
  // Money that may have come in is not counted again: the row says what still is.
  const missing = !income || !pending ? "" : pending.amount ? `falta ${money(pending.amount)}` : "nada falta";
  const maybe = pending?.maybePaid && state?.kind !== "ask"
    ? `Talvez já ${income ? "recebida" : "paga"}: ${money(pending.maybePaid.amount)} em ${shortDay(pending.maybePaid.date)}${missing && ` · ${missing}`}` : null;
  const amount = money(Math.abs(state?.kind === "paid" ? state.match.entry.amount : rule.amount));
  const said = state?.kind === "paid" ? `${income ? "Recebido" : "Paga"} sozinha em ${shortDay(state.match.entry.date)}`
    : state?.kind === "ask" ? `${income ? "Parece recebida" : "Parece paga"} · confirmar${proof ? "" : " acima"}${missing && ` · ${missing}`}`
    : state?.kind === "undone" && pending ? `${income ? (pending.date < todayInSaoPaulo() ? "Era para" : "Entra")
      : pending.date < todayInSaoPaulo() ? "Venceu" : "Vence"} ${shortDay(pending.date)} · você disse que não é`
    : null;
  return (
    <button
      className="transaction card-row commitment-row"
      onClick={onOpen}
      aria-label={`${rule.description}, ${amount} por ${rule.detected?.cadence === "yearly" ? "ano" : "mês"}, ${said ?? detail}${maybe ? `. ${maybe}` : ""}. ${proof ? "Ver o que aconteceu" : rule.detected ? "Ver detalhes" : "Editar"}`}
    >
      <EntryBadge entry={rule} />
      <span className="transaction-info">
        <strong>{rule.description}</strong>
        {said ? (
          <span className={state?.kind === "paid" ? "evo-ok" : "evo-warn"}>
            {state?.kind === "paid" && <Icon name="check" size={13} />} {said}
          </span>
        ) : (
          <span className={started && !pending ? "commitment-done" : undefined}>{detail}</span>
        )}
        {maybe && <span className="evo-warn">{maybe}</span>}
      </span>
      <span className={`transaction-amount${income ? " income" : ""}`}>{income ? `+ ${amount}` : amount}</span>
      <Icon name="chevronRight" size={15} />
    </button>
  );
}

function InstallmentRow({
  plan,
  cardName,
  compact,
  onOpen,
}: {
  plan: InstallmentPlan;
  cardName?: string;
  compact: boolean;
  onOpen: () => void;
}) {
  const { entry, number, count, amount, left, leftAmount, lastMonth } = plan;
  const progress = `Parcela ${number} de ${count}`;
  const remaining = left
    ? `Faltam ${left} · ${money(leftAmount)} até ${shortMonth(lastMonth)}`
    : "Última parcela";
  return (
    <button
      className="card-row commitment-installment"
      onClick={onOpen}
      aria-label={`${entry.description}, ${progress}, ${money(amount)}. ${remaining}. Editar parcela`}
    >
      <span className="transaction">
        <EntryBadge entry={entry} />
        <span className="transaction-info">
          <strong>{entry.description}</strong>
          <span>{[cardName, progress].filter(Boolean).join(" · ")}</span>
        </span>
        <span className="transaction-amount">{money(amount)}</span>
      </span>
      {!compact && (
        <>
          <span className="commitment-progress" aria-hidden="true">
            <i style={{ width: `${(number / count) * 100}%` }} />
          </span>
          <span className={`commitment-remaining${left ? "" : " is-last"}`}>{remaining}</span>
        </>
      )}
    </button>
  );
}
