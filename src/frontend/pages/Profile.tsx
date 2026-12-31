import type { Dashboard } from "../../contracts";
import { Avatar, Icon, PageHeading, type IconName } from "../components/common";
import { useIsAdmin } from "../components/AccountPanel";
import { usePhotoEditor } from "../components/PhotoEditor";
import { SettingsRow } from "../components/SettingsRow";
import { useSavingName } from "../savingName";
import { themeLabels, useTheme } from "../theme/ThemeProvider";
import type { FinanceCommands, Page } from "../types";

export default function Profile({
  data,
  commands,
  preview,
  email,
  onSignOut,
  showNotice,
  navigate,
}: {
  data: Dashboard;
  commands: FinanceCommands;
  preview: boolean;
  email: string;
  onSignOut: () => Promise<void>;
  showNotice: (message: string, kind?: "success" | "error") => void;
  navigate: (page: Page) => void;
}) {
  const photo = usePhotoEditor(data.profile, commands, showNotice);
  const { theme } = useTheme();
  const saving = useSavingName();
  const admin = useIsAdmin(preview ? undefined : commands.account);
  const row = (page: Page, icon: IconName, title: string, value?: string) => (
    <SettingsRow icon={icon} title={title} value={value} onClick={() => navigate(page)} />
  );
  return (
    <div className="cfg-page">
      <PageHeading title="Perfil" />
      <div className="cfg-col">
        <section className="panel cfg-id">
          <button ref={photo.button} type="button" className="cfg-photo" aria-label="Alterar foto de perfil" aria-haspopup="dialog" disabled={saving} onClick={photo.open}>
            <Avatar profile={data.profile} />
            <i aria-hidden="true"><Icon name="camera" size={13} /></i>
          </button>
          <div>
            <h2>{data.profile.name || "Sua conta"}</h2>
            <p>{preview ? "Modo demonstração" : email}</p>
          </div>
        </section>
        <nav className="panel cfg-list" aria-label="Configurações">
          {row("settings-personal", "user", "Dados pessoais")}
          {row("settings-security", "shield", "Segurança e privacidade")}
          {admin && row("settings-invite", "userPlus", "Convidar pessoas")}
          {row("settings-appearance", "palette", "Aparência", themeLabels[theme])}
          {row("settings-alerts", "bell", "Notificações")}
          {row("settings-export", "deposit", "Exportar dados")}
          {row("settings-help", "help", "Ajuda e suporte")}
        </nav>
        <div className="cfg-tiles">
          <button type="button" className="panel cfg-tile" onClick={() => navigate("cards")}>
            <Icon name="bank" size={20} />
            <span>Bancos</span>
            <Icon name="chevronRight" size={15} />
          </button>
          <button type="button" className="panel cfg-tile" onClick={() => navigate("import")}>
            <Icon name="upload" size={20} />
            <span>Importar</span>
            <Icon name="chevronRight" size={15} />
          </button>
        </div>
        <button type="button" className="button secondary cfg-wide" onClick={() => void onSignOut()}>
          <Icon name="logout" size={17} /> {preview ? "Sair da demonstração" : "Sair da conta"}
        </button>
      </div>
      {photo.dialog}
    </div>
  );
}
