import type { Dashboard, InvestmentClass, InvestmentMovement, InvestmentPlan, Valuation } from "../contracts.ts";
import { staleLabel, staleTotal } from "../investments/totals.ts";
import { shiftMonth } from "../date.ts";
import { mentionedMonth, parseMoney } from "./assistantActions.ts";
import { termsLabel } from "../investments/labels.ts";
import { money } from "./format.ts";
import { invoiceAmounts } from "./invoiceAmounts.ts";
import { balanceDated, failed, invoicesNotLoaded } from "./numbers.ts";
import type { PanelDashboard } from "../backend/panel.ts";

export type AssistantTopic = "portfolio" | "budget" | "bills" | "goals" | "accounts" | "entries";

const topicWords: Record<AssistantTopic, RegExp> = {
  portfolio: /\b(?:invest\w*|aport\w*|acoe?s|fii?s?|etfs?|cdbs?|lci|lca|tesouro|fundos?|carteira|dividendos?|renda fixa)\b/,
  budget: /\b(?:orcament\w*|sobra\w*|sobr\w*|gastos?|gastei|despesas?|receitas?|renda|freela)\b/,
  bills: /\b(?:faturas?|cartao|cartoes|assinatur\w*|parcel\w*|venc\w*|contas? a pagar)\b/,
  goals: /\b(?:metas?|objetivos?|reserva\w*|economiz\w*)\b/,
  accounts: /\b(?:saldos?|bancos?|minhas contas?|conta corrente|conta bancaria)\b/,
  entries: /\b(?:extrat\w*|lancament\w*|transac\w*|movimentac\w*)\b/,
};

export function normalizeRequest(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/\b(?:mes q vem|mes qvem|mesquevem)\b/g, "mes que vem")
    .replace(/\b(?:dah|daah)\b/g, "da")
    .replace(/\b(?:investimeto|investimnto|investimeto?s)\b/g, "investimentos")
    .replace(/\b(?:orcmento|orsamento|orcament)\b/g, "orcamento")
    .replace(/\b(?:acoss?|assoes|açoẽs)\b/g, "acoes")
    .replace(/\b(?:pra|p\/)\s+/g, "para ");
}

export function assistantTopic(question: string, previousQuestion?: string) {
  const words = normalizeRequest(question);
  const topics = (Object.keys(topicWords) as AssistantTopic[]).filter((topic) => topicWords[topic].test(words));
  if (topics.includes("portfolio") && /\b(?:aport\w*|onde investir|quanto investir)\b/.test(words)) {
    const required: AssistantTopic[] = ["portfolio", "budget", "goals"];
    return required;
  }
  if (!topics.length && previousQuestion && /^(?:e\b|esse\b|essa\b|qual\b|quanto\b|por que\b|pq\b)/.test(words)) {
    return assistantTopic(previousQuestion);
  }
  return topics.slice(0, 3);
}

export function assistantMonth(question: string, today: string) {
  const words = normalizeRequest(question);
  if (/\b(?:mes passado|mes anterior)\b/.test(words)) return shiftMonth(today.slice(0, 7), -1);
  return mentionedMonth(words, today).month ?? today.slice(0, 7);
}

export function contributionRequest(question: string, today: string) {
  const words = normalizeRequest(question);
  const hasInvestment = topicWords.portfolio.test(words);
  if (!hasInvestment || !/\b(?:aport\w*|investir|aplic\w*|coloc\w*|bot\w*)\b/.test(words)) return null;
  if (!/\b(?:quanto|posso|consigo|da para|cabe|sobra\w*|e se|simul\w*)\b/.test(words)) return null;
  if (/\b(?:por ano|por mes|anos|meses|semanas|ou)\b|\b[\d.,]+\s*%/.test(words)) return null;
  if (/\bcontos?\b/.test(words)) return { kind: "ambiguous" } as const;
  const withoutMonth = mentionedMonth(words, today).message.replace(/\b[a-z]{4}\d{1,2}\b/g, "");
  const amounts = [...withoutMonth.matchAll(/\b\d[\d.,]*(?:\s*(?:mil|k)\b)?/g)];
  if (amounts.length > 1 || /\b(?:menos|negativ\w*)\b|-\s*(?:r\$\s*)?\d/.test(withoutMonth)) return null;
  const amount = parseMoney(amounts[0]?.[0]);
  if (amounts.length && (!amount || amount > 10_000_000_000)) return null;
  return { kind: "forecast", month: assistantMonth(question, today), amount } as const;
}

export function contributionForecast(data: Dashboard, amount?: number) {
  return {
    surplus: data.projectedSurplus,
    goal: data.goal,
    afterContribution: data.projectedSurplus - (amount ?? 0),
    afterGoal: data.projectedSurplus - (amount ?? 0) - data.goal,
    available: Math.max(0, data.projectedSurplus - data.goal),
  };
}

export function contributionAllocation(question: string, data: Pick<Dashboard, "investments">, amount: number) {
  const words = normalizeRequest(question);
  const classes: [InvestmentClass, RegExp][] = [
    ["stock", /\bacoes\b/], ["fund", /\b(?:fundos?|fii?s?|etfs?)\b/],
    ["fixed_income", /\b(?:renda fixa|cdbs?|lci|lca|tesouro)\b/],
  ];
  const matches = classes.filter(([, pattern]) => pattern.test(words));
  const named = data.investments.filter(({ assetCode }) => assetCode &&
    words.split(/[^a-z0-9]+/).includes(normalizeRequest(assetCode)));
  if (named.length > 1 || matches.length > 1) return null;
  const assetClass = named.length ? named[0].assetClass : matches[0]?.[0];
  if (!assetClass) return null;
  const total = data.investments.reduce((sum, item) => sum + item.value, 0);
  const classValue = data.investments.filter((item) => item.assetClass === assetClass)
    .reduce((sum, item) => sum + item.value, 0);
  return { label: investmentClassLabel[assetClass], before: total ? classValue / total : 0,
    after: (classValue + amount) / (total + amount),
    hasUnclassified: data.investments.some((item) => item.value > 0 && !item.assetClass) };
}

/** What the app itself worked out for an asset that came from Open Finance (nothing was typed). */
function importedDetail(item: Dashboard["investments"][number]) {
  if (item.source !== "pluggy") return "";
  const terms = termsLabel(item.indexer, item.ratePct);
  const analysis = item.analysis;
  return ", importado do Open Finance" + (terms ? ", rende " + terms : "") +
    (analysis?.profit !== undefined ? ", resultado " + money(analysis.profit) : "") +
    (analysis?.cdiShare !== undefined ? ", cerca de " + Math.round(analysis.cdiShare) + "% do CDI" : "") +
    (analysis?.basis === "market" ? ", a preço de mercado do Tesouro" : analysis?.estimated ? ", valor atualizado na curva até hoje" : "");
}

const investmentClassLabel: Record<InvestmentClass, string> = {
  stock: "Ações", fund: "Fundos e ETFs", fixed_income: "Renda fixa", other: "Outros",
};
export const riskLabel: Record<InvestmentPlan["risk"], string> = { low: "baixa", medium: "média", high: "alta" };

export function allocationRequest(question: string) {
  const words = normalizeRequest(question);
  if (!/\b(?:onde|divid\w*|distribu\w*|rebalance\w*)\b/.test(words) || !/\b(?:aport\w*|invest\w*)\b/.test(words)) return null;
  if (/\b(?:cdb|tesouro|fundo|ou|compar\w*)\b|\b[a-z]{4}\d{1,2}\b/.test(words)) return null;
  const explicit = words.match(/r\$\s*[\d.,]+(?:\s*(?:mil|k)\b)?|\b[\d.,]+\s*(?:mil|k)\b/g);
  if (explicit?.length !== 1) return null;
  const amount = parseMoney(explicit[0]);
  return amount && amount <= 10_000_000_000 ? amount : null;
}

export function plannedAllocation(data: Pick<Dashboard, "investments">, plan: InvestmentPlan, contribution: number) {
  if (data.investments.some(({ assetClass, value }) => !assetClass && value > 0)) return null;
  const total = data.investments.reduce((sum, item) => sum + item.value, 0);
  const classes = (["stock", "fund", "fixed_income"] as const).map((assetClass) => {
    const current = data.investments.filter((item) => item.assetClass === assetClass).reduce((sum, item) => sum + item.value, 0);
    const target = plan.allocation[assetClass];
    return { assetClass, current, target, gap: Math.max(0, (total + contribution) * target / 100 - current) };
  });
  let remainingAmount = contribution;
  let remainingGap = classes.reduce((sum, item) => sum + item.gap, 0);
  return classes.map(({ assetClass, current, target, gap }) => {
    const cents = gap > 0 && remainingGap > 0 ? Math.min(remainingAmount, Math.round(remainingAmount * gap / remainingGap)) : 0;
    remainingAmount -= cents;
    remainingGap -= gap;
    return { label: investmentClassLabel[assetClass], cents, target, before: total ? current / total : 0,
      after: (current + cents) / (total + contribution) };
  });
}

export function portfolioAllocation(data: Pick<Dashboard, "investments">) {
  const values = new Map<string, number>();
  const total = data.investments.reduce((sum, item) => sum + item.value, 0);
  for (const item of data.investments) {
    const label = item.assetClass ? investmentClassLabel[item.assetClass] : "Sem classe";
    values.set(label, (values.get(label) ?? 0) + item.value);
  }
  return Array.from(values, ([label, cents]) => ({ label, cents, share: total > 0 ? cents / total : 0 }));
}

export function portfolioStress(question: string, data: Pick<Dashboard, "invested">) {
  const words = normalizeRequest(question);
  if (!/\bcarteira\b/.test(words) || !/\b(?:se|simula\w*|cenario)\b/.test(words) || /\b(?:acoes|fundos|renda fixa)\b/.test(words)) return null;
  const changes = [...words.matchAll(/\b(cair|caisse|caida de|subir|subisse|alta de)\s+(\d+(?:[,.]\d+)?)\s*%/g)];
  if (!changes.length || changes.length > 3) return null;
  const cases = changes.map(([, direction, raw]) => {
    const rate = Number(raw.replace(",", "."));
    const sign = /^(?:cair|cais|caid)/.test(direction) ? -1 : 1;
    const change = Math.round(data.invested * rate / 100) * sign;
    return { rate, sign, change, balance: data.invested + change };
  });
  return cases.every(({ rate, sign }) => rate > 0 && rate <= (sign < 0 ? 100 : 500)) ? cases : null;
}

export const movementLabel: Record<InvestmentMovement["kind"], string> = {
  contribution: "Aporte", withdrawal: "Resgate", distribution: "Provento retirado",
};

export function portfolioMovementSummary(series: readonly Valuation[], movements: readonly InvestmentMovement[]) {
  if (series.length < 2) return null;
  const first = series[0];
  const last = series.at(-1)!;
  const totals = { contribution: 0, withdrawal: 0, distribution: 0 };
  for (const movement of movements) {
    if (movement.date > first.date && movement.date <= last.date) totals[movement.kind] += movement.amount;
  }
  const cashIn = totals.contribution - totals.withdrawal - totals.distribution;
  return { ...totals, cashIn, result: last.value - first.value - cashIn, from: first.date, to: last.date };
}

export function fixedIncomeComparison(question: string) {
  const words = normalizeRequest(question);
  if (!/\b(?:compar\w*|simul\w*)\b/.test(words) || !/\b(?:cdbs?|lci|lca|prefixad\w*|renda fixa)\b/.test(words)) return null;
  if (/\b(?:cdi|selic|ipca|cupom|mensal|isento|imposto|taxa de|taxas de|ir)\b/.test(words)) return null;
  const values = words.match(/r\$\s*([\d.,]+(?:\s*(?:k|mil))?)/g);
  const term = words.match(/\b(?:por|em|prazo de)\s+(\d+)\s+(anos?|mes(?:es)?)\b/);
  const rates = [...words.matchAll(/\b(\d+(?:[,.]\d+)?)\s*%\s*(?:a\s*\.?\s*a\.?|ao ano|anuais|anual)\b/g)];
  if (values?.length !== 1 || !term || rates.length !== 2) return null;
  const principal = parseMoney(values[0]);
  const months = Number(term[1]) * (term[2].startsWith("ano") ? 12 : 1);
  if (!principal || principal > 10_000_000_000 || months < 1 || months > 360) return null;
  const alternatives = rates.map((match) => {
    const percent = Number(match[1].replace(",", "."));
    const gross = Math.round(principal * (1 + percent / 100) ** (months / 12));
    return { percent, gross, earnings: gross - principal };
  });
  if (alternatives.some(({ percent, gross }) => percent < 0 || percent > 100 || !Number.isSafeInteger(gross))) return null;
  return { principal, months, alternatives };
}

export function goalChangeRequest(question: string, targets: Dashboard["targets"]) {
  const words = normalizeRequest(question);
  const match = words.match(/^(?:por favor[, ]+)?(?:muda|mude|mud[ae]r|altera|altere|alterar|ajusta|ajuste|ajustar|atualiza|atualize|atualizar)\s+(?:(?:a|minha|essa|esta)\s+)*(?:meta)\b\s*(.*?)\s+para\s+(?:r\$\s*)?(\d[\d.,]*(?:\s*(?:mil|k))?)\s*(?:reais)?\s*[.!]?$/);
  if (!match) return null;
  const amount = parseMoney(match[2]);
  if (!amount || amount > 10_000_000_000) return null;
  const name = match[1].replace(/^d[aeo]\s+/, "").trim();
  const candidates = targets.filter((target) => !name || normalizeRequest(target.name) === name);
  return { amount, candidates, name };
}

export function investmentMovementRequest(question: string, investments: Dashboard["investments"], today: string) {
  const words = normalizeRequest(question);
  const match = words.match(/^(?:por favor[, ]+)?(?:registr[ae]|registrar|anot[ae]|anotar|lanc[ae]|lancar|cadastr[ae]|cadastrar)\s+(?:(?:um|uma|o)\s+)?(aporte|resgate|provento)\s+(?:de\s+)?(?:r\$\s*)?(\d[\d.,]*(?:\s*(?:mil|k))?)\s*(?:reais\s+)?(?:em|no|na|do|da)\s+([^?!]+?)[.!]?$/);
  if (!match) return null;
  const amount = parseMoney(match[2]);
  if (!amount || amount > 10_000_000_000) return null;
  const kind: InvestmentMovement["kind"] = match[1] === "aporte" ? "contribution" :
    match[1] === "resgate" ? "withdrawal" : "distribution";
  const target = match[3].trim();
  return {
    amount, kind, date: today, target,
    candidates: investments.filter((asset) => normalizeRequest(asset.name) === target ||
      (asset.assetCode && normalizeRequest(asset.assetCode) === target)),
  };
}

function rows<T>(list: readonly T[], render: (value: T) => string) {
  const visible = list.slice(0, 8).map(render).join(", ") || "nenhum";
  return list.length > 8 ? visible + " (mais " + (list.length - 8) + " registros)" : visible;
}

export function assistantFacts(data: Dashboard, topics: readonly AssistantTopic[]) {
  const sections: Record<AssistantTopic, () => string> = {
    budget: () => "Orçamento " + data.month + ": recebido " + money(data.received) +
      ", gastos " + money(data.expenses) + ", a pagar " + money(data.toPay) + (failed(data, "invoices") ? " (sem as faturas)" : "") +
      (data.upcoming.some((entry) => entry.maybePaid && entry.kind === "expense") ? " (inclui conta que talvez já esteja paga)" : "") +
      (data.upcoming.some((entry) => entry.maybePaid && entry.kind === "income") ? " (receita que talvez já tenha caído não foi somada de novo)" : "") +
      ", sobra do mês (entradas menos gastos; não é o saldo do banco) " + money(data.projectedSurplus) + (data.budget ? ", limite " + money(data.budget) : ", sem limite definido") +
      (data.budgetSource?.kind === "estimate" ? " (referência calculada pelo app, não definida pelo usuário)" : "") +
      ". Categorias: " + rows(data.categories, (item) => item.name + " " + money(item.amount)),
    bills: () => "Faturas " + data.month + ": " + (failed(data, "invoices") ? invoicesNotLoaded
      : rows(data.invoices.filter((item) => invoiceAmounts(item).left > 0 || invoiceAmounts(item).unconfirmed > 0),
        (item) => (data.cards.find((card) => card.id === item.cardId)?.name ?? "cartão") + " " +
          (invoiceAmounts(item).unconfirmed ? money(invoiceAmounts(item).unconfirmed) + " sem confirmação de pagamento"
            : money(invoiceAmounts(item).left) + (item.dueDate ? " vence " + item.dueDate : "")))) +
      ". Parcelas: " + rows(data.installments, (item) => item.description + " " + money(Math.abs(item.amount)) +
        " (" + (item.installmentNumber ?? "?") + "/" + (item.installmentCount ?? "?") + ")") +
      ". Recorrências de despesa ativas: " + rows(data.recurrences.filter((item) => item.kind === "expense" &&
        item.startMonth <= data.month && (!item.endMonth || item.endMonth >= data.month)),
      (item) => item.description + " " + money(Math.abs(item.amount)) + (item.detected?.cadence === "yearly" ? " por ano" : "")),
    goals: () => "Meta mensal " + money(data.goal) + ". Metas: " +
      rows(data.targets, (item) => item.name + " " + money(item.saved) + " de " + money(item.amount)),
    portfolio: () => "Carteira registrada: " + money(data.invested) +
      (staleTotal(data.investments) ? " (" + staleLabel(data.investments, money, (day) => day) + ")" : "") + ". Alocação: " +
      rows(portfolioAllocation(data), (item) => item.label + " " +
        item.share.toLocaleString("pt-BR", { style: "percent", maximumFractionDigits: 1 })) + ". Posições: " +
      rows(data.investments, (item) => item.name + " (valor registrado " + money(item.value) +
        (item.bankSilentSince ? ", sem atualização do banco (último valor conhecido; não calcular ganho)"
          : ", aplicado " + (item.position?.basis === "incomplete" ? "desconhecido (histórico incompleto)" : money(item.contributed))) + ", avaliação em " + item.updatedOn +
        (item.assetCode ? ", código " + item.assetCode : "") +
        (item.maturesOn ? ", vence em " + item.maturesOn : "") + importedDetail(item) +
        (item.liquidityDays != null ? ", resgate em " + item.liquidityDays + " dias úteis" : ", liquidez não informada") + ")"),
    accounts: () => "Contas: " + rows(data.accounts, (item) => {
      if (item.balance === undefined) return item.name + " sem saldo sincronizado";
      const bank = (data as PanelDashboard).banks?.find((entry) => entry.accountIds.includes(item.id));
      const dated = failed(data, "banks") ? "data do banco não carregou" : balanceDated(bank, item.balanceSyncedAt);
      return item.name + " " + money(item.balance) + (dated ? " (" + dated + ")" : "");
    }),
    entries: () => "Movimentações recentes de " + data.month + ": " +
      rows(data.recent, (item) => item.date + " " + item.description + " " + money(item.amount)),
  };
  return topics.map((topic) => sections[topic]()).join("\n");
}
