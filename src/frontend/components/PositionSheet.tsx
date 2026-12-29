import { useState, type ReactNode } from "react";
import type { Investment } from "../../contracts";
import { signedPercent, termsLabel } from "../../investments/labels";
import { isTradable, type Trade } from "../../investments/position";
import { dateLabel, money } from "../format";
import { Overlay } from "./Overlay";

const quantity = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 8 });
/** Dates of a year of history need the year. */
const day = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(2, 4)}`;
const sideLabel: Record<Trade["side"], string> = {
  buy: "Compra", sell: "Venda", transfer_in: "Transferência (entrada)", transfer_out: "Transferência (saída)", amortization: "Amortização",
};
const shown = 4;

/**
 * One asset brought by Open Finance: what is held, what it cost and the operations behind it.
 * Shares, real estate funds and ETFs have a quantity and an average price; the rest, an amount
 * applied. Nothing here is typed or guessed (see investments/position.ts).
 */
export function PositionSheet({ item, onClose, children }: {
  item: Investment; onClose: () => void;
  /** What can be done about the position, shown next to what explains it. */
  children?: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const position = item.position;
  const analysis = item.analysis;
  const tradable = isTradable(item.pluggyType);
  const trades = position?.trades ?? [];
  const gain = position?.gain;
  const name = (side: Trade["side"]) => (tradable ? sideLabel[side] : side === "buy" ? "Aplicação" : side === "sell" ? "Resgate" : sideLabel[side]);
  return (
    <Overlay title={item.name} onClose={onClose}>
      <p className="subtle position-about">
        {[item.institution, item.assetCode, termsLabel(item.indexer, item.ratePct), item.maturesOn && `vence em ${dateLabel(item.maturesOn)}`].filter(Boolean).join(" · ")}
      </p>
      <dl className="position-facts">
        {tradable && Boolean(item.quantity) && <div><dt>Quantidade</dt><dd>{quantity(item.quantity!)}</dd></div>}
        {tradable && position?.average !== undefined && <div><dt>Preço médio</dt><dd>{money(Math.round(position.average))}</dd></div>}
        {position?.cost !== undefined && <div><dt>{tradable ? "Total investido" : "Aplicado"}</dt><dd>{money(position.cost)}</dd></div>}
        <div><dt>{item.bankSilentSince ? "Último valor" : "Valor atual"}</dt><dd>{money(item.value)}</dd></div>
        {gain !== undefined && (
          <div className="position-result">
            <dt>{tradable ? (gain < 0 ? "Perda" : "Ganho") : "Rendimento"}</dt>
            <dd className={gain >= 0 ? "income" : "expense-change"}>{gain > 0 ? "+" : ""}{money(gain)} ({signedPercent(position!.gainPct!)})</dd>
          </div>
        )}
      </dl>
      {item.bankSilentSince && (
        <p className="position-note" role="note">
          <strong>Sem atualização desde {dateLabel(item.updatedOn)}.</strong> O banco parou de informar este ativo: este é o último valor conhecido, sem preço médio nem ganho.
        </p>
      )}
      {children}
      {position?.basis === "incomplete" && !item.bankSilentSince && (
        <p className="position-note" role="note">
          <strong>Histórico incompleto.</strong>{" "}
          {tradable ? "O que o banco enviou não basta para calcular o preço médio com segurança." : "O banco não informa quanto foi aplicado, e as movimentações enviadas não bastam."}
        </p>
      )}
      {position?.basis === "bank" && !item.bankSilentSince && (
        <p className="position-note" role="note">
          {tradable ? "Custo informado pelo banco: as compras enviadas não bastam para calcular." : "Valor aplicado informado pelo banco."}
        </p>
      )}
      <div className="position-extra">
        {analysis?.cdiShare !== undefined && <span>Rende {Math.round(analysis.cdiShare)}% do CDI antes do imposto</span>}
        {analysis?.curve && <span>Na curva contratada: {money(analysis.curve.gross)} bruto, {money(analysis.curve.net)} líquido de IR</span>}
        {analysis && !item.bankSilentSince && (
          <span>
            {analysis.basis === "market" ? `Preço de venda do Tesouro de ${dateLabel(analysis.market!.date)}`
              : analysis.estimated ? `Saldo de ${dateLabel(item.updatedOn)} atualizado na curva até hoje`
              : `Saldo informado em ${dateLabel(item.updatedOn)}`}
          </span>
        )}
      </div>
      <h3 className="position-heading">{tradable ? "Compras e vendas" : "Aplicações e resgates"}</h3>
      {trades.length === 0 ? <p className="subtle">O banco ainda não enviou movimentações deste ativo.</p> : (
        <ul className="position-trades">
          {trades.slice(0, all ? trades.length : shown).map((trade, index) => (
            <li key={`${trade.date}-${index}`}>
              <span>
                <strong>{name(trade.side)}</strong>
                <small>
                  {day(trade.date)}
                  {tradable && trade.quantity !== null && ` · ${quantity(trade.quantity)} × ${money(Math.round(trade.unitPrice!))}`}
                </small>
              </span>
              <strong>{money(trade.total)}</strong>
            </li>
          ))}
        </ul>
      )}
      {trades.length > shown && (
        <button type="button" className="button secondary position-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Ver menos" : `Ver todas (${trades.length})`}
        </button>
      )}
    </Overlay>
  );
}
