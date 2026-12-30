import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { PushNotifications, PushPreferences } from "../../contracts";
import { defaultPreferences } from "../../notices";
import { TimeLimit, withLimit } from "../limit";
import { preferenceSaver, turnOff } from "../preferenceSaver";
import { currentDevice, demoEndpoint, isAppleMobile, pushSupport, subscribe, subscriptionKeys, workerRegistration } from "../push";
import MoneyField from "./MoneyField";
import { Icon } from "./common";
import { useOnline } from "../useOnline";

type State =
  | { status: "loading" | "install" | "unsupported" | "denied" | "unavailable" | "unanswered" | "off" }
  | { status: "on"; endpoint: string; preferences: PushPreferences };

type Key = Exclude<keyof PushPreferences, "largeExpenseMin">;
const groups: { title: string; switches: { key: Key; label: string; detail: string }[] }[] = [
  {
    title: "Contas e gastos",
    switches: [
      { key: "billDue", label: "Conta vencendo amanhã", detail: "Contas fora do cartão." },
      { key: "invoiceClosing", label: "Fatura fechando", detail: "Dois dias antes do fechamento." },
      { key: "largeExpense", label: "Gasto alto", detail: "Compras que chegam pelo Open Finance." },
      { key: "budget", label: "Orçamento", detail: "Quando chega a 80% e a 100% do limite." },
    ],
  },
  {
    title: "Acompanhamento",
    switches: [
      { key: "bankStopped", label: "Banco parado", detail: "Pede autorização ou para de atualizar." },
      { key: "subscriptions", label: "Assinaturas", detail: "Assinatura nova ou mais cara." },
      { key: "contributionDay", label: "Dia de aporte", detail: "Na primeira segunda-feira do mês, para quem tem investimentos." },
      { key: "maturityNotice", label: "Vencimento de investimentos", detail: "Até sete dias antes." },
      { key: "monthlySummary", label: "Resumo mensal", detail: "No dia 1, com o mês anterior." },
    ],
  },
];

/** Kept while something is on the way, so reopening the screen never starts a second queue. */
const savers = new WeakMap<PushNotifications, { endpoint: string; saver: ReturnType<typeof preferenceSaver> }>();

/** Perfil → Notificações: turns Web Push on for this device and picks the notices it gets. */
export function PushSettings({
  push,
  preview,
  showNotice,
}: {
  push: PushNotifications;
  preview: boolean;
  showNotice: (message: string, kind?: "success" | "error") => void;
}) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  /** "Tentar de novo" opens the screen again. */
  const [attempt, setAttempt] = useState(0);
  const online = useOnline();
  /** What is typed in the minimum amount; saved once it is a valid amount. */
  const [minimum, setMinimum] = useState<number>();
  const apple = isAppleMobile(currentDevice());

  // Leaving the screen sends an amount still waiting instead of losing it.
  useEffect(() => () => savers.get(push)?.saver.flush(), [push]);

  /** What a saver tells the screen that is open. */
  const screen = {
    show: (preferences: PushPreferences) => setState((current) => (current.status === "on" ? { ...current, preferences } : current)),
    fail: (failed: Partial<PushPreferences>) => {
      // The field goes back to showing the amount that is stored.
      if ("largeExpenseMin" in failed) setMinimum(undefined);
      showNotice("Não foi possível salvar a preferência. Tente de novo.", "error");
    },
  };

  useEffect(() => {
    let active = true;
    const settle = (next: State) => {
      if (active) setState(next);
    };
    // One limit for the whole opening, however many requests it takes.
    withLimit(async (signal) => {
      const done = (next: State) => {
        if (!signal.aborted) settle(next);
      };
      /** A save still on the way is what the screen shows: reading now would show the value before it. */
      const open = async (endpoint: string) => {
        const kept = savers.get(push);
        if (kept?.endpoint === endpoint && kept.saver.busy()) {
          kept.saver.watch(screen);
          return kept.saver.view();
        }
        savers.delete(push);
        return push.preferences(endpoint, signal);
      };
      const support = pushSupport(currentDevice());
      if (support !== "supported") return done({ status: support });
      if (Notification.permission === "denied") return done({ status: "denied" });
      if (preview) {
        const preferences = await open(demoEndpoint);
        return done(preferences && Notification.permission === "granted"
          ? { status: "on", endpoint: demoEndpoint, preferences }
          : { status: "off" });
      }
      const registration = await navigator.serviceWorker.getRegistration();
      const subscription = await registration?.pushManager.getSubscription();
      if (!subscription) return done({ status: (await push.publicKey()) ? "off" : "unavailable" });
      const preferences = await open(subscription.endpoint);
      if (preferences) return done({ status: "on", endpoint: subscription.endpoint, preferences });
      // Subscribed in the browser but not saved (e.g. another account): save it again.
      await push.save(subscriptionKeys(subscription), defaultPreferences, signal);
      done({ status: "on", endpoint: subscription.endpoint, preferences: defaultPreferences });
    }).catch((error) => settle({ status: !navigator.onLine ? "unavailable" : error instanceof TimeLimit ? "unanswered" : "off" }));
    return () => {
      active = false;
    };
  }, [push, preview, attempt]);

  async function run(task: () => Promise<void>, failure: string) {
    setBusy(true);
    try {
      await task();
    } catch (error) {
      showNotice(error instanceof Error && error.message ? error.message : failure, "error");
    } finally {
      setBusy(false);
    }
  }

  const activate = () => run(async () => {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      setState({ status: permission === "denied" ? "denied" : "off" });
      return;
    }
    if (preview) {
      await push.save({ endpoint: demoEndpoint, p256dh: "", auth: "" }, defaultPreferences);
      setState({ status: "on", endpoint: demoEndpoint, preferences: defaultPreferences });
      showNotice("Notificações ativadas neste aparelho.");
      return;
    }
    const publicKey = await push.publicKey();
    if (!publicKey) {
      setState({ status: "unavailable" });
      return;
    }
    const subscription = await subscribe(await workerRegistration(), publicKey);
    await push.save(subscriptionKeys(subscription), defaultPreferences);
    setState({ status: "on", endpoint: subscription.endpoint, preferences: defaultPreferences });
    showNotice("Notificações ativadas neste aparelho.");
  }, "Não foi possível ativar as notificações.");

  const deactivate = () => run(async () => {
    if (state.status !== "on") return;
    const registration = preview ? undefined : await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    await turnOff({
      unsubscribe: preview ? undefined : async () => (subscription ? subscription.unsubscribe() : true),
      remove: () => withLimit((signal) => push.remove(state.endpoint, signal)),
      off: () => {
        savers.get(push)?.saver.stop();
        savers.delete(push);
        setState({ status: "off" });
      },
    });
    showNotice("Notificações desativadas neste aparelho.");
  }, "Não foi possível desativar as notificações.");

  function change(changed: Partial<PushPreferences>, delay = 0) {
    if (state.status !== "on") return;
    const { endpoint, preferences } = state;
    let kept = savers.get(push);
    if (kept?.endpoint !== endpoint) {
      kept = {
        endpoint,
        saver: preferenceSaver({
          initial: preferences,
          // Changes the stored subscription only: a late request cannot bring a removed one back.
          save: (next, signal) => push.update(endpoint, next, signal),
          read: (signal) => push.preferences(endpoint, signal),
        }),
      };
      kept.saver.watch(screen);
      savers.set(push, kept);
    }
    kept.saver.change(changed, delay);
  }

  const device = (content: ReactNode) => (
    <section className="panel cfg-card">
      <h2>Neste aparelho</h2>
      {content}
    </section>
  );

  if (state.status === "loading") return device(<p>Verificando as notificações deste aparelho…</p>);
  if (state.status === "install") {
    return device(
      <p>
        No iPhone, os avisos no celular só funcionam com o Cintila na tela de início. No Safari, toque em{" "}
        <strong>Compartilhar → Adicionar à Tela de Início</strong>, abra pelo ícone e volte aqui.
      </p>,
    );
  }
  if (state.status === "unsupported") return device(<p>Este navegador não recebe notificações.</p>);
  if (state.status === "denied") {
    return device(
      <p>
        As notificações estão bloqueadas para o Cintila. Libere {apple
          ? <>em <strong>Ajustes → Notificações → Cintila</strong></>
          : "nas configurações do navegador"} e volte aqui.
      </p>,
    );
  }
  if (state.status === "unanswered") {
    return device(
      <>
        <p>Não foi possível verificar os avisos.</p>
        <button
          type="button"
          className="button"
          disabled={!online}
          onClick={() => {
            setState({ status: "loading" });
            setAttempt((n) => n + 1);
          }}
        >
          Tentar de novo
        </button>
      </>,
    );
  }
  if (state.status === "unavailable") {
    return device(
      <p>
        {online
          ? "O servidor ainda não está pronto para enviar notificações. Tente mais tarde."
          : "Sem conexão. Conecte-se à internet para ativar as notificações."}
      </p>,
    );
  }
  if (state.status !== "on") {
    return device(
      <>
        <p>
          Receba avisos de contas, faturas, gastos altos e orçamento no celular, mesmo com o app fechado. A lista do sininho
          continua funcionando sem isso.
        </p>
        <button type="button" className="button" disabled={busy || !online} onClick={() => void activate()}>
          {busy ? "Ativando…" : "Ativar notificações"}
        </button>
        {!online && <p>Conecte-se à internet para ativar.</p>}
      </>,
    );
  }
  return (
    <>
      <section className="panel cfg-card">
        <div className="cfg-device">
          <span><Icon name="smartphone" size={20} /></span>
          <div>
            <h2>Avisos neste aparelho</h2>
            <p>Ativados</p>
          </div>
        </div>
        <div className="cfg-two">
          <button
            type="button"
            className="button secondary"
            disabled={busy || !online}
            onClick={() => void run(async () => {
              await push.test(state.endpoint);
              showNotice("Notificação de teste enviada.");
            }, "Não foi possível enviar o teste.")}
          >
            Enviar teste
          </button>
          <button type="button" className="button secondary" disabled={busy || !online} onClick={() => void deactivate()}>
            Desativar
          </button>
        </div>
      </section>
      {groups.map(({ title, switches }) => (
        <fieldset className="panel cfg-switches" key={title} disabled={!online} aria-label={title}>
          <h2>{title}</h2>
          {switches.map(({ key, label, detail }) => (
            <Fragment key={key}>
              <label className="switch-row">
                <span>
                  <strong>{label}</strong>
                  <small>{detail}</small>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={state.preferences[key]}
                  onChange={(event) => change({ [key]: event.target.checked })}
                />
              </label>
              {key === "largeExpense" && state.preferences.largeExpense && (
                <div className="cfg-min">
                  <MoneyField
                    label="A partir de"
                    name="largeExpenseMin"
                    min={100}
                    value={minimum ?? state.preferences.largeExpenseMin}
                    onValueChange={(cents) => {
                      setMinimum(cents);
                      if (cents && cents >= 100) change({ largeExpenseMin: cents }, 800);
                    }}
                  />
                </div>
              )}
            </Fragment>
          ))}
        </fieldset>
      ))}
      {!online && <p className="cfg-hint">Sem conexão: as mudanças ficam disponíveis quando a internet voltar.</p>}
    </>
  );
}
