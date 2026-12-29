// The bills screen and the subscriptions screen speak of the same subscriptions, none twice. Made-up data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createDemoService } from "../backend/demo.ts";
import { currentMonth, dateInMonth, shiftMonth } from "../date.ts";
import { detectedInMonth, detectSeries } from "../detected.ts";
import { detectSubscriptions } from "../subscriptions.ts";
import { listedSubscriptions, monthlyTotal, recurringGroups } from "./commitments.ts";
import { simulatePurchase } from "./purchase.ts";

const today = "2026-12-20";
const month = "2026-12";
const charges = (description, amount, day, over = {}) => [0, 1, 2, 3].map((back) => ({
  date: dateInMonth(shiftMonth(month, -back), day), description, amount, kind: "expense", category: "Assinaturas",
  source: "pluggy", accountId: "conta", ...over,
}));
const typed = (description, amount, day, over = {}) => ({
  id: description, description, amount, kind: "expense", category: "Assinaturas", startMonth: "2026-01", day, ...over,
});

/** Both screens from the same history and rules. */
function screens(history, rules) {
  const bank = detectedInMonth({
    series: detectSeries(history, new Map(), today, rules), decisions: new Map(), rules, month, today,
    monthEntries: history.filter((item) => item.date.startsWith(month)),
  });
  const bills = recurringGroups({ recurrences: [...rules, ...bank.recurrences], upcoming: bank.planned }, month).subscriptions;
  const found = detectSubscriptions(history.map((item) => ({ description: item.description, charges: [[item.date, -item.amount]] })), new Map(), today);
  const page = listedSubscriptions(found, rules, bank.subscriptions, month);
  return {
    bills: bills.map(({ rule }) => rule.description).sort(),
    page: [...page.typed.map((rule) => rule.description), ...page.found.map((item) => item.name)].sort(),
  };
}

test("one typed by hand and the same one found at the bank are one on both screens", () => {
  const history = [...charges("NETFLIX.COM", -1599, 3), ...charges("SPOTIFY EXEMPLO", -2190, 12)];
  assert.deepEqual(screens(history, []), {
    bills: ["Netflix.com", "Spotify exemplo"], page: ["Netflix.com", "Spotify exemplo"],
  });
  const same = ["Netflix", "Spotify exemplo"];
  assert.deepEqual(screens(history, [typed("Netflix", -1599, 3)]), { bills: same, page: same });
});

test("charges recognised as a typed bill under another name don't come back as a second one", () => {
  const history = charges("EBN *SERVICO XYZ", -3990, 8, { recurrenceId: "Filmes" });
  assert.deepEqual(screens(history, [typed("Filmes", -5500, 20)]), { bills: ["Filmes"], page: ["Filmes"] });
});

test("the demo: typed and bank ones are listed on both screens, once, with the same money", async () => {
  const service = createDemoService();
  const now = currentMonth();
  await service.mutate({ type: "saveRecurrence", recurrence: {
    description: "Netflix", amount: -1599, kind: "expense", category: "Assinaturas", startMonth: now, day: 3,
  } });
  const read = async () => {
    const data = await service.dashboard(now);
    const bills = recurringGroups(data, now).subscriptions;
    const found = await service.subscriptions.list();
    const page = listedSubscriptions(found, await service.expenseRecurrences(now), data.countedSubscriptions, now);
    return { bills, found, page };
  };
  const { bills, page } = await read();
  const onBills = bills.map(({ rule }) => rule.description.toLocaleLowerCase("pt-BR")).sort();
  const onPage = [...page.typed.map((rule) => rule.description), ...page.found.map((item) => item.name)]
    .map((name) => name.toLocaleLowerCase("pt-BR")).sort();
  assert.deepEqual(onPage, onBills);
  assert.equal(onBills.filter((name) => name.startsWith("netflix")).length, 1);
  // A yearly one in its renewal month: whole on the bills, a twelfth a month on the subscriptions.
  const yearly = page.found.filter((item) => item.cadence === "yearly").reduce((sum, item) => sum + item.amount, 0);
  const monthly = page.found.filter((item) => item.cadence === "monthly").reduce((sum, item) => sum + item.amount, 0)
    + page.typed.reduce((sum, rule) => sum + Math.abs(rule.amount), 0);
  assert.equal(monthlyTotal(bills), monthly + yearly);

  // "Cancelei" takes it from the bills and from the running list; the decision stays listed to be undone.
  const gone = page.found.find((item) => item.cadence === "monthly");
  await service.subscriptions.decide(gone.key, "cancelled");
  const after = await read();
  assert.equal(after.page.found.some((item) => item.key === gone.key), false);
  assert.equal(after.bills.some(({ rule }) => rule.detected?.key === gone.key), false);
  assert.equal(after.found.find((item) => item.key === gone.key).status, "cancelled");
});

test("a yearly charge found at the bank is not repeated in the months after it", () => {
  const data = (recurrences) => ({
    month, expenses: 100000, goal: 0, budget: 0, targets: [], installments: [], accounts: [], cards: [], investments: [],
    invoices: [], coverage: [], trend: [{ month, income: 600000, expenses: 100000 }], recurrences,
  });
  const domain = typed("Domínio", -6990, 2, {
    startMonth: month, detected: { key: "dominio", cadence: "yearly", variable: false, recent: [] },
  });
  const { months } = simulatePurchase(data([domain]), { total: 30000, count: 3, mode: "card", firstMonth: month, today });
  assert.deepEqual(months.map((item) => item.fixed), [6990, 0, 0]);
});
