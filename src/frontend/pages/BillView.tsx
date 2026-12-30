import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { CardBill, Entry, FinanceService, Invoice } from "../../contracts";
import { linkable } from "../invoiceAmounts";
import type { PanelDashboard } from "../../backend/panel";
import { addDays, todayInSaoPaulo } from "../../date";
import { billCosts, billPurchases, billSituation, costsByBank, feeLabel } from "../bill";
import { MatchSheets, OldDataNotice, PartError, type MatchSheet } from "../components/BankNumbers";
import { BankIcon } from "../components/BankIcon";
import { EntryBadge, Icon, PageHeading } from "../components/common";
import { ListSkeleton, PanelSkeleton } from "../components/Skeleton";
import { dateLabel, money, monthName } from "../format";
import { bankMoment, failed, lastEntryText, matchFor, paidBills, quietSince, shortDay } from "../numbers";
import type { FinanceCommands, OpenEditor } from "../types";
import type { MatchActions } from "../useMatchActions";
import { useOnline } from "../useOnline";

const shown = 3;

/** "Fatura do banco": what is left to pay, what the bank charged and the purchases of one invoice. */
export default function BillView({
  data,
  cardId,
  month,
  commands,
  openEditor,
  confirmPaid,
  matchActions,
  unavailable,
}: {
  data: PanelDashboard;
  cardId: string;
  /** Invoice month (YYYY-MM); the panel of that month may still be loading. */
  month: string;
  commands: Pick<FinanceCommands, "bankNumbers" | "refresh"> & { search: FinanceService["search"] };
  openEditor: OpenEditor;
  /** "Já paguei": links what the payment still has free to the difference. */
  confirmPaid: (invoice: Invoice) => void;
  matchActions: MatchActions;
  /** Why the invoice's month is not coming (no internet, failed read), when that is the case. */
  unavailable?: ReactNode;
}) {
  const online = useOnline();
  const [sheet, setSheet] = useState<MatchSheet | null>(null);
  const [all, setAll] = useState(false);
  const card = data.cards.find((item) => item.id === cardId);
  const bank = data.accounts.find((account) => account.id === card?.accountId)?.name;
  const connection = data.banks?.find((item) => card?.accountId && item.accountIds.includes(card.accountId));
  const quiet = quietSince(connection);
  const invoice = data.invoices.find((item) => item.cardId === cardId && item.month === month);
  const year = month.slice(0, 4);
  const { purchases, costs, reload } = useBillData(data, cardId, month, commands);

  const title = (
    <PageHeading
      title="Fatura do banco"
      description={`${bank ?? card?.name ?? "Cartão"} · ${monthName(month).split(" de ")[0]}`}
    />
  );
  // Opened from another month: wait for that month's panel instead of showing this one's.
  if (data.month !== month) {
    return <>{title}<div className="screen-stack evo-detail">{unavailable ?? <PanelSkeleton label="Carregando a fatura…" />}</div></>;
  }

  const unread = failed(data, "invoices");
  const today = todayInSaoPaulo();
  const situation = invoice && billSituation(invoice, today);
  const applied = matchFor(data, { cardId }, "applied");
  const bill = situation ? situation.official : null;
  const cost = billCosts(bill);
  // The server says so for a connected card whose bank has sent no official invoice.
  const noBill = card?.sendsBills === false;
  const ahead = data.projectedInstallments?.filter((entry) => entry.cardId === cardId) ?? [];
  const perBank = costs ? costsByBank(costs.bills, costs.entries, data.cards) : [];
  const yearTotal = perBank.reduce((sum, item) => sum + item.amount, 0);
  const visible = all ? purchases : purchases?.slice(0, shown);

  const head = (status?: { text: string; tone: string }) => (
    <div className="evo-headrow">
      <BankIcon bank={bank} />
      <span className="transaction-info">
        <strong>{card?.name ?? "Cartão"}</strong>
        {situation?.open && invoice?.closingDate ? <span>Fecha {shortDay(invoice.closingDate)}</span>
          : situation?.dueDate ? <span>Vence {shortDay(situation.dueDate)}</span> : null}
      </span>
      {status && (
        <span className="evo-chip" data-kind={status.tone === "ok" ? undefined : status.tone}>
          <Icon name={status.tone === "ok" ? "check" : status.tone === "neutral" ? "info" : "clock"} size={13} /> {status.text}
        </span>
      )}
    </div>
  );

  return (
    <>
      <OldDataNotice data={data} />
      {title}
      {!unread && !situation ? (
        <div className="screen-stack evo-detail">
          <section className="panel evo-empty">
            <Icon name="card" size={28} />
            <h2>Nenhuma fatura ainda</h2>
            <p>O banco ainda não mandou fatura deste cartão. Ela aparece aqui sozinha.</p>
          </section>
        </div>
      ) : (
        <div className="evo-detail evo-cols">
          <div>
            {unread || !situation ? (
              <section className="panel evo-bill">
                <PartError onRetry={commands.refresh}>O valor oficial desta fatura não veio. As compras continuam certas.</PartError>
              </section>
            ) : (
              <section className="panel evo-bill" aria-label="Valor da fatura">
                {head(situation.chip)}
                <span className="evo-label">
                  {situation.paid ? (applied ? `Paga em ${shortDay(applied.entry.date)}` : "Paga")
                    : situation.unconfirmed ? "Sem confirmação" : situation.official ? "Falta pagar"
                    : situation.unsure ? "Soma das compras" : "Pelas compras, até agora"}
                </span>
                <strong className="evo-big">{money(situation.paid ? situation.total : situation.unconfirmed || situation.left)}</strong>
                {situation.unconfirmed > 0 && (
                  <p className="evo-source">
                    <Icon name="info" size={14} />
                    O banco cobra mais que as compras, e o pagamento que você ligou ainda cobre essa diferença.
                  </p>
                )}
                {situation.official ? (
                  <>
                    <dl className="summary-totals">
                      <div><dt>Fatura</dt><dd>{money(situation.total)}</dd></div>
                      {situation.official.minimumPayment != null && <div><dt>Mínimo</dt><dd>{money(situation.official.minimumPayment)}</dd></div>}
                      <div><dt>Já pago</dt><dd>{money(situation.paidAmount)}</dd></div>
                    </dl>
                    <p className="evo-source">
                      <Icon name="shield" size={14} />
                      {quiet ? `Número do banco. ${lastEntryText(quiet)}` : connection?.bankUpdatedAt ? `Número do banco, atualizado ${bankMoment(connection.bankUpdatedAt)}` : "Número do banco"}
                    </p>
                  </>
                ) : (
                  <p className="evo-source">
                    <Icon name="info" size={14} />
                    {situation.empty ? "Nenhuma compra nesta fatura."
                      : situation.unsure ? "Não sei se esta fatura foi paga: o banco não mandou o número dela e nenhum pagamento foi ligado."
                      : noBill ? "Este banco ainda não informou nenhuma fatura. O valor é a soma das compras e pode mudar."
                      : "O banco ainda não mandou o valor oficial. Este é a soma das compras e pode mudar."}
                  </p>
                )}
                {situation.paid && applied ? (
                  <button type="button" className="text-button evo-link" onClick={() => setSheet({ kind: "receipt", id: applied.id })}>
                    Ver o pagamento <Icon name="chevronRight" size={15} />
                  </button>
                ) : situation.unconfirmed > 0 ? linkable(invoice) > 0 && (
                  <button type="button" className="button evo-tap" disabled={!online} onClick={() => confirmPaid(invoice)}>
                    <Icon name="check" size={16} /> Já paguei
                  </button>
                ) : situation.left > 0 && linkable(invoice) > 0 && (
                  <button type="button" className="text-button evo-link" disabled={!online} onClick={() => openEditor({ type: "settle", item: invoice })}>
                    Já paguei: vincular pagamento <Icon name="chevronRight" size={15} />
                  </button>
                )}
              </section>
            )}

            {!unread && situation && (
              <section className="panel" aria-labelledby="bank-cost">
                <header className="panel-head">
                  <h2 id="bank-cost">Custo do banco</h2>
                  {cost.state === "charged" && <span className="evo-chip" data-kind="warn">nesta fatura</span>}
                </header>
                {cost.state === "pending" ? (
                  <p className="subtle">
                    {noBill ? "Este banco ainda não informou nenhuma fatura. Sem ela, não dá para saber os juros e tarifas."
                      : !card?.connected ? "Sem a fatura do banco, não dá para saber os juros e tarifas."
                      : situation.open ? "Os encargos aparecem quando o banco fechar a fatura."
                      : "O banco ainda não mandou os encargos desta fatura."}
                  </p>
                ) : cost.state === "unknown" ? (
                  <div className="evo-zero">
                    <span><Icon name="info" /></span>
                    <div><strong>Sem informação</strong><p>Este banco não manda juros e tarifas junto da fatura. Não dá para dizer que foi zero.</p></div>
                  </div>
                ) : cost.state === "none" ? (
                  <div className="evo-zero">
                    <span><Icon name="check" /></span>
                    <div><strong>{money(0)}</strong><p>Nenhum juro, IOF ou tarifa nesta fatura. Dinheiro que ficou com você.</p></div>
                  </div>
                ) : (
                  <dl className="evo-lines">
                    {cost.lines.map((line, index) => (
                      <div key={`${line.kind}:${index}`}><dt>{feeLabel[line.kind]}</dt><dd>{money(line.amount)}</dd></div>
                    ))}
                    <div className="evo-total"><dt>Total</dt><dd>{money(cost.total)}</dd></div>
                  </dl>
                )}
                {yearTotal > 0 && (
                  <details className="evo-more">
                    <summary>Em {year} <b>{money(yearTotal)}</b><Icon name="chevronRight" size={16} /></summary>
                    <dl className="evo-lines">
                      {perBank.map((item) => (
                        <div key={item.accountId}>
                          <dt>{data.accounts.find((account) => account.id === item.accountId)?.name ?? "Cartão"}</dt>
                          <dd>{money(item.amount)}</dd>
                        </div>
                      ))}
                    </dl>
                    <p className="evo-source"><Icon name="info" size={14} />Soma do que os bancos informaram em {year}.</p>
                  </details>
                )}
              </section>
            )}
          </div>

          <div>
            {purchases === null ? (
              <section className="panel">
                <PartError onRetry={reload}>As compras desta fatura não vieram.</PartError>
              </section>
            ) : (
              <section className="panel screen-list" aria-labelledby="bill-buys">
                <header className="panel-head"><h2 id="bill-buys">Compras desta fatura</h2></header>
                {!purchases ? <ListSkeleton rows={shown} /> : purchases.length === 0 ? (
                  <p className="empty">Nenhuma compra nesta fatura.</p>
                ) : (
                  <>
                    {visible!.map((entry) => (
                      <button type="button" className="transaction card-row" key={entry.id} onClick={() => openEditor({ type: "entry", item: entry })}>
                        <EntryBadge entry={entry} />
                        <span className="transaction-info">
                          <strong>{entry.description}</strong>
                          <span>
                            {[dateLabel(entry.date), entry.installmentCount && `${entry.installmentNumber}/${entry.installmentCount}`, entry.amount > 0 && "Estorno"]
                              .filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <span className={`transaction-amount${entry.amount > 0 ? " income" : ""}`}>{money(Math.abs(entry.amount))}</span>
                      </button>
                    ))}
                    {purchases.length > shown && (
                      <button type="button" className="text-button commitment-see-all evo-tap" aria-expanded={all} onClick={() => setAll(!all)}>
                        {all ? "Ver menos" : `Ver todas as ${purchases.length} compras`}
                      </button>
                    )}
                  </>
                )}
              </section>
            )}
            {ahead.length > 0 && (
              <section className="panel screen-list evo-ahead" aria-labelledby="bill-ahead">
                <header className="panel-head">
                  <h2 id="bill-ahead">Parcelas por vir</h2>
                  <span className="evo-chip">previsão</span>
                </header>
                <p className="subtle">O banco ainda não mandou. Não entram no valor da fatura.</p>
                {ahead.map((entry) => (
                  <div className="transaction card-row" key={entry.id}>
                    <EntryBadge entry={entry} />
                    <span className="transaction-info">
                      {/* The description carries the number of the last installment the bank sent. */}
                      <strong>{entry.description.replace(/\s*(parc(ela)?\.?\s*)?\d{1,2}\/\d{1,2}\s*$/i, "")}</strong>
                      <span>Parcela {entry.installmentNumber} de {entry.installmentCount} · previsão</span>
                    </span>
                    <span className="transaction-amount">{money(Math.abs(entry.amount))}</span>
                  </div>
                ))}
              </section>
            )}
          </div>
        </div>
      )}
      <MatchSheets data={data} sheet={sheet} bills={paidBills(data)} actions={matchActions} open={setSheet} />
    </>
  );
}

type Charges = { bills: CardBill[]; entries: Entry[] };

/** Purchases of the invoice and the year's charges; `purchases` is undefined while loading and null on failure. */
function useBillData(
  data: PanelDashboard,
  cardId: string,
  month: string,
  commands: Pick<FinanceCommands, "bankNumbers"> & { search: FinanceService["search"] },
) {
  const [purchases, setPurchases] = useState<Entry[] | null>();
  const [costs, setCosts] = useState<Charges>();
  const { search } = commands;
  const charges = commands.bankNumbers?.charges;

  const reload = useCallback(async () => {
    // An installment may keep the date of the purchase, so look two years back and filter by invoice month.
    const from = `${Number(month.slice(0, 4)) - 2}-${month.slice(5)}-01`;
    const to = addDays(`${month}-28`, 40);
    try {
      setPurchases(billPurchases(await search({ source: `card:${cardId}`, from, to }, 1000), cardId, month));
    } catch (error) {
      setPurchases(null);
      throw error;
    }
  }, [search, cardId, month]);

  // Read again when the panel changes: a linked payment or an edited purchase.
  useEffect(() => {
    void reload().catch(() => {});
  }, [reload, data]);

  useEffect(() => {
    let active = true;
    // Without the year's numbers the screen simply leaves that line out.
    void charges?.(month.slice(0, 4)).then((result) => { if (active) setCosts(result); }).catch(() => {});
    return () => { active = false; };
  }, [charges, month, data]);

  return { purchases, costs, reload };
}
