import { useEffect, useState } from "react";
import type { Dashboard, FinanceService, Invoice } from "../../contracts";
import { addDays, todayInSaoPaulo } from "../../date";
import { dateLabel, money } from "../format";
import { invoiceAlertMonths, selectInvoiceAlerts, type InvoiceAlert } from "../invoiceAlerts";
import { Amount } from "./Amount";
import { BankIcon } from "./BankIcon";
import { LeftOfTotal } from "./common";

export function useInvoiceAlerts(data: Dashboard, loadInvoices: FinanceService["invoices"]) {
  const [today, setToday] = useState(todayInSaoPaulo);
  const [extra, setExtra] = useState<{ data: Dashboard; today: string; invoices: Invoice[] }>();

  useEffect(() => {
    const updateDay = () => setToday(todayInSaoPaulo());
    const timer = window.setInterval(updateDay, 60_000);
    document.addEventListener("visibilitychange", updateDay);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", updateDay);
    };
  }, []);

  useEffect(() => {
    // A card without a usual day can still get its due date from the bank, in a month not on screen.
    if (!data.cards.length) return;
    const months = invoiceAlertMonths(today).filter((month) => month !== data.month);
    if (!months.length) return;
    let active = true;
    void Promise.allSettled(months.map((month) => loadInvoices(month))).then((results) => {
      if (!active) return;
      const invoices = results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
      setExtra({ data, today, invoices });
    });
    return () => { active = false; };
  }, [data, loadInvoices, today]);

  const extras = extra?.data === data && extra.today === today ? extra.invoices : [];
  // Invoices that did not load: no reminder, rather than one that may be already paid.
  if (data.failedParts?.includes("invoices")) return [];
  return selectInvoiceAlerts([...data.invoices, ...extras], today);
}

export default function InvoiceAlerts({
  alerts,
  data,
  onOpen,
}: {
  alerts: InvoiceAlert[];
  data: Dashboard;
  onOpen: (cardId: string, month: string) => void;
}) {
  if (alerts.length === 0) return null;
  const today = todayInSaoPaulo();
  const tomorrow = addDays(today, 1);

  return (
    <section className="panel invoice-alerts" aria-label="Alertas de fatura">
      <header className="panel-head"><h2>Faturas a pagar</h2></header>
      {alerts.map(({ cardId, month, dueDate, remaining, total, paid, unsure }) => {
        const card = data.cards.find(({ id }) => id === cardId);
        const bank = data.accounts.find(({ id }) => id === card?.accountId)?.name;
        const when = unsure ? "Sem confirmação"
          : dueDate < today ? `Venceu em ${dateLabel(dueDate)}`
          : dueDate === today ? "Vence hoje"
          : dueDate === tomorrow ? "Vence amanhã"
          : `Vence em ${dateLabel(dueDate)}`;
        return (
          <button className="transaction card-row" key={`${cardId}:${month}`} onClick={() => onOpen(cardId, month)}>
            <BankIcon bank={bank} />
            <span className="transaction-info">
              <strong>{card?.name || bank || "Cartão"}</strong>
              <span>{when}{paid > 0 && <> · <Amount text={money(paid)} /> já pago</>}</span>
            </span>
            <LeftOfTotal left={remaining} total={total} />
          </button>
        );
      })}
    </section>
  );
}
