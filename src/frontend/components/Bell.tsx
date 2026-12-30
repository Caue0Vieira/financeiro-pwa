import { badgeText, bellLabel } from "../noticeList";
import { Icon } from "./common";

/** The bell and how many notices are unread. */
export function Bell({ unread, onOpen, className, size }: { unread: number; onOpen: () => void; className: string; size: number }) {
  const badge = badgeText(unread);
  return (
    <button type="button" className={`ic-bell ${className}`} onClick={onOpen} aria-label={bellLabel(unread)}>
      <Icon name="bell" size={size} />
      {badge && <b aria-hidden="true">{badge}</b>}
    </button>
  );
}
