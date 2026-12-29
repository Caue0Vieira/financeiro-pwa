import { useEffect, useState } from "react";
import type { DetectedSubscription, Recurrence, SameBill, SubscriptionDetector, SubscriptionStatus } from "../../contracts";
import { currentMonth } from "../../date";
import { subscriptionTotals } from "../../subscriptions";
import { listedSubscriptions } from "../commitments";
import { EntryBadge, Icon, PageHeading } from "../components/common";
import { DetectedSheet } from "../components/DetectedSheet";
import { PageSkeleton } from "../components/Skeleton";
import { dateLabel, dateWithYear, money, monthName } from "../format";
import { EmptyScene } from "../nix/scenes/PageScenes";
import { useListLoading } from "../nix/stage";

const cadenceLabel = { monthly: "por mês", yearly: "por ano" } as const;
/** Rows before "Ver todas", to keep the screen short. */
const shown = 6;

/**
 * The same subscriptions the bills count: those the app found in the history (they count by
 * themselves; a tap can take one out or mark it cancelled) and those typed by hand.
 */
export default function Subscriptions({
  detector,
  loadRules,
  rulesVersion,
  counted,
  together = [],
  onEditRule,
  showNotice,
  onChanged,
}: {
  detector?: SubscriptionDetector;
  /** Typed rules still running in a month or later. */
  loadRules: (month: string) => Promise<Recurrence[]>;
  /** Changes when the panel is read again, after a rule was edited. */
  rulesVersion: unknown;
  counted?: string[];
  together?: SameBill[];
  onEditRule: (rule: Recurrence) => void;
  showNotice: (message: string, kind?: "success" | "error") => void;
  /** The panel's forecast counts these: read it again after a change. */
  onChanged: () => Promise<void>;
}) {
  const [items, setItems] = useState<DetectedSubscription[]>();
  const [rules, setRules] = useState<Recurrence[]>([]);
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
    Promise.all([detector.list(), loadRules(currentMonth())])
      .then(([list, typed]) => {
        if (!active) return;
        setRules(typed);
        setItems(list);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [detector, loadRules, rulesVersion, attempt]);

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

  const month = currentMonth();
  const listed = listedSubscriptions(items, rules, counted, month);
  const found = subscriptionTotals(items.filter((item) => item.status === "cancelled" || listed.found.includes(item)));
  // A typed one that only starts later is listed but costs nothing yet.
  const typedMonthly = listed.typed.reduce((sum, rule) => sum + (rule.startMonth <= month ? Math.abs(rule.amount) : 0), 0);
  const totals = { ...found, monthly: found.monthly + typedMonthly, yearly: found.yearly + typedMonthly * 12 };
  // Newest and price changes first; the rest by what they cost.
  const active = [
    ...listed.found.map((item) => ({ item, rule: undefined, first: item.isNew || item.priceChange > 0, cost: item.yearlyCost })),
    ...listed.typed.map((rule) => ({ item: undefined, rule, first: false, cost: Math.abs(rule.amount) * 12 })),
  ].sort((a, b) => Number(b.first) - Number(a.first) || b.cost - a.cost);
  const yearlyOnce = listed.found.some((item) => item.cadence === "yearly" && !item.installments);
  const yearlyPlan = listed.found.some((item) => item.installments);
  const ignored = items.filter(({ status }) => status === "ignored");
  const cancelled = items.filter(({ status }) => status === "cancelled");
  const chosen = listed.found.find((item) => item.key === open);
  // A yearly date says its year: "02 de dez" alone reads as one that already passed.
  const day = (item: DetectedSubscription, date: string) => (item.cadence === "yearly" ? dateWithYear(date) : dateLabel(date));
  const next = (item: DetectedSubscription) => item.installments
    ? `Plano anual em ${item.installments.count}× · renova por volta de ${day(item, item.nextDate)}`
    : `Próxima por volta de ${day(item, item.nextDate)}`;
  const typedNext = (rule: Recurrence) => {
    const joined = together.filter((pair) => pair.ruleId === rule.id).map((pair) => pair.name);
    return [
      "Cadastrada à mão",
      rule.startMonth > month ? `começa em ${monthName(rule.startMonth)}` : `todo dia ${rule.day}`,
      joined.length > 0 && `somada uma vez com ${joined.join(" e ")}`,
    ].filter(Boolean).join(" · ");
  };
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
        <small>
          Canceladas e as que você disse que não são assinatura ficam de fora.
          {yearlyOnce && " A anual entra aqui dividida por 12 e, em Contas a pagar, inteira no mês da cobrança."}
          {yearlyPlan && " O plano anual parcelado aparece em Contas a pagar como parcela."}
        </small>
      </section>
      <div className="screen-stack">
        {items.length === 0 && active.length === 0 && (
          <EmptyScene kind="ass"><p className="empty">Nenhuma cobrança recorrente nos últimos 13 meses. Elas aparecem sozinhas depois que o banco mostra a repetição.</p></EmptyScene>
        )}
        {active.length > 0 && (
          <section className="panel screen-list" aria-label="Assinaturas ativas">
            {(all ? active : active.slice(0, shown)).map(({ item, rule }) => item ? (
              <button type="button" key={item.key} className="transaction card-row commitment-row" onClick={() => setOpen(item.key)}
                aria-label={`${item.name}, ${money(item.amount)} ${cadenceLabel[item.cadence]}, ${next(item)}. Ver detalhes`}>
                <EntryBadge entry={{ description: item.name, category: "Assinaturas", kind: "expense", amount: -item.amount }} />
                <span className="transaction-info">
                  <strong>{item.name}</strong>
                  <span>{next(item)}</span>
                  {badge(item) && <span className="subscription-badges">{badge(item)}</span>}
                </span>
                <span className="transaction-amount">{money(item.amount)}{item.cadence === "yearly" && <small>por ano</small>}</span>
                <Icon name="chevronRight" size={15} />
              </button>
            ) : (
              <button type="button" key={rule.id} className="transaction card-row commitment-row" onClick={() => onEditRule(rule)}
                aria-label={`${rule.description}, ${money(Math.abs(rule.amount))} por mês, ${typedNext(rule)}. Editar`}>
                <EntryBadge entry={rule} />
                <span className="transaction-info">
                  <strong>{rule.description}</strong>
                  <span>{typedNext(rule)}</span>
                </span>
                <span className="transaction-amount">{money(Math.abs(rule.amount))}</span>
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
            ? `Plano anual em ${chosen.installments.count}× de ${money(chosen.installments.amount)} no cartão, contratado em ${day(chosen, chosen.lastDate)}.`
            : `${chosen.cadence === "monthly" ? `${money(chosen.yearlyCost)} por ano` : `${money(chosen.monthlyCost)} por mês`}. ${next(chosen)}.`
              + (chosen.priceChange > 0 ? ` Antes era ${money(chosen.previousAmount ?? 0)}.` : "")}
          charges={chosen.installments ? [] : chosen.recent ?? [{ date: chosen.lastDate, amount: chosen.amount }]}
          kind="assinatura"
          yearly={chosen.cadence === "yearly"}
          busy={busy === chosen.key}
          onCancel={() => void decide(chosen, "cancelled", "marcada como cancelada. Se cobrar de novo, o aviso aparece aqui")}
          onDismiss={() => void decide(chosen, "ignored", "não é mais contada como assinatura")}
          onClose={() => setOpen(undefined)}
        />
      )}
    </>
  );
}
