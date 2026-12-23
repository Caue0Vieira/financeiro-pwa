import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dashboard, FinanceService, Session } from './contracts';
import { currentMonth } from './date';
import { configuredBackend, createDemoService } from './backend';
import FinanceApp from './frontend/FinanceApp';
import { Brand } from './frontend/components/common';
import { AppSkeleton, SessionLock } from './frontend/components/Skeleton';
import Login, { SetPassword } from './frontend/pages/Login';
import Welcome from './frontend/pages/Welcome';
import { lazyScreen } from './frontend/screen';
import { forgetDevice } from './frontend/signOut';
import type { FinanceCommands } from './frontend/types';

const ImportView = lazyScreen(() => import('./frontend/pages/ImportView').then((module) => module.default));
const backend = configuredBackend();
const previewAllowed = import.meta.env.DEV || import.meta.env.MODE === 'demo';

export default function App() {
  const [demo, setDemo] = useState<FinanceService | null>(() =>
    previewAllowed && !backend ? createDemoService() : null);
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(!backend);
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
    if (!backend) return;
    let active = true;
    let eventReceived = false;
    const receiveSession = (next: Session | null) => {
      if (sessionOwner.current !== next?.id) {
        request.current++;
        sessionOwner.current = next?.id;
        setData(null);
      }
      setSession(next);
      setPasswordSetup(next ? backend.pendingPassword?.() ?? null : null);
      setReady(true);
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
      if (active && !eventReceived) setReady(true);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!service) return;
    const id = ++request.current;
    setError('');
    try {
      const result = await service.dashboard(month);
      if (request.current === id) setData(result);
    } catch (failure) {
      if (request.current === id) setError('Não foi possível carregar o painel. Tente novamente em instantes.');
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
    setMonth(currentMonth());
  }

  if (!ready) return <SessionLock />;
  if (!online && !demo) {
    return <Status title="Sem conexão">Conecte-se à internet para abrir seu painel financeiro.</Status>;
  }
  if (!service) {
    if (!backend && !previewAllowed) {
      return <Status>O acesso será liberado quando a conta for configurada.</Status>;
    }
    if (!welcomeSeen && !linkError) return <Welcome onContinue={() => {
      localStorage.setItem('finance-welcome-seen', 'yes');
      setWelcomeSeen(true);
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
    if (!error) return <AppSkeleton />;
    return (
      <Status>
        {error}
        <button className="button" onClick={() => void refresh().catch(() => {})}>Tentar novamente</button>
      </Status>
    );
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

function Status({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <main className="boot">
      <Brand />
      {title && <h1>{title}</h1>}
      <div className="boot-message" role="status">{children}</div>
    </main>
  );
}
