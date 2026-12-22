import { useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff, LockKeyhole, Moon, Sun, UserRound } from "lucide-react";
import { brandName } from "../brand";
import { BrandMark } from "../components/common";
import { useTheme } from "../theme/ThemeProvider";
import "./login.css";

export default function Login({
  onSignIn,
  onPreview,
  onResetPassword,
  linkError,
}: {
  onSignIn: (email: string, password: string) => Promise<void>;
  onPreview?: () => void;
  /** Sends the reset e-mail; absent when there is no real backend. */
  onResetPassword?: (email: string) => Promise<void>;
  /** An invite or reset link that failed, shown once. */
  linkError?: string | null;
}) {
  const [mode, setMode] = useState<"signin" | "reset">("signin");
  const [resetSent, setResetSent] = useState(false);
  const [error, setError] = useState(linkError ?? "");
  const [busy, setBusy] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const { resolvedTheme, setTheme } = useTheme();
  const dark = resolvedTheme === "dark";
  const ThemeIcon = dark ? Sun : Moon;
  const PasswordIcon = passwordVisible ? EyeOff : Eye;

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      if (mode === "reset") {
        await onResetPassword?.(String(form.get("email")).trim());
        setResetSent(true);
        return;
      }
      await onSignIn(String(form.get("email")), String(form.get("password")));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível entrar. Confira seus dados.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <button
        className="login-theme-toggle"
        type="button"
        onClick={() => setTheme(dark ? "light" : "dark")}
        aria-label={dark ? "Ativar tema claro" : "Ativar tema escuro"}
      >
        <ThemeIcon size={21} strokeWidth={2} aria-hidden="true" />
      </button>
      <div className="login-content">
        <header className="login-heading">
          <div className="login-emblem">
            <BrandMark size={52} />
            {brandName}
          </div>
          <h1>{mode === "reset" ? "Recupere o acesso à sua conta" : "Entre na sua conta"}</h1>
        </header>
        <form className="login-form" onSubmit={signIn} aria-busy={busy}>
          <div className="login-field">
            <UserRound className="login-field-icon" size={22} strokeWidth={1.8} aria-hidden="true" />
            <input
              id="login-email"
              name="email"
              type="email"
              autoComplete="username"
              placeholder=" "
              required
            />
            <label htmlFor="login-email">E-mail</label>
          </div>
          {mode === "signin" && <div className="login-field">
            <LockKeyhole className="login-field-icon" size={22} strokeWidth={1.8} aria-hidden="true" />
            <input
              id="login-password"
              name="password"
              type={passwordVisible ? "text" : "password"}
              autoComplete="current-password"
              placeholder=" "
              required
            />
            <label htmlFor="login-password">Senha</label>
            <button
              className="login-password-toggle"
              type="button"
              onClick={() => setPasswordVisible((visible) => !visible)}
              aria-controls="login-password"
              aria-label={passwordVisible ? "Ocultar senha" : "Mostrar senha"}
            >
              <PasswordIcon size={21} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>}
          {mode === "reset" && (
            <p className="login-hint" role="status">
              {resetSent
                ? "Se este e-mail tiver uma conta, enviamos um link para criar uma senha nova. Se ele não chegar em alguns minutos, peça um link a quem te convidou."
                : "Digite o e-mail da sua conta. Enviaremos um link para você criar uma senha nova."}
            </p>
          )}
          {error && (
            <p className="login-error" role="alert">
              {error}
            </p>
          )}
          <button className="login-submit" disabled={busy}>
            {mode === "reset" ? (busy ? "Enviando…" : resetSent ? "Enviar de novo" : "Enviar link") : busy ? "Entrando…" : "Entrar"}
            <span>
              <ArrowRight size={21} strokeWidth={2} aria-hidden="true" />
            </span>
          </button>
        </form>
        {onResetPassword && (
          <button
            className="login-preview"
            type="button"
            onClick={() => {
              setMode(mode === "signin" ? "reset" : "signin");
              setResetSent(false);
              setError("");
            }}
          >
            {mode === "signin" ? "Esqueci a senha" : "Voltar para o login"}
          </button>
        )}
        {onPreview && mode === "signin" && (
          <button className="login-preview" type="button" onClick={onPreview}>
            Explorar demonstração
          </button>
        )}
      </div>
    </main>
  );
}

/** After an invite or reset link: the person is signed in and must choose a password. */
export function SetPassword({
  kind,
  email,
  onSave,
  onCancel,
}: {
  kind: "invite" | "recovery";
  email: string;
  onSave: (password: string) => Promise<void>;
  onCancel: () => Promise<void>;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const VisibleIcon = visible ? EyeOff : Eye;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password"));
    if (password !== String(form.get("confirm"))) {
      setError("As duas senhas não são iguais.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSave(password);
    } catch (failure) {
      setError(failure instanceof Error && /weak|short|least/i.test(failure.message)
        ? "Escolha uma senha mais forte, com pelo menos 8 caracteres."
        : "Não foi possível salvar a senha. Tente de novo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <div className="login-content">
        <header className="login-heading">
          <div className="login-emblem">
            <BrandMark size={52} />
            {brandName}
          </div>
          <h1>{kind === "invite" ? `Boas-vindas ao ${brandName}` : "Crie uma senha nova"}</h1>
          <p>{kind === "invite" ? `Crie a senha da conta ${email}` : `Para a conta ${email}`}</p>
        </header>
        <form className="login-form" onSubmit={save} aria-busy={busy}>
          {(["password", "confirm"] as const).map((name) => (
            <div className="login-field" key={name}>
              <LockKeyhole className="login-field-icon" size={22} strokeWidth={1.8} aria-hidden="true" />
              <input
                id={`set-${name}`}
                name={name}
                type={visible ? "text" : "password"}
                autoComplete="new-password"
                minLength={8}
                placeholder=" "
                required
                autoFocus={name === "password"}
              />
              <label htmlFor={`set-${name}`}>{name === "password" ? "Nova senha" : "Repita a senha"}</label>
              {name === "password" && (
                <button
                  className="login-password-toggle"
                  type="button"
                  onClick={() => setVisible((v) => !v)}
                  aria-label={visible ? "Ocultar senhas" : "Mostrar senhas"}
                >
                  <VisibleIcon size={21} strokeWidth={1.8} aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
          <p className="login-hint">Use pelo menos 8 caracteres.</p>
          {error && (
            <p className="login-error" role="alert">
              {error}
            </p>
          )}
          <button className="login-submit" disabled={busy}>
            {busy ? "Salvando…" : "Salvar e entrar"}
            <span>
              <ArrowRight size={21} strokeWidth={2} aria-hidden="true" />
            </span>
          </button>
        </form>
        <button className="login-preview" type="button" onClick={() => void onCancel()}>
          Sair
        </button>
      </div>
    </main>
  );
}
