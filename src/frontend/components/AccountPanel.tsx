import { useEffect, useState } from "react";
import type { AccountAdmin } from "../../contracts";
import { Icon } from "./common";
import { Field } from "./Field";

type Notice = (message: string, kind?: "success" | "error") => void;

const admins = new WeakMap<AccountAdmin, boolean>();

/** Whether this account invites others. Kept once answered, so Perfil does not move when opened again. */
export function useIsAdmin(account: AccountAdmin | undefined) {
  const [admin, setAdmin] = useState(() => Boolean(account && admins.get(account)));
  useEffect(() => {
    let active = true;
    account?.isAdmin().then((value) => {
      admins.set(account, value);
      if (active) setAdmin(value);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [account]);
  return admin;
}

/** Perfil → Convidar pessoas (only for admins): makes a one-time link to send by any app. */
export function InvitePanel({ account, showNotice }: { account: AccountAdmin; showNotice: Notice }) {
  const admin = useIsAdmin(account);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ email: string; link: string; kind: "invite" | "recovery" } | null>(null);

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
    <>
      <form
        className="panel cfg-card"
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
        <p>
          Gere um link para a pessoa criar a senha dela. Se o e-mail já tiver conta, o link serve para criar uma senha nova.
          Cada pessoa vê só os próprios dados.
        </p>
        <div className="form-grid">
          <Field label="E-mail da pessoa" name="email" type="email" autoComplete="off" placeholder="nome@exemplo.com" required full />
        </div>
        <button className="button" disabled={busy}>{busy ? "Gerando…" : "Gerar link"}</button>
      </form>
      {result && message && (
        <section className="panel cfg-card" role="status">
          <h2>Link pronto</h2>
          <p>
            {result.kind === "invite" ? "Convite" : "Link de nova senha"} para <strong>{result.email}</strong>. Envie só para essa
            pessoa: quem abrir o link entra na conta.
          </p>
          <button type="button" className="button" onClick={() => void share()}>
            <Icon name="share" size={17} /> {"share" in navigator ? "Enviar link" : "Copiar link"}
          </button>
        </section>
      )}
    </>
  );
}

/** Perfil → Segurança → Excluir conta: asks for the password and a typed confirmation. */
export function DeleteAccount({ account, onExport, onCancel }: { account: AccountAdmin; onExport: () => void; onCancel: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirmed = confirm.trim().toUpperCase() === "EXCLUIR";
  return (
    <>
      <section className="panel cfg-card">
        <p id="account-delete-warning">
          Isto apaga para sempre os seus lançamentos, cartões, metas, investimentos, comprovantes e conexões com bancos.{" "}
          <strong>Não dá para desfazer.</strong>
        </p>
        <button type="button" className="button secondary" disabled={busy} onClick={onExport}>
          <Icon name="deposit" size={17} /> Exportar uma cópia antes
        </button>
      </section>
      <form
        className="panel cfg-card"
        aria-describedby="account-delete-warning"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!password || !confirmed) {
            setError("Digite EXCLUIR para confirmar.");
            return;
          }
          setBusy(true);
          setError("");
          try {
            await account.remove(password);
            // The session ends with the account; the app goes back to the login.
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : "Não foi possível excluir a conta.");
            setBusy(false);
          }
        }}
      >
        <div className="form-grid">
          <Field label="Sua senha" name="password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required full />
          <Field label="Digite EXCLUIR para confirmar" name="confirm" autoComplete="off" autoCapitalize="characters" value={confirm} onChange={(event) => setConfirm(event.target.value)} required full />
        </div>
        {error && <p className="account-delete-error" role="alert">{error}</p>}
        <button className="button danger" disabled={busy || !password || !confirmed}>{busy ? "Excluindo…" : "Excluir conta para sempre"}</button>
        <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>Cancelar</button>
      </form>
    </>
  );
}
