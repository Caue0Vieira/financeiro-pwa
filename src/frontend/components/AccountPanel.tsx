import { useEffect, useState } from "react";
import type { AccountAdmin } from "../../contracts";
import { Field } from "./Field";

type Notice = (message: string, kind?: "success" | "error") => void;

/** Perfil → Convidar pessoas (only for admins): makes a one-time link to send by any app. */
export function InvitePanel({ account, showNotice }: { account: AccountAdmin; showNotice: Notice }) {
  const [admin, setAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ email: string; link: string; kind: "invite" | "recovery" } | null>(null);

  useEffect(() => {
    let active = true;
    account.isAdmin().then((value) => { if (active) setAdmin(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [account]);

  if (!admin) return null;
  const message = result && (result.kind === "invite"
    ? `Você foi convidado para o Cintila, de finanças pessoais. Abra este link para criar sua senha (vale uma vez): ${result.link}`
    : `Abra este link para criar uma senha nova no Cintila (vale uma vez): ${result.link}`);

  async function share() {
    if (!message) return;
    try {
      if (navigator.share) await navigator.share({ text: message });
      else {
        await navigator.clipboard.writeText(message);
        showNotice("Convite copiado.");
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) showNotice("Não foi possível copiar o convite.", "error");
    }
  }

  return (
    <div className="account-invite">
      <p className="subtle">
        Gere um link para a pessoa criar a senha dela. Se o e-mail já tiver conta, o link serve para criar uma senha nova.
        Cada pessoa vê só os próprios dados.
      </p>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const email = String(new FormData(event.currentTarget).get("email")).trim();
          setBusy(true);
          setResult(null);
          try {
            setResult({ email, ...(await account.invite(email)) });
          } catch (error) {
            showNotice(error instanceof Error ? error.message : "Não foi possível gerar o convite.", "error");
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="form-grid">
          <Field label="E-mail da pessoa" name="email" type="email" autoComplete="off" required full />
        </div>
        <div className="form-actions">
          <button className="button" disabled={busy}>{busy ? "Gerando…" : "Gerar link"}</button>
        </div>
      </form>
      {result && message && (
        <div className="account-invite-result" role="status">
          <p>
            {result.kind === "invite" ? "Convite" : "Link de nova senha"} para <strong>{result.email}</strong>. Envie só para essa
            pessoa: quem abrir o link entra na conta.
          </p>
          <div className="form-actions">
            <button type="button" className="button" onClick={() => void share()}>
              {"share" in navigator ? "Enviar link" : "Copiar link"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Perfil → Segurança → Excluir conta: asks for the password and a typed confirmation. */
export function DeleteAccount({ account, showNotice }: { account: AccountAdmin; showNotice: Notice }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!open) {
    return (
      <div className="form-actions account-delete">
        <button type="button" className="button danger" onClick={() => setOpen(true)}>Excluir minha conta</button>
      </div>
    );
  }
  return (
    <form
      className="account-delete"
      aria-describedby="account-delete-warning"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        if (String(form.get("confirm")).trim().toUpperCase() !== "EXCLUIR") {
          setError("Digite EXCLUIR para confirmar.");
          return;
        }
        setBusy(true);
        setError("");
        try {
          await account.remove(String(form.get("password")));
          // The session ends with the account; the app goes back to the login.
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : "Não foi possível excluir a conta.");
          setBusy(false);
        }
      }}
    >
      <p id="account-delete-warning" className="account-delete-warning">
        Isto apaga para sempre os seus lançamentos, cartões, metas, investimentos, comprovantes e conexões com bancos.
        Não dá para desfazer. Se quiser guardar uma cópia, use <strong>Exportar dados</strong> antes.
      </p>
      <div className="form-grid">
        <Field label="Sua senha" name="password" type="password" autoComplete="current-password" required full />
        <Field label="Digite EXCLUIR para confirmar" name="confirm" autoComplete="off" autoCapitalize="characters" required full />
      </div>
      {error && <p className="account-delete-error" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={() => { setOpen(false); setError(""); }}>
          Cancelar
        </button>
        <button className="button danger" disabled={busy}>{busy ? "Excluindo…" : "Excluir conta para sempre"}</button>
      </div>
    </form>
  );
}
