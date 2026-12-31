import { useEffect, useState, type ReactNode } from "react";
import type { Dashboard } from "../../contracts";
import { DeleteAccount, InvitePanel } from "../components/AccountPanel";
import { ApiTiming } from "../components/ApiTiming";
import { AppIconPicker } from "../components/AppIconPicker";
import { Avatar, Icon, PageHeading, type IconName } from "../components/common";
import { ExportPanel } from "../components/ExportPanel";
import { Field } from "../components/Field";
import { OpenFinanceGuide, OpenFinanceProblems } from "../components/OpenFinanceGuide";
import { usePhotoEditor } from "../components/PhotoEditor";
import { PushSettings } from "../components/PushSettings";
import { SettingsRow } from "../components/SettingsRow";
import { saveName, useSavingName } from "../savingName";
import { themeLabels, useTheme, type Theme } from "../theme/ThemeProvider";
import type { FinanceCommands, Page, SettingsPage } from "../types";

type Props = {
  screen: SettingsPage;
  data: Dashboard;
  month: string;
  commands: FinanceCommands;
  preview: boolean;
  email: string;
  showNotice: (message: string, kind?: "success" | "error") => void;
  navigate: (page: Page) => void;
  goBack: () => void;
};

const titles: Record<SettingsPage, string> = {
  "settings-personal": "Dados pessoais",
  "settings-security": "Segurança e privacidade",
  "settings-delete": "Excluir conta",
  "settings-invite": "Convidar pessoas",
  "settings-appearance": "Aparência",
  "settings-alerts": "Notificações",
  "settings-export": "Exportar dados",
  "settings-help": "Ajuda e suporte",
  "settings-guide": "Conectar seus bancos",
  "settings-problems": "Se algo der errado",
};

/** The screens opened from Perfil, one per setting. */
export default function Settings(props: Props) {
  const { screen, data, month, commands, preview, showNotice, navigate, goBack } = props;
  const account = preview ? undefined : commands.account;
  const screens: Record<SettingsPage, () => ReactNode> = {
    "settings-personal": () => <Personal {...props} />,
    "settings-security": () => <Security {...props} />,
    "settings-delete": () => account && (
      <DeleteAccount account={account} onExport={() => navigate("settings-export")} onCancel={goBack} />
    ),
    "settings-invite": () => account && <InvitePanel account={account} showNotice={showNotice} />,
    "settings-appearance": () => <Appearance showNotice={showNotice} />,
    "settings-alerts": () => commands.push && <PushSettings push={commands.push} preview={preview} showNotice={showNotice} />,
    "settings-export": () => <ExportPanel data={data} entries={commands.entries} showNotice={showNotice} />,
    "settings-help": () => (
      <>
        <nav className="panel cfg-list" aria-label="Ajuda">
          <SettingsRow icon="book" title="Conectar seus bancos" detail="Passo a passo do Open Finance" onClick={() => navigate("settings-guide")} />
          <SettingsRow icon="lifeBuoy" title="Se algo der errado" detail="Conexão, secret e compras que não aparecem" onClick={() => navigate("settings-problems")} />
          <SettingsRow icon="upload" title="Importar extrato ou fatura" detail="Revise antes de confirmar" onClick={() => navigate("import")} />
        </nav>
        {!preview && <ApiTiming fetchDashboard={commands.dashboard} month={month} />}
      </>
    ),
    "settings-guide": () => <OpenFinanceGuide onOpenConnections={() => navigate("connections")} />,
    "settings-problems": () => <OpenFinanceProblems />,
  };
  return (
    <div className="cfg-page cfg-sub">
      <PageHeading title={titles[screen]} />
      <div className="cfg-col">{screens[screen]()}</div>
    </div>
  );
}

function Personal({ data, commands, preview, email, showNotice }: Props) {
  const photo = usePhotoEditor(data.profile, commands, showNotice);
  /** What was typed; until then the field follows the name that is saved. */
  const [typed, setTyped] = useState<string>();
  /** The name stored from here, while the panel has not brought it yet. */
  const [stored, setStored] = useState<string>();
  useEffect(() => setStored(undefined), [data.profile.name]);
  const busy = useSavingName();
  const saved = stored ?? data.profile.name;
  const name = typed ?? saved;
  const changed = name.trim() !== "" && name.trim() !== saved.trim();
  return (
    <>
      <section className="panel cfg-card cfg-big-photo">
        <Avatar profile={data.profile} />
        <button ref={photo.button} type="button" className="button secondary" aria-haspopup="dialog" disabled={busy} onClick={photo.open}>
          <Icon name="camera" size={17} /> Trocar foto
        </button>
      </section>
      <form
        className="panel cfg-card"
        onSubmit={async (event) => {
          event.preventDefault();
          try {
            await saveName({
              save: (signal) => commands.saveProfile(name, undefined, signal),
              refresh: commands.refresh,
            });
            setStored(name);
            setTyped(undefined);
            showNotice("Perfil atualizado.");
          } catch (error) {
            showNotice(error instanceof Error && error.message ? error.message : "Não foi possível atualizar o perfil.", "error");
          }
        }}
      >
        <div className="form-grid">
          <Field label="Nome" name="name" autoComplete="name" value={name} onChange={(event) => setTyped(event.target.value)} required full />
          <Field label="E-mail" type={preview ? "text" : "email"} value={preview ? "Modo demonstração" : email} readOnly full />
        </div>
        <button className="button" disabled={busy || !changed}>Salvar</button>
      </form>
      {photo.dialog}
    </>
  );
}

function Security({ commands, preview, showNotice, navigate }: Props) {
  const [busy, setBusy] = useState(false);
  return (
    <>
      <form
        className="panel cfg-card"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const values = new FormData(form);
          setBusy(true);
          try {
            await commands.changePassword(String(values.get("current")), String(values.get("next")));
            form.reset();
            showNotice("Senha atualizada.");
          } catch (error) {
            showNotice(error instanceof Error ? error.message : "Não foi possível atualizar a senha.", "error");
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2>Alterar senha</h2>
        <div className="form-grid">
          <Field label="Senha atual" name="current" type="password" autoComplete="current-password" required full />
          <Field label="Nova senha (8 ou mais caracteres)" name="next" type="password" autoComplete="new-password" minLength={8} required full />
        </div>
        <button className="button" disabled={busy}>Alterar senha</button>
      </form>
      {commands.account && !preview && (
        <section className="panel cfg-card">
          <h2>Excluir conta</h2>
          <p>Apaga para sempre os seus dados. Não dá para desfazer.</p>
          <button type="button" className="button danger" onClick={() => navigate("settings-delete")}>
            <Icon name="trash" size={17} /> Excluir minha conta
          </button>
        </section>
      )}
    </>
  );
}

const themeChoices: { id: Theme; icon: IconName }[] = [
  { id: "system", icon: "smartphone" },
  { id: "light", icon: "sun" },
  { id: "dark", icon: "moon" },
];

function Appearance({ showNotice }: Pick<Props, "showNotice">) {
  const { theme, setTheme } = useTheme();
  return (
    <>
      <section className="panel cfg-card">
        <h2 id="cfg-theme">Tema</h2>
        <div className="cfg-seg" role="radiogroup" aria-labelledby="cfg-theme">
          {themeChoices.map(({ id, icon }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={theme === id}
              onClick={(event) => {
                if (theme === id) return;
                const box = event.currentTarget.getBoundingClientRect();
                setTheme(id, { x: box.left + box.width / 2, y: box.top + box.height / 2 });
              }}
            >
              <Icon name={icon} size={19} />
              {themeLabels[id]}
            </button>
          ))}
        </div>
        <p>Automático segue o tema do aparelho.</p>
      </section>
      <section className="panel cfg-card">
        <h2>Ícone do app</h2>
        <AppIconPicker onChange={(label) => showNotice(`Ícone ${label} aplicado.`)} />
      </section>
    </>
  );
}
