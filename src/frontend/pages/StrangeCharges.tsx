import { useState } from "react";
import type { Dashboard, Entry } from "../../contracts";
import { PartError, OldDataNotice } from "../components/BankNumbers";
import { EntryBadge, Icon, PageHeading } from "../components/common";
import { Overlay } from "../components/Overlay";
import { PanelSkeleton } from "../components/Skeleton";
import { cardLabel, money } from "../format";
import type { ChargeCase } from "../insights/charges";
import { shortDay } from "../numbers";
import type { ShowUndo } from "../useMatchActions";
import { useInsights, type InsightSources } from "../useInsights";
import { useOnline } from "../useOnline";

const currencies: Record<string, string> = { USD: "em dólar", EUR: "em euro", GBP: "em libra", ARS: "em peso argentino" };

function words(item: ChargeCase) {
  if (item.kind === "repeated") {
    return { kicker: "Parece repetida", title: `${item.entries.length === 2 ? "Duas" : item.entries.length} cobranças iguais no mesmo dia` };
  }
  if (item.kind === "newStore") return { kicker: "Loja nova, valor alto", title: "É a primeira compra que vejo nesta loja" };
  return { kicker: "Compra em outra moeda", title: `Cobrada ${currencies[item.foreign!.currency] ?? `em ${item.foreign!.currency}`}` };
}

const inCurrency = (amount: number, currency: string) => {
  try {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(amount / 100);
  } catch {
    return `${currency} ${(amount / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`;
  }
};

/** "Cobrança estranha": each case is a question, one card, answered in one tap. */
export default function StrangeCharges({ data, sources, notify, openEditor }: {
  data: Dashboard;
  sources: InsightSources;
  notify: ShowUndo;
  openEditor: (entry: Entry) => void;
}) {
  const online = useOnline();
  const insights = useInsights(sources, data);
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState(false);
  const title = <PageHeading title="Cobrança estranha" description="Só para você conferir" />;

  async function answer(key: string, value: "ok" | "unknown" | null, message?: string) {
    setBusy(true);
    try {
      await insights.answer(key, value);
      if (message) {
        notify(insights.saves ? message : `${message} Por enquanto, vale só até fechar o app.`, "success",
          () => void insights.answer(key, null).catch(() => notify("Não foi possível desfazer. Tente de novo.", "error")));
      }
    } catch {
      notify("Não foi possível guardar sua resposta. Tente de novo.", "error");
    } finally {
      setBusy(false);
    }
  }

  const where = (entry: Entry) => {
    const card = data.cards.find((item) => item.id === entry.cardId);
    return card ? cardLabel(card.name) : data.accounts.find((item) => item.id === entry.accountId)?.name;
  };

  let body;
  if (insights.cases === undefined) {
    body = <div className="screen-stack evo-detail"><PanelSkeleton label="Comparando as compras…" /></div>;
  } else if (insights.cases === null) {
    body = (
      <div className="screen-stack evo-detail">
        <section className="panel">
          <PartError onRetry={insights.retry}>Não consegui comparar as compras agora. Isso não quer dizer que está tudo certo.</PartError>
        </section>
      </div>
    );
  } else if (!insights.cases.length) {
    const nothing = !insights.entries?.length;
    body = (
      <div className="screen-stack evo-detail">
        <section className="panel evo-empty">
          <Icon name={nothing || insights.shortHistory ? "clock" : "checkCircle"} size={28} />
          <h2>{nothing ? "Ainda não há compras para comparar" : insights.shortHistory ? "Ainda com pouco histórico" : "Nada para conferir"}</h2>
          <p>
            {nothing ? "Elas aparecem quando o banco mandar."
              : insights.shortHistory ? "Loja nova com valor alto só entra com 3 meses de histórico do cartão. Repetidas eu já comparo."
              : "Se aparecer algo fora do comum, eu pergunto aqui."}
          </p>
        </section>
      </div>
    );
  } else {
    body = (
      <>
        <div className="evo-detail evo-cards">
          {insights.cases.map((item) => {
            const { kicker, title: heading } = words(item);
            return (
              <section className="panel evo-suggest evo-in" aria-label={kicker} key={item.id}>
                <p className="evo-kicker">{kicker}</p>
                <h2>{heading}</h2>
                <div className="screen-list">
                  {item.entries.map((entry) => (
                    <button type="button" className="transaction card-row" key={entry.id} onClick={() => openEditor(entry)}>
                      <EntryBadge entry={entry} />
                      <span className="transaction-info">
                        <strong>{entry.description}</strong>
                        <span>{[shortDay(entry.date), item.foreign ? inCurrency(item.foreign.amount, item.foreign.currency) : where(entry)].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className="transaction-amount">{money(-entry.amount)}</span>
                    </button>
                  ))}
                </div>
                {item.unknown ? (
                  <>
                    <p className="evo-warnline"><Icon name="alert" size={15} /> Você marcou: não reconheço.</p>
                    <div className="evo-actions evo-marked">
                      <button type="button" className="button evo-tonal" onClick={() => setHelp(true)}>O que fazer <Icon name="chevronRight" size={15} /></button>
                      <button type="button" className="button secondary" disabled={busy || !online} onClick={() => void answer(item.id, null)}>Marquei errado</button>
                    </div>
                  </>
                ) : (
                  <div className="evo-actions">
                    <button type="button" className="button evo-tonal" disabled={busy || !online} onClick={() => void answer(item.teach, "ok", "Anotado. Não pergunto de novo.")}>
                      <Icon name="check" size={16} /> Está certo
                    </button>
                    <button type="button" className="button secondary" disabled={busy || !online} onClick={() => void answer(item.id, "unknown", "Marcado como não reconheço.")}>
                      Não reconheço
                    </button>
                  </div>
                )}
              </section>
            );
          })}
        </div>
        {insights.shortHistory && (
          <p className="evo-source"><Icon name="info" size={14} /> Loja nova com valor alto só entra com 3 meses de histórico do cartão.</p>
        )}
      </>
    );
  }

  return (
    <>
      <OldDataNotice data={data} />
      {title}
      {body}
      {help && (
        <Overlay title="O que fazer" onClose={() => setHelp(false)}>
          <ol className="evo-steps">
            <li>Abra o app do seu banco e veja a compra.</li>
            <li>Se não foi você, bloqueie o cartão por lá.</li>
            <li>Ligue no número que está no verso do cartão.</li>
          </ol>
          <p className="subtle">A Cintila não bloqueia o cartão nem contesta a compra.</p>
          <button type="button" className="button evo-tap" onClick={() => setHelp(false)}>Fechar</button>
        </Overlay>
      )}
    </>
  );
}
