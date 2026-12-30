import { useState } from "react";
import type { Dashboard, Entry } from "../../contracts";
import { todayInSaoPaulo } from "../../date";
import { cardLabel, money, monthName } from "../format";
import type { MonthStores } from "../insights/purchases";
import { storeOf, type Store } from "../insights/stores";
import { shortDay } from "../numbers";
import { EntryBadge, Icon } from "./common";
import { Overlay } from "./Overlay";

function Change({ store, compared }: { store: Store; compared: boolean }) {
  if (!compared) return null;
  const delta = store.total - store.previous;
  if (store.change === "new") return <span className="evo-delta">nada no mês passado</span>;
  if (store.change === "same") return <span className="evo-delta">parecido com o mês passado</span>;
  return (
    <span className="evo-delta" data-dir={delta > 0 ? "up" : "down"}>
      <Icon name={delta > 0 ? "arrowUp" : "arrowDown"} size={13} />{money(Math.abs(delta))} {delta > 0 ? "a mais" : "a menos"}
    </span>
  );
}

/** Rows of shops; a tap shows the purchases behind the number. */
export function StoreList({ data, result, limit, openEditor }: {
  data: Dashboard;
  result: MonthStores;
  limit?: number;
  openEditor: (entry: Entry) => void;
}) {
  const [opened, setOpened] = useState<string>();
  const store = result.stores.find((item) => item.key === opened);
  const bought = store
    ? result.purchases.filter((entry) => entry.date.startsWith(result.month) && entry.date <= todayInSaoPaulo() && storeOf(entry.description)?.key === store.key)
      .sort((a, b) => b.date.localeCompare(a.date))
    : [];
  const where = (entry: Entry) => {
    const card = data.cards.find((item) => item.id === entry.cardId);
    return card ? cardLabel(card.name) : data.accounts.find((item) => item.id === entry.accountId)?.name;
  };
  return (
    <>
      {result.stores.slice(0, limit).map((item) => {
        const last = result.purchases.filter((entry) => entry.kind === "expense" && storeOf(entry.description)?.key === item.key).at(-1);
        return (
          <button type="button" className="transaction card-row" key={item.key} onClick={() => setOpened(item.key)}>
            {last ? <EntryBadge entry={last} /> : <span className="transaction-icon" data-tone="mint"><Icon name="store" size={18} /></span>}
            <span className="transaction-info">
              <strong>{item.name}</strong>
              <Change store={item} compared={result.compared} />
            </span>
            <span className="transaction-amount">{money(item.total)}</span>
            <Icon name="chevronRight" size={16} />
          </button>
        );
      })}
      {store && (
        <Overlay title={store.name} onClose={() => setOpened(undefined)}>
          <p className="evo-label">{money(store.total)} em {monthName(result.month)}</p>
          <div className="screen-list">
            {bought.map((entry) => (
              <button type="button" className="transaction card-row" key={entry.id} onClick={() => { setOpened(undefined); openEditor(entry); }}>
                <span className="transaction-info">
                  <strong>{shortDay(entry.date)}{entry.kind === "refund" ? " · estorno" : ""}</strong>
                  <span>{where(entry)}</span>
                </span>
                <span className="transaction-amount">{money(-entry.amount)}</span>
              </button>
            ))}
          </div>
          <p className="evo-source">
            <Icon name="info" size={14} /> No banco aparece como: {[...new Set(bought.map((entry) => entry.description))].slice(0, 6).join("; ")}
          </p>
        </Overlay>
      )}
    </>
  );
}

/** Said under every list of shops. */
export function storesNote(result: MonthStores) {
  const basis = !result.compared ? "Sem comparação: o mês passado não está inteiro aqui."
    : result.month === todayInSaoPaulo().slice(0, 7) ? "Comparado com o mês passado até o mesmo dia."
    : `Comparado com o mês anterior inteiro.`;
  const unnamed = result.unnamed ? ` ${money(result.unnamed)} sem nome de loja.` : "";
  return `${basis} Inclui contas pagas no cartão; transferências e contas fixas pagas direto da conta ficam fora.${unnamed}`;
}
