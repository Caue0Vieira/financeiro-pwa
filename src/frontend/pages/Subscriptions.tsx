import { useEffect, useState } from "react";
import type { DetectedSubscription, SubscriptionDetector, SubscriptionStatus } from "../../contracts";
import { subscriptionTotals } from "../../subscriptions";
import { EntryBadge, Icon, PageHeading } from "../components/common";
import { DetectedSheet } from "../components/DetectedSheet";
import { PageSkeleton } from "../components/Skeleton";
import { dateLabel, money } from "../format";
import { EmptyScene } from "../nix/scenes/PageScenes";
import { useListLoading } from "../nix/stage";

const cadenceLabel = { monthly: "por mês", yearly: "por ano" } as const;
/** Rows before "Ver todas", to keep the screen short. */
const shown = 6;

/** Recurring charges the app found in the history: they count by themselves; a tap can take one out. */
export default function Subscriptions({
  detector,
  showNotice,
  onChanged,
}: {
  detector?: SubscriptionDetector;
  showNotice: (message: string, kind?: "success" | "error") => void;
  /** The panel's forecast counts these: read it again after a change. */
  onChanged: () => Promise<void>;
}) {
  const [items, setItems] = useState<DetectedSubscription[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<string>();
  const [open, setOpen] = useState<string>();
  const [all, setAll] = useState(false);
  useListLoading(Boolean(detector) && !items && !failed);

  useEffect(() => {
    if (!detector) return;
    let active = true;
    setFailed(false);
    detector.list()
      .then((list) => {
        if (active) setItems(list);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [detector, attempt]);

  async function decide(item: DetectedSubscription, status: SubscriptionStatus | null, outcome: string) {
    if (!detector) return;
    setBusy(item.key);
    try {
      await detector.decide(item.key, status);
      setItems(await detector.list());
      setOpen(undefined);
      showNotice(`${item.name} ${outcome}.`);
      // The app shell shows its own failure and retry for the panel.
      void onChanged().catch(() => {});
    } catch {
      showNotice(navigator.onLine ? "Não foi possível salvar. Tente de novo." : "Sem conexão. Tente quando a internet voltar.", "error");
    } finally {
      setBusy(undefined);
    }
  }

  const heading = (
    <PageHeading title="Assinaturas" description="Cobranças que se repetem todo mês ou todo ano. O app acha e conta sozinho." />
  );
  if (!detector) return <>{heading}<p className="empty">Indisponível nesta conta.</p></>;
  if (failed) {
    return (
      <>
        {heading}
        <div className="panel" role="alert">
          <p>{navigator.onLine ? "Não foi possível analisar as cobranças." : "Sem conexão. As assinaturas aparecem quando a internet voltar."}</p>
          <button type="button" className="button secondary" onClick={() => setAttempt((n) => n + 1)}>Tentar novamente</button>
        </div>
      </>
    );
  }
  if (!items) return <>{heading}<PageSkeleton label="Procurando cobranças recorrentes…" rows={4} /></>;

  const totals = subscriptionTotals(items);
  // Newest and price changes first; the rest by what they cost.
  const active = items.filter(({ status }) => status === "suggested" || status === "confirmed")
    .sort((a, b) => Number(b.isNew || b.priceChange > 0) - Number(a.isNew || a.priceChange > 0) || b.yearlyCost - a.yearlyCost);
  const ignored = items.filter(({ status }) => status === "ignored");
  const cancelled = items.filter(({ status }) => status === "cancelled");
  const chosen = active.find((item) => item.key === open);
  const next = (item: DetectedSubscription) => item.installments
    ? `Plano anual em ${item.installments.count}× · renova por volta de ${dateLabel(item.nextDate)}`
    : `Próxima por volta de ${dateLabel(item.nextDate)}`;
  const badge = (item: DetectedSubscription) => item.priceChange > 0 ? <span className="badge warning">Subiu {money(item.priceChange)}</span>
    : item.isNew ? <span className="badge">Nova</span>
      : item.priceChange < 0 ? <span className="badge">Caiu {money(-item.priceChange)}</span> : null;

  return (
    <>
      {heading}
      <section className="feature-card subscription-totals" aria-label="Custo das assinaturas">
        <div>
          <span>Por mês</span>
          <strong>{money(totals.monthly)}</strong>
        </div>
        <div>
          <span>Por ano</span>
          <strong>{money(totals.yearly)}</strong>
        </div>
        <small>Canceladas e as que você disse que não são assinatura ficam de fora.</small>
      </section>
      <div className="screen-stack">
        {items.length === 0 && (
          <EmptyScene kind="ass"><p className="empty">Nenhuma cobrança recorrente nos últimos 13 meses. Elas aparecem sozinhas depois que o banco mostra a repetição.</p></EmptyScene>
        )}
        {active.length > 0 && (
          <section className="panel screen-list" aria-label="Assinaturas ativas">
            {(all ? active : active.slice(0, shown)).map((item) => (
              <button type="button" key={item.key} className="transaction card-row commitment-row" onClick={() => setOpen(item.key)}
                aria-label={`${item.name}, ${money(item.amount)} ${cadenceLabel[item.cadence]}, ${next(item)}. Ver detalhes`}>
                <EntryBadge entry={{ description: item.name, category: "Assinaturas", kind: "expense", amount: -item.amount }} />
                <span className="transaction-info">
                  <strong>{item.name}</strong>
                  <span>{next(item)}</span>
                  {badge(item) && <span className="subscription-badges">{badge(item)}</span>}
                </span>
                <span className="transaction-amount">{money(item.amount)}</span>
                <Icon name="chevronRight" size={15} />
              </button>
            ))}
            {active.length > shown && (
              <button type="button" className="text-button commitment-see-all" onClick={() => setAll((value) => !value)}>
                {all ? "Ver menos" : `Ver todas (${active.length})`}
              </button>
            )}
          </section>
        )}
        {cancelled.length > 0 && (
          <details className="panel subscription-ignored" open={cancelled.some((item) => item.chargedAfterCancel) || undefined}>
            <summary>Canceladas ({cancelled.length}) · economia de {money(totals.savedMonthly)} por mês</summary>
            <ul className="subscription-list">
              {cancelled.map((item) => (
                <li key={item.key} className="subscription-item">
                  <div className="subscription-main">
                    <strong>{item.name}</strong>
                    <span className="subscription-amount">{money(item.amount)} <small>{cadenceLabel[item.cadence]}</small></span>
                  </div>
                  {item.chargedAfterCancel && (
                    <div className="subscription-badges"><span className="badge warning">Cobrou de novo em {dateLabel(item.lastDate)}</span></div>
                  )}
                  <div className="subscription-actions">
                    <button type="button" className="button secondary" disabled={busy === item.key}
                      onClick={() => void decide(item, "confirmed", "voltou a contar")}>Desfazer</button>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        )}
        {ignored.length > 0 && (
          <details className="panel commitment-dismissed">
            <summary>Não são assinaturas ({ignored.length})</summary>
            <ul>
              {ignored.map((item) => (
                <li key={item.key}>
                  <span>{item.name}</span>
                  <button type="button" className="text-button" disabled={busy === item.key}
                    onClick={() => void decide(item, null, "voltou a contar")}>Voltar a contar</button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      {chosen && (
        <DetectedSheet
          title={chosen.name}
          amount={`${money(chosen.amount)} ${cadenceLabel[chosen.cadence]}`}
          note={chosen.installments
            ? `Plano anual em ${chosen.installments.count}× de ${money(chosen.installments.amount)} no cartão, contratado em ${dateLabel(chosen.lastDate)}.`
            : `${chosen.cadence === "monthly" ? `${money(chosen.yearlyCost)} por ano` : `${money(chosen.monthlyCost)} por mês`}. ${next(chosen)}.`
              + (chosen.priceChange > 0 ? ` Antes era ${money(chosen.previousAmount ?? 0)}.` : "")}
          charges={chosen.installments ? [] : [{ date: chosen.lastDate, amount: chosen.amount }]}
          kind="assinatura"
          busy={busy === chosen.key}
          onDismiss={() => void decide(chosen, "ignored", "não é mais contada como assinatura")}
          onClose={() => setOpen(undefined)}
        />
      )}
    </>
  );
}
