import { appIcons, iconPath, saveAppIcon, useAppIcon } from "../theme/appIcon";

export function AppIconPicker({ onChange }: { onChange?: (label: string) => void }) {
  const current = useAppIcon();

  return (
    <div className="app-icon-picker">
      <div className="app-icon-grid" role="radiogroup" aria-label="Ícone do app">
        {appIcons.map((icon) => (
          <button
            key={icon.id}
            type="button"
            role="radio"
            aria-checked={current === icon.id}
            className="app-icon-option"
            onClick={() => {
              if (icon.id === current) return;
              saveAppIcon(icon.id);
              onChange?.(icon.label);
            }}
          >
            <img src={iconPath(icon.id)} alt="" width={52} height={52} loading="lazy" />
            <span>{icon.label}</span>
          </button>
        ))}
      </div>
      <p>A cor muda na hora no app. No iPhone, para trocar o ícone da tela de início, remova o app e adicione de novo.</p>
    </div>
  );
}
