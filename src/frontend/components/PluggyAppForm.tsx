import { useCallback, useEffect, useState } from "react";
import type { BankConnections, PluggyAppStatus } from "../../contracts";
import { Icon } from "./common";
import { WebhookUrlField } from "./WebhookUrlField";

/**
 * The user's own Pluggy application: the personal API access of the Pluggy Passport ("Acesso via
 * API"; the Meu Pluggy only accepts the holder's own accounts, so each person needs their own).
 * The secret goes to the Worker, which checks it with Pluggy and never sends it back. The webhook
 * is made by the user in the Passport, with the URL generated here.
 */
export function PluggyAppForm({
  connections,
  hasConnections,
  serverConnections,
  showNotice,
}: {
  connections: BankConnections;
  hasConnections: boolean;
  /** Connections still made with the server's app (the credentials kept as Cloudflare secrets). */
  serverConnections: boolean;
  showNotice: (message: string, kind?: "success" | "error") => void;
}) {
  const [status, setStatus] = useState<PluggyAppStatus>();
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeBlocked, setRemoveBlocked] = useState(false);
  /** After "Cancelar" the focus goes back to the bin, not to the top of the page. */
  const [returnFocus, setReturnFocus] = useState(false);
  const [busy, setBusy] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  /** Changes when the credentials are saved: the URL field forgets what it had fetched. */
  const [saved, setSaved] = useState(0);

  const load = useCallback(async () => setStatus(await connections.app()), [connections]);
  useEffect(() => {
    void load().catch(() => setStatus(undefined));
  }, [load]);

  async function run(task: () => Promise<string>) {
    setBusy(true);
    try {
      const message = await task();
      await load();
      showNotice(message);
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Não foi possível concluir.", "error");
    } finally {
      setBusy(false);
    }
  }

  if (!status || (!status.available && !status.own)) return null;
  const own = status.own;
  // New connections always need the user's own application, so without one the form is open.
  const showForm = editing || !own;

  const form = (
    <form
      className="pluggy-app-form"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          const app = await connections.saveApp(clientId.trim(), clientSecret.trim());
          setClientId("");
          setClientSecret("");
          setEditing(false);
          setSaved((n) => n + 1);
          return app.webhook
            ? "Aplicação da Pluggy salva. As compras novas chegam sozinhas."
            : "Aplicação salva. Agora vincule as conexões pelo ID. Use Sincronizar; o backup de hora em hora também importa.";
        });
      }}
    >
      <label className="field full">
        Client ID
        <input
          value={clientId}
          onChange={(event) => setClientId(event.target.value)}
          placeholder="00000000-0000-0000-0000-000000000000"
          pattern="\s*[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\s*"
          title="O Client ID tem o formato 00000000-0000-0000-0000-000000000000"
          autoComplete="off"
          spellCheck={false}
          required
        />
      </label>
      <label className="field full">
        Client Secret
        <input
          type="password"
          value={clientSecret}
          onChange={(event) => setClientSecret(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          minLength={8}
          required
        />
      </label>
      <div className="pluggy-app-actions">
        <button className="button" disabled={busy}>{busy ? "Verificando…" : "Salvar aplicação"}</button>
        {editing && (
          <button type="button" className="button secondary" onClick={() => setEditing(false)}>Cancelar</button>
        )}
      </div>
    </form>
  );

  if (!own) {
    return (
      <div className="pluggy-app">
        <h3>Sua aplicação da Pluggy</h3>
        <p className="subtle">
          {serverConnections && status.serverApp
            ? "Cole o Client ID e o Client Secret da aplicação que as suas conexões já usam. Elas passam a usar as credenciais guardadas na sua conta, sem reconectar."
            : <>No <strong>Pluggy Passport</strong> (passport.pluggy.ai), abra <strong>Acesso via API</strong> e ative o acesso. Copie o{" "}
              <strong>Client ID</strong>, toque em <strong>Gerar novo secret</strong> (ele aparece uma vez só) e cole os dois aqui. Em{" "}
              <strong>Conexões na API</strong>, marque os bancos que quer usar: conexões novas não entram sozinhas. O segredo fica cifrado
              no servidor e nunca volta para o aparelho.</>}
        </p>
        {form}
      </div>
    );
  }

  return (
    <div className="pluggy-app">
      <h3>Sua aplicação da Pluggy</h3>
      <p className="subtle">
        Client ID terminado em <code>{own.clientId.slice(-4)}</code>.{" "}
        {own.webhook
          ? "As compras novas chegam sozinhas pelo webhook."
          : "As compras entram pelo Sincronizar e pelo backup de hora em hora."}
      </p>
      <div className="pluggy-webhook">
        <h3>Webhook do Passport (opcional)</h3>
        <p className="subtle">Cole no Passport, em <strong>Webhooks</strong>. Vale como senha.</p>
        <WebhookUrlField key={saved} connections={connections} stored={Boolean(own.urlStored)} onChanged={load} showNotice={showNotice} />
      </div>
      {showForm ? form : (
        <>
          <div className="pluggy-app-actions">
            <button type="button" className="button secondary" disabled={busy} onClick={() => setEditing(true)}>
              <Icon name="key" size={16} /> Trocar credenciais
            </button>
            {confirmRemove ? (
              <>
                <span className="subtle">Remover a aplicação?</span>
                <button
                  type="button"
                  className="button danger"
                  disabled={busy}
                  onClick={() => void run(async () => {
                    await connections.removeApp();
                    setConfirmRemove(false);
                    return "Aplicação da Pluggy removida.";
                  })}
                >
                  Remover
                </button>
                <button type="button" className="button secondary" autoFocus onClick={() => { setReturnFocus(true); setConfirmRemove(false); }}>Cancelar</button>
              </>
            ) : (
              // Not `disabled` with connections: on a phone the tap must still say why.
              <button
                type="button"
                className="button danger icon-only pluggy-remove"
                aria-label="Remover a aplicação da Pluggy"
                autoFocus={returnFocus}
                title="Remover"
                disabled={busy}
                aria-disabled={hasConnections || undefined}
                onClick={() => (hasConnections ? setRemoveBlocked(true) : setConfirmRemove(true))}
              >
                <Icon name="trash" size={18} />
              </button>
            )}
          </div>
          {removeBlocked && hasConnections && <p className="subtle" role="status">Desconecte os bancos desta aplicação antes de removê-la.</p>}
        </>
      )}
    </div>
  );
}
