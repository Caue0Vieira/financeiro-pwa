import { useCallback, useEffect, useState } from "react";
import type { BankSyncStep, TrackedBankConnections } from "../../backend/bankSync";
import type { BankConnection, BankConnections } from "../../contracts";
import { BankIcon } from "./BankIcon";
import { failedSince } from "../../backend/panel";
import { bankMoment, failedSyncText, lastEntryText, quietSince } from "../numbers";
import { Icon } from "./common";
import { PanelSkeleton } from "./Skeleton";
import { PluggyAppForm } from "./PluggyAppForm";
import { SwipeTabs } from "./SwipeTabs";

const tabs = [
  { id: "connections", label: "Conexões" },
  { id: "config", label: "Configuração" },
] as const;

const relative = new Intl.RelativeTimeFormat("pt-BR", { numeric: "auto" });
function syncedLabel(iso: string | null) {
  if (!iso) return "Ainda não sincronizado";
  const minutes = Math.round((Date.parse(iso) - Date.now()) / 60_000);
  if (Math.abs(minutes) < 60) return `Atualizado ${relative.format(minutes, "minute")}`;
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return `Atualizado ${relative.format(hours, "hour")}`;
  return `Atualizado ${relative.format(Math.round(hours / 24), "day")}`;
}
const needsAttention = (status: string | null) =>
  Boolean(status && /error|waiting|login|outdated/i.test(status));
/** What a finished task says: the message, and whether it is good news or a warning (it worked, with a problem). */
type Outcome = { message: string; kind: "success" | "warning" };
const outcome = (message: string, warning?: string): Outcome =>
  warning ? { message: `${message} ${warning}`.trim(), kind: "warning" } : { message, kind: "success" };
function progressLabel({ status, inserted = 0, partial }: BankSyncStep) {
  if (status === "waiting") return "Na fila";
  if (status === "syncing") return "Sincronizando…";
  if (status === "failed") return "Não sincronizou desta vez";
  if (partial) return "Parte importada, o resto entra depois";
  return inserted === 0 ? "Pronto, nada novo" : inserted === 1 ? "Pronto, 1 novo" : `Pronto, ${inserted} novos`;
}
const imported = (count: number) =>
  count === 0 ? "Nenhuma compra nova." : count === 1 ? "1 lançamento importado." : `${count} lançamentos importados.`;
const restLater = "O resto entra sozinho nas próximas horas.";
/** The count of a finished run; with history still to come, it says so instead of "nothing new". */
const summary = (count: number, partial?: boolean) =>
  !partial ? imported(count) : count ? `${imported(count)} ${restLater}` : restLater;
/** A link that finished; the warning already says the transactions came in, so the count is not repeated. */
const linkedOutcome = (count: number, warning?: string, partial?: boolean) =>
  outcome(`Conexão vinculada. ${warning ? (partial ? restLater : "") : summary(count, partial)}`.trim(), warning);

/**
 * Open Finance (Pluggy): connect banks, sync and disconnect. New purchases also arrive on their
 * own through the server webhook; "Sincronizar" asks the banks for fresh data right away.
 */
export function BankConnectionsPanel({
  connections,
  onImported,
  showNotice,
  onOpenHelp,
}: {
  connections?: BankConnections;
  onImported: () => Promise<void>;
  showNotice: (message: string, kind?: "success" | "error" | "warning") => void;
  onOpenHelp: () => void;
}) {
  const [items, setItems] = useState<BankConnection[]>();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [itemId, setItemId] = useState("");
  /** "connections": the banks and their buttons. "config": the Pluggy application and linking an item by id. */
  const [tab, setTab] = useState<"connections" | "config">("connections");

  /** How each bank is going in the running "Sincronizar"; after it, only the ones that failed. */
  const [progress, setProgress] = useState<BankSyncStep[]>([]);

  const load = useCallback(async () => {
    if (connections) setItems(await connections.list());
  }, [connections]);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    void load().catch(() => setLoadFailed(true));
  }, [load]);

  async function run(key: string, task: () => Promise<Outcome | void>) {
    setBusy(key);
    try {
      const outcome = await task();
      await Promise.all([load(), onImported()]);
      if (outcome) showNotice(outcome.message, outcome.kind);
    } catch (error) {
      // A failed link or sync can still have created or changed a connection, and one bank failing
      // does not undo what the others brought: show what is there now.
      await Promise.all([load(), onImported()]).catch(() => undefined);
      showNotice(error instanceof Error ? error.message : "Não foi possível concluir.", "error");
    } finally {
      setBusy(null);
    }
  }

  const syncAll = () => run("sync", async () => {
    setProgress([]);
    try {
      const result = await (connections as TrackedBankConnections).sync(setProgress);
      const { inserted, warning, partial } = result;
      // Back on the screen during a "Vincular": what was going on was one bank, not all of them.
      if ((result as { linked?: boolean }).linked) return linkedOutcome(inserted, warning, partial);
      return outcome(warning ? (partial ? restLater : "") : summary(inserted, partial), warning);
    } finally {
      setProgress((steps) => steps.filter((step) => step.status === "failed"));
    }
  });
  // Back on the screen while a sync goes on: show it going, instead of offering another.
  useEffect(() => {
    if ((connections as TrackedBankConnections | undefined)?.running?.()) void syncAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connections]);

  if (!connections) {
    return (
      <section className="panel bank-connections">
        <header className="panel-head"><h2>Conexões</h2></header>
        <p className="subtle">Conecte seus bancos para importar compras automaticamente. Disponível ao entrar na sua conta.</p>
      </section>
    );
  }

  if (!items && !loadFailed) return <PanelSkeleton rows={3} label="Carregando conexões…" />;
  const list = items ?? [];

  const configSection = (
      <section className="panel screen-list bank-connections" aria-busy={busy !== null}>
        {list.some(({ ownApp }) => !ownApp) && (
          <p className="subtle pluggy-order">
            Para trocar de conexões: primeiro desconecte as antigas na aba Conexões, depois salve a aplicação do Passport e só
            então vincule as novas.
          </p>
        )}
        <PluggyAppForm
          connections={connections}
          hasConnections={list.some(({ ownApp }) => ownApp)}
          serverConnections={list.some(({ ownApp }) => !ownApp)}
          showNotice={showNotice}
        />
        <form
          className="bank-link"
          onSubmit={(event) => {
            event.preventDefault();
            const id = itemId.trim();
            void run("link", async () => {
              const { inserted, warning, partial } = await (connections as TrackedBankConnections).register(id);
              setItemId("");
              return linkedOutcome(inserted, warning, partial);
            });
          }}
        >
          <label className="field full">
            Vincular conexão do Passport
            <input
              value={itemId}
              onChange={(event) => setItemId(event.target.value)}
              placeholder="Cole o ID da conexão (Item ID)"
              pattern="\s*[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\s*"
              title="O ID tem o formato 00000000-0000-0000-0000-000000000000"
              autoComplete="off"
              spellCheck={false}
              required
            />
          </label>
          <button className="button" disabled={busy !== null}>{busy === "link" ? "Vinculando…" : "Vincular"}</button>
        </form>
        <button type="button" className="text-button bank-link-help" onClick={onOpenHelp}>
          <Icon name="help" size={15} /> Como achar o ID? Ver passo a passo em Ajuda e suporte
        </button>
      </section>
  );

  const connectionsSection = (
    <section className="panel screen-list bank-connections" aria-busy={busy !== null}>
      <header className="panel-head">
        <h2>Conexões</h2>
        {list.length > 0 && (
          <button
            className="button secondary"
            disabled={busy !== null}
            onClick={() => void syncAll()}
          >
            <Icon name="repeat" size={15} /> {busy !== "sync" ? "Sincronizar"
              : progress.length > 1 ? `Sincronizando ${progress.filter(({ status }) => status === "done" || status === "failed").length} de ${progress.length}`
              : "Sincronizando…"}
          </button>
        )}
      </header>
      {loadFailed && <p role="alert" className="subtle">Não foi possível carregar as conexões bancárias.</p>}
      {list.length === 0 && !loadFailed && (
        <p className="subtle">
          Conecte o seu banco no Pluggy Passport (grátis para uso pessoal) e as compras novas entram sozinhas, já na
          fatura certa do cartão.
        </p>
      )}
      {list.length === 0 && !loadFailed && (
        <button type="button" className="button secondary bank-link-help" onClick={() => setTab("config")}>
          <Icon name="bank" size={15} /> Configurar a Pluggy e vincular uma conexão
        </button>
      )}
      {list.map((item) => {
        const step = progress.find(({ itemId }) => itemId === item.itemId);
        const quiet = quietSince(item);
        return (
        <div className="bank-connection" key={item.itemId}>
          <div className="transaction">
            <BankIcon bank={item.bank} />
            <span className="transaction-info">
              <strong>{item.bank}</strong>
              <span aria-live="polite">{step ? progressLabel(step)
                : needsAttention(item.status) ? "Precisa reconectar"
                : item.investments === "reconnect" ? "Esta conexão ainda não traz os seus investimentos"
                : quiet ? lastEntryText(quiet)
                : item.bankUpdatedAt ? `Banco atualizou ${bankMoment(item.bankUpdatedAt)}`
                : syncedLabel(item.lastSyncedAt)}</span>
            </span>
          </div>
          {!step && !needsAttention(item.status) && failedSince(item.lastProblem?.at, item.lastSyncedAt) && (
            <p className="evo-source"><Icon name="alert" size={14} /> {failedSyncText}</p>
          )}
          <div className="bank-connection-actions">
            {(needsAttention(item.status) || item.investments === "reconnect") && (
              <span className="subtle">Atualize esta conexão no Pluggy Passport e toque em Sincronizar.</span>
            )}
            {confirmRemove === item.itemId ? (
              <>
                <span className="subtle">Desconectar? Os lançamentos já importados continuam.</span>
                <button
                  className="button danger"
                  disabled={busy !== null}
                  onClick={() => void run(item.itemId, async () => {
                    await connections.remove(item.itemId);
                    setConfirmRemove(null);
                    return outcome(`${item.bank} desconectado.`);
                  })}
                >
                  Confirmar
                </button>
                <button className="button secondary" onClick={() => setConfirmRemove(null)}>Cancelar</button>
              </>
            ) : (
              <button className="button secondary" disabled={busy !== null} onClick={() => setConfirmRemove(item.itemId)}>
                Desconectar
              </button>
            )}
          </div>
        </div>
        );
      })}
    </section>
  );

  return (
    <SwipeTabs
      tabs={tabs}
      selected={tab}
      onSelect={setTab}
      ariaLabel="Open Finance"
      renderPanel={(id) => (id === "connections" ? connectionsSection : configSection)}
    />
  );
}
