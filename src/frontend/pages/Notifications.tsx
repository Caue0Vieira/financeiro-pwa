import { useEffect } from "react";
import type { AppNotice } from "../../contracts";
import { todayInSaoPaulo } from "../../date";
import { Icon, PageHeading } from "../components/common";
import { Nix } from "../components/Nix";
import { useListLoading } from "../nix/stage";
import { groupNotices, noticeLook, noticeTime, touchNotice } from "../noticeList";
import type { NoticesState } from "../useNotices";
import { useOnline } from "../useOnline";
import "../styles/notices.css";

/** The list behind the bell. Opening it reads nothing as read: only touching a notice (or "Marcar todas") does. */
export default function Notifications({ notices, onOpen, onChoose, notify }: {
  notices: NoticesState;
  /** Goes to what the notice is about; false when this version has no such screen. */
  onOpen: (url: string) => boolean;
  /** Which notices reach this phone. */
  onChoose: () => void;
  notify: (message: string, kind: "error" | "warning") => void;
}) {
  const online = useOnline();
  const { items, status, load } = notices;
  // Also when the internet comes back with the screen open.
  useEffect(() => { void load(); }, [load, online]);
  const waiting = !items.length && (status === "idle" || status === "loading");
  useListLoading(waiting);
  const failed = status === "failed";
  const today = todayInSaoPaulo();
  const groups = groupNotices(items.slice(0, notices.shown), today);

  function open(item: AppNotice) {
    touchNotice(item, {
      open: onOpen,
      markRead: notices.markRead,
      unknown: () => notify("Feche e abra o app para ver este aviso.", "warning"),
    });
  }

  return (
    <>
      <PageHeading title="Notificações" />
      <div className="ic-col">
        {items.length > 0 && (
          <div className="ic-bar">
            <button
              type="button"
              className="button secondary"
              disabled={!notices.unread || !online}
              onClick={() => void notices.markAllRead().catch(() => notify("Não foi possível marcar como lidas. Tente de novo.", "error"))}
            >
              <Icon name="checkAll" size={17} /> Marcar todas como lidas
            </button>
            <button type="button" className="button secondary" onClick={onChoose}>
              <Icon name="sliders" size={17} /> Escolher avisos
            </button>
          </div>
        )}
        {items.length > 0 && (!online || failed) && (
          <div className="ic-band" role="status">
            <Icon name={online ? "alert" : "wifiOff"} size={18} />
            <span>{online ? "Não foi possível atualizar. Estes são os avisos guardados." : "Sem internet. Estes são os avisos guardados."}</span>
            {online && <button type="button" className="text-button" onClick={() => void load()}>Tentar de novo</button>}
          </div>
        )}
        {waiting && (
          <section className="panel ic-feed" aria-busy="true">
            <span className="skeleton-status" role="status">Carregando os avisos…</span>
            {[0, 1, 2, 3].map((row) => <div className="ic-skel" key={row} aria-hidden="true"><i /><span><b /><s /></span></div>)}
          </section>
        )}
        {!items.length && failed && (
          <section className="panel ic-state" role="alert">
            <Nix mood="alerta" />
            <strong>{online ? "Os avisos não vieram" : "Sem internet"}</strong>
            <span>{online ? "Confira a conexão e tente de novo." : "Os avisos aparecem quando a conexão voltar."}</span>
            {online && <button type="button" className="button" onClick={() => void load()}>Tentar de novo</button>}
          </section>
        )}
        {!items.length && status === "ready" && (
          <section className="panel ic-state">
            <Nix mood="feliz" />
            <strong>Nenhum aviso por enquanto</strong>
            <span>Contas a vencer, faturas e bancos parados aparecem aqui.</span>
            <button type="button" className="button secondary" onClick={onChoose}>
              <Icon name="sliders" size={17} /> Escolher avisos
            </button>
          </section>
        )}
        {groups.map((group) => [
          <h2 className="ic-day" key={group.title}>{group.title}</h2>,
          <section className="panel ic-feed" key={`${group.title}-list`} aria-label={group.title}>
            {group.items.map((item) => {
              const { icon, tone } = noticeLook(item);
              return (
                <button type="button" className="ic-notice" key={item.id} data-unread={item.read ? undefined : ""} onClick={() => open(item)}>
                  <span className="ic-tile" data-tone={tone}><Icon name={icon} size={19} /></span>
                  <span>
                    <strong>{item.title}{!item.read && <span className="skeleton-status"> (não lida)</span>}</strong>
                    {item.body && <small>{item.body}</small>}
                    <time dateTime={item.createdAt}>{noticeTime(item.createdAt, today)}</time>
                  </span>
                </button>
              );
            })}
          </section>,
        ])}
        {(items.length > notices.shown || (notices.more && online)) && (
          <button
            type="button"
            className="button secondary ic-wide"
            disabled={notices.loadingMore}
            onClick={() => void notices.showMore().catch(() => notify("Os avisos anteriores não vieram. Tente de novo.", "error"))}
          >
            {notices.loadingMore ? "Carregando…" : "Ver mais"}
          </button>
        )}
      </div>
    </>
  );
}
