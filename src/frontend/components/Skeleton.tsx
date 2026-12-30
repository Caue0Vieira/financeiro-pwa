import type { CSSProperties } from "react";
import { Brand } from "./common";
import type { Page } from "../types";
import { AskNix, NixButton } from "./AskNix";

type BoneProps = { w?: number | string; h?: number | string; r?: number | string; className?: string };

/** One shimmering placeholder block. Sizes accept numbers (px) or any CSS length. */
function Bone({ w = "100%", h = 14, r = 8, className }: BoneProps) {
  const style = { width: w, height: h, borderRadius: r } as CSSProperties;
  return <span className={className ? `bone ${className}` : "bone"} style={style} aria-hidden="true" />;
}

/** Transaction-like rows: icon, two text lines and an amount. */
export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="skeleton-list" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div className="skeleton-row" key={index}>
          <Bone w={38} h={38} r={11} />
          <span className="skeleton-lines">
            <Bone w={`${62 - (index % 3) * 12}%`} h={12} />
            <Bone w={`${38 - (index % 2) * 10}%`} h={10} />
          </span>
          <Bone w={68} h={12} />
        </div>
      ))}
    </div>
  );
}

/** A panel with a heading placeholder and list rows. */
export function PanelSkeleton({ rows = 4, label }: { rows?: number; label?: string }) {
  return (
    <section className="panel skeleton-panel" aria-busy="true" aria-label={label}>
      <div className="skeleton-head">
        <Bone w={140} h={16} />
        <Bone w={64} h={12} />
      </div>
      <ListSkeleton rows={rows} />
      {label && <span className="skeleton-status" role="status">{label}</span>}
    </section>
  );
}

/** Screen body placeholder for pages that are still fetching their data. */
export function PageSkeleton({ label = "Carregando…", rows = 6 }: { label?: string; rows?: number }) {
  return (
    <div className="skeleton-page">
      <PanelSkeleton rows={rows} label={label} />
    </div>
  );
}

/** A whole screen still on the way: its heading, with Nix already in his place, and the body. */
export function ScreenSkeleton({ page }: { page: Page }) {
  return (
    <>
      <header className="page-heading" aria-hidden="true">
        <Bone w={170} h={24} r={10} />
        {page !== "assistant" && <NixButton />}
      </header>
      <PageSkeleton />
    </>
  );
}

/** Spending analysis placeholder: total, bar chart and category list. */
export function AnalyticsSkeleton() {
  const bars = [46, 72, 30, 88, 54, 64, 38];
  return (
    <div className="analytics-layout" aria-busy="true">
      <section className="panel skeleton-panel">
        <Bone w={90} h={12} />
        <Bone w={170} h={30} r={10} className="skeleton-gap" />
        <div className="skeleton-bars" aria-hidden="true">
          {bars.map((height, index) => (
            <Bone key={index} w="100%" h={`${height}%`} r={8} />
          ))}
        </div>
      </section>
      <PanelSkeleton rows={4} label="Carregando os gastos do período…" />
    </div>
  );
}

/** Whole app shell placeholder shown while the dashboard is loading for the first time. */
export function AppSkeleton({ page = "home", covered = false }: {
  /** The screen that is about to open: while the app is opening, Nix lands on his place in it. */
  page?: Page;
  /** The opening cover is on top and already says what is loading. */
  covered?: boolean;
}) {
  return (
    <div className="app-shell skeleton-shell" data-page={page} aria-busy="true">
      <aside className="sidebar" aria-hidden="true">
        <span className="brand-link"><Brand /></span>
        <div className="skeleton-nav">
          {Array.from({ length: 7 }, (_, index) => (
            <span className="skeleton-nav-item" key={index}>
              <Bone w={20} h={20} r={6} />
              <Bone w={`${70 - (index % 3) * 14}%`} h={12} />
            </span>
          ))}
        </div>
        <div className="skeleton-nav skeleton-nav-bottom">
          <span className="skeleton-nav-item">
            <Bone w={36} h={36} r={999} />
            <Bone w="60%" h={12} />
          </span>
        </div>
      </aside>
      <main className="main">
        {!covered && <span className="skeleton-status" role="status">Carregando seu painel…</span>}
        <div className="topbar skeleton-topbar" aria-hidden="true">
          <Bone w={150} h={38} r={999} />
          <Bone w={82} h={46} r={999} />
        </div>
        <div className="screens">
        <div className="screen" data-page={page}>
        {page !== "home" ? <ScreenSkeleton page={page} /> : <>
        <header className="ic-top" aria-hidden="true">
          <div className="ic-me">
            <Bone h={44} w={44} r={999} className="skeleton-avatar" />
            <span className="skeleton-lines">
              <Bone w={70} h={11} />
              <Bone w={150} h={18} />
            </span>
          </div>
          <Bone w={150} h={38} r={999} className="skeleton-desktop" />
          <Bone w={46} h={46} r={999} className="skeleton-phone" />
        </header>
        <div className="home-layout" aria-hidden="true">
          <div className="home-hero-stack">
            <AskNix />
            <Bone h="var(--skeleton-hero-h)" r={19} className="skeleton-hero" />
            <div className="skeleton-actions">
              {Array.from({ length: 4 }, (_, index) => (
                <span key={index}>
                  <Bone w={53} h={53} r={18} />
                  <Bone w={44} h={10} />
                </span>
              ))}
            </div>
          </div>
          <section className="panel skeleton-panel home-summary">
            <Bone w={110} h={16} />
            {Array.from({ length: 3 }, (_, index) => (
              <div className="skeleton-head skeleton-gap" key={index}>
                <Bone w={80} h={12} />
                <Bone w={90} h={12} />
              </div>
            ))}
          </section>
          <div className="screen-stack home-main-stack">
            <PanelSkeleton rows={4} />
          </div>
          <aside className="screen-stack home-aside">
            <section className="panel skeleton-panel">
              <Bone w={120} h={16} />
              <Bone w={150} h={28} r={10} className="skeleton-gap" />
            </section>
            <PanelSkeleton rows={3} />
          </aside>
        </div>
        </>}
        </div>
        </div>
      </main>
      <div className="tabbar skeleton-tabbar" aria-hidden="true">
        <div className="tabbar-row">
          {Array.from({ length: 5 }, (_, index) => (
            <span key={index}><Bone w={index === 2 ? 40 : 24} h={index === 2 ? 40 : 24} r={999} /></span>
          ))}
        </div>
      </div>
    </div>
  );
}
