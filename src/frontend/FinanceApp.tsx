import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { LazyMotion, MotionConfig } from "motion/react";
import type { Action, Recurrence, SameBill, SubscriptionStatus } from "../contracts";
import { paidQueue, withAnswered, type Answered } from "./paidConfirm";
import type { PanelDashboard as DashboardData } from "../backend/panel";
import { useMatchActions, undoMs } from "./useMatchActions";
import InvoiceAlerts, { useInvoiceAlerts } from "./components/InvoiceAlerts";
import { MonthPending, type MonthProblem } from "./components/MonthPending";
import { BackNavigation, Icon, MonthControl, PageHeading } from "./components/common";
import { MobileNav, Sidebar } from "./components/Navigation";
import { NixNavigation } from "./components/AskNix";
import { Bell } from "./components/Bell";
import { PartError } from "./components/BankNumbers";
import { currentMonth } from "../date";
import { linkTarget } from "../notices";
import { forgetPlace, holdUpdate, placeKept, reloadApp, rememberPlace, session } from "../update";
import { screenLink } from "./sections";
import { ReviewCard } from "./components/ReviewCard";
import { observeGoals } from "./nix/goals";
import { useCovered } from "./nix/stage";
import { ScreenSkeleton } from "./components/Skeleton";
import type { ActivityFilter } from "./pages/Activity";
import Dashboard from "./pages/Dashboard";
import { lazyScreen, ScreenBoundary, ScreenReady, usePreloadScreens } from "./screen";
import { ThemeToggle } from "./components/ThemeToggle";
import { useAppIcon } from "./theme/appIcon";
import { paintThemeColor } from "./theme/themeColor";
import { holdKeyboard } from "./keyboard";
import { useNotices, type KeptNotices } from "./useNotices";
import type { CommitmentView, EditModal, FinanceCommands, Page, SettingsPage } from "./types";
import { isSubscription } from "./commitments";
import { isDetectedId } from "../detected";
import { money } from "./format";
import { DetectedSheet, detectedKind } from "./components/DetectedSheet";
import "./styles/app.css";
import "./styles/screens.css";
import "./styles/dashboard.css";
import "./styles/reference.css";
import "./styles/liquid-glass.css";
import "./styles/tabbar.css";
import "./styles/glass.css";
import "./styles/screen-change.css";
import "./styles/evo.css";
import "./styles/home.css";
import { useEntrance, useSpotlight } from "./motion/liquid";
import { usePageGestures } from "./motion/gestures";
import { changeBetween, prefersReducedMotion, useScreenChange, type Origin } from "./motion/screens";

const motionFeatures = () => import("./motion/features").then((module) => module.default);

// Only the home screen comes with the app; the rest is downloaded when opened, or in the background
// right after the start, in this order.
const Editor = lazyScreen(() => import("./components/Editor").then((module) => module.default));
const Planning = lazyScreen(() => import("./pages/Planning").then((module) => module.default));
const Goals = lazyScreen(() => import("./pages/Goals").then((module) => module.default));
const Profile = lazyScreen(() => import("./pages/Profile").then((module) => module.default));
const Settings = lazyScreen(() => import("./pages/Settings").then((module) => module.default));
const Activity = lazyScreen(() => import("./pages/Activity").then((module) => module.default));
const Commitments = lazyScreen(() => import("./pages/Commitments").then((module) => module.default));
const CommitmentDetail = lazyScreen(() => import("./pages/Commitments").then((module) => module.CommitmentDetail));
const Cards = lazyScreen(() => import("./pages/Cards").then((module) => module.default));
const BillView = lazyScreen(() => import("./pages/BillView").then((module) => module.default));
const WeekReview = lazyScreen(() => import("./pages/WeekReview").then((module) => module.default));
const AnalysisTop = lazyScreen(() => import("./components/AnalysisTop").then((module) => module.AnalysisTop));
const Stores = lazyScreen(() => import("./pages/Stores").then((module) => module.default));
const StrangeCharges = lazyScreen(() => import("./pages/StrangeCharges").then((module) => module.default));
const Installments = lazyScreen(() => import("./pages/Installments").then((module) => module.default));
const Investments = lazyScreen(() => import("./pages/Investments").then((module) => module.default));
const NetWorth = lazyScreen(() => import("./pages/NetWorth").then((module) => module.default));
const Assistant = lazyScreen(() => import("./pages/Assistant").then((module) => module.default));
const Subscriptions = lazyScreen(() => import("./pages/Subscriptions").then((module) => module.default));
const CommitmentEditor = lazyScreen(() => import("./components/CommitmentEditor").then((module) => module.default));
const CardPicker = lazyScreen(() => import("./components/CardPicker").then((module) => module.default));
const Notifications = lazyScreen(() => import("./pages/Notifications").then((module) => module.default));
const OpenFinance = lazyScreen(() => import("./pages/OpenFinance").then((module) => module.default));
const More = lazyScreen(() => import("./pages/More").then((module) => module.default));

type Props = {
  data: DashboardData;
  /** Month the user picked; can be ahead of data.month while it loads. */
  selectedMonth: string;
  onMonth: (month: string) => void;
  commands: FinanceCommands;
  importView: ReactNode;
  preview: boolean;
  email: string;
  onSignOut: () => Promise<void>;
  /** A screen is on the page (not its placeholder). */
  onScreenReady?: () => void;
  /** Set while the panel on screen is the one kept on the device and the new one is on its way. */
  updating?: string;
  /** Why the selected month is not arriving, when it is not data.month. */
  monthProblem?: MonthProblem;
  /** The latest notices kept on this device, when the account has them. */
  keptNotices?: KeptNotices;
};

type Notice = { message: string; kind: "success" | "error" | "warning"; exiting?: boolean; undo?: () => void };
const toastVisibleMs = 1500;
/** Pages of the phone tab bar, in order, for swiping between them. */
const swipeTabs: Page[] = ["home", "analytics", "goals", "profile"];
const toastExitMs = 180;
/** Screens a link can open (`/?abrir=commitments`): push notifications and the manifest shortcuts. */
const linkPages: Page[] = ["home", "activity", "analytics", "commitments", "cards", "goals", "investments", "networth", "connections", "assistant", "profile", "subscriptions", "review", "stores", "charges", "installments", "notifications", "settings-alerts"];
export function pageFromLink(href: string): Page | undefined {
  try {
    const page = new URL(href, window.location.origin).searchParams.get("abrir") as Page | null;
    return page && linkPages.includes(page) ? page : undefined;
  } catch {
    return undefined;
  }
}

export default function FinanceApp({
  data: panel,
  selectedMonth,
  onMonth,
  commands,
  importView,
  preview,
  email,
  onSignOut,
  onScreenReady,
  updating,
  monthProblem,
  keptNotices,
}: Props) {
  /** Invoices answered with "Já paguei" and not written yet: the screens show them as they will be. */
  const [answered, setAnswered] = useState<Answered>(() => new Map());
  const data = useMemo(() => withAnswered(panel, answered), [panel, answered]);
  /** What the link that opened the app asks for beyond its screen (a notification's invoice or summaries). */
  const [opened] = useState(() => linkTarget(window.location.href, data.cards));
  const [page, setPage] = useState<Page>(() => (opened?.bill ? "bill" : pageFromLink(window.location.href) ?? "home"));
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>("all");
  /** Set when the app reloaded itself: read before the first drawing, so a hidden balance never shows. */
  const [kept] = useState(() => placeKept(session, commands.assistantHistoryScope));
  const [activityMonth, setActivityMonth] = useState(kept?.activityMonth ?? data.month);
  const [commitmentView, setCommitmentView] = useState<CommitmentView>("fixed");
  /** Tab Orçamento e Análise opens on (the summary card goes straight to Análise). */
  const [planningTab, setPlanningTab] = useState<"budget" | "analytics">(opened?.summaries ? "analytics" : "budget");
  // Back from an invoice opened by a link goes to Contas a pagar.
  const trail = useRef<Page[]>(opened?.bill ? ["commitments"] : []);
  const [modal, setModal] = useState<EditModal>();
  const [notice, setNotice] = useState<Notice>();
  const [balanceVisible, setBalanceVisible] = useState(!kept?.hidden);
  const [editorError, setEditorError] = useState("");
  const [busy, setBusy] = useState(false);
  const main = useRef<HTMLElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  const month = data.month;
  const invoiceAlerts = useInvoiceAlerts(panel, commands.invoices);
  const notices = useNotices(commands.notices, keptNotices, panel);
  const accent = useAppIcon();
  useLayoutEffect(() => {
    paintThemeColor(page === "home");
    return () => paintThemeColor(false);
  }, [page, accent]);
  usePreloadScreens();
  useSpotlight(shell);
  useEntrance(shell);
  const screens = useScreenChange(page, focusHeading);
  const origins = useRef<Partial<Record<Page, Origin>>>({});
  /** How to go from one screen to the other; without animation they just switch. */
  function slideTo(from: Page, to: Page, back: boolean) {
    if (from === to || prefersReducedMotion()) return undefined;
    return changeBetween(from, to, back, swipeTabs, origins.current[from]);
  }
  const pullIndicator = useRef<HTMLDivElement>(null);
  const swipeIndicator = useRef<HTMLDivElement>(null);
  // Swiping sideways walks the tab bar on its pages and goes back everywhere else.
  const tabIndex = swipeTabs.indexOf(page);
  const swipeTarget = (direction: 1 | -1): Page | "back" | undefined =>
    tabIndex >= 0 ? swipeTabs[tabIndex + direction] : direction === -1 ? "back" : undefined;
  usePageGestures({
    pull: pullIndicator,
    swipe: swipeIndicator,
    refresh: commands.refresh,
    canSwipe: (direction) => !modal && Boolean(swipeTarget(direction)),
    onSwipe: (direction) => {
      const target = swipeTarget(direction);
      if (!target) return false;
      if (target === "back") goBack();
      else navigate(target);
      return true;
    },
    onHold: (direction) => {
      const target = swipeTarget(direction);
      const change = target && slideTo(page, target === "back" ? trail.current.at(-1) ?? "home" : target, target === "back");
      if (!change) return false;
      screens.hold(change);
      return true;
    },
    onDrag: screens.drag,
    onRelease: (complete, velocity) => {
      const target = screens.release(complete, velocity);
      if (!complete || !target) return;
      if (tabIndex >= 0) navigate(target);
      else goBack();
    },
  });

  // A link opened the app on a screen: drop the parameter so a reload starts at home.
  useEffect(() => {
    if (window.location.search) window.history.replaceState(window.history.state, "", window.location.pathname);
    forgetPlace(session);
    if (kept?.month && !opened?.bill) onMonth(kept.month);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // "Novo gasto" (manifest shortcut) opens the entry editor as soon as the opening is gone: a dialog would
  // show over it. Until then an update waits, or the reload would lose what was asked.
  const covered = useCovered();
  const newExpense = useRef(new URLSearchParams(window.location.search).get("novo") === "gasto");
  useEffect(() => {
    if (!newExpense.current) return;
    if (covered) return holdUpdate();
    newExpense.current = false;
    openEditor({ type: "entry", kind: "expense" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [covered]);

  // Goals are watched on every load, so a deposit made from any screen can cross its target.
  useEffect(() => { observeGoals(data.targets); }, [data.targets]);

  /** Opens what a notification points to (`/?abrir=…`), tapped on the phone or in the list. False when there is no such screen. */
  function openLink(url: string) {
    const target = pageFromLink(url);
    if (!target) return false;
    const extra = linkTarget(url, data.cards);
    if (extra?.bill) {
      openBill(extra.bill.cardId, extra.bill.month);
      return true;
    }
    navigate(target);
    if (extra?.summaries) setPlanningTab("analytics");
    return true;
  }

  // A tapped notification while the app is open: the service worker asks for the screen.
  const openLinkRef = useRef(openLink);
  openLinkRef.current = openLink;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  useEffect(() => {
    const worker = navigator.serviceWorker;
    if (!worker) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "open" && typeof event.data.url === "string") {
        // Of a kind this version does not know: the list has its text.
        if (!openLinkRef.current(event.data.url)) navigateRef.current("notifications");
      }
    };
    worker.addEventListener("message", onMessage);
    return () => worker.removeEventListener("message", onMessage);
  }, []);

  /** Moves the focus to the title of the screen that was opened, once it is on the page. */
  function focusHeading() {
    if (!moveFocus.current) return false;
    const heading = main.current?.querySelector<HTMLElement>(`.screen[data-page="${page}"] h1`);
    if (!heading) return false;
    moveFocus.current = false;
    // The person already touched something on the new screen: leave the focus there.
    if (heading.closest(".screen")?.contains(document.activeElement)) return true;
    heading.focus({ preventScroll: true });
    return true;
  }

  /** Hands the keyboard opened by "Pergunte ao Nix" to the chat that was still downloading. */
  const passKeyboard = useRef<ReturnType<typeof holdKeyboard>>(undefined);
  const chatField = () => main.current?.querySelector<HTMLElement>('.screen[data-page="assistant"] textarea');
  useEffect(() => () => passKeyboard.current?.(), []);

  /** "Pergunte ao Nix": the chat opens ready to type. The focus has to be given inside the tap (iPhone). */
  function askNix() {
    flushSync(() => navigate("assistant"));
    const field = chatField();
    if (field) field.focus({ preventScroll: true });
    else passKeyboard.current = holdKeyboard();
  }

  function screenReady() {
    onScreenReady?.();
    if (page === "assistant" && passKeyboard.current) {
      passKeyboard.current(chatField());
      passKeyboard.current = undefined;
    }
    // An animated change sets the scroll and the focus by itself.
    if (!screens.active() && focusHeading()) window.scrollTo({ top: 0, behavior: "instant" });
  }

  function changeTo(next: Page, back = false) {
    const change = slideTo(page, next, back);
    if (!back && next !== "home") origins.current[next] = { from: page, scroll: window.scrollY };
    // Going elsewhere before the chat was here: the keyboard held for it closes.
    passKeyboard.current?.();
    passKeyboard.current = undefined;
    screens.start(change);
    setPage(next);
  }

  useEffect(() => {
    if (notice?.kind !== "success") return;
    const nextNotice = notice.exiting ? undefined : { ...notice, exiting: true };
    const timer = window.setTimeout(() => {
      setNotice((current) => (current === notice ? nextNotice : current));
    }, notice.exiting ? toastExitMs : notice.undo ? undoMs : toastVisibleMs);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function showNotice(message: string, kind: Notice["kind"] = "success", undo?: () => void) {
    setNotice({ message, kind, undo });
  }

  const matchActions = useMatchActions(commands.bankNumbers, commands.refresh, showNotice);

  function navigate(next: Page, filter: ActivityFilter = "all") {
    if (page === next) return;
    // From a settings screen, the Perfil tab goes back to it.
    if (next === "profile" && page.startsWith("settings-")) {
      trail.current = trail.current.slice(0, Math.max(0, trail.current.lastIndexOf("profile")));
      moveFocus.current = true;
      setNotice(undefined);
      return changeTo(next, true);
    }
    if (next === "home") trail.current = [];
    if (next === "analytics") setPlanningTab("budget");
    else trail.current.push(page);
    moveFocus.current = true;
    setNotice(undefined);
    if (next === "notifications") notices.restart();
    if (next === "activity") {
      setActivityFilter(filter);
      setActivityMonth(month);
    }
    changeTo(next);
  }

  /** "Fatura do banco" of one card and invoice month, opened from Bancos, Contas a pagar or Início. */
  const [billRef, setBillRef] = useState<{ cardId: string; month: string } | undefined>(opened?.bill);
  function openBill(cardId: string, billMonth: string) {
    setBillRef({ cardId, month: billMonth });
    if (billMonth !== month) onMonth(billMonth);
    navigate("bill");
  }
  // An update reloads the app by itself: on this screen, and not while "Já paguei" waits to be written.
  const link = screenLink(page, linkPages, { bill: billRef, summaries: planningTab === "analytics" });
  // Only a month that was chosen: the current one may be another by the time the app opens again.
  const chosen = (value: string) => (value === currentMonth() ? undefined : value);
  const place = {
    owner: commands.assistantHistoryScope, link, hidden: !balanceVisible, month: chosen(selectedMonth),
    activityMonth: page === "activity" ? chosen(activityMonth) : undefined,
  };
  useEffect(() => rememberPlace(place), Object.values(place));
  useEffect(() => (answered.size ? holdUpdate() : undefined), [answered]);
  // "Desfazer" is only on this page: the reload waits for it to go.
  useEffect(() => (notice?.undo ? holdUpdate() : undefined), [notice]);
  // Going back to an invoice after choosing another month elsewhere asks for its month again.
  useEffect(() => {
    if (page === "bill" && billRef && selectedMonth !== billRef.month) onMonth(billRef.month);
  }, [page]);

  function goBack() {
    moveFocus.current = true;
    setNotice(undefined);
    changeTo(trail.current.pop() ?? "home", true);
  }

  function openEditor(next: EditModal) {
    setEditorError("");
    // What was found in the history has nothing to edit: its sheet only says where it came from.
    const found = next.type === "recurrence" ? next.item?.detected && next.item
      : next.type === "entry" && isDetectedId(next.item?.recurrenceId)
        ? data.recurrences.find((rule) => rule.id === next.item!.recurrenceId) : undefined;
    setModal(found ? { type: "detected", item: found } : next);
  }

  /** "Não é conta fixa" (ignored, remembered), "Cancelei" and the way back from them. */
  async function decideDetected(key: string, status: SubscriptionStatus | null, message: string, undo?: () => void) {
    const detector = commands.subscriptions;
    if (!detector || busy) return;
    setBusy(true);
    try {
      await detector.decide(key, status);
    } catch {
      showNotice(navigator.onLine ? "Não foi possível salvar. Tente de novo." : "Sem conexão. Tente quando a internet voltar.", "error");
      setBusy(false);
      return;
    }
    setModal(undefined);
    showNotice(message, "success", undo);
    try {
      await commands.refresh();
    } catch {
      // The app shell exposes the refresh failure and retry.
    } finally {
      setBusy(false);
    }
  }
  // The undo of a notice runs after later renders: it must not keep this one's busy flag.
  const undoDetected = useRef(decideDetected);
  undoDetected.current = decideDetected;
  const restoreDetected = (key: string, name: string) => void undoDetected.current(key, null, `${name} voltou a ser contada.`);
  const dismissDetected = (rule: Recurrence) => void decideDetected(
    rule.detected!.key, "ignored", `${rule.description} não é mais contada como ${detectedKind(rule)}.`,
    () => restoreDetected(rule.detected!.key, rule.description),
  );
  const separateDetected = (pair: SameBill) => void decideDetected(
    `separada:${pair.key}`, "confirmed", `${pair.name} passou a ser contada à parte de ${pair.ruleName}.`,
    () => void undoDetected.current(`separada:${pair.key}`, null, `${pair.name} e ${pair.ruleName} voltaram a contar uma vez.`),
  );
  const cancelDetected = (rule: Recurrence) => void decideDetected(
    rule.detected!.key, "cancelled", `${rule.description} marcada como cancelada. Se cobrar de novo, o aviso aparece em Assinaturas.`,
    () => void undoDetected.current(rule.detected!.key, "confirmed", `${rule.description} voltou a ser contada.`),
  );

  async function mutate(action: Action, savedMonth?: string) {
    if (busy) return;
    setBusy(true);
    setEditorError("");
    try {
      await commands.mutate(action);
    } catch (error) {
      setEditorError(error instanceof Error ? error.message : "Não foi possível salvar. Tente novamente.");
      setBusy(false);
      return;
    }
    setModal(undefined);
    const message = action.type === "archiveCard" ? "Cartão excluído."
      : action.type === "saveCard" && !action.card.id ? "Cartão cadastrado."
      : action.type === "addInstallments" ? "Compra parcelada salva."
      : action.type === "saveRecurrence" && !action.recurrence.id && isSubscription(action.recurrence.category) ? "Assinatura salva."
      : savedMonth ? "Conta salva." : "Alterações salvas.";
    showNotice(message);
    try {
      if (savedMonth && savedMonth !== month) onMonth(savedMonth);
      else await commands.refresh();
    } catch {
      // The app shell exposes the refresh failure and retry.
    } finally {
      setBusy(false);
    }
  }

  // "Já paguei": the difference the bank charged comes out of what the linked payment has free.
  const paidDeps = useRef({ write: commands.mutate, refresh: commands.refresh, notify: showNotice, changed: setAnswered });
  paidDeps.current = { write: commands.mutate, refresh: commands.refresh, notify: showNotice, changed: setAnswered };
  const [paid] = useState(() => paidQueue(() => paidDeps.current, undoMs));
  // Leaving (closing the app or signing out) sends what was still waiting for "Desfazer".
  useEffect(() => {
    window.addEventListener("pagehide", paid.flush);
    return () => {
      window.removeEventListener("pagehide", paid.flush);
      paid.flush();
    };
  }, [paid]);

  const add = () => openEditor({ type: "entry" });
  const activeCards = data.cards.filter((card) => !card.archived);
  const monthControl = <MonthControl month={selectedMonth} onMonth={onMonth} />;
  // Until the month chosen is here, the screens of the month show this instead of another's numbers.
  const monthPending = selectedMonth === month ? undefined : (
    <MonthPending
      month={selectedMonth}
      last={month}
      problem={monthProblem}
      onBack={() => onMonth(month)}
      onRetry={() => void commands.refresh().catch(() => {})}
    />
  );
  const invoiceReminders = data.failedParts?.includes("invoices") ? (
    <section className="panel invoice-alerts">
      <header className="panel-head"><h2>Faturas a pagar</h2></header>
      <PartError onRetry={commands.refresh}>As faturas não vieram. Não mostro um total sem elas.</PartError>
    </section>
  ) : (
    <InvoiceAlerts
      alerts={invoiceAlerts}
      data={data}
      onOpen={openBill}
    />
  );
  const settings = (screen: SettingsPage) => (
    <Settings screen={screen} data={data} month={month} commands={commands} preview={preview} email={email}
      showNotice={showNotice} navigate={navigate} goBack={goBack} />
  );
  const pages: Record<Page, ReactNode> = {
    home: (
      <Dashboard
        data={data}
        placeholder={monthPending}
        monthFailed={Boolean(monthProblem)}
        monthControl={monthControl}
        month={selectedMonth}
        onMonth={onMonth}
        unread={notices.unread}
        onAskNix={askNix}
        invoiceReminders={invoiceReminders}
        openEditor={openEditor}
        navigate={navigate}
        matchActions={matchActions}
        refresh={commands.refresh}
        review={<ReviewCard entries={commands.entries} revision={data} onOpen={() => navigate("review")} />}
        balanceVisible={balanceVisible}
        onToggleBalance={() => setBalanceVisible((visible) => !visible)}
        onDismissSummary={(summaryMonth) => {
          void (async () => {
            try {
              await commands.summaries?.dismiss(summaryMonth);
              await commands.refresh();
            } catch {
              showNotice("Não foi possível dispensar o resumo. Tente de novo.", "error");
            }
          })();
        }}
        onSummaryHistory={() => {
          navigate("analytics");
          setPlanningTab("analytics");
        }}
      />
    ),
    activity: (
      <Activity
        key={activityFilter}
        month={activityMonth}
        revision={data}
        history={commands.history}
        search={commands.search}
        loadTags={commands.tags}
        monthControl={<MonthControl month={activityMonth} onMonth={setActivityMonth} />}
        openEditor={openEditor}
        initialFilter={activityFilter}
        onImport={() => navigate("import")}
      />
    ),
    analytics: (
      <Planning
        key={planningTab}
        initialTab={planningTab}
        onRetry={commands.refresh}
        placeholder={monthPending}
        summaries={commands.summaries}
        analyticsTop={(
          // Its own boundary: the rest of "Análise" shows while the three rows download.
          <ScreenBoundary>
            <Suspense fallback={<section className="panel evo-top evo-top-wait" aria-hidden="true" />}>
              <AnalysisTop
                data={data}
                sources={commands}
                onReview={() => {
                  setPlanningTab("analytics");
                  navigate("review");
                }}
                onCharges={() => {
                  setPlanningTab("analytics");
                  navigate("charges");
                }}
                onInstallments={() => {
                  setPlanningTab("analytics");
                  navigate("installments");
                }}
              />
            </Suspense>
          </ScreenBoundary>
        )}
        data={data}
        monthControl={monthControl}
        analyze={commands.analysis}
        openEditor={openEditor}
        sources={commands}
        onAllStores={() => {
          // Coming back lands on the same tab.
          setPlanningTab("analytics");
          navigate("stores");
        }}
      />
    ),
    cards: (
      <Cards data={data} cards={activeCards} commands={commands} openEditor={openEditor} navigate={navigate} showNotice={showNotice} openBill={openBill} hidden={!balanceVisible} />
    ),
    review: (
      <WeekReview
        data={data}
        entries={commands.entries}
        alerts={invoiceAlerts}
        hidden={matchActions.hidden}
        openEditor={openEditor}
        openBill={openBill}
        navigate={navigate}
        refresh={commands.refresh}
        sources={commands}
      />
    ),
    stores: (
      <Stores data={data} sources={commands} placeholder={monthPending} openEditor={(entry) => openEditor({ type: "entry", item: entry })} />
    ),
    charges: (
      <StrangeCharges data={data} sources={commands} notify={showNotice} openEditor={(entry) => openEditor({ type: "entry", item: entry })} />
    ),
    installments: <Installments data={data} sources={commands} />,
    bill: billRef ? (
      <BillView
        key={`${billRef.cardId}:${billRef.month}`}
        data={data}
        cardId={billRef.cardId}
        month={billRef.month}
        commands={commands}
        openEditor={openEditor}
        confirmPaid={paid.confirm}
        matchActions={matchActions}
        unavailable={monthProblem && selectedMonth === billRef.month ? (
          <MonthPending
            month={billRef.month}
            last={month}
            problem={monthProblem}
            onBack={() => { onMonth(month); goBack(); }}
            onRetry={() => void commands.refresh().catch(() => {})}
          />
        ) : undefined}
      />
    ) : null,
    connections: (
      <OpenFinance
        connections={commands.bankConnections}
        onImported={commands.refresh}
        showNotice={showNotice}
        navigate={navigate}
      />
    ),
    commitments: (
      <Commitments
        data={data}
        placeholder={monthPending}
        monthControl={monthControl}
        setModal={openEditor}
        matchActions={matchActions}
        refresh={commands.refresh}
        openBill={openBill}
        confirmPaid={paid.confirm}
        openView={(view) => {
          setCommitmentView(view);
          navigate("commitment-detail");
        }}
      />
    ),
    "commitment-detail": (
      <CommitmentDetail view={commitmentView} data={data} placeholder={monthPending} monthControl={monthControl} setModal={openEditor} matchActions={matchActions} openBill={openBill} refresh={commands.refresh} confirmPaid={paid.confirm} onRestore={restoreDetected} onSeparate={separateDetected} />
    ),
    investments: <Investments data={data} setModal={openEditor} commands={commands} onConnections={() => navigate("connections")} onChanged={commands.refresh} />,
    networth: <NetWorth data={data} navigate={navigate} hidden={!balanceVisible} />,
    goals: <Goals data={data} openEditor={openEditor} />,
    subscriptions: (
      <Subscriptions detector={commands.subscriptions} loadRules={commands.expenseRecurrences} rulesVersion={data.recurrences}
        counted={data.countedSubscriptions} together={data.together} onEditRule={(item) => openEditor({ type: "recurrence", item })}
        showNotice={showNotice} onChanged={commands.refresh} />
    ),
    assistant: <Assistant data={data} commands={commands} showNotice={showNotice} />,
    import: (
      <>
        <PageHeading
          title="Importar arquivos"
          description="Revise lançamentos de extratos e faturas antes de incluí-los."
        />
        {importView}
      </>
    ),
    profile: (
      <Profile
        data={data}
        commands={commands}
        preview={preview}
        email={email}
        onSignOut={onSignOut}
        showNotice={showNotice}
        navigate={navigate}
      />
    ),
    more: <More navigate={navigate} />,
    notifications: (
      <Notifications notices={notices} onOpen={openLink} onChoose={() => navigate("settings-alerts")} notify={showNotice} />
    ),
    "settings-personal": settings("settings-personal"),
    "settings-security": settings("settings-security"),
    "settings-delete": settings("settings-delete"),
    "settings-invite": settings("settings-invite"),
    "settings-appearance": settings("settings-appearance"),
    "settings-alerts": settings("settings-alerts"),
    "settings-export": settings("settings-export"),
    "settings-help": settings("settings-help"),
    "settings-guide": settings("settings-guide"),
    "settings-problems": settings("settings-problems"),
  };

  return (
    <MotionConfig reducedMotion="user">
      <LazyMotion features={motionFeatures}>
      <div className="app-shell" data-page={page} ref={shell}>
        <a className="skip-link" href="#conteudo">
          Ir para o conteúdo
        </a>
        <Sidebar page={page} navigate={navigate} profile={data.profile} preview={preview} />
        {updating && <p className="updating-label" role="status">{updating}</p>}
        <main className="main" id="conteudo" ref={main} tabIndex={-1}>
          <div className="topbar">
            {preview && (
              <span className="demo-label">
                <i />
                Demonstração
              </span>
            )}
            <div className="top-actions">
              <button className="button secondary top-import" onClick={() => navigate("import")}>
                <Icon name="upload" size={17} /> Importar
              </button>
              {page !== "commitments" && page !== "commitment-detail" && (
                <button className="button desktop-add" onClick={add}>
                  <Icon name="plus" size={18} /> Novo lançamento
                </button>
              )}
              <div className="top-pill" role="group" aria-label="Tema e notificações">
                <ThemeToggle />
                <Bell className="top-pill-btn" size={18} unread={notices.unread} onOpen={() => navigate("notifications")} />
              </div>
            </div>
          </div>
          <div role="status">
            {notice?.kind === "success" && (
              <div className={notice.undo ? "success-toast evo-toast" : "success-toast"} data-exiting={notice.exiting}>
                <span>{notice.message}</span>
                {notice.undo && (
                  <button type="button" className="text-button evo-tap" onClick={() => { const undo = notice.undo!; setNotice(undefined); undo(); }}>
                    Desfazer
                  </button>
                )}
              </div>
            )}
          </div>
          {(notice?.kind === "error" || notice?.kind === "warning") && (
            <div className="notice" data-kind={notice.kind}>
              <span role="alert">{notice.message}</span>
              <button className="icon-button" onClick={() => setNotice(undefined)} aria-label="Dispensar aviso">
                <Icon name="close" size={17} />
              </button>
            </div>
          )}
          <BackNavigation.Provider value={page === "home" || page === "profile" ? null : goBack}>
            <div className="screens" ref={screens.stage} data-moving={screens.pages ? "" : undefined}>
              {(!screens.pages ? [page] : screens.pages.includes(page) ? screens.pages : [page, ...screens.pages]).map((name) => (
                <div className="screen" data-page={name} key={name} inert={name !== page}>
                  <ScreenBoundary
                    fallback={(
                      <div className="notice" data-kind="error">
                        <span role="alert">Não foi possível abrir esta tela. Confira a conexão e recarregue o app.</span>
                        <button className="button secondary" onClick={reloadApp}>Recarregar</button>
                      </div>
                    )}
                  >
                    <NixNavigation.Provider value={name === "home" || name === "assistant" ? null : () => navigate("assistant")}>
                      <Suspense fallback={<ScreenSkeleton page={name} />}>
                        {pages[name]}
                        <ScreenReady onReady={screenReady} />
                      </Suspense>
                    </NixNavigation.Provider>
                  </ScreenBoundary>
                </div>
              ))}
            </div>
          </BackNavigation.Provider>
        </main>
        <MobileNav page={page} navigate={navigate} onAdd={add} />
        <div className="pull-indicator" ref={pullIndicator} aria-hidden="true">
          <Icon name="refresh" size={20} />
        </div>
        <div className="swipe-indicator" ref={swipeIndicator} aria-hidden="true">
          <Icon name="chevronLeft" size={22} />
        </div>
        <ScreenBoundary
          key={modal?.type}
          onError={() => {
            setModal(undefined);
            showNotice("Não foi possível abrir esta janela. Confira a conexão e recarregue o app.", "error");
          }}
        >
          <Suspense>
            {modal?.type === "card-picker" ? (
              <CardPicker
                accounts={data.accounts}
                busy={busy}
                error={editorError}
                close={() => { if (!busy) setModal(undefined); }}
                openEditor={openEditor}
                save={mutate}
              />
            ) : modal?.type === "commitment" ? (
              <CommitmentEditor
                cards={activeCards}
                month={month}
                initialMode={modal.mode}
                busy={busy}
                error={editorError}
                close={() => { if (!busy) setModal(undefined); }}
                openCards={() => {
                  setModal(undefined);
                  navigate("cards");
                }}
                save={mutate}
              />
            ) : modal?.type === "detected" ? (
              <DetectedSheet
                title={modal.item.description}
                amount={`${modal.item.detected!.variable ? "Cerca de " : ""}${money(Math.abs(modal.item.amount))} por ${modal.item.detected!.cadence === "yearly" ? "ano" : "mês"}`}
                note={`${modal.item.kind === "income" ? "Entra" : "Vence"} por volta do dia ${modal.item.day}. Achada no histórico do banco${modal.item.detected!.variable ? "; o valor muda de um mês para o outro" : ""}.`}
                charges={modal.item.detected!.recent}
                kind={detectedKind(modal.item)}
                yearly={modal.item.detected!.cadence === "yearly"}
                busy={busy}
                onDismiss={() => dismissDetected(modal.item)}
                onCancel={detectedKind(modal.item) === "assinatura" ? () => cancelDetected(modal.item) : undefined}
                onClose={() => setModal(undefined)}
              />
            ) : modal && (
              <Editor
                key={modal.type}
                modal={modal}
                data={data}
                month={page === "activity" ? activityMonth : month}
                busy={busy}
                error={editorError}
                loadHistory={commands.history}
                receipts={commands.receipts}
                loadTags={commands.tags}
                close={() => {
                  if (!busy) setModal(undefined);
                }}
                mutate={mutate}
                changeModal={openEditor}
              />
            )}
          </Suspense>
        </ScreenBoundary>
      </div>
      </LazyMotion>
    </MotionConfig>
  );
}
