import { useCallback, useEffect, useState } from "react";
import type { BankConnection, BankConnections } from "../../contracts";
import { useTheme } from "../theme/ThemeProvider";
import { BankIcon } from "./BankIcon";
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
const imported = (count: number) =>
  count === 0 ? "Nenhuma compra nova." : count === 1 ? "1 lançamento importado." : `${count} lançamentos importados.`;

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
  showNotice: (message: string, kind?: "success" | "error") => void;
  onOpenHelp: () => void;
}) {
  const { resolvedTheme } = useTheme();
  const [items, setItems] = useState<BankConnection[]>();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [itemId, setItemId] = useState("");
  /** "connections": the banks and their buttons. "config": the Pluggy application and linking an item by id. */
  const [tab, setTab] = useState<"connections" | "config">("connections");

  const load = useCallback(async () => {
    if (connections) setItems(await connections.list());
  }, [connections]);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    void load().catch(() => setLoadFailed(true));
  }, [load]);

  async function run(key: string, task: () => Promise<string | void>) {
    setBusy(key);
    try {
      const message = await task();
      await Promise.all([load(), onImported()]);
      if (message) showNotice(message);
    } catch (error) {
      // A failed link or sync can still have created or changed a connection: show what is there now.
      await load().catch(() => undefined);
      showNotice(error instanceof Error ? error.message : "Não foi possível concluir.", "error");
    } finally {
      setBusy(null);
    }
  }

  /** Opens Pluggy Connect; `itemId` reconnects an existing bank (e.g. after a password change). */
  async function connect(itemId?: string) {
    if (!connections) return;
    setBusy(itemId ?? "connect");
    try {
      const [connectToken, { PluggyConnect }] = await Promise.all([
        connections.connectToken(itemId),
        import("pluggy-connect-sdk"),
      ]);
      await new PluggyConnect({
        connectToken,
        updateItem: itemId,
        includeSandbox: import.meta.env.DEV,
        language: "pt",
        theme: resolvedTheme,
        onSuccess: ({ item }) =>
          run(item.id, async () => imported((await connections.register(item.id)).inserted)),
        onError: ({ message }) => showNotice(message || "A conexão com o banco não foi concluída.", "error"),
        onClose: () => setBusy((current) => (current === (itemId ?? "connect") ? null : current)),
      }).init();
    } catch (error) {
      setBusy(null);
      showNotice(error instanceof Error ? error.message : "Não foi possível abrir a conexão.", "error");
    }
  }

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
              const { inserted, warning } = await connections.register(id);
              setItemId("");
              return `Conexão vinculada. ${imported(inserted)}${warning ? ` ${warning}` : ""}`;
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
            className="text-button"
            disabled={busy !== null}
            onClick={() => void run("sync", async () => {
              const { inserted, warning } = await connections.sync();
              return `${imported(inserted)}${warning ? ` ${warning}` : ""}`;
            })}
          >
            <Icon name="repeat" size={15} /> {busy === "sync" ? "Sincronizando…" : "Sincronizar"}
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
        <button type="button" className="text-button bank-link-help" onClick={() => setTab("config")}>
          <Icon name="bank" size={15} /> Configurar a Pluggy e vincular uma conexão
        </button>
      )}
      {list.map((item) => (
        <div className="bank-connection" key={item.itemId}>
          <div className="transaction">
            <BankIcon bank={item.bank} />
            <span className="transaction-info">
              <strong>{item.bank}</strong>
              <span>{needsAttention(item.status) ? "Precisa reconectar"
                : item.investments === "reconnect" ? "Reconecte uma vez para trazer seus investimentos"
                : syncedLabel(item.lastSyncedAt)}</span>
            </span>
          </div>
          <div className="bank-connection-actions">
            {(needsAttention(item.status) || item.investments === "reconnect") && (
              <button className="text-button" disabled={busy !== null} onClick={() => void connect(item.itemId)}>
                Reconectar
              </button>
            )}
            {confirmRemove === item.itemId ? (
              <>
                <span className="subtle">Desconectar? Os lançamentos já importados continuam.</span>
                <button
                  className="text-button danger-text"
                  disabled={busy !== null}
                  onClick={() => void run(item.itemId, async () => {
                    await connections.remove(item.itemId);
                    setConfirmRemove(null);
                    return `${item.bank} desconectado.`;
                  })}
                >
                  Confirmar
                </button>
                <button className="text-button" onClick={() => setConfirmRemove(null)}>Cancelar</button>
              </>
            ) : (
              <button className="text-button" disabled={busy !== null} onClick={() => setConfirmRemove(item.itemId)}>
                Desconectar
              </button>
            )}
          </div>
        </div>
      ))}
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
