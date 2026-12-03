import type { Account, Action, Card, Dashboard, DetectedSubscription, Entry, InvestmentMovement, Recurrence } from "../contracts.ts";
import { addDays, dateInMonth, invoiceMonthOf, shiftMonth } from "../date.ts";
import { chargeInvoiceMonth } from "../recurring.ts";
import type { PaymentMode, PurchaseInput, PurchaseSimulation } from "./purchase.ts";

/**
 * What the assistant can turn into records. The AI only proposes (a ```acoes block at the end of
 * its answer); the app validates it here and shows a confirmation card. Nothing is saved until the
 * user taps "Cadastrar", and then it goes through the same mutate() the screens use.
 */

export type Flow = "income" | "expense";

export type CancellationAction =
  | { type: "endRecurrence"; ruleId: string; description: string; amount: number; startMonth: string; endMonth?: string; effectiveMonth?: string }
  | { type: "cancelDetected"; key: string; description: string; amount: number; cadence: DetectedSubscription["cadence"] }
  | { type: "removePlanned"; entryId: string; description: string; amount: number; date: string };

export type ProposedAction =
  | CancellationAction
  | { type: "changeGoal"; goalId: string; description: string; before: number; amount: number }
  | { type: "logInvestment"; investmentId: string; description: string; amount: number; date: string; kind: InvestmentMovement["kind"] }
  | { type: "once"; flow: Flow; description: string; amount: number; date: string; category: string }
  | {
      type: "installments";
      description: string;
      total: number;
      count: number;
      payWith: "card" | "account";
      /** Empty when the card still has to be picked. */
      cardId: string;
      firstMonth: string;
      category: string;
    }
  | { type: "recurring"; flow: Flow; description: string; amount: number; day: number; startMonth: string; category: string }
  /** Something already spent or received ("gastei 45 no ifood ontem"): a confirmed entry. */
  | {
      type: "entry";
      flow: Flow;
      description: string;
      amount: number;
      date: string;
      category: string;
      /** "card:<id>", "account:<id>" or "" (neither). */
      payWith: string;
    };

export interface Proposal {
  id: string;
  action: ProposedAction;
  status: "pending" | "saved" | "discarded";
  expiresAt?: number;
  submitted?: boolean;
}

const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const maxCents = 100_000_000_00;
const maxActions = 3;

export function assistantIntent(message: string) {
  const words = fold(message);
  const informational = /\b(?:so|apenas|somente)\s+(?:(?:(?:quero|queria|gostaria de|(?:pra|para)(?: eu)?)\s+)?(?:saber|entender|perguntar|consultar|confirmar se|ver se)|uma duvida)\b/
    .test(words) || /\?\s*(?:como|por que|onde|o que|qual|e possivel)\b/.test(words);
  if (informational && /\b(?:cancel\w*|remov\w*|exclu\w*|encerr\w*|apag\w*|delet\w*|tir\w*)\b/.test(words)) return "question";
  if (/\b(se eu|e se|assinasse|comprasse|cancelasse|cancelaria|contratasse|hipotetic\w*|simul\w*|previsao|proje[cç]\w*|estim\w*|quanto|sobraria|caberia|vale a pena|cabe no|posso (?:gastar|comprar|assinar))\b/.test(words)) return "forecast";
  if (/\bnao\s+(?:(?:quero|precisa|deve|vou)\s+)?(?:cancele?|cancelar|apague|apagar|remova|remover|exclua|excluir|encerre|encerrar|cadastre|cadastrar|registre|registrar|lance|lancar|anote|anotar)\b/.test(words)) return "question";
  if (/^(?:por favor[, ]+)?(?:(?:eu\s+)?(?:quero|preciso|gostaria de|pode|poderia|voce pode|voce poderia|da para)\s+)?(?:cancela|cancele|cancelar|remove|remova|remover|exclui|exclua|excluir|encerra|encerre|encerrar|apaga|apague|apagar|deleta|delete|deletar|tira|tire|tirar)\b/.test(words.trim())) return "cancel";
  if (/\b(cadastr[ae]|cadastrar|anot[ae]|anotar|registr[ae]|registrar|lanc[ae]|lancar|adicion[ae]|adicionar)\b/.test(words)) return "create";
  return "question";
}

export function isSubscriptionForecast(message: string) {
  return assistantIntent(message) === "forecast" && /\b(assinatura[s]?|assin[aeo]\w*|mensalidade[s]?|por mes|ao mes|mensal|mensais|todo mes)\b/.test(fold(message));
}

const numberPattern = String.raw`(\d{1,3}(?:\.\d{3})+|\d+)(?:[,.]\d{1,2})?(?:\s*(?:mil|k))?`;
const cancellationPrice = new RegExp(String.raw`(?:\b(?:de|por|no valor de)\s+(?:r\$\s*)?|r\$\s*)(${numberPattern})(?:\s+(?:reais|por mes|mensais))*(?=\s*[.!?]*$)`);
const nameWords = (value: string) => fold(value).replace(/[^a-z0-9]+/g, " ").trim();
const containsName = (text: string, name: string) => Boolean(name) && ` ${text} `.includes(` ${name} `);

export function cancellationTarget(message: string) {
  const words = fold(message).replace(/\s+(?:que eu|por favor|pra mim|para mim)\b.*$/, "");
  const amount = parseMoney(words.match(cancellationPrice)?.[1]);
  const name = nameWords(words.replace(cancellationPrice, " "))
    .replace(/^.*?\b(?:cancel\w*|remov\w*|exclu\w*|encerr\w*|apaga\w*|deleta\w*|tira\w*)\s*/, "")
    .replace(/^(?:(?:a|o|minha|meu|essa|esse|esta|este|assinatura|mensalidade|conta|plano|cobranca|d[aeo])(?: |$))+/, "")
    .trim();
  return { name, amount };
}

export function cancellationProposals(
  message: string, rules: readonly Recurrence[],
  options: { month?: string; detected?: readonly DetectedSubscription[]; planned?: readonly Entry[]; merchantName?: (name: string) => string | undefined } = {},
): Proposal[] {
  const { name, amount } = cancellationTarget(message);
  if (!name) return [];
  const requestedMerchant = options.merchantName?.(name);
  const matches = (description: string, value: number) => {
    if (amount !== undefined && amount !== Math.abs(value)) return false;
    const label = nameWords(description).replace(/^(?:assinatura|mensalidade|plano) (?:d[aeo] )?/, "");
    if (containsName(label, name)) return true;
    return Boolean(requestedMerchant && !name.includes(" ") && options.merchantName?.(description) === requestedMerchant);
  };
  const actions: CancellationAction[] = [
    ...rules.filter((rule) => matches(rule.description, rule.amount)).map((rule): CancellationAction => ({
      type: "endRecurrence", ruleId: rule.id, description: rule.description, amount: Math.abs(rule.amount),
      startMonth: rule.startMonth, endMonth: rule.endMonth, effectiveMonth: options.month,
    })),
    ...(options.planned ?? []).filter((item) => item.status === "planned" && item.source === "manual" &&
      item.kind === "expense" && !item.recurrenceId && !item.installmentCount && matches(item.description, item.amount))
      .map((item): CancellationAction => ({
        type: "removePlanned", entryId: item.id, description: item.description, amount: Math.abs(item.amount), date: item.date,
      })),
    ...(options.detected ?? []).filter((item) => (item.status === "confirmed" || item.status === "suggested") &&
      matches(item.name, item.amount)).map((item): CancellationAction => ({
      type: "cancelDetected", key: item.key, description: item.name, amount: item.amount, cadence: item.cadence,
    })),
  ];
  return actions.map((action) => ({ id: crypto.randomUUID(), status: "pending", action }));
}

const monthNames = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const monthMention = new RegExp(
  String.raw`\b(?:(?:em|para|a partir de)\s+(?:${monthNames.join("|").replace("marco", "mar[cç]o")})(?:\s+(?:de\s+)?\d{4})?|(?:no\s+)?(?:m[eê]s que vem|pr[oó]ximo m[eê]s)|(?:neste|nesse|este) m[eê]s)\b`,
  "i",
);
const alternateMonth = new RegExp(String.raw`^\s*(?:,\s*(?:(?:ou|e)\s+)?|(?:ou|e)\s+)(?:em\s+)?((?:${monthNames.join("|").replace("marco", "mar[cç]o")})(?:\s+(?:de\s+)?\d{4})?)\b`, "i");

export function subscriptionForecastMonths(message: string, today: string) {
  const months = new Set<string>();
  for (const match of message.matchAll(new RegExp(monthMention, "gi"))) {
    const month = followUpMonth(match[0], today);
    if (month) months.add(month);
    let tail = message.slice(match.index + match[0].length);
    for (let alternate = alternateMonth.exec(tail); alternate; alternate = alternateMonth.exec(tail)) {
      const next = followUpMonth(alternate[1], today);
      if (next) months.add(next);
      tail = tail.slice(alternate[0].length);
    }
  }
  return [...months];
}

export function followUpMonth(message: string, today: string) {
  const words = fold(message).trim().replace(/[.!?]+$/, "").replace(/^e\s+/, "");
  const current = today.slice(0, 7);
  if (/^(?:no )?(?:mes que vem|proximo mes)$/.test(words)) return shiftMonth(current, 1);
  if (/^(?:neste|nesse|este) mes$/.test(words)) return current;
  const match = words.match(/^(?:(?:em|para|a partir de)\s+)?([a-z]+)(?:\s+(?:de\s+)?(\d{4}))?$/);
  const index = match ? monthNames.indexOf(match[1]) : -1;
  if (index < 0 || !match) return undefined;
  const year = match[2] ?? String(Number(today.slice(0, 4)) + Number(index + 1 < Number(today.slice(5, 7))));
  return `${year}-${String(index + 1).padStart(2, "0")}`;
}

export function mentionedMonth(message: string, today: string) {
  const match = monthMention.exec(message);
  if (!match) return { month: undefined, message };
  const month = followUpMonth(match[0], today);
  const before = message.slice(0, match.index);
  const after = message.slice(match.index + match[0].length).replace(/^[,\s]+/, "");
  const remaining = [before.replace(/[,\s]+$/, ""), /^[.!?]*$/.test(after) ? "" : after].filter(Boolean).join(" ");
  return { month, message: remaining };
}

export function cancellationRequestFor(message: string, today: string, previousRequest?: string, latestQuestion?: string) {
  const monthReply = followUpMonth(message, today);
  if (monthReply) {
    const request = previousRequest ?? (latestQuestion && assistantIntent(latestQuestion) === "cancel" ? latestQuestion : undefined);
    if (request) return { message: request, month: monthReply };
  }
  if (assistantIntent(message) !== "cancel") return undefined;
  return mentionedMonth(message.trim(), today);
}

export function subscriptionForecastInput(message: string, awaitingPrice = false) {
  const words = fold(message);
  const cadence = /\b(anua(?:l|is)|por ano|ao ano|todo ano)\b|\/\s*ano\b/.test(words) ? "annual" : "monthly";
  const stated = words.match(new RegExp(String.raw`r\$\s*${numberPattern}\b`))
    ?? words.match(new RegExp(String.raw`\b${numberPattern}\s*(?:reais\b|/\s*(?:mes|ano)\b|\s+(?:(?:por|ao|todo)\s+(?:mes|ano)|mensa(?:l|is)|anua(?:l|is))\b)`))
    ?? words.match(new RegExp(String.raw`\b(?:de|por|custa|custasse)\s+${numberPattern}\b(?![.,]\d|\s+(?:dias?|semanas?|m[eê]s(?:es)?|anos?|parcelas?|vezes)\b)`))
    ?? (awaitingPrice ? words.match(new RegExp(String.raw`^(?:(?:e|custa|seria)\s+)?${numberPattern}\s*[.!]?$`)) : null);
  if (!stated) return null;
  const amount = parseMoney(stated[0]);
  return amount && amount <= maxCents ? { amount, cadence } as const : null;
}

/** "R$ 4.000,00", "4000", "1.500,5", "4 mil", "4k", or a number in reais from the AI → cents. */
export function parseMoney(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? Math.round(value * 100) : undefined;
  if (typeof value !== "string") return undefined;
  const match = fold(value).match(/(\d{1,3}(?:\.\d{3})+|\d+)(?:[,.](\d{1,2}))?\s*(mil|k)?\b/);
  if (!match) return undefined;
  const reais = Number(match[1].replace(/\./g, "")) + (match[2] ? Number(match[2].padEnd(2, "0")) / 100 : 0);
  const cents = Math.round(reais * (match[3] ? 1000 : 1) * 100);
  return cents > 0 ? cents : undefined;
}

/** Card mentioned by name ("no Nubank", "cartão inter"). */
export function findCard(text: string, cards: readonly Card[]) {
  const folded = fold(text);
  return cards.find((card) =>
    fold(card.name)
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 3 && word !== "cartao" && word !== "credito")
      .some((word) => new RegExp(`\\b${word}\\b`).test(folded)),
  );
}

/** Item name in "comprar uma TV de 4 mil" → "TV". */
export function purchaseName(text: string) {
  const match = text.match(/compr\w*\s+(?:(?:um|uma|o|a|os|as)\s+)?(.{2,40}?)\s+(?:de|por|em|no|na|à|a|parcelad\w*|com)\s/i);
  const name = match?.[1]?.trim();
  return name && !/\d/.test(name) ? name.charAt(0).toUpperCase() + name.slice(1) : "Compra";
}

/**
 * Recognises a purchase question ("posso comprar uma TV de 4 mil em 10x no Nubank?") so the app
 * can run the simulation before asking the AI. Null when the message isn't about buying something.
 */
export function parsePurchaseQuestion(text: string, cards: readonly Card[]): PurchaseInput | null {
  const folded = fold(text);
  if (!/(compr|parcel|a vista|vale a pena|posso gastar|cabe no)/.test(folded)) return null;
  if (/(ganh|receb|salario|freela)/.test(folded) && !/compr/.test(folded)) return null;
  const countMatch = /\b(\d{1,2})\s*(?:x|vezes|parcelas)\b/.exec(folded);
  const count = countMatch ? Number(countMatch[1]) : 1;
  const rest = countMatch ? folded.replace(countMatch[0], " ") : folded;
  const installmentValue = String.raw`((?:r\$\s*)?${numberPattern})\b`;
  const priceAfterCount = countMatch && folded.slice(countMatch.index + countMatch[0].length);
  const perInstallment = (priceAfterCount && new RegExp(String.raw`^\s+(?:de|a)\s+${installmentValue}`).exec(priceAfterCount))
    || new RegExp(String.raw`\bparcelas?\s+(?:de|a)\s+${installmentValue}`).exec(rest)
    || (count > 1 ? new RegExp(String.raw`${installmentValue}\s+(?:cada|(?:a|por) parcela|por mes|ao mes|mensais?)\b`).exec(rest) : null);
  const amounts = [...rest.matchAll(/(r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)\s*(mil|k)?\b/g)]
    .map((match) => ({ cents: parseMoney(match[0]) ?? 0, explicit: Boolean(match[1] || match[3]) }))
    .filter(({ cents }) => cents >= 1000);
  const chosen = amounts.find(({ explicit }) => explicit) ?? amounts.sort((a, b) => b.cents - a.cents)[0];
  const value = perInstallment ? parseMoney(perInstallment[1]) : chosen?.cents;
  if (!value) return null;
  const total = perInstallment ? value * count : value;

  const card = findCard(text, cards);
  let mode: PaymentMode;
  if (/(a vista|pix|debito|dinheiro)/.test(folded)) mode = "cash";
  else if (/(boleto|carne|crediario)/.test(folded)) mode = "account";
  else if (card || /(cartao|credito)/.test(folded)) mode = cards.length ? "card" : "account";
  else if (count > 1) mode = cards.length ? "card" : "account";
  else mode = "cash";
  return { total, count: mode === "cash" ? 1 : count, mode, cardId: mode === "card" ? (card ?? cards[0])?.id : undefined };
}

/** Text shown while the answer streams: everything before the actions block. */
export const visibleAnswer = (text: string) =>
  text.split(/```\s*a[cç][oõ]es/i)[0].replace(/`{1,3}[a-zçõ]*\s*$/i, "").trimEnd();

/** Splits the final answer into what is shown and the raw actions the AI proposed. */
export function splitAnswer(text: string): { text: string; raw: unknown[] } {
  const match = text.match(/```\s*a[cç][oõ]es\s*([\s\S]*?)(?:```|$)/i);
  if (!match) return { text: text.trim(), raw: [] };
  let raw: unknown = [];
  try {
    raw = JSON.parse(match[1].trim());
  } catch {
    raw = [];
  }
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { acoes?: unknown }).acoes) ? (raw as { acoes: unknown[] }).acoes : [];
  return { text: visibleAnswer(text), raw: list };
}

type Context = Pick<Dashboard, "cards"> & { today: string; accounts?: readonly Account[] };

const text = (value: unknown, max = 80) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const monthOf = (value: unknown, fallback: string, today: string) => {
  const month = text(value, 7);
  const current = today.slice(0, 7);
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month >= shiftMonth(current, -1) && month <= shiftMonth(current, 36) ? month : fallback;
};
const dayOf = (value: unknown, fallback: number) => {
  const day = Math.round(Number(value));
  return day >= 1 && day <= 31 ? day : fallback;
};
const flowOf = (value: unknown): Flow | undefined => {
  const folded = fold(text(value));
  return folded.startsWith("receita") || folded === "income" ? "income" : folded.startsWith("despesa") || folded === "expense" ? "expense" : undefined;
};

/** First invoice a card purchase made today falls into (next month when the card has no dates). */
export function firstCardMonth(card: Card | undefined, today: string) {
  return invoiceMonthOf(today, card?.closingDay ?? null, card?.dueDay ?? null) ?? shiftMonth(today.slice(0, 7), 1);
}

/** Validates one action the AI proposed; null when it can't be used. */
export function toProposed(raw: unknown, { cards, today, accounts }: Context): ProposedAction | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const kind = fold(text(item.tipo));
  const description = text(item.descricao) || text(item.description);
  const category = text(item.categoria, 40);
  const nextMonth = shiftMonth(today.slice(0, 7), 1);
  if (!description) return null;

  if (kind === "receita" || kind === "despesa") {
    const amount = parseMoney(item.valor);
    if (!amount || amount > maxCents) return null;
    const month = monthOf(item.mes, nextMonth, today);
    const flow: Flow = kind === "receita" ? "income" : "expense";
    return {
      type: "once", flow, description, amount,
      date: dateInMonth(month, dayOf(item.dia, month === today.slice(0, 7) ? Number(today.slice(8, 10)) : 5)),
      category: category || (flow === "income" ? "Receitas" : "Contas"),
    };
  }
  if (kind === "parcelado" || kind === "parcelas") {
    const count = Math.round(Number(item.parcelas));
    if (!(count >= 2 && count <= 48)) return null;
    const perInstallment = parseMoney(item.valor_parcela);
    const total = parseMoney(item.valor_total) ?? (perInstallment ? perInstallment * count : parseMoney(item.valor));
    if (!total || total > maxCents || total < count) return null;
    const cardText = text(item.cartao);
    const card = cardText ? findCard(cardText, cards) ?? undefined : undefined;
    const payWith = fold(cardText).match(/boleto|carne|crediario/) || !cards.length ? "account" : "card";
    return {
      type: "installments", description, total, count, payWith,
      cardId: payWith === "card" ? (card?.id ?? (cards.length === 1 ? cards[0].id : "")) : "",
      firstMonth: monthOf(item.mes_inicio ?? item.mes, payWith === "card" ? firstCardMonth(card, today) : nextMonth, today),
      category: category || "Compras",
    };
  }
  if (kind === "gasto" || kind === "recebido") {
    const amount = parseMoney(item.valor);
    if (!amount || amount > maxCents) return null;
    const flow: Flow = kind === "recebido" ? "income" : "expense";
    const day = text(item.data, 10);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(day) && day <= today && day >= addDays(today, -62) ? day : today;
    const paid = text(item.pagamento);
    return {
      type: "entry", flow, description, amount, date,
      category: category || (flow === "income" ? "Receitas" : "Compras"),
      payWith: paid ? paymentFor(paid, cards, accounts ?? []) : "",
    };
  }
  if (kind === "recorrente") {
    const amount = parseMoney(item.valor);
    const flow = flowOf(item.natureza) ?? "expense";
    if (!amount || amount > maxCents) return null;
    return {
      type: "recurring", flow, description, amount,
      day: dayOf(item.dia, 5),
      startMonth: monthOf(item.mes_inicio ?? item.mes, nextMonth, today),
      category: category || (flow === "income" ? "Receitas" : "Contas"),
    };
  }
  return null;
}

export function proposalsFrom(raw: unknown[], context: Context): Proposal[] {
  return raw
    .map((item) => toProposed(item, context))
    .filter((action): action is ProposedAction => action !== null)
    .slice(0, maxActions)
    .map((action) => ({ id: crypto.randomUUID(), action, status: "pending" }));
}

/** "Cadastrar esta compra" after a simulation: the same purchase, ready to confirm. */
export function proposalFromSimulation(sim: PurchaseSimulation, cardId: string | undefined, description: string, today: string): Proposal {
  const action: ProposedAction =
    sim.mode === "cash"
      ? { type: "once", flow: "expense", description, amount: sim.total, date: today, category: "Compras" }
      : sim.count === 1
        ? { type: "once", flow: "expense", description, amount: sim.total, date: dateInMonth(sim.firstMonth, Number(today.slice(8, 10))), category: "Compras" }
        : {
            type: "installments", description, total: sim.total, count: sim.count,
            payWith: sim.mode === "card" ? "card" : "account",
            cardId: sim.mode === "card" ? cardId ?? "" : "",
            firstMonth: sim.firstMonth, category: "Compras",
          };
  return { id: crypto.randomUUID(), action, status: "pending" };
}

/** Why the proposal can't be saved yet; empty when it can. */
export function proposalProblem(action: ProposedAction) {
  if (action.type === "endRecurrence") return action.ruleId ? "" : "Recorrência não encontrada.";
  if (action.type === "removePlanned" || action.type === "cancelDetected") return "";
  if (!action.description.trim()) return "Informe uma descrição.";
  if (action.type === "entry" && !/^\d{4}-\d{2}-\d{2}$/.test(action.date)) return "Informe a data.";
  const amount = action.type === "installments" ? action.total : action.amount;
  if (!amount || amount <= 0) return "Informe um valor.";
  if (action.type === "installments") {
    if (action.payWith === "card" && !action.cardId) return "Escolha o cartão.";
    if (!(action.count >= 2 && action.count <= 48)) return "Use de 2 a 48 parcelas.";
    if (action.total < action.count) return "O valor precisa cobrir pelo menos R$ 0,01 por parcela.";
  }
  return "";
}

/** The app actions that record a confirmed proposal (same shapes the screens send). */
export function toMutations(action: ProposedAction, today: string, cards: readonly Card[] = [], proposalId?: string): Action[] {
  switch (action.type) {
    case "changeGoal":
      return [{
        type: "saveTarget",
        target: { id: action.goalId, name: action.description, amount: action.amount },
        expected: { name: action.description, amount: action.before },
      }];
    case "logInvestment":
      return [{
        type: "saveInvestmentMovement",
        movement: { id: proposalId ?? crypto.randomUUID(), investmentId: action.investmentId,
          amount: action.amount, kind: action.kind, date: action.date },
      }];
    case "endRecurrence":
      return [{ type: "endRecurrence", id: action.ruleId, endMonth: action.effectiveMonth ?? today.slice(0, 7),
        ...(proposalId && { expected: { description: action.description, amount: -action.amount,
          startMonth: action.startMonth, endMonth: action.endMonth } }) }];
    case "removePlanned":
      return [{ type: "deleteEntry", id: action.entryId, plannedExpenseOnly: true,
        ...(proposalId && { expected: { date: action.date, description: action.description, amount: -action.amount } }) }];
    case "cancelDetected":
      return [];
    case "entry": {
      const cardId = action.payWith.startsWith("card:") ? action.payWith.slice(5) : undefined;
      const accountId = action.payWith.startsWith("account:") ? action.payWith.slice(8) : undefined;
      return [{
        type: "saveEntry",
        ...(proposalId && { proposalId }),
        entry: {
          date: action.date, description: action.description.trim(),
          amount: action.flow === "income" ? action.amount : -action.amount,
          kind: action.flow, status: action.date <= today ? "confirmed" : "planned", category: action.category,
          accountId, cardId,
          // A card purchase is billed in the invoice its date falls into.
          invoiceMonth: cardId ? chargeInvoiceMonth(action.date, cards.find(({ id }) => id === cardId)) : undefined,
        },
      }];
    }
    case "once":
      return [{
        type: "saveEntry",
        ...(proposalId && { proposalId }),
        entry: {
          date: action.date, description: action.description.trim(),
          amount: action.flow === "income" ? action.amount : -action.amount,
          kind: action.flow, status: "planned", category: action.category,
        },
      }];
    case "recurring":
      return [{
        type: "saveRecurrence",
        ...(proposalId && { proposalId }),
        recurrence: {
          description: action.description.trim(),
          amount: action.flow === "income" ? action.amount : -action.amount,
          kind: action.flow, category: action.category, day: action.day, startMonth: action.startMonth,
        },
      }];
    case "installments": {
      if (action.payWith === "card") {
        return [{
          type: "addInstallments", cardId: action.cardId, description: action.description.trim(),
          ...(proposalId && { proposalId }),
          category: action.category, total: action.total, count: action.count, firstMonth: action.firstMonth,
        }];
      }
      // Boleto or carnê: one planned bill a month, numbered in the description.
      const base = Math.floor(action.total / action.count);
      const remainder = action.total - base * action.count;
      const day = Number(today.slice(8, 10));
      const batchId = proposalId ?? crypto.randomUUID();
      return [{ type: "savePlannedInstallments", entries: Array.from({ length: action.count }, (_, index) => ({
          id: batchId.slice(0, -2) + index.toString(16).padStart(2, "0"),
          date: dateInMonth(shiftMonth(action.firstMonth, index), day),
          description: `${action.description.trim()} (${index + 1}/${action.count})`,
          amount: -(base + (index < remainder ? 1 : 0)),
          category: action.category,
      })) }];
    }
  }
}

/** Instructions for the AI on how to propose records (goes with the app context). */
export function actionsGuide(today: string, cards: readonly Card[]) {
  const month = today.slice(0, 7);
  return [
    `DATA: hoje é ${today}; mês atual ${month}; próximo mês ${shiftMonth(month, 1)}.`,
    `Cartões cadastrados: ${cards.filter((card) => !card.archived).map((card) => card.name).join(", ") || "nenhum"}.`,
  ].join("\n");
}

/** "card:<id>" or "account:<id>" for the card or account named in the text; "" when none. */
export function paymentFor(text: string, cards: readonly Card[], accounts: readonly Account[]) {
  const active = cards.filter((item) => !item.archived);
  const card = findCard(text, active);
  if (card) return `card:${card.id}`;
  const folded = fold(text);
  const account = accounts.find((item) =>
    fold(item.name).split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !["banco", "conta", "corrente"].includes(word))
      .some((word) => new RegExp(`\\b${word}\\b`).test(folded)));
  if (account) return `account:${account.id}`;
  if (/\b(pix|debito|dinheiro|na conta|transferencia)\b/.test(folded) && accounts.length === 1) return `account:${accounts[0].id}`;
  if (/\b(cartao|credito)\b/.test(folded) && active.length === 1) return `card:${active[0].id}`;
  return "";
}

const weekdays = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
/** Regex source matching a folded word with or without its accents. */
const accented = (word: string) =>
  word.replace(/a/g, "[aáàâã]").replace(/e/g, "[eéê]").replace(/i/g, "[ií]").replace(/o/g, "[oóôõ]").replace(/u/g, "[uú]").replace(/c/g, "[cç]");

/** Date said in the message ("ontem", "dia 12", "12/11", "na segunda") and how to cut it out; null when none. */
export function spokenDate(text: string, today: string): { date: string; match: RegExp } | null {
  const folded = fold(text);
  const relative = folded.match(/\b(anteontem|ontem|hoje)\b/);
  if (relative) {
    const back = { hoje: 0, ontem: 1, anteontem: 2 }[relative[1] as "hoje" | "ontem" | "anteontem"];
    return { date: addDays(today, -back), match: /\b(anteontem|ontem|hoje)\b/i };
  }
  const slash = folded.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (slash) {
    const day = Number(slash[1]);
    const month = Number(slash[2]);
    const given = slash[3] ? Number(slash[3]) : undefined;
    let year = given ? (given < 100 ? 2000 + given : given) : Number(today.slice(0, 4));
    const build = () => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    // Without a year, a date after today is from last year.
    if (!given && build() > today) year--;
    const date = build();
    if (month >= 1 && month <= 12 && day >= 1 && dateInMonth(date.slice(0, 7), day) === date) {
      return { date, match: /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/ };
    }
  }
  const dayOnly = folded.match(/\b(?:no\s+)?dia\s+(\d{1,2})\b/);
  if (dayOnly && Number(dayOnly[1]) >= 1 && Number(dayOnly[1]) <= 31) {
    let month = today.slice(0, 7);
    if (dateInMonth(month, Number(dayOnly[1])) > today) month = shiftMonth(month, -1);
    return { date: dateInMonth(month, Number(dayOnly[1])), match: /\b(?:no\s+)?dia\s+\d{1,2}\b/i };
  }
  const weekday = weekdays.findIndex((name) => new RegExp(`\\b${name}(-feira)?\\b`).test(folded));
  if (weekday >= 0) {
    const current = new Date(`${today}T12:00:00Z`).getUTCDay();
    // The last one before today ("na segunda" said on a Monday means a week ago).
    const back = (current - weekday + 7) % 7 || 7;
    const name = accented(weekdays[weekday]);
    return {
      date: addDays(today, -back),
      match: new RegExp(`\\b(?:(?:na|no|nesta|neste|${accented("ultima")}|${accented("ultimo")})\\s+)?${name}(?:-feira)?(?:\\s+passad[ao])?\\b`, "i"),
    };
  }
  return null;
}

/**
 * Quick entry in the chat: "gastei 45 no ifood ontem no nubank", "recebi 300 de freela",
 * "comprei uma TV de 3000 em 10x no inter". Parsed here, without the AI, into a proposal the user
 * confirms. Null when the message doesn't state something spent or received.
 */
export function parseQuickEntry(
  message: string,
  context: {
    cards: readonly Card[];
    accounts: readonly Account[];
    today: string;
    /** Category from the description (src/frontend/merchants.ts in the app). */
    categorize?: (description: string) => string;
    /** Known merchant's name ("ifood" → "iFood"). */
    merchantName?: (description: string) => string | undefined;
  },
): ProposedAction | null {
  const folded = fold(message);
  const intent = assistantIntent(message);
  if (intent === "forecast" || intent === "cancel") return null;
  if (/\?|\b(posso|devo|quanto|vale a pena|consigo|e se|deveria)\b/.test(folded)) return null;
  if (/\b(?:nao|nunca|nem)\s+(?:(?:eu|ainda|mais|realmente)\s+)*(?:gastei|paguei|comprei|torrei|recebi|ganhei)\b/.test(folded)) return null;
  const verb = folded.match(/\b(gastei|paguei|comprei|torrei|recebi|ganhei)\b/);
  if (!verb) return null;
  const flow: Flow = verb[1] === "recebi" || verb[1] === "ganhei" ? "income" : "expense";
  const { today, cards, accounts } = context;

  let rest = ` ${message.trim()} `;
  const when = spokenDate(message, today);
  if (when) rest = rest.replace(when.match, " ");
  const countMatch = rest.match(/\b(?:em\s+)?(\d{1,2})\s*(?:x|vezes|parcelas)\b/i);
  const count = countMatch ? Number(countMatch[1]) : 1;
  if (countMatch) rest = rest.replace(countMatch[0], " ");
  const moneyMatch = rest.match(/(?:\b(?:de|por)\s+)?(?:r\$\s*)?\b\d[\d.]*(?:,\d{1,2})?\b\s*(?:mil\b|k\b)?(?:\s*(?:reais|real|contos?|pila)\b)?/i);
  const amount = moneyMatch ? parseMoney(moneyMatch[0].replace(/^(de|por)\s+/i, "")) : undefined;
  if (!moneyMatch || !amount || amount > maxCents) return null;
  rest = rest.replace(moneyMatch[0], " ");

  // Take the card or account out of the description ("no nubank", "pelo cartão inter").
  const payWith = paymentFor(message, cards, accounts);
  const named = payWith.startsWith("card:")
    ? cards.find(({ id }) => `card:${id}` === payWith)?.name
    : accounts.find(({ id }) => `account:${id}` === payWith)?.name;
  const nameWords = fold(named ?? "").split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !["cartao", "credito", "banco", "conta"].includes(word));
  if (named) {
    const fullName = fold(named).split(/[^a-z0-9]+/).filter(Boolean).map(accented).join("\\s+");
    rest = rest.replace(new RegExp(`\\b(?:(?:no|na|pelo|pela|com\\s+o|com\\s+a)\\s+)?${fullName}\\b`, "i"), " ");
  }
  for (const word of nameWords) {
    rest = rest.replace(new RegExp(
      `\\b(?:(?:no|na|pelo|pela|com\\s+o|com\\s+a|do|da)\\s+)?(?:cart[aã]o\\s+(?:de\\s+cr[eé]dito\\s+)?(?:do\\s+|da\\s+)?)?${accented(word)}\\b`, "i"), " ");
  }
  rest = rest
    .replace(/\b(?:no|na|pelo|pela|via|com|por|em)\s+(?:o\s+|a\s+)?(?:pix|d[eé]bito|cr[eé]dito|dinheiro|cart[aã]o|boleto)\b/gi, " ")
    .replace(/\b(?:eu\s+)?(gastei|paguei|comprei|torrei|recebi|ganhei)\b/i, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,;!]+$/, "")
    .replace(/^(?:(?:o|a|os|as|um|uma|uns|umas|no|na|nos|nas|em|com|de|do|da|pro|pra|para|pelo|pela)\s+)+/i, "")
    .trim()
    .slice(0, 60);
  const description = (rest && (context.merchantName?.(rest) ?? rest.charAt(0).toUpperCase() + rest.slice(1)))
    || (flow === "income" ? "Receita" : "Gasto");
  const date = when?.date ?? today;
  const category = context.categorize?.(description) || (flow === "income" ? "Receitas" : "Compras");

  if (count > 1 && flow === "expense") {
    const card = cards.find(({ id }) => `card:${id}` === payWith);
    const onCard = Boolean(card) || (!payWith.startsWith("account:") && cards.length > 0);
    return {
      type: "installments", description, total: amount, count: Math.min(count, 48),
      payWith: onCard ? "card" : "account", cardId: card?.id ?? (onCard && cards.length === 1 ? cards[0].id : ""),
      firstMonth: onCard ? firstCardMonth(card, date) : shiftMonth(date.slice(0, 7), 1), category,
    };
  }
  return { type: "entry", flow, description, amount, date, category, payWith };
}
