import { useCallback, useEffect, useState } from "react";
import type { BankConnections, PluggyAppStatus } from "../../contracts";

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
  const [busy, setBusy] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [webhookUrl, setWebhookUrl] = useState<string>();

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
          const saved = await connections.saveApp(clientId.trim(), clientSecret.trim());
          setClientId("");
          setClientSecret("");
          setEditing(false);
          return saved.webhook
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
          <button type="button" className="text-button" onClick={() => setEditing(false)}>Cancelar</button>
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
          : "As compras entram pelo Sincronizar e pelo backup de hora em hora; com o webhook do Passport, chegam na hora."}
      </p>
      <div className="pluggy-webhook">
        <h3>Webhook do Passport (opcional)</h3>
        {webhookUrl ? (
          <>
            <p className="subtle">
              No Passport, abra <strong>Webhooks</strong> → <strong>Adicionar webhook</strong> e cole esta URL. Ela aparece só agora e
              vale como senha: não compartilhe. Gerar de novo desativa a anterior.
            </p>
            <div className="pluggy-webhook-url">
              <input readOnly value={webhookUrl} aria-label="URL do webhook" onFocus={(event) => event.currentTarget.select()} />
              <button
                type="button"
                className="button"
                onClick={() => void navigator.clipboard.writeText(webhookUrl).then(
                  () => showNotice("URL copiada."),
                  () => showNotice("Não foi possível copiar. Selecione a URL e copie à mão.", "error"),
                )}
              >
                Copiar
              </button>
            </div>
            <button type="button" className="text-button" onClick={() => setWebhookUrl(undefined)}>Ocultar</button>
          </>
        ) : (
          <>
            <p className="subtle">As compras novas chegam na hora, sem esperar o backup de hora em hora.</p>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                connections.webhookUrl().then(setWebhookUrl, (error) =>
                  showNotice(error instanceof Error ? error.message : "Não foi possível gerar a URL.", "error"),
                ).finally(() => setBusy(false));
              }}
            >
              Gerar URL do webhook
            </button>
          </>
        )}
      </div>
      {showForm ? form : (
        <div className="pluggy-app-actions">
          <button type="button" className="text-button" disabled={busy} onClick={() => setEditing(true)}>
            Trocar credenciais
          </button>
          {confirmRemove ? (
            <>
              <span className="subtle">Remover a aplicação?</span>
              <button
                type="button"
                className="text-button danger-text"
                disabled={busy}
                onClick={() => void run(async () => {
                  await connections.removeApp();
                  setConfirmRemove(false);
                  return "Aplicação da Pluggy removida.";
                })}
              >
                Confirmar
              </button>
              <button type="button" className="text-button" onClick={() => setConfirmRemove(false)}>Cancelar</button>
            </>
          ) : (
            <button
              type="button"
              className="text-button"
              disabled={busy || hasConnections}
              title={hasConnections ? "Desconecte os bancos desta aplicação antes de removê-la." : undefined}
              onClick={() => setConfirmRemove(true)}
            >
              Remover
            </button>
          )}
        </div>
      )}
    </div>
  );
}
