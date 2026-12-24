import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Dashboard, FinanceService, Session } from './contracts';
import { currentMonth } from './date';
import { configuredBackend, createDemoService } from './backend';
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
import type { FinanceCommands } from './frontend/types';

const ImportView = lazyScreen(() => import('./frontend/pages/ImportView').then((module) => module.default));
const backend = configuredBackend();
const previewAllowed = import.meta.env.DEV || import.meta.env.MODE === 'demo';
/**
 * Preview only (dev and demo builds; never production): `?nix-sim=gate:1200,out,fail:1,offline`
 * replays the session check, the offline screen and load errors with fake data, to check the Nix.
 */
const sim = previewAllowed && !backend ? previewSimulation(location.search) : null;

export default function App() {
  const [demo, setDemo] = useState<FinanceService | null>(() =>
    previewAllowed && !backend && !sim?.signedOut ? simulatedService(createDemoService(), sim?.failures ?? 0) : null);
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(!backend && sim?.gate === undefined);
  const [gate, setGate] = useState(Boolean(backend) || sim?.gate !== undefined);
  // The app's first load, the only one where the skeleton has a bubble for the Nix to land on.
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
  const [passwordSetup, setPasswordSetup] = useState(() => backend?.pendingPassword?.() ?? null);
  const [linkError] = useState(() => backend?.authLinkError?.() ?? null);
  const [welcomeSeen, setWelcomeSeen] = useState(() => localStorage.getItem('finance-welcome-seen') === 'yes');
  const request = useRef(0);
  const sessionOwner = useRef<string | undefined>(undefined);
  const service = demo ?? (session ? backend : null);
  const accountScope = demo ? 'demo' : session?.id ?? 'signed-out';

  useEffect(() => {
    if (sim?.gate === undefined) return;
    const timer = setTimeout(answer, sim.gate);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!backend) return;
    let active = true;
    let eventReceived = false;
    const receiveSession = (next: Session | null) => {
      if (sessionOwner.current !== next?.id) {
        request.current++;
        sessionOwner.current = next?.id;
        setData(null);
        setError('');
        setRetry('idle');
      }
      setSession(next);
      setPasswordSetup(next ? backend.pendingPassword?.() ?? null : null);
      answer();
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
      if (active && !eventReceived) answer();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // `settle` (retry only) holds the result until the arrow has turned for a moment, so the
  // dashboard and the success cover appear together.
  const refresh = useCallback(async (settle?: Promise<unknown>) => {
    if (!service) return;
    const id = ++request.current;
    setError('');
    try {
      const result = await service.dashboard(month);
      await settle;
      if (request.current !== id) return;
      setData(result);
      setRetry((state) => retryAfter(state, true));
    } catch (failure) {
      await settle;
      if (request.current === id) {
        setError('Não foi possível carregar o painel. Tente novamente em instantes.');
        setRetry((state) => retryAfter(state, false));
      }
      throw failure;
    }
  }, [service, month, accountScope]);

  useEffect(() => {
    void refresh().catch(() => {});
    return () => { request.current++; };
  }, [refresh]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  // The offline scene stays 0.7 s after the connection is back (the app already loads below), then fades.
  useEffect(() => {
    // Dropping again mid-fade removes "Conexão de volta.": its timer is gone with the effect.
    if (!online && offlineMatters) { wasOffline.current = true; setConnectionBack(false); return; }
    if (!wasOffline.current) return;
    wasOffline.current = false;
    setConnectionBack(true);
    const timer = setTimeout(() => setConnectionBack(false), ConnectionScene.backFor * 1000);
    return () => clearTimeout(timer);
  }, [online, offlineMatters]);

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
    setData(null);
    setError('');
    setRetry('idle');
    setMonth(currentMonth());
  }

  // What the opening cover is waiting on; it only reads the app, never changes it.
  const cover: GateState = !ready ? 'checking'
    : !online && offlineMatters ? 'offline'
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
          onDone={() => setGate(false)}
        />
      )}
    </>
  );

  function renderScreen(): ReactNode {
  if (!online && offlineMatters) return <ConnectionScene back={false} />;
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
      onPreview={previewAllowed ? () => setDemo(createDemoService()) : undefined}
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
    if (error || retry === 'trying' || retry === 'failed') return <LoadErrorScene retry={retry} message={error} onRetry={retryLoad} />;
    return <AppSkeleton bubble={opening ? openingPage : undefined} covered={gate} />;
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
    mutate: service.mutate,
    confirmImport: service.confirmImport,
    saveProfile: service.saveProfile,
    changePassword: service.changePassword,
    dashboard: service.dashboard,
    invoices: service.invoices,
    analysis: service.analysis,
    bankConnections: service.bankConnections,
    assistant: service.assistant,
    push: service.push,
    summaries: service.summaries,
    subscriptions: service.subscriptions,
    receipts: service.receipts,
    account: service.account,
    refresh,
  };
  return (
    <>
      {error && <div role="alert" className="connection-notice">{error}</div>}
      <FinanceApp
        key={commands.assistantHistoryScope}
        data={data}
        selectedMonth={month}
        onMonth={(next) => { if (/^\d{4}-(0[1-9]|1[0-2])$/.test(next)) setMonth(next); }}
        commands={commands}
        onScreenReady={() => setScreenUp(true)}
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
      if (left-- > 0) throw new Error('simulated');
      return service.dashboard(month);
    },
  };
}
