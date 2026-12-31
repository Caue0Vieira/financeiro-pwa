import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Account, Card, Dashboard } from "../../contracts";
import { addDays, shiftMonth, todayInSaoPaulo } from "../../date";
import MoneyField from "../components/MoneyField";
import { Field } from "../components/Field";
import { Select } from "../components/Select";
import { Icon, PageHeading, type IconName } from "../components/common";
import { Nix, type NixMood } from "../components/Nix";
import { findMerchant, inferCategory } from "../merchants";
import { cardLabel, dateLabel, money } from "../format";
import { staleLabel } from "../../investments/totals";
import {
  actionsGuide, assistantIntent, cancellationProposals, cancellationRequestFor, cancellationTarget, followUpMonth, isSubscriptionForecast, parsePurchaseQuestion, parseQuickEntry,
  proposalFromSimulation, proposalProblem, proposalsFrom, purchaseName, splitAnswer, subscriptionForecastInput,
  subscriptionForecastMonths, toMutations, visibleAnswer, type Proposal, type ProposedAction,
} from "../assistantActions";
import { describeSimulation, forecastSubscription, simulatePurchase, type PurchaseSimulation } from "../purchase";
import { allocationRequest, assistantFacts, assistantMonth, assistantTopic, contributionAllocation, contributionForecast, contributionRequest, fixedIncomeComparison, goalChangeRequest, investmentMovementRequest, movementLabel, normalizeRequest, plannedAllocation, portfolioMovementSummary, portfolioStress, riskLabel } from "../assistantContext";
import type { FinanceCommands } from "../types";
import { holdUpdate } from "../../update";
import { nixHistoryPrefix } from "../signOut";
import "./assistant.css";

const legacyStorageKey = nixHistoryPrefix;
const keptMessages = 30;
const sentHistory = 4;
const proposalLifetime = 15 * 60_000;
const withExpiration = (proposals: Proposal[]) => proposals.map((proposal) => ({
  ...proposal, expiresAt: proposal.expiresAt ?? Date.now() + proposalLifetime,
}));

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  simulation?: PurchaseSimulation;
  /** Card and item, for an explicit request to register the simulated purchase. */
  purchase?: { cardId?: string; name: string };
  proposals?: Proposal[];
  cancellationRequest?: string;
  subscriptionPrice?: NonNullable<ReturnType<typeof subscriptionForecastInput>>;
  awaitingSubscriptionPrice?: boolean;
  pendingGoalAmount?: number;
  contribution?: { amount?: number; original: string };
  pendingContribution?: string;
  failed?: boolean;
}

const suggestions: { text: string; prompt?: string }[] = [
  { text: "Simular uma compra", prompt: "Posso comprar uma TV de R$ 4.000 em 10x?" },
  { text: "Como estou de orçamento este mês?" },
  { text: "Quanto posso aportar este mês?" },
  { text: "Onde aportar R$ 1.000 seguindo meu plano?" },
  { text: "Anotar uma receita do mês que vem", prompt: "Mês que vem vou receber R$ 1.500 de freela, anota pra mim." },
  { text: "Quando termino de pagar as parcelas?" },
];

/** "dez/26" */
const shortMonth = (month: string) =>
  `${new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1)
    .toLocaleDateString("pt-BR", { month: "short" })
    .replace(".", "")}/${month.slice(2, 4)}`;
const months = (n: number | null) => (n === null ? "sem previsão" : n === 1 ? "1 mês" : `${n} meses`);

function loadMessages(storageKey: string): ChatMessage[] {
  try {
    localStorage.removeItem(legacyStorageKey);
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(saved) ? saved.filter((m) => m && typeof m.content === "string" && m.id).slice(-keptMessages)
      .map((message: ChatMessage) => ({
        ...message,
        proposals: message.proposals?.map((proposal) => proposal.status === "pending" &&
          (!proposal.expiresAt || proposal.expiresAt <= Date.now())
          ? { ...proposal, status: "discarded" } : proposal),
      })) : [];
  } catch {
    return [];
  }
}

function saveMessages(storageKey: string, messages: ChatMessage[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(messages.slice(-keptMessages)));
  } catch {
    // Private mode or full storage: the chat still works, it just isn't kept.
  }
}

type Props = {
  data: Dashboard;
  commands: Pick<FinanceCommands, "assistantHistoryScope" | "assistant" | "dashboard" | "expenseRecurrences" | "investmentMovements" | "investmentPlan" | "search" | "subscriptions" | "mutate" | "refresh">;
  showNotice: (message: string, kind?: "success" | "error") => void;
};

const cancellationLabel = {
  endRecurrence: { button: "Encerrar recorrência", done: "Encerramento salvo no app" },
  cancelDetected: { button: "Marcar como cancelada", done: "Assinatura marcada como cancelada no app" },
  removePlanned: { button: "Remover lançamento previsto", done: "Lançamento previsto removido" },
};

export default function Assistant({ data, commands, showNotice }: Props) {
  const cards = data.cards.filter((card) => !card.archived);
  const storageKey = `${legacyStorageKey}:${commands.assistantHistoryScope}`;
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadMessages(storageKey));
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState("");
  // The draft too: a suggested question fills the field without anyone typing.
  const working = busy || saving !== "" || draft.trim() !== "";
  useEffect(() => (working ? holdUpdate() : undefined), [working]);
  const savingRef = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  // Keyboard on phones: the visual viewport shrinks; keep the composer right above the keyboard.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const place = () => {
      const keyboard = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
      root.style.setProperty("--keyboard-offset", `${keyboard}px`);
      root.toggleAttribute("data-keyboard", keyboard > 80);
    };
    place();
    viewport.addEventListener("resize", place);
    viewport.addEventListener("scroll", place);
    return () => {
      viewport.removeEventListener("resize", place);
      viewport.removeEventListener("scroll", place);
      root.style.removeProperty("--keyboard-offset");
      root.removeAttribute("data-keyboard");
    };
  }, []);

  useEffect(() => {
    if (!busy) saveMessages(storageKey, messages);
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, busy, storageKey]);

  const update = (id: string, change: (message: ChatMessage) => ChatMessage) =>
    setMessages((list) => list.map((message) => (message.id === id ? change(message) : message)));

  async function send(question: string) {
    const text = question.trim();
    if (!text || busy) return;
    setDraft("");
    const today = todayInSaoPaulo();
    const month = today.slice(0, 7);
    const intent = assistantIntent(text);
    const previous = messages.at(-1);
    const latestQuestion = messages.findLast((message) => message.role === "user" && !followUpMonth(message.content, today))?.content;
    const monthReply = followUpMonth(text, today);
    const cancellation = cancellationRequestFor(text, today, previous?.cancellationRequest, latestQuestion);
    const userMessage = { id: crypto.randomUUID(), role: "user" as const, content: text };
    const reply = (content: string, details: Partial<ChatMessage> = {}) =>
      setMessages((list) => [...list, userMessage, { id: crypto.randomUUID(), role: "assistant", content, ...details,
        proposals: details.proposals ? withExpiration(details.proposals) : undefined }]);

    const goal = goalChangeRequest(text, data.targets) ??
      (previous?.pendingGoalAmount && /^[\p{L}\p{N} -]{1,50}[.!]?$/u.test(text)
        ? { amount: previous.pendingGoalAmount, candidates: data.targets.filter(({ name }) =>
            normalizeRequest(name) === normalizeRequest(text).replace(/[.!]$/, "")), name: text } : null);
    if (goal) {
      const [target] = goal.candidates;
      if (goal.candidates.length !== 1) {
        const names = data.targets.slice(0, 6).map(({ name }) => name).join(", ");
        reply(names ? "Qual meta você quer alterar? Você tem " + names + "." : "Você ainda não cadastrou uma meta.", {
          pendingGoalAmount: goal.amount,
        });
      } else if (target.amount === goal.amount) {
        reply(`A meta de ${target.name} já está em ${money(goal.amount)}.`);
      } else {
        reply("Confira o valor atual e o novo valor da meta.", { proposals: [{
          id: crypto.randomUUID(), status: "pending", expiresAt: Date.now() + proposalLifetime,
          action: { type: "changeGoal", goalId: target.id, description: target.name, before: target.amount, amount: goal.amount },
        }] });
      }
      return;
    }

    const investmentMovement = investmentMovementRequest(text, data.investments, today);
    if (investmentMovement) {
      const [asset] = investmentMovement.candidates;
      if (investmentMovement.candidates.length !== 1) {
        reply(investmentMovement.candidates.length ? "Mais de um investimento tem esse nome ou código. Use o nome completo da posição."
          : `Não encontrei “${investmentMovement.target}”. Informe o nome cadastrado ou o código do investimento.`);
      } else {
        reply("Confira a movimentação antes de registrar.", { proposals: [{
          id: crypto.randomUUID(), status: "pending",
          action: { type: "logInvestment", investmentId: asset.id, description: asset.name,
            amount: investmentMovement.amount, date: investmentMovement.date, kind: investmentMovement.kind },
        }] });
      }
      return;
    }
    if (intent === "create" && /\b(?:aporte|resgate|provento)\b/.test(normalizeRequest(text))) {
      reply("Para registrar na carteira, informe o tipo, o valor e o investimento. Por exemplo, “registra um aporte de R$ 250 em PETR4”.");
      return;
    }

    if (cancellation) {
      const { message: cancelRequest, month: requestedMonth } = cancellation;
      if (monthReply && previous?.proposals?.length) {
        update(previous.id, (message) => ({
          ...message,
          proposals: message.proposals?.map((proposal) => proposal.status === "pending" ? { ...proposal, status: "discarded" } : proposal),
        }));
      }
      const effectiveMonth = requestedMonth ?? month;
      const target = cancellationTarget(cancelRequest);
      if (!target.name || effectiveMonth < month) {
        reply(!target.name ? "Qual assinatura você quer encerrar? Pode informar o nome do serviço e o valor." : "Informe o mês atual ou um mês futuro para encerrar a recorrência.", { cancellationRequest: cancelRequest });
        return;
      }
      setBusy(true);
      try {
        const [rules, planned, detected] = await Promise.allSettled([
          commands.expenseRecurrences(effectiveMonth),
          commands.search({
            status: "planned", from: `${effectiveMonth}-01`,
            ...(requestedMonth && { to: addDays(`${shiftMonth(effectiveMonth, 1)}-01`, -1) }),
            ...(target.amount && { min: target.amount, max: target.amount }),
          }),
          effectiveMonth === month && commands.subscriptions ? commands.subscriptions.list() : Promise.resolve([]),
        ]);
        const proposals = cancellationProposals(cancelRequest, rules.status === "fulfilled" ? rules.value : [], {
          month: effectiveMonth,
          planned: planned.status === "fulfilled" ? planned.value : [],
          detected: detected.status === "fulfilled" ? detected.value : [],
          merchantName: (name) => findMerchant(name)?.name,
        });
        if (!proposals.length) {
          const failed = [rules, planned, detected].some((result) => result.status === "rejected");
          reply(failed ? "Não consegui consultar todos os registros. Tente de novo."
            : `Não encontrei “${target.name}”${target.amount ? ` por ${money(target.amount)}` : ""}${requestedMonth ? ` em ${shortMonth(effectiveMonth)}` : ""}. Confira o nome e o valor em Contas ou Assinaturas.`,
          { failed, cancellationRequest: cancelRequest });
        } else {
          reply(proposals.length === 1 ? "Confira o registro abaixo e confirme a alteração no app." : "Encontrei mais de um registro. Confira o nome, o tipo e o valor antes de confirmar.", { proposals, cancellationRequest: cancelRequest });
        }
      } catch {
        reply("Não consegui consultar seus registros. Tente de novo.", { failed: true, cancellationRequest: cancelRequest });
      } finally {
        setBusy(false);
      }
      return;
    }

    const priceReply = previous?.awaitingSubscriptionPrice && /^(?:(?:é|custa|seria)\s+)?(?:r\$\s*)?\d/i.test(text);
    const previousPrice = monthReply ? previous?.subscriptionPrice ?? (latestQuestion && isSubscriptionForecast(latestQuestion) ? subscriptionForecastInput(latestQuestion) : undefined) : undefined;
    if (priceReply || previousPrice || isSubscriptionForecast(text)) {
      const price = previousPrice ?? subscriptionForecastInput(text, Boolean(priceReply));
      if (!price) {
        reply("Qual é o valor da assinatura? Pode responder, por exemplo, “R$ 49,90 por mês” ou “R$ 499 por ano”.", { awaitingSubscriptionPrice: true });
        return;
      }
      setBusy(true);
      try {
        const requestedMonths = monthReply ? [monthReply] : subscriptionForecastMonths(priceReply ? latestQuestion ?? text : text, today);
        const forecastMonths = requestedMonths.length ? requestedMonths : [month];
        if (forecastMonths.length > 3) {
          reply("Para comparar os cenários, refaça a pergunta com até três meses e o valor da assinatura.", { subscriptionPrice: price });
          return;
        }
        const forecasts = await Promise.all(forecastMonths.map(async (forecastMonth) => {
          const current = data.month === forecastMonth ? data : await commands.dashboard(forecastMonth);
          return forecastSubscription(current, price.amount, price.cadence);
        }));
        const [forecast] = forecasts;
        const frequency = forecast.cadence === "monthly" ? "por mês" : "por ano";
        const scenarios = forecasts.map((scenario) => {
          const first = `Início em ${shortMonth(scenario.firstMonth)} · ${money(scenario.firstSurplus)} de sobra no mês.`;
          const next = `${shortMonth(scenario.nextMonth)}: ${money(scenario.nextSurplus)} de sobra no mês, estimada.`;
          const goal = scenario.monthlyGoal > 0
            ? `\nDepois de reservar ${money(scenario.monthlyGoal)} para sua meta mensal, a sobra seria ${money(scenario.firstSurplus - scenario.monthlyGoal)} em ${shortMonth(scenario.firstMonth)} e ${money(scenario.nextSurplus - scenario.monthlyGoal)} em ${shortMonth(scenario.nextMonth)}.`
            : "";
          return `${first}\n${next}${goal}`;
        });
        reply(`A assinatura de ${money(forecast.amount)} ${frequency} custaria ${money(forecast.yearlyCost)} em 12 meses.\n\n${scenarios.join("\n\n")}`, { subscriptionPrice: price });
      } catch {
        reply("Não consegui carregar seu orçamento para simular a assinatura. Tente de novo.", { failed: true });
      } finally {
        setBusy(false);
      }
      return;
    }

    if (monthReply && !previous?.contribution) {
      reply(`O que você quer consultar ou simular em ${shortMonth(monthReply)}?`);
      return;
    }
    const allocationAmount = allocationRequest(text);
    if (allocationAmount) {
      setBusy(true);
      try {
        const requestedMonth = assistantMonth(text, today);
        const [plan, current] = await Promise.all([
          commands.investmentPlan(), data.month === requestedMonth ? data : commands.dashboard(requestedMonth),
        ]);
        if (!plan) {
          reply("Defina seus percentuais em Investimentos → Plano de investimentos para eu simular a divisão por classe.");
        } else {
          const result = plannedAllocation(current, plan, allocationAmount);
          if (!result) {
            reply("Classifique suas posições em Investimentos para eu calcular quanto falta em cada classe.");
          } else {
            const percent = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });
            const reserve = contributionForecast(current, allocationAmount);
            const splits = result.map(({ label, cents, before, after, target }) =>
              `${label}: ${money(cents)} · ${percent.format(before)} → ${percent.format(after)} · meta ${target}%`).join("\n");
            reply(`Para aproximar a carteira das metas de “${plan.objective}”, uma divisão de ${money(allocationAmount)} seria:\n\n${splits}\n\n` +
              `Em ${shortMonth(requestedMonth)}, a sobra após o aporte e a meta mensal seria ${money(reserve.afterGoal)}.` +
              (reserve.afterGoal < 0 ? " O valor ultrapassa a sobra disponível depois da meta mensal." : ""));
          }
        }
      } catch {
        reply("Não consegui consultar o plano de investimentos ou o orçamento. Tente de novo.", { failed: true });
      } finally {
        setBusy(false);
      }
      return;
    }
    const contributionAmountReply = previous?.pendingContribution && /^(?:r\$\s*)?\d[\d.,]*(?:\s*(?:mil|k|reais))?\s*$/i.test(text);
    const contribution = monthReply && previous?.contribution
      ? { kind: "forecast" as const, month: monthReply, amount: previous.contribution.amount }
      : contributionRequest(contributionAmountReply
          ? previous.pendingContribution!.replace(/\b\d[\d.,]*\s*contos?\b/i, text)
          : text, today);
    const fixedIncome = fixedIncomeComparison(text);
    if (fixedIncome) {
      reply(`${money(fixedIncome.principal)} por ${months(fixedIncome.months)} com juros compostos e taxa anual fixa.\n\n` +
        fixedIncome.alternatives.map(({ percent, gross, earnings }) =>
          `${percent.toLocaleString("pt-BR")}% ao ano: ${money(gross)} no fim do período, com ${money(earnings)} de rendimento bruto.`
        ).join("\n\n") + "\n\nA comparação pressupõe o mesmo prazo para as duas alternativas, antes de impostos e taxas.");
      return;
    }
    const stress = portfolioStress(text, data);
    if (stress) {
      const stale = staleLabel(data.investments, money, dateLabel);
      reply(`Simulação sobre a carteira registrada de ${money(data.invested)}${stale ? ` (${stale})` : ""}:\n\n` +
        stress.map(({ rate, sign, change, balance }) => `${sign < 0 ? "Queda" : "Alta"} de ${rate.toLocaleString("pt-BR")}%: ${money(balance)} (${sign < 0 ? "" : "+"}${money(change)}).`).join("\n") +
        "\n\nOs cenários aplicam a mesma variação à carteira inteira, sem novos aportes, impostos ou taxas.");
      return;
    }
    if (contribution?.kind === "ambiguous") {
      reply("Qual é o valor em reais? Pode escrever, por exemplo, “R$ 1.000”.", { pendingContribution: text });
      return;
    }
    if (contribution) {
      setBusy(true);
      try {
        const current = data.month === contribution.month ? data : await commands.dashboard(contribution.month);
        const estimate = contributionForecast(current, contribution.amount);
        const intro = `Em ${shortMonth(contribution.month)}, a sobra do mês é ${money(estimate.surplus)}.`;
        const result = contribution.amount === undefined
          ? `O orçamento comporta até ${money(estimate.available)} para aporte, reservando ${money(estimate.goal)} para a meta mensal.`
          : `Um aporte de ${money(contribution.amount)} deixaria ${money(estimate.afterContribution)} de sobra. Depois de reservar ${money(estimate.goal)} para a meta mensal, restariam ${money(estimate.afterGoal)}.`;
        const original = monthReply && previous?.contribution ? previous.contribution.original : text;
        const allocation = contribution.amount === undefined ? null : contributionAllocation(original, current, contribution.amount);
        const percent = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });
        const impact = allocation ? `\n\nNa carteira registrada, ${allocation.label} passaria de ${percent.format(allocation.before)} para ${percent.format(allocation.after)}.${allocation.hasUnclassified ? " Parte da carteira ainda está sem classe." : ""}` : "";
        reply(`${intro} ${result}${impact}\n\nA projeção usa as receitas e contas registradas no Cintila.`, {
          contribution: { amount: contribution.amount, original },
        });
      } catch {
        reply("Não consegui consultar o orçamento desse mês. Tente de novo.", { failed: true });
      } finally {
        setBusy(false);
      }
      return;
    }
    if (intent === "create" && previous?.simulation && /^(?:cadastr[ae]|anot[ae]|registr[ae]|lanc[aeç])\s+(?:(?:essa|esta|a)\s+)?compra[.!]?$/i.test(text)) {
      const proposal = proposalFromSimulation(previous.simulation, previous.purchase?.cardId, previous.purchase?.name ?? "Compra", today);
      reply("Confira os dados e toque em Cadastrar.", { proposals: [proposal] });
      return;
    }
    // "gastei 45 no ifood ontem": understood here, no AI needed (also works offline and in the demo).
    const entry = parseQuickEntry(text, {
      cards, accounts: data.accounts, today, categorize: inferCategory,
      merchantName: (description) => findMerchant(description)?.name,
    });
    if (entry) {
      reply("Entendi assim. Confira os dados e toque em Cadastrar.", {
        proposals: [{ id: crypto.randomUUID(), action: entry, status: "pending" }],
      });
      return;
    }
    const purchase = intent === "create" ? null : parsePurchaseQuestion(text, cards);
    const simulation = purchase ? simulatePurchase(data, { ...purchase, today }) : undefined;
    const topics = assistantTopic(text, latestQuestion);
    const followUp = /^(?:e\b|esse\b|essa\b|quanto\b|por que\b|pq\b)/.test(normalizeRequest(text));
    const lastSimulation = followUp ? previous?.simulation : undefined;
    const history = followUp
      ? messages.filter((m) => m.content && !m.failed).slice(-sentHistory).map(({ role, content }) => ({ role, content }))
      : [];
    const answerId = crypto.randomUUID();
    setMessages((list) => [
      ...list,
      userMessage,
      {
        id: answerId, role: "assistant", content: "", simulation,
        purchase: purchase ? { cardId: purchase.cardId, name: purchaseName(text) } : undefined,
      },
    ]);
    if (!commands.assistant) {
      update(answerId, (m) => ({ ...m, content: "O Nix não está disponível nesta conta.", failed: true }));
      return;
    }
    setBusy(true);
    let raw = "";
    try {
      const requestedMonth = assistantMonth(text, today);
      const current = topics.length && requestedMonth !== data.month ? await commands.dashboard(requestedMonth) : data;
      const words = normalizeRequest(text);
      const watchlistRequest = /\b(?:lista de acompanhamento|minha lista|ativos que acompanho|watchlist)\b/.test(words);
      const plan = topics.includes("portfolio") || watchlistRequest
        ? await commands.investmentPlan().catch(() => null) : null;
      const portfolioActivity = topics.includes("portfolio") && /\b(?:rendiment\w*|rentabilidade|proventos?|resgates?|movimentac\w*)\b/.test(words)
        ? await commands.investmentMovements(requestedMonth + "-01", addDays(shiftMonth(requestedMonth, 1) + "-01", -1))
          .then((movements) => {
            const valuationSeries = current.valuations.filter(({ date }) => date.startsWith(requestedMonth));
            const performance = movements.length ? portfolioMovementSummary(valuationSeries, movements) : null;
            const details = movements.slice(0, 8).map((item) =>
              `${item.date} ${movementLabel[item.kind]} ${money(item.amount)}`).join(", ");
            return [
              details ? "Movimentações registradas no mês: " + details : "Sem movimentações da carteira registradas no mês.",
              performance ? `Resultado estimado de ${performance.from} a ${performance.to}: ${money(performance.result)} após fluxo líquido registrado de ${money(performance.cashIn)}. Depende de avaliações e movimentações completas.` : "",
            ].filter(Boolean).join("\n");
          }).catch(() => "O histórico de movimentações da carteira está indisponível.") : "";
      const context = [
        intent === "create" ? actionsGuide(today, cards) : "",
        assistantFacts(current, topics),
        portfolioActivity,
        plan ? `Plano do usuário: objetivo ${plan.objective}; horizonte ${plan.horizonMonths} meses; tolerância ${riskLabel[plan.risk]}; metas ${plan.allocation.stock}% ações, ${plan.allocation.fund}% fundos, ${plan.allocation.fixed_income}% renda fixa.` : "",
        simulation ? describeSimulation(simulation) : lastSimulation ? describeSimulation(lastSimulation) : "",
      ].filter(Boolean).join("\n");
      await commands.assistant.ask(text, context, history, (chunk) => {
        raw += chunk;
        update(answerId, (m) => ({ ...m, content: visibleAnswer(raw) }));
      }, { proposal: intent === "create", marketSymbols: watchlistRequest ? plan?.watchlist.slice(0, 3) : undefined });
      const { text: shown, raw: actions } = splitAnswer(raw);
      const proposals = intent === "create" ? withExpiration(proposalsFrom(actions, { cards, today, accounts: data.accounts })) : [];
      update(answerId, (m) => ({ ...m, content: shown, proposals: proposals.length ? proposals : undefined }));
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "O Nix não respondeu.";
      update(answerId, (m) => ({ ...m, content: m.content || message, failed: !m.content }));
    } finally {
      setBusy(false);
    }
  }

  function editProposal(messageId: string, proposalId: string, change: Partial<ProposedAction>) {
    update(messageId, (m) => ({
      ...m,
      proposals: m.proposals?.map((p) => (p.id === proposalId && !p.submitted ? { ...p, action: { ...p.action, ...change } as ProposedAction } : p)),
    }));
  }

  async function confirm(messageId: string, proposal: Proposal) {
    if (savingRef.current || proposal.status !== "pending" || proposalProblem(proposal.action)) return;
    if (!proposal.expiresAt || Date.now() >= proposal.expiresAt) {
      showNotice("A proposta expirou. Peça ao Nix uma nova proposta.", "error");
      update(messageId, (m) => ({
        ...m, proposals: m.proposals?.map((p) => p.id === proposal.id ? { ...p, status: "discarded" } : p),
      }));
      return;
    }
    savingRef.current = true;
    setSaving(proposal.id);
    update(messageId, (m) => ({
      ...m, proposals: m.proposals?.map((p) => p.id === proposal.id ? { ...p, submitted: true } : p),
    }));
    const action = proposal.action;
    const change = action.type === "endRecurrence" || action.type === "cancelDetected" || action.type === "removePlanned"
      ? cancellationLabel[action.type] : undefined;
    try {
      const today = todayInSaoPaulo();
      if (action.type === "cancelDetected") {
        if (!commands.subscriptions) throw new Error("A lista de assinaturas não está disponível.");
        const current = (await commands.subscriptions.list()).find((item) => item.key === action.key);
        if (!current || current.name !== action.description || current.amount !== action.amount || current.cadence !== action.cadence)
          throw new Error("A assinatura mudou. Peça ao Nix uma nova proposta.");
        await commands.subscriptions.decide(action.key, "cancelled");
      } else {
        if (action.type === "endRecurrence" && action.effectiveMonth && action.effectiveMonth < today.slice(0, 7))
          throw new Error("O mês deste pedido já passou. Peça o encerramento novamente.");
        for (const mutation of toMutations(action, today, cards, proposal.id)) await commands.mutate(mutation);
      }
      update(messageId, (m) => ({
        ...m,
        proposals: m.proposals?.map((p) => (p.id === proposal.id ? { ...p, status: "saved" } : p)),
      }));
      showNotice(change ? `${change.done}.` : action.type === "changeGoal" ? "Meta atualizada." : "Cadastrado.");
      await commands.refresh().catch(() => undefined);
    } catch (failure) {
      showNotice(failure instanceof Error ? failure.message : change ? "Não foi possível salvar a alteração." : "Não foi possível cadastrar.", "error");
    } finally {
      savingRef.current = false;
      setSaving("");
    }
  }

  function clear() {
    setMessages([]);
    saveMessages(storageKey, []);
  }

  return (
    <div className="assistant-page">
      <PageHeading
        title="Nix"
        action={
          messages.length ? (
            <button className="button secondary assistant-clear" type="button" onClick={clear} disabled={busy}>
              Limpar
            </button>
          ) : undefined
        }
      />

      <section className="assistant-thread" aria-label="Conversa com o Nix" aria-live="polite">
        {!messages.length && (
          <div className="assistant-welcome">
            <Nix animated className="assistant-hero" />
            <h2>Oi, eu sou o Nix</h2>
            <p>
              Seu dragãozinho das finanças. Pergunte se uma compra cabe no orçamento, como está o mês ou peça para
              anotar receitas, contas e parcelas. Eu proponho e você confirma antes de cadastrar.
            </p>
            <div className="assistant-suggestions">
              {suggestions.map(({ text, prompt }) => (
                <button
                  key={text}
                  type="button"
                  onClick={() => {
                    if (prompt) {
                      setDraft(prompt);
                      input.current?.focus();
                    } else void send(text);
                  }}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((message, index) => (
          <div key={message.id} className={`assistant-turn ${message.role}`}>
            {message.simulation && <SimulationCard simulation={message.simulation} />}
            {(message.content || (busy && index === messages.length - 1)) && (
              <div className="assistant-reply">
                {message.role === "assistant" && <Nix mood={moodOf(message)} animated={index === messages.length - 1} className="assistant-face" />}
                <p className={`assistant-message ${message.role}${message.failed ? " failed" : ""}`}>
                  {message.content || <span className="assistant-typing" aria-label="Escrevendo">•••</span>}
                </p>
              </div>
            )}
            {message.proposals?.map((proposal) => (
              <ProposalCard
                key={proposal.id}
                proposal={proposal}
                cards={cards}
                accounts={data.accounts}
                saving={saving === proposal.id}
                onChange={(change) => editProposal(message.id, proposal.id, change)}
                onConfirm={() => void confirm(message.id, proposal)}
                onDiscard={() =>
                  update(message.id, (m) => ({
                    ...m,
                    proposals: m.proposals?.map((p) => (p.id === proposal.id ? { ...p, status: "discarded" } : p)),
                  }))
                }
              />
            ))}
          </div>
        ))}
        <div ref={end} />
      </section>

      <form
        className="assistant-composer"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void send(draft);
        }}
      >
        <textarea
          ref={input}
          rows={1}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send(draft);
            }
          }}
          placeholder="Pergunte ou peça para anotar algo"
          aria-label="Mensagem"
          maxLength={600}
        />
        <button className="assistant-send" type="submit" disabled={busy || !draft.trim()} aria-label="Enviar">
          <Icon name="send" size={19} />
        </button>
      </form>
      <small className="assistant-note">Análise automática dos seus dados, não é aconselhamento financeiro.</small>
    </div>
  );
}

/** Nix's face for an answer: worried when the purchase does not fit, celebrating when the savings goal holds. */
function moodOf(message: ChatMessage): NixMood {
  if (message.failed) return "alerta";
  if (message.proposals?.some((p) => p.status === "saved")) return "feliz";
  const simulation = message.simulation;
  if (!simulation) return "normal";
  if (simulation.negativeMonths.length || simulation.fitsLimit === false) return "alerta";
  if (simulation.monthlyGoal > 0 && !simulation.monthsBelowGoal.length) return "meta";
  return "normal";
}

function SimulationCard({ simulation }: { simulation: PurchaseSimulation }) {
  const peak = Math.max(1, ...simulation.months.map((m) => Math.max(Math.abs(m.surplus), Math.abs(m.after))));
  return (
    <section className="assistant-card assistant-simulation" aria-label="Simulação da compra">
      <header>
        <Icon name="shopping" size={17} />
        <strong>
          {money(simulation.total)}
          {simulation.count > 1 ? ` em ${simulation.count}x de ${money(simulation.installment)}` : " à vista"}
        </strong>
        {simulation.cardName && <small>{cardLabel(simulation.cardName)}</small>}
      </header>
      <div className="assistant-stats">
        <div className={simulation.tightest.after < 0 ? "negative" : ""}>
          <span>Mês mais apertado</span>
          <strong>{money(simulation.tightest.after)}</strong>
          <small>{shortMonth(simulation.tightest.month)}</small>
        </div>
        <div className={simulation.negativeMonths.length ? "negative" : ""}>
          <span>No vermelho</span>
          <strong>{simulation.negativeMonths.length}</strong>
          <small>de {simulation.count} {simulation.count === 1 ? "mês" : "meses"}</small>
        </div>
        {simulation.monthlyGoal > 0 && (
          <div className={simulation.monthsBelowGoal.length ? "warning" : ""}>
            <span>Meta de economia</span>
            <strong>{simulation.count - simulation.monthsBelowGoal.length}/{simulation.count}</strong>
            <small>meses atingida</small>
          </div>
        )}
        {simulation.fitsLimit !== null && (
          <div className={simulation.fitsLimit ? "" : "negative"}>
            <span>Limite</span>
            <strong>{simulation.fitsLimit ? "Cabe" : "Não cabe"}</strong>
            <small>{money(simulation.availableLimit ?? 0)} livres</small>
          </div>
        )}
      </div>
      <ol className="assistant-months" aria-label="Sobra mês a mês com a compra">
        {simulation.months.map((m) => (
          <li key={m.month}>
            <span className="assistant-month">{shortMonth(m.month)}</span>
            <span className="assistant-bar" aria-hidden="true">
              <span className="before" style={{ width: `${(Math.max(0, m.surplus) / peak) * 100}%` }} />
              <span className={m.after < 0 ? "after negative" : "after"} style={{ width: `${(Math.abs(m.after) / peak) * 100}%` }} />
            </span>
            <span className={m.after < 0 ? "assistant-value negative" : "assistant-value"}>{money(m.after)}</span>
          </li>
        ))}
      </ol>
      {simulation.targets.some((t) => t.remaining > 0) && (
        <ul className="assistant-targets" aria-label="Efeito nas metas">
          {simulation.targets.filter((t) => t.remaining > 0).map((t) => (
            <li key={t.name}>
              <strong>{t.name}</strong> {months(t.monthsBefore)} → {months(t.monthsAfter)}
            </li>
          ))}
        </ul>
      )}
      <small className="assistant-legend">
        Sobra de cada mês com a compra; o trecho apagado é o que a parcela consome.
      </small>
    </section>
  );
}

const proposalTitle: Record<string, string> = {
  entryexpense: "Gasto",
  entryincome: "Recebimento",
  income: "Receita prevista",
  expense: "Conta prevista",
  installments: "Compra parcelada",
  recurringincome: "Receita mensal",
  recurringexpense: "Conta mensal",
};

function proposalIcon(action: ProposedAction): IconName {
  if (action.type === "changeGoal" || action.type === "logInvestment") return "piggy";
  if (action.type === "installments") return "card";
  if (action.type === "recurring") return "repeat";
  if (action.type === "endRecurrence" || action.type === "cancelDetected" || action.type === "removePlanned") return "close";
  return action.flow === "income" ? "arrowDown" : "receipt";
}

function ProposalCard({
  proposal,
  cards,
  accounts,
  saving,
  onChange,
  onConfirm,
  onDiscard,
}: {
  proposal: Proposal;
  cards: Card[];
  accounts: Account[];
  saving: boolean;
  onChange: (change: Partial<ProposedAction>) => void;
  onConfirm: () => void;
  onDiscard: () => void;
}) {
  const { action, status } = proposal;
  if (action.type === "logInvestment") {
    if (status !== "pending") return <p className={`assistant-card assistant-proposal-done ${status}`}>
      {status === "saved" ? "Movimentação registrada" : "Proposta descartada"} · {action.description}
    </p>;
    return <section className="assistant-card assistant-proposal" aria-label="Movimentação de investimento">
      <header><Icon name="piggy" size={17} /><strong>{action.description}</strong></header>
      <p>{movementLabel[action.kind]} de {money(action.amount)} em {dateLabel(action.date)}.</p>
      <p>A movimentação entra no histórico. O saldo atual é atualizado pela próxima avaliação registrada.</p>
      <div className="assistant-proposal-actions">
        <button type="button" className="button secondary" disabled={saving} onClick={onDiscard}>Descartar</button>
        <button type="button" className="button" disabled={saving} onClick={onConfirm}>Confirmar registro</button>
      </div>
    </section>;
  }
  if (action.type === "changeGoal") {
    if (status !== "pending") {
      return <p className={`assistant-card assistant-proposal-done ${status}`}>
        {status === "saved" ? "Meta atualizada" : "Proposta descartada"} · {action.description}
      </p>;
    }
    return <section className="assistant-card assistant-proposal" aria-label="Alteração de meta">
      <header><Icon name="piggy" size={17} /><strong>{action.description}</strong></header>
      <p>Valor atual {money(action.before)} · Novo valor {money(action.amount)}</p>
      <div className="assistant-proposal-actions">
        <button type="button" className="button secondary" onClick={onDiscard} disabled={saving}>Descartar</button>
        <button type="button" className="button" onClick={onConfirm} disabled={saving}>Confirmar alteração</button>
      </div>
    </section>;
  }
  if (action.type === "endRecurrence" || action.type === "cancelDetected" || action.type === "removePlanned") {
    const label = cancellationLabel[action.type];
    if (status !== "pending") {
      return (
        <p className={`assistant-card assistant-proposal-done ${status}`}>
          <Icon name={status === "saved" ? "check" : "close"} size={16} />
          {status === "saved" ? label.done : "Pedido descartado"} · {action.description}
        </p>
      );
    }
    const info = action.type === "endRecurrence"
      ? `${money(action.amount)}/mês · recorrência desde ${shortMonth(action.startMonth)}`
      : action.type === "removePlanned" ? `${money(action.amount)} · previsto para ${dateLabel(action.date)}`
      : `${money(action.amount)}/${action.cadence === "monthly" ? "mês" : "ano"} · detectada no extrato`;
    const explanation = action.type === "endRecurrence"
      ? `A recorrência para a partir de ${action.effectiveMonth ? shortMonth(action.effectiveMonth) : "hoje"}. Cobranças já registradas ficam no histórico.`
      : action.type === "removePlanned" ? "Este lançamento previsto será retirado de Contas."
      : "A assinatura sai do total no app. O cancelamento no serviço é feito com o fornecedor.";
    return (
      <section className="assistant-card assistant-proposal" aria-label={`${label.button} · ${action.description}`}>
        <header>
          <Icon name="repeat" size={17} />
          <strong>{action.description}</strong>
          <small>{info}</small>
        </header>
        <p>{explanation}</p>
        <div className="assistant-proposal-actions">
          <button type="button" className="button secondary" onClick={onDiscard} disabled={saving}>Descartar</button>
          <button type="button" className="button" onClick={onConfirm} disabled={saving}>{saving ? "Salvando…" : label.button}</button>
        </div>
      </section>
    );
  }
  const title = action.type === "installments" ? proposalTitle.installments
    : proposalTitle[`${action.type === "once" ? "" : action.type}${action.flow}`];
  const amount = action.type === "installments" ? action.total : action.amount;
  if (status !== "pending") {
    return (
      <p className={`assistant-card assistant-proposal-done ${status}`}>
        <Icon name={status === "saved" ? "check" : "close"} size={16} />
        {status === "saved" ? "Cadastrado" : "Descartado"}: {title.toLowerCase()} {action.description} · {money(amount)}
      </p>
    );
  }
  const problem = proposalProblem(action);
  return (
    <form
      className="assistant-card assistant-proposal"
      aria-label={`Confirmar ${title}`}
      onSubmit={(event) => {
        event.preventDefault();
        onConfirm();
      }}
    >
      <header>
        <Icon name={proposalIcon(action)} size={17} />
        <strong>{title}</strong>
        <small>confira e confirme</small>
      </header>
      <div className="assistant-proposal-fields">
        <Field label="Descrição" value={action.description} onChange={(event) => onChange({ description: event.target.value })} maxLength={80} />
        <MoneyField
          label={action.type === "installments" ? "Valor total" : "Valor"}
          name={`valor-${proposal.id}`}
          value={amount}
          onValueChange={(cents) => onChange(action.type === "installments" ? { total: cents ?? 0 } : { amount: cents ?? 0 })}
        />
        {(action.type === "once" || action.type === "entry") && (
          <Field label="Data" type="date" value={action.date} onChange={(event) => onChange({ date: event.target.value })} />
        )}
        {action.type === "entry" && (
          <>
            <Field label="Categoria" value={action.category} onChange={(event) => onChange({ category: event.target.value })} maxLength={40} />
            <Field label={action.flow === "income" ? "Entrou em" : "Pago com"}>
              <Select value={action.payWith} onChange={(event) => onChange({ payWith: event.target.value })}>
                <option value="">Sem conta definida</option>
                {action.flow === "expense" && cards.map((card) => <option key={card.id} value={`card:${card.id}`}>{cardLabel(card.name)}</option>)}
                {accounts.map((account) => <option key={account.id} value={`account:${account.id}`}>{account.name}</option>)}
              </Select>
            </Field>
          </>
        )}
        {action.type === "recurring" && (
          <>
            <Field label="Todo dia" type="number" min={1} max={31} value={action.day} onChange={(event) => onChange({ day: Number(event.target.value) })} />
            <Field label="A partir de" type="month" value={action.startMonth} onChange={(event) => onChange({ startMonth: event.target.value })} />
          </>
        )}
        {action.type === "installments" && (
          <>
            <Field label="Parcelas">
              <Select value={action.count} onChange={(event) => onChange({ count: Number(event.target.value) })}>
                {Array.from({ length: 47 }, (_, i) => i + 2).map((n) => (
                  <option key={n} value={n}>{n}x de {money(Math.floor(action.total / n))}</option>
                ))}
              </Select>
            </Field>
            <Field label="Pagar com">
              <Select
                value={action.payWith === "account" ? "account" : action.cardId}
                onChange={(event) =>
                  onChange(event.target.value === "account" ? { payWith: "account", cardId: "" } : { payWith: "card", cardId: event.target.value })
                }
              >
                {action.payWith === "card" && !action.cardId && <option value="">Escolha o cartão</option>}
                {cards.map((card) => <option key={card.id} value={card.id}>{cardLabel(card.name)}</option>)}
                <option value="account">Boleto ou carnê</option>
              </Select>
            </Field>
            <Field label={action.payWith === "card" ? "Primeira fatura" : "Primeira parcela"} type="month" value={action.firstMonth} onChange={(event) => onChange({ firstMonth: event.target.value })} />
          </>
        )}
      </div>
      {problem && <p className="assistant-problem">{problem}</p>}
      <div className="assistant-proposal-actions">
        <button type="button" className="button secondary" onClick={onDiscard} disabled={saving}>Descartar</button>
        <button type="submit" className="button" disabled={saving || Boolean(problem)}>{saving ? "Cadastrando…" : "Cadastrar"}</button>
      </div>
    </form>
  );
}
