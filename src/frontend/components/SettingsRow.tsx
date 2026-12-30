import { Icon, type IconName } from "./common";
import "../styles/settings.css";

/** A line of a settings list: it opens the screen it names. */
export function SettingsRow({
  icon,
  title,
  detail,
  value,
  onClick,
}: {
  icon: IconName;
  title: string;
  detail?: string;
  value?: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="cfg-row" onClick={onClick}>
      <Icon name={icon} size={20} />
      <span>
        <strong>{title}</strong>
        {detail && <small>{detail}</small>}
      </span>
      {value && <em>{value}</em>}
      <Icon name="chevronRight" size={17} />
    </button>
  );
}
