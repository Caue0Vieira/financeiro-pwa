import * as m from "motion/react-m";
import type { Profile } from "../../contracts";
import { brandName } from "../brand";
import type { Page } from "../types";
import { useGlassLens } from "../motion/lens";
import { iosSpring } from "../motion/liquid";
import { Avatar, Brand, Icon, type IconName } from "./common";

export const workspace = [
  { id: "home", label: "Visão geral", icon: "home" },
  { id: "activity", label: "Transações", icon: "activity" },
  { id: "analytics", label: "Orçamento e Análise", icon: "budget" },
  { id: "cards", label: "Bancos", icon: "bank" },
  { id: "commitments", label: "Contas a pagar", icon: "receipt" },
  { id: "subscriptions", label: "Assinaturas", icon: "repeat" },
  { id: "investments", label: "Investimentos", icon: "chart" },
  { id: "goals", label: "Metas", icon: "goal" },
  { id: "assistant", label: "Nix", icon: "sparkles" },
] as const;

export const account = [
  { id: "import", label: "Importar arquivos", icon: "upload" },
  { id: "connections", label: "Open Finance", icon: "bank" },
  { id: "profile", label: "Perfil", icon: "user" },
] as const;

type NavigationProps = { page: Page; navigate: (page: Page) => void };

export function Sidebar({
  page,
  navigate,
  profile,
  preview,
}: NavigationProps & { profile: Profile; preview: boolean }) {
  // Screens opened from another one still belong to it.
  const current = page === "commitment-detail" ? "commitments" : page === "networth" ? "home" : page === "bill" ? "cards" : ["review", "stores", "charges", "installments"].includes(page) ? "analytics" : page;
  const render = ({ id, label, icon }: { id: Page; label: string; icon: IconName }) => (
    <button key={id} aria-current={current === id ? "page" : undefined} onClick={() => navigate(id)}>
      {current === id && (
        <m.span className="nav-active-pill" layoutId="sidebar-active" transition={iosSpring} aria-hidden="true" />
      )}
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  );
  return (
    <aside className="sidebar">
      <button
        className="brand-link"
        onClick={() => navigate("home")}
        aria-label={`${brandName}, visão geral`}
      >
        <Brand />
      </button>
      <nav className="nav" aria-label="Finanças">
        {workspace.map(render)}
      </nav>
      <nav className="nav nav-secondary" aria-label="Conta e arquivos">
        {account.map(render)}
      </nav>
      <button className="sidebar-user" onClick={() => navigate("profile")}>
        <Avatar profile={profile} />
        <span>
          <strong>{profile.name || "Sua conta"}</strong>
          <small>{preview ? "Demonstração" : "Minha conta"}</small>
        </span>
        <Icon name="chevronRight" size={15} />
      </button>
    </aside>
  );
}

const mobileLinks = [
  { id: "home", label: "Início", icon: "house" },
  { id: "analytics", label: "Orçamento", icon: "budget" },
  { id: "goals", label: "Metas", icon: "heart" },
  { id: "profile", label: "Perfil", icon: "user" },
] as const;

/** Order of the tab bar; "add" is the centre action, not a page. */
const tabSlots = [mobileLinks[0], mobileLinks[1], "add", mobileLinks[2], mobileLinks[3]] as const;

/** Floating Liquid Glass tab bar (phones). Hold and drag to carry the glass lens across the tabs. */
export function MobileNav({
  page,
  navigate,
  onAdd,
}: NavigationProps & { onAdd: () => void }) {
  const activeSlot = tabSlots.findIndex((slot) => slot !== "add" && slot.id === page);
  const { refs, handlers } = useGlassLens({
    activeSlot,
    isTab: (index) => tabSlots[index] !== "add",
    onSelect: (index) => {
      const slot = tabSlots[index];
      if (slot !== "add") navigate(slot.id);
    },
  });

  const content = (slot: (typeof tabSlots)[number]) =>
    slot === "add" ? (
      <>
        <span className="tabbar-add-orb" aria-hidden="true">
          <Icon name="plus" size={20} />
        </span>
        <span aria-hidden="true">Novo</span>
      </>
    ) : (
      <>
        <Icon name={slot.icon} size={22} />
        <span>{slot.label}</span>
      </>
    );

  return (
    <nav
      className="tabbar"
      data-page={page}
      data-own-gestures
      aria-label="Navegação principal"
      ref={refs.bar}
      {...handlers}
    >
      <div className="tabbar-row" ref={refs.row}>
        {tabSlots.map((slot) =>
          slot === "add" ? (
            <button key="add" type="button" className="tabbar-item tabbar-add" onClick={onAdd} aria-label="Novo lançamento">
              {content(slot)}
            </button>
          ) : (
            <button
              key={slot.id}
              type="button"
              className="tabbar-item"
              aria-current={page === slot.id ? "page" : undefined}
              onClick={() => navigate(slot.id)}
            >
              {content(slot)}
            </button>
          ),
        )}
      </div>
      {/* The lens shows a magnified copy of the row; it is decoration only. */}
      <span className="tabbar-lens" ref={refs.lens} aria-hidden="true">
        <span className="tabbar-lens-clip">
          <div className="tabbar-row tabbar-zoom" ref={refs.zoom}>
            {tabSlots.map((slot) => (
              <span key={slot === "add" ? "add" : slot.id} className={slot === "add" ? "tabbar-item tabbar-add" : "tabbar-item"}>
                {content(slot)}
              </span>
            ))}
          </div>
        </span>
      </span>
    </nav>
  );
}
