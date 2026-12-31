import { useState } from "react";
import type { Card } from "../../contracts";
import type { PanelBank, PanelDashboard } from "../../backend/panel";
import { Amount, HideAmounts } from "../components/Amount";
import { BankIcon } from "../components/BankIcon";
import { OldDataNotice, PartError } from "../components/BankNumbers";
import { Icon, PageHeading } from "../components/common";
import { dateInMonth } from "../../date";
import { dateLabel, money, monthName } from "../format";
import { bankMoment, failed, failedSyncText, lastEntryText, missingText, quietSince } from "../numbers";
import type { FinanceCommands, OpenEditor, Page } from "../types";
import { useOnline } from "../useOnline";

const syncedLabel = (iso: string) => {
  const date = new Date(iso);
  const day = date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
  const time = date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  return `Lido em ${day} às ${time}`;
};

/** Banks (app accounts) with the balance Open Finance reports, and the cards of each one inside. */
export default function Cards({
  data,
  cards,
  commands,
  openEditor,
  navigate,
  showNotice,
  openBill,
  hidden = false,
}: {
  data: PanelDashboard;
  /** The cards in use (not excluded). */
  cards: readonly Card[];
  commands: Pick<FinanceCommands, "bankNumbers" | "refresh">;
  openEditor: OpenEditor;
  navigate: (page: Page) => void;
  showNotice: (message: string, kind?: "success" | "error" | "warning") => void;
  openBill: (cardId: string, month: string) => void;
  /** The eye on Início: here it hides only what is set aside at the banks. */
  hidden?: boolean;
}) {
  const { accounts, invoices, month } = data;
  const online = useOnline();
  const [confirming, setConfirming] = useState(false);
  const banksFailed = failed(data, "banks");
  const banks = accounts
    .map((account) => ({
      account,
      cards: cards.filter((card) => card.accountId === account.id),
      connection: data.banks?.find((bank) => bank.accountIds.includes(account.id)),
    }))
    .filter(({ account, cards, connection }) => cards.length > 0 || account.balance !== undefined || connection);
  const loose = cards.filter((card) => !accounts.some(({ id }) => id === card.accountId));
  const total = banks.reduce((sum, { account }) => sum + (account.balance ?? 0), 0);
  const withBalance = banks.filter(({ account }) => account.balance !== undefined).length;
  // One question at a time; answering it makes the day the user's, so it is not asked again.
  const toConfirm = commands.bankNumbers ? cards.find((card) => card.closingDaySource === "estimate" && card.closingDay !== null) : undefined;
  // A connection may feed two accounts: its warning shows once.
  const warned = new Set<string>();

  async function confirmClosingDay(card: Card) {
    setConfirming(true);
    try {
      await commands.bankNumbers!.confirmClosingDay(card.id, card.closingDay!);
      showNotice(`Anotado: ${card.name} fecha dia ${card.closingDay}.`);
      await commands.refresh();
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Não foi possível salvar. Tente de novo.", "error");
    } finally {
      setConfirming(false);
    }
  }

  async function retry(bank: PanelBank) {
    if (!commands.bankNumbers) return commands.refresh();
    const { stale, warning } = await commands.bankNumbers.syncBank(bank.itemId);
    await commands.refresh();
    // Only what Pluggy already has is read again: it asks the bank on its own schedule.
    // The server's warning (too many entries to import at once, say) stays on screen.
    const said = [
      warning && `${bank.name}: ${warning}`,
      stale.length > 0 && "Ainda não veio. A Pluggy busca no banco uma vez por dia.",
    ].filter(Boolean).join(" ");
    if (said) showNotice(said, "warning");
    else showNotice(`${bank.name} atualizado.`);
  }

  const cardEntry = (card: Card, bank?: string) => {
    const estimated = card.closingDaySource === "estimate";
    const invoice = invoices.find((item) => item.cardId === card.id);
    // The card's usual day, unless this month's invoice is due on another one (adjusted or the bank's).
    const usualDue = card.dueDay === null ? null : dateInMonth(month, card.dueDay);
    const details = [
      card.closingDay !== null && `Fecha dia ${card.closingDay}${estimated ? " (estimado)" : ""}`,
      invoice?.dueDate && invoice.dueDate !== usualDue ? `Vence ${dateLabel(invoice.dueDate)}`
        : card.dueDay === null ? "Definir vencimento" : `Vence dia ${card.dueDay}`,
    ].filter(Boolean).join(" · ");
    const hasLimit = card.creditLimit !== undefined && card.creditLimit > 0;
    const available = Math.max(card.availableLimit ?? 0, 0);
    const used = hasLimit ? Math.min(Math.max(1 - available / card.creditLimit!, 0), 1) : 0;
    return (
      <div className="card-entry" key={card.id}>
        <button className="transaction card-row" onClick={() => openEditor({ type: "card", item: card })}>
          <span className="bank-card-icon" aria-hidden="true">
            <Icon name="card" size={17} />
          </span>
          <span className="transaction-info">
            <strong>{card.name !== bank ? card.name : "Cartão de crédito"}</strong>
            {details && <span>{details}</span>}
          </span>
          <Icon name="chevronRight" size={16} />
        </button>
        {toConfirm?.id === card.id && (
          <div className="evo-ask">
            <p>O banco não informa o fechamento. É dia {card.closingDay} mesmo?</p>
            <div className="evo-actions">
              <button type="button" className="button evo-tonal" disabled={!online || confirming} onClick={() => void confirmClosingDay(card)}>
                <Icon name="check" size={16} /> Sim, é
              </button>
              <button type="button" className="button secondary" disabled={!online || confirming} onClick={() => openEditor({ type: "card", item: card })}>
                Outro dia
              </button>
            </div>
          </div>
        )}
        <dl className="card-stats">
          <div>
            <dt>Gasto em {monthName(month).split(" de ")[0]}</dt>
            <dd>{failed(data, "invoices") ? "sem informação" : money(invoice?.total ?? 0)}</dd>
          </div>
          {card.billBalance !== undefined && (
            <div>
              <dt>Fatura atual no banco</dt>
              <dd>{money(card.billBalance)}</dd>
            </div>
          )}
          {hasLimit && (
            <div className="card-limit">
              <dt>Limite disponível</dt>
              <dd>
                {money(available)} <small>de {money(card.creditLimit!)}</small>
              </dd>
              <span className="card-limit-bar" aria-hidden="true">
                <span style={{ width: `${Math.round(used * 100)}%` }} />
              </span>
            </div>
          )}
        </dl>
        <button type="button" className="text-button evo-link" onClick={() => openBill(card.id, month)} aria-label={`Ver fatura de ${card.name}`}>
          Ver fatura <Icon name="chevronRight" size={15} />
        </button>
      </div>
    );
  };

  const historyLine = (
    <p className="evo-source">
      <Icon name="info" size={14} /> Histórico antigo incompleto: meses passados podem aparecer menores.
    </p>
  );

  return (
    <>
      <OldDataNotice data={data} />
      <PageHeading
        title="Bancos"
        action={
          <button className="button screen-heading-action" disabled={!online} onClick={() => openEditor({ type: "card-picker" })} aria-label="Adicionar cartão">
            <Icon name="plus" size={16} /> <span>Adicionar cartão</span>
          </button>
        }
      />
      <div className="bank-list">
      {banksFailed && (
        <section className="panel">
          <PartError onRetry={commands.refresh}>Saldo e conexão dos bancos não vieram. A soma fica escondida até voltar.</PartError>
        </section>
      )}
      {!banksFailed && withBalance > 1 && (
        <section className="panel bank-total" aria-label="Saldo somado dos bancos">
          <span>Saldo em todos os bancos</span>
          <strong className={total < 0 ? "negative" : undefined}>{money(total)}</strong>
        </section>
      )}
      {banks.length === 0 && loose.length === 0 && !banksFailed && (
        <section className="panel">
          <p className="empty">Nenhum banco conectado. Conecte pelo Open Finance: saldo, cartão e fatura chegam sozinhos.</p>
          <button type="button" className="button evo-tap" onClick={() => navigate("connections")}>Configurar Open Finance</button>
        </section>
      )}
      {banks.map(({ account, cards: bankCards, connection }) => {
        const partial = connection && connection.stale.length > 0 && !warned.has(connection.itemId) ? connection : undefined;
        if (partial) warned.add(partial.itemId);
        const quiet = quietSince(connection);
        return (
          <section className="panel screen-list bank-group" key={account.id} aria-label={account.name}>
            <header className="bank-head">
              <BankIcon bank={account.name} />
              <span className="transaction-info">
                <strong>{account.name}</strong>
                <span>
                  {banksFailed ? "Não carregou agora"
                    : quiet ? lastEntryText(quiet)
                    : connection?.bankUpdatedAt ? `Banco atualizou ${bankMoment(connection.bankUpdatedAt)}`
                    : account.balanceSyncedAt ? syncedLabel(account.balanceSyncedAt)
                    : account.balance === undefined ? "Saldo disponível com o Open Finance" : "Saldo em conta"}
                </span>
              </span>
              {!banksFailed && account.balance !== undefined && (
                <strong className={`bank-balance${account.balance < 0 ? " negative" : ""}`}>{money(account.balance)}</strong>
              )}
            </header>
            {!!account.reserve?.cents && (
              <p className="evo-source">
                <Icon name="piggy" size={14} />
                <span>
                  Guardado: <HideAmounts hidden={hidden}><Amount text={money(account.reserve.cents)} /></HideAmounts>
                  {account.reserve.counted === account.reserve.cents ? ", fora do saldo"
                    : !account.reserve.counted ? ", sem somar de novo no patrimônio"
                    : <>; só <HideAmounts hidden={hidden}><Amount text={money(account.reserve.counted)} /></HideAmounts> soma ao patrimônio, o resto já está nele</>}
                  {account.reserve.at ? `. ${account.reserve.stale ? "Último valor informado" : "Informado"} ${bankMoment(account.reserve.at)}.` : "."}
                </span>
              </p>
            )}
            {!partial && connection?.failed && (
              <p className="evo-source"><Icon name="alert" size={14} /> {failedSyncText}</p>
            )}
            {(account.historyIncomplete || bankCards.some((card) => card.historyIncomplete)) && historyLine}
            {partial && (
              <PartError title={missingText(partial.stale)} onRetry={() => retry(partial)} onFail={(message) => showNotice(message, "error")}>
                A última atualização do banco veio pela metade. Nessa parte, o que aparece é o último que chegou.
              </PartError>
            )}
            {bankCards.map((card) => cardEntry(card, account.name))}
          </section>
        );
      })}
      {loose.length > 0 && (
        <section className="panel screen-list bank-group" aria-label="Cartões sem banco">
          <header className="bank-head">
            <span className="transaction-info">
              <strong>Cartões sem banco</strong>
              <span>Abra o cartão para escolher o banco dele.</span>
            </span>
          </header>
          {loose.some((card) => card.historyIncomplete) && historyLine}
          {loose.map((card) => cardEntry(card))}
        </section>
      )}
      </div>
    </>
  );
}
