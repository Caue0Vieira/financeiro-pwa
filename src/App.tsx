import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppNotice, Session } from './contracts';
import { serverDidNotAnswer, type PanelDashboard as Dashboard, type PanelService as FinanceService } from './backend/panel';
import { withScene } from './backend/demoScenes';
import { shortDay } from './frontend/numbers';
import { currentMonth } from './date';
import { configuredBackend, createDemoService } from './backend';
import { deviceStore, forgetLastPanel, readLastPanel, saveLastPanel } from './backend/lastPanel';
import { forgetLastNotices, readLastNotices, saveLastNotices } from './backend/lastNotices';
import { forgetMarketData } from './backend/investmentData';
import { rememberMonths, rememberedFor } from './backend/monthMemory';
import { watchWrites } from './backend/writes';
import FinanceApp, { pageFromLink } from './frontend/FinanceApp';
import { Brand } from './frontend/components/common';
import { AppSkeleton } from './frontend/components/Skeleton';
import type { GateState } from './frontend/nix/gate';
import { SessionGate } from './frontend/nix/gate/SessionGate';
import { retryAfter, type RetryState } from './frontend/nix/retry';
import { useCoverWaiting } from './frontend/nix/stage';
import { ConnectionScene, LoadErrorScene } from './frontend/nix/scenes/StatusScenes';
import Login, { SetPassword } from './frontend/pages/Login';
import Welcome from './frontend/pages/Welcome';
import { lazyScreen } from './frontend/screen';
import { forgetDevice } from './frontend/signOut';
import { forgetPlace, session as deviceSession } from './update';
import { updatedAtLabel } from './frontend/updatedAt';
import type { FinanceCommands } from './frontend/types';

const ImportView = lazyScreen(() => import('./frontend/pages/ImportView').then((module) => module.default));
const backend = configuredBackend();
const loadFailed = 'Não foi possível carregar o painel. Tente novamente em instantes.';
/** How long the session may take to answer before the panel kept on this device is shown. */
const slowSession = 3000;
const previewAllowed = import.meta.env.DEV || import.meta.env.MODE === 'demo';
/**
 * Preview only (dev and demo builds; never production): `?nix-sim=gate:1200,out,fail:1,offline`
 * replays the session check, the offline screen and load errors with fake data, to check the Nix.
 */
const sim = previewAllowed && !backend ? previewSimulation(location.search) : null;
/** Preview only: `?cena=numeros` shows the states of the numbers recognised from the bank, with fake data. */
const scene = previewAllowed && !backend ? new URLSearchParams(location.search).get('cena') : null;
const demoService = () => withScene(createDemoService(), scene);
const serverDown = { title: 'O servidor não respondeu', text: 'Você continua conectado e nada foi perdido.' };
const serverDownMessage = `${serverDown.title}. ${serverDown.text}`;

export default function App() {
  const [demo, setDemo] = useState<FinanceService | null>(() =>
    previewAllowed && !backend && !sim?.signedOut ? simulatedService(demoService(), sim?.failures ?? 0) : null);
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(!backend && sim?.gate === undefined);
  const [gate, setGate] = useState(Boolean(backend) || sim?.gate !== undefined);
  // The app's first load, the only one that may open on the screen a link asks for.
  const [opening, setOpening] = useState(gate);
  const [openingPage] = useState(() => pageFromLink(location.href) ?? 'home');
  const [retry, setRetry] = useState<RetryState>('idle');
  const [connectionBack, setConnectionBack] = useState(false);
  // The cover waits for what it is about to reveal: the screen's code and, on lists, the list itself.
  const [screenUp, setScreenUp] = useState(false);
  const listPending = useCoverWaiting();
  const [welcomeLeaving, setWelcomeLeaving] = useState(false);
  const wasOffline = useRef(false);
  // When the session check started and answered, for the cover: it skips itself when the answer is instant.
  const checkStarted = useRef(performance.now());
  const checkAnswered = useRef(0);
  const answer = useCallback(() => {
    if (!checkAnswered.current) checkAnswered.current = performance.now();
    setReady(true);
  }, []);
  const offlineMatters = !demo || Boolean(sim?.offline);
  const [online, setOnline] = useState(navigator.onLine);
  const [month, setMonth] = useState(currentMonth);
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  const [unanswered, setUnanswered] = useState(false);
  // The session kept on this device while the server can't confirm it: still signed in.
  const unconfirmed = useRef(false);
  // When `data` was read from the server, and whether it is still the copy kept on this device.
  const [shown, setShown] = useState({ at: 0, fromDevice: false });
  // Offline on the first days of a month, the kept panel is last month's: go back once connected.
  const monthFromDevice = useRef(false);
  const signingOut = useRef(false);
  const [passwordSetup, setPasswordSetup] = useState(() => backend?.pendingPassword?.() ?? null);
  const [linkError] = useState(() => backend?.authLinkError?.() ?? null);
  const [welcomeSeen, setWelcomeSeen] = useState(() => localStorage.getItem('finance-welcome-seen') === 'yes');
  const request = useRef(0);
  const sessionOwner = useRef<string | undefined>(undefined);
  const source = demo ?? (session ? backend : null);
  const accountScope = demo ? 'demo' : session?.id ?? 'signed-out';
  // Anything saved makes the panel kept on this device old, whatever month is on screen. The months
  // seen belong to one account: another session starts with an empty memory.
  const written = useRef(0);
  const memory = useMemo(() => source && rememberMonths(watchWrites(source, () => {
    written.current++;
    forgetLastPanel(deviceStore());
  })), [source, accountScope]);
  const service = memory?.service ?? null;
  const keptNotices = useMemo(() => demo || !session ? undefined : {
    read: () => readLastNotices(deviceStore(), accountScope),
    // Same care as the panel: only while this account is still the one signed in on this device.
    save: (items: AppNotice[]) => {
      if (!signingOut.current && backend?.storedSession?.()?.id === accountScope) saveLastNotices(deviceStore(), accountScope, items);
    },
  }, [demo, session, accountScope]);

  useEffect(() => {
    if (sim?.gate === undefined) return;
    const timer = setTimeout(answer, sim.gate);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!backend) return;
    let active = true;
    let eventReceived = false;
    let answered = false;
    /** The account still stored on this device, only if it is the one the kept panel belongs to. */
    const keptSession = () => {
      const kept = backend.storedSession?.() ?? null;
      return kept && readLastPanel(deviceStore(), kept.id) ? kept : null;
    };
    const receiveSession = (next: Session | null) => {
      answered = true;
      // No session is not always a sign-out: without internet, or with the server down, an expired
      // one can't be renewed but stays stored on this device. Signing out removes it.
      // Signing out, or a session the server refused, removes it from the device; still there means
      // the server didn't answer.
      const user = next ?? keptSession() ?? backend.storedSession?.() ?? null;
      unconfirmed.current = Boolean(user && !next);
      if (!user) {
        forgetLastPanel(deviceStore());
        forgetLastNotices(deviceStore());
      }
      if (!user || (sessionOwner.current && sessionOwner.current !== user.id)) {
        forgetMarketData();
        // What a reload was giving back to that account goes too, with the screen it was on.
        if (forgetPlace(deviceSession)) window.history.replaceState(window.history.state, '', window.location.pathname);
      }
      if (sessionOwner.current !== user?.id) {
        request.current++;
        sessionOwner.current = user?.id;
        // Only now that the owner is known; another account's panel is deleted by the read.
        const kept = user ? readLastPanel(deviceStore(), user.id) : null;
        const usable = kept && (kept.data.month === currentMonth() || !navigator.onLine) ? kept : null;
        monthFromDevice.current = Boolean(usable && usable.data.month !== currentMonth());
        setData(usable?.data ?? null);
        setShown({ at: usable?.at ?? 0, fromDevice: Boolean(usable) });
        setMonth(usable?.data.month ?? currentMonth());
        setError('');
        setRetry('idle');
      }
      setSession(user);
      setPasswordSetup(user ? backend.pendingPassword?.() ?? null : null);
      answer();
    };
    /** Without internet, or while the server takes too long: show what this device has. */
    const showKept = () => {
      const kept = answered ? null : keptSession();
      if (kept) receiveSession(kept);
    };
    const unsubscribe = backend.onSessionChange((next) => {
      eventReceived = true;
      receiveSession(next);
    });
    void backend.session().then((next) => {
      if (active && !eventReceived) {
        receiveSession(next);
      }
    }).catch(() => {
      if (active && !eventReceived) receiveSession(null);
    });
    if (!navigator.onLine) showKept();
    const slow = setTimeout(showKept, slowSession);
    window.addEventListener('offline', showKept);
    return () => {
      active = false;
      clearTimeout(slow);
      window.removeEventListener('offline', showKept);
      unsubscribe();
    };
  }, []);

  // `settle` (retry only) holds the result until the arrow has turned for a moment, so the
  // dashboard and the success cover appear together.
  const load = useCallback(async (settle?: Promise<unknown>) => {
    if (!service || !memory) return;
    const id = ++request.current;
    setError('');
    // A month already seen shows at once; if it was read a while ago, it is read again behind.
    const seen = memory.month(month);
    if (seen) {
      setData(seen.data);
      setShown({ at: seen.at, fromDevice: false });
      if (Date.now() - seen.at < rememberedFor) return;
    }
    const writtenBefore = written.current;
    try {
      const result = await service.dashboard(month);
      await settle;
      if (request.current !== id) return;
      setData(result);
      setShown({ at: Date.now(), fromDevice: false });
      setRetry((state) => retryAfter(state, true));
      // The app opens on the current month, so only that one is kept (whole, never with a part that
      // failed to load), only while this account is still the one signed in on this device, and only
      // if nothing was saved while it was being read.
      if (!demo && !signingOut.current && !result.failedParts?.length && result.month === currentMonth()
        && written.current === writtenBefore
        && backend?.storedSession?.()?.id === accountScope) {
        saveLastPanel(deviceStore(), accountScope, result);
      }
    } catch (failure) {
      await settle;
      if (request.current === id) {
        const down = unconfirmed.current || serverDidNotAnswer(failure);
        setUnanswered(down);
        setError(down ? serverDownMessage : loadFailed);
        setRetry((state) => retryAfter(state, false));
      }
      throw failure;
    }
  }, [memory, month]);

  // Never changes: a sync or a save that takes a while holds on to it, and it must act on the month
  // chosen (and its memory) when it ends, not on the one chosen when it began.
  const latest = useRef({ load, memory });
  latest.current = { load, memory };
  /** Something changed (or the person asked): what was remembered may be old. */
  const refresh = useCallback((settle?: Promise<unknown>) => {
    latest.current.memory?.forget();
    return latest.current.load(settle);
  }, []);

  useEffect(() => {
    void load().catch(() => {});
    return () => { request.current++; };
  }, [load]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  // Connected again: what is on screen may be the kept panel, or a load that failed.
  const disconnected = useRef(!navigator.onLine);
  useEffect(() => {
    if (!online) { disconnected.current = true; return; }
    if (!disconnected.current) return;
    disconnected.current = false;
    if (monthFromDevice.current) {
      monthFromDevice.current = false;
      setMonth(currentMonth());
    } else void refresh().catch(() => {});
  }, [online]);

  // The offline scene stays 0.7 s after the connection is back (the app already loads below), then fades.
  // With a panel to show, the app stays up without the scene (a notice says it is offline).
  const offlineScene = !online && offlineMatters && !data;
  useEffect(() => {
    // Dropping again mid-fade removes "Conexão de volta.": its timer is gone with the effect.
    if (!online && offlineMatters) {
      if (offlineScene) wasOffline.current = true;
      setConnectionBack(false);
      return;
    }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    setConnectionBack(true);
    const timer = setTimeout(() => setConnectionBack(false), ConnectionScene.backFor * 1000);
    return () => clearTimeout(timer);
  }, [online, offlineMatters, offlineScene]);

  // Time for the hop (0.2 s) and the welcome page to fade off the login (done at 0.3 s).
  useEffect(() => {
    if (!welcomeLeaving) return;
    const timer = setTimeout(() => setWelcomeLeaving(false), 350);
    return () => clearTimeout(timer);
  }, [welcomeLeaving]);

  useEffect(() => {
    if (retry !== 'ok') return;
    const timer = setTimeout(() => setRetry('idle'), LoadErrorScene.okFor * 1000);
    return () => clearTimeout(timer);
  }, [retry]);

  function retryLoad() {
    setRetry('trying');
    void refresh(new Promise((resolve) => setTimeout(resolve, LoadErrorScene.minTrying * 1000))).catch(() => {});
  }

  async function signOut() {
    if (!service) return;
    // First: the kept panel goes, and nothing still loading may save it again.
    signingOut.current = true;
    request.current++;
    forgetLastPanel(deviceStore());
    forgetLastNotices(deviceStore());
    forgetMarketData();
    try {
      await leave(service);
    } finally {
      // Again: a panel still loading while signing out may have asked for them.
      forgetMarketData();
      signingOut.current = false;
    }
  }

  async function leave(service: FinanceService) {
    // Before the session goes: the push row can only be deleted while signed in (RLS).
    await forgetDevice({
      storage: globalThis.localStorage,
      subscription: demo ? undefined : async () =>
        (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription(),
      removeSubscription: demo ? undefined : service.push?.remove,
    });
    await service.signOut();
    if (demo) setDemo(null);
    else setSession(null);
    request.current++;
    sessionOwner.current = undefined;
    setData(null);
    setError('');
    setRetry('idle');
    setMonth(currentMonth());
  }

  /** While the panel is the kept copy, nothing is written: an edit would be made over old values. */
  function onFreshData<A extends unknown[], R>(write: (...args: A) => Promise<R>) {
    if (!shown.fromDevice) return write;
    const why = !online ? 'Sem internet: não dá para salvar agora.'
      : error ? 'O painel ainda não foi atualizado. Tente atualizar antes de salvar.'
      : 'O painel ainda está atualizando. Tente salvar de novo em instantes.';
    return async (..._args: A): Promise<R> => { throw new Error(why); };
  }

  // What the opening cover is waiting on; it only reads the app, never changes it.
  const cover: GateState = !ready ? 'checking'
    : offlineScene ? 'offline'
    : !service ? 'signed-out'
    : (session && passwordSetup && backend?.setNewPassword) || (!data && error) ? 'direct'
    : data && screenUp && !listPending ? 'panel' : 'loading';
  const coverSince = useRef({ state: cover, at: 0 });
  if (coverSince.current.state !== cover) {
    coverSince.current = { state: cover, at: (performance.now() - checkStarted.current) / 1000 };
  }
  useEffect(() => {
    if (cover === 'panel' || cover === 'signed-out') setOpening(false);
  }, [cover]);
  return (
    <>
      {ready && renderScreen()}
      {connectionBack && <ConnectionScene back />}
      {retry === 'ok' && <LoadErrorScene retry="ok" onRetry={retryLoad} />}
      {welcomeLeaving && <Welcome leaving />}
      {gate && (
        <SessionGate
          state={cover}
          answeredAfter={(checkAnswered.current - checkStarted.current) / 1000}
          changedAfter={coverSince.current.at}
          brief={shown.fromDevice}
          onDone={() => setGate(false)}
        />
      )}
    </>
  );

  function renderScreen(): ReactNode {
  if (offlineScene) return <ConnectionScene back={false} />;
  if (!service) {
    if (!backend && !previewAllowed) {
      return <Status>O acesso será liberado quando a conta for configurada.</Status>;
    }
    if (!welcomeSeen && !linkError) return <Welcome onContinue={() => {
      localStorage.setItem('finance-welcome-seen', 'yes');
      setWelcomeSeen(true);
      setWelcomeLeaving(true);
    }} />;
    return <Login
      onSignIn={async (email, password) => {
        if (!backend) throw new Error('Configure o Supabase para fazer login.');
        try {
          await backend.signIn(email.trim(), password);
        } catch {
          throw new Error('Não foi possível entrar. Confira o e-mail e a senha.');
        }
      }}
      onPreview={previewAllowed ? () => setDemo(demoService()) : undefined}
      onResetPassword={backend?.requestPasswordReset
        ? async (email) => {
          try { await backend.requestPasswordReset!(email); }
          catch { throw new Error('Não foi possível enviar o link agora. Tente de novo em alguns minutos.'); }
        }
        : undefined}
      linkError={linkError}
    />;
  }
  if (session && passwordSetup && backend?.setNewPassword) {
    return <SetPassword
      kind={passwordSetup}
      email={session.email}
      onSave={async (password) => {
        await backend.setNewPassword!(password);
        localStorage.setItem('finance-welcome-seen', 'yes');
        setPasswordSetup(null);
      }}
      onCancel={signOut}
    />;
  }
  if (!data) {
    if (error || retry === 'trying' || retry === 'failed') {
      const kept = session && !demo ? readLastPanel(deviceStore(), session.id) : null;
      return <LoadErrorScene
        retry={retry}
        title={unanswered ? serverDown.title : undefined}
        message={unanswered && retry !== 'trying' ? serverDown.text : error}
        onRetry={retryLoad}
        kept={kept ? {
          label: `Ver os números de ${shortDay(new Date(kept.at).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }))}`,
          onOpen: () => {
            monthFromDevice.current = kept.data.month !== currentMonth();
            setData(kept.data);
            setShown({ at: kept.at, fromDevice: true });
            setMonth(kept.data.month);
          },
        } : undefined}
      />;
    }
    return <AppSkeleton page={opening ? openingPage : 'home'} covered={gate} />;
  }
  const commands: FinanceCommands = {
    assistantHistoryScope: accountScope,
    history: service.history,
    entries: service.entries,
    search: service.search,
    tags: service.tags,
    expenseRecurrences: service.expenseRecurrences,
    investmentMovements: service.investmentMovements,
    investmentPlan: service.investmentPlan,
    investmentPerformance: service.investmentPerformance,
    investmentHistory: service.investmentHistory,
    mutate: onFreshData(service.mutate),
    confirmImport: onFreshData(service.confirmImport),
    saveProfile: onFreshData(service.saveProfile),
    changePassword: service.changePassword,
    dashboard: service.dashboard,
    invoices: service.invoices,
    analysis: service.analysis,
    bankConnections: service.bankConnections,
    assistant: service.assistant,
    push: service.push,
    summaries: service.summaries,
    subscriptions: service.subscriptions,
    charges: service.charges,
    receipts: service.receipts,
    notices: service.notices,
    account: service.account,
    bankNumbers: service.bankNumbers && {
      ...service.bankNumbers,
      acceptMatch: onFreshData(service.bankNumbers.acceptMatch),
      rejectMatch: onFreshData(service.bankNumbers.rejectMatch),
      confirmClosingDay: onFreshData(service.bankNumbers.confirmClosingDay),
      syncBank: onFreshData(service.bankNumbers.syncBank),
    },
    refresh,
  };
  return (
    <>
      {!online && offlineMatters ? (
        <div role="status" className="connection-notice">Sem internet. Painel atualizado {updatedAtLabel(shown.at)}.</div>
      ) : error && ((error !== loadFailed && error !== serverDownMessage) || data.month === month) && (
        // A failed load of another month is explained where its numbers would be.
        <div role="alert" className="connection-notice">
          {shown.fromDevice ? <>Não foi possível atualizar. Este é o painel atualizado {updatedAtLabel(shown.at)}. </> : error}
          {shown.fromDevice && <button type="button" className="text-button" onClick={() => void refresh().catch(() => {})}>Tentar de novo</button>}
        </div>
      )}
      <FinanceApp
        key={commands.assistantHistoryScope}
        data={data}
        selectedMonth={month}
        onMonth={(next) => {
          if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(next)) return;
          // A failure of the month left behind says nothing about this one.
          setError('');
          setMonth(next);
        }}
        monthProblem={!online && offlineMatters ? 'offline' : error ? 'failed' : undefined}
        commands={commands}
        keptNotices={keptNotices}
        onScreenReady={() => setScreenUp(true)}
        updating={shown.fromDevice && online && !error ? `Atualizado ${updatedAtLabel(shown.at)} · atualizando…` : undefined}
        preview={Boolean(demo)}
        email={session?.email ?? ''}
        onSignOut={async () => {
          try { await signOut(); }
          catch { setError('Não foi possível encerrar a sessão. Tente novamente.'); }
        }}
        importView={(
          <ImportView data={data} month={data.month} loadHistoryPage={commands.history} confirmImport={commands.confirmImport} refresh={refresh} />
        )}
      />
    </>
  );
  }
}

function Status({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <main className="boot">
      <Brand />
      {title && <h1>{title}</h1>}
      <div className="boot-message" role="status">{children}</div>
    </main>
  );
}

type Simulation = { gate?: number; signedOut: boolean; failures: number; offline: boolean };

function previewSimulation(search: string): Simulation | null {
  const raw = new URLSearchParams(search).get('nix-sim');
  if (!raw) return null;
  const parts = raw.split(',');
  const value = (name: string) => parts.find((part) => part.startsWith(name + ':'))?.slice(name.length + 1);
  const gate = value('gate');
  return {
    gate: gate === undefined ? undefined : Math.min(10000, Math.max(0, Number(gate) || 0)),
    signedOut: parts.includes('out'),
    failures: Math.min(5, Math.max(0, Number(value('fail')) || 0)),
    offline: parts.includes('offline'),
  };
}

/** Preview only: the first `failures` dashboard loads fail, as a broken connection would. */
function simulatedService(service: FinanceService, failures: number): FinanceService {
  if (!failures) return service;
  let left = failures;
  return {
    ...service,
    dashboard: async (month) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      if (left-- > 0) throw new TypeError('Failed to fetch');
      return service.dashboard(month);
    },
  };
}
