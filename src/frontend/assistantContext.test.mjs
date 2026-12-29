import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantFacts, assistantTopic, contributionForecast, contributionRequest, goalChangeRequest, plannedAllocation, portfolioMovementSummary, portfolioStress } from "./assistantContext.ts";
import { parseQuickEntry, toMutations } from "./assistantActions.ts";
import { createDemoService } from "../backend/demo.ts";

test("casual spelling, shortened dates and ambiguous money do not change the amount", () => {
  assert.deepEqual(contributionRequest("vê se dah pra botá 1k em açoes mes q vem", "2026-12-03"),
    { kind: "forecast", month: "2027-01", amount: 100000 });
  assert.deepEqual(contributionRequest("dá pra botar 1 conto em ações?", "2026-12-03"), { kind: "ambiguous" });
  assert.equal(contributionRequest("comparar Tesouro e CDB com 1k por 5 anos", "2026-12-03"), null);
  assert.equal(parseQuickEntry("não gastei 80 no mercado", { today: "2026-12-03", cards: [], accounts: [] }), null);
});

test("only the relevant account facts are selected", async () => {
  const demo = createDemoService();
  const data = await demo.dashboard("2026-12");
  const topics = assistantTopic("qual o orsamento do mês?");
  assert.deepEqual(topics, ["budget"]);
  assert.doesNotMatch(assistantFacts(data, topics), /Posições|Recorrências|Metas:|Movimentações/);
  assert.deepEqual(assistantTopic("onde devo aportar?"), ["portfolio", "budget", "goals"]);
  assert.equal(contributionForecast({ ...data, projectedSurplus: 120000, goal: 30000 }, 60000).afterGoal, 30000);
});

test("goal updates are proposed with old and new values and reject stale or repeated confirmation", async () => {
  const demo = createDemoService();
  await demo.mutate({ type: "saveTarget", target: { name: "Viagem", amount: 10000 } });
  const { targets } = await demo.dashboard("2026-12");
  const request = goalChangeRequest("muda minha meta viagem pra 500", targets);
  const [target] = request.candidates;
  assert.equal(target.amount, 10000);
  assert.equal(goalChangeRequest("se eu mudar a meta viagem pra 900", targets), null);
  const [action] = toMutations({ type: "changeGoal", goalId: target.id, description: target.name,
    amount: request.amount, before: target.amount }, "2026-12-03");
  await demo.mutate(action);
  assert.equal((await demo.dashboard("2026-12")).targets.find(({ id }) => id === target.id).amount, 50000);
  await assert.rejects(demo.mutate(action), /meta mudou/);
});

test("portfolio stress scenarios use signed changes and exclude partial class requests", () => {
  const data = { invested: 1000000 };
  assert.deepEqual(portfolioStress("e se minha carteira cair 20% ou subir 5%?", data), [
    { rate: 20, sign: -1, change: -200000, balance: 800000 },
    { rate: 5, sign: 1, change: 50000, balance: 1050000 },
  ]);
  assert.equal(portfolioStress("e se as ações da carteira cair 20%?", data), null);
});

test("allocation closes to the cent and report separates known cash flows from estimated gain", async () => {
  const demo = createDemoService();
  const data = await demo.dashboard("2026-12");
  const rows = plannedAllocation(data, { allocation: { stock: 20, fund: 20, fixed_income: 60 } }, 10001);
  assert.equal(rows.reduce((sum, row) => sum + row.cents, 0), 10001);
  assert.equal(rows.find(({ label }) => label === "Ações").cents, 0);
  const activity = portfolioMovementSummary([{ date: "2026-12-01", value: 2000000 }, { date: "2026-12-30", value: 2120000 }],
    [{ kind: "contribution", amount: 100000, date: "2026-12-05" }]);
  assert.equal(activity.result, 20000);
  assert.equal(activity.cashIn, 100000);
});

test("the balance Nix says is dated by the bank's last data, not by when the app read it", () => {
  const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const noon = (n) => day(n) + "T15:00:00.000Z";
  const account = { id: "a", name: "Inter", balance: 100000, balanceSyncedAt: noon(0) };
  const bank = (extra) => ({ itemId: "i", name: "Inter", accountIds: ["a"], stale: [], ...extra });
  const say = (banks, failedParts = []) => assistantFacts({ accounts: [account], banks, failedParts }, ["accounts"]);
  assert.match(say([bank({ bankUpdatedAt: noon(1), lastEntryOn: day(1) })]), new RegExp("\\(banco atualizou em " + day(1) + "\\)"));
  assert.match(say([bank({ bankUpdatedAt: noon(0), lastEntryOn: day(9) })]), new RegExp("\\(último lançamento do banco em " + day(9) + "\\)"));
  assert.match(say([]), /lido pelo app em \d{4}-\d{2}-\d{2}, sem data do banco/);
  assert.match(say([], ["banks"]), /data do banco não carregou/);
});
