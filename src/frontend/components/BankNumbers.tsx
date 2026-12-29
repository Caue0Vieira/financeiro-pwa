/** Pieces that show what was recognised from the bank and how complete its data is. */
import { useState, type ReactNode } from "react";
import type { PanelDashboard, PanelMatch } from "../../backend/panel";
import { money } from "../format";
import {
  entryDetail, isIncomeMatch, matchName, oldBank, oldBankText, questionTitle, receiptTitle, shortDay, whyText, type PaidBill,
} from "../numbers";
import type { MatchActions } from "../useMatchActions";
import { useOnline } from "../useOnline";
import { Icon } from "./common";
import { Overlay } from "./Overlay";

const message = (error: unknown) => (error instanceof Error ? error.message : "Não foi possível tentar agora.");

/** A part that could not be read: it says what was left out, never "empty". */
export function PartError({ title = "Uma parte não carregou", children, onRetry, onFail }: {
  title?: string;
  children: ReactNode;
  onRetry: () => Promise<unknown>;
  onFail?: (message: string) => void;
}) {
  const online = useOnline();
  const [retrying, setRetrying] = useState(false);
  return (
    <div className="evo-part" role="alert">
      <strong><Icon name="alert" size={17} /> {title}</strong>
      <p>{children}</p>
      <button
        type="button"
        className="button evo-tap"
        disabled={!online || retrying}
        onClick={() => {
          setRetrying(true);
          void onRetry().catch((error) => onFail?.(message(error))).finally(() => setRetrying(false));
        }}
      >
        {retrying ? "Tentando…" : <><Icon name="refresh" size={16} /> Tentar de novo</>}
      </button>
    </div>
  );
}

/** Band on top of a screen when a bank has not sent anything for two days. */
export function OldDataNotice({ data }: { data: PanelDashboard }) {
  const online = useOnline();
  const old = oldBank(data.banks);
  // Without internet the app's own notice already says how old the panel is.
  if (!old || !online) return null;
  return (
    <div className="notice evo-banner" data-kind="warning" role="status">
      <Icon name="clock" size={17} />
      <span>{oldBankText(old)}</span>
    </div>
  );
}

const signed = (amount: number) => `${amount > 0 ? "+" : "−"} ${money(Math.abs(amount))}`;

function MatchEntry({ data, match, hideValues }: { data: PanelDashboard; match: PanelMatch; hideValues?: boolean }) {
  return (
    <div className="transaction">
      <span className="transaction-icon tone-mint" data-tone="mint"><Icon name="receipt" size={18} /></span>
      <span className="transaction-info">
        <strong>{match.entry.description}</strong>
        <span>{entryDetail(data, match)}</span>
      </span>
      <span className={`transaction-amount${match.entry.amount > 0 ? " income" : ""}`}>
        {hideValues ? "••••" : signed(match.entry.amount)}
      </span>
    </div>
  );
}

/** "Was it paid?": one question at a time, answered with one tap. */
export function MatchQuestion({ data, match, actions, hideValues }: {
  data: PanelDashboard;
  match: PanelMatch;
  actions: MatchActions;
  hideValues?: boolean;
}) {
  const online = useOnline();
  const disabled = !online || actions.busy;
  const income = isIncomeMatch(data, match);
  return (
    <section className="panel evo-suggest evo-in" aria-label="Pagamento a confirmar" key={match.id}>
      <p className="evo-kicker">{income ? "Parece que já caiu" : "Parece que já foi paga"}</p>
      <h2>{questionTitle(data, match)}</h2>
      <MatchEntry data={data} match={match} hideValues={hideValues} />
      <div className="evo-actions">
        <button type="button" className="button evo-tonal" disabled={disabled} onClick={() => void actions.accept(match, matchName(data, match), income)}>
          <Icon name="check" size={16} /> Sim, é
        </button>
        <button type="button" className="button secondary" disabled={disabled} onClick={() => actions.deny(match, income)}>
          Não é
        </button>
      </div>
    </section>
  );
}

export type MatchSheet = { kind: "receipt" | "undone"; id: string } | { kind: "paid" };

/** The proof of a payment, the list of what was paid and the way back from an undo. */
export function MatchSheets({ data, sheet, bills, actions, open }: {
  data: PanelDashboard;
  sheet: MatchSheet | null;
  bills: PaidBill[];
  actions: MatchActions;
  open: (sheet: MatchSheet | null) => void;
}) {
  const online = useOnline();
  const disabled = !online || actions.busy;
  const close = () => open(null);
  if (!sheet) return null;

  if (sheet.kind === "paid") {
    const total = bills.reduce((sum, bill) => sum + bill.amount, 0);
    return (
      <Overlay title={`Já pago: ${money(total)}`} onClose={close}>
        <div className="screen-list">
          {bills.map((bill) => {
            const row = (
              <>
                <span className="transaction-icon tone-mint" data-tone="mint"><Icon name="check" size={18} /></span>
                <span className="transaction-info">
                  <strong>{bill.name}</strong>
                  <span>
                    {bill.partial ? "Paga em parte" : bill.match ? "Paga sozinha" : "Paga"}{bill.date ? ` em ${shortDay(bill.date)}` : " neste mês"}
                  </span>
                </span>
                <span className="transaction-amount">{money(bill.amount)}</span>
              </>
            );
            return bill.match ? (
              <button type="button" className="transaction card-row" key={bill.key} onClick={() => open({ kind: "receipt", id: bill.match!.id })}>
                {row}
                <Icon name="chevronRight" size={15} />
              </button>
            ) : (
              <div className="transaction" key={bill.key}>{row}</div>
            );
          })}
        </div>
      </Overlay>
    );
  }

  const match = data.matches?.find((item) => item.id === sheet.id);
  if (!match) return null;
  const name = matchName(data, match);
  const income = isIncomeMatch(data, match);

  if (sheet.kind === "undone") {
    return (
      <Overlay title={income ? "Voltou para a receber" : "Voltou para a pagar"} onClose={close}>
        <p className="subtle">A Cintila não vai juntar de novo este lançamento com {name}.</p>
        <MatchEntry data={data} match={match} />
        <div className="evo-actions">
          <button type="button" className="button secondary" disabled={disabled} onClick={() => { close(); void actions.redo(match, name, income); }}>
            Era esse mesmo
          </button>
          <button type="button" className="button" onClick={close}>Fechar</button>
        </div>
      </Overlay>
    );
  }

  return (
    <Overlay title={receiptTitle(data, match)} onClose={close}>
      <p className="evo-label">Lançamento que comprova</p>
      <MatchEntry data={data} match={match} />
      <p className="evo-source"><Icon name="info" size={14} /> {whyText(match)}</p>
      <div className="evo-actions">
        <button type="button" className="button secondary" disabled={disabled} onClick={() => { close(); void actions.undo(match, name, income); }}>
          <Icon name="undo" size={16} /> Desfazer
        </button>
        <button type="button" className="button" disabled={disabled && !match.confirmedAt} onClick={() => { close(); void actions.confirm(match); }}>
          Está certo
        </button>
      </div>
    </Overlay>
  );
}
