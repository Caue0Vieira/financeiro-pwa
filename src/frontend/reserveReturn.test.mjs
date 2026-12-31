// Remover um banco e ligar de novo não é ganho nem perda: do banco de dados até o Patrimônio e o cartão do Início,
// em todos os períodos. Dados fictícios.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { shiftMonth, todayInSaoPaulo, withPanel } from "../backend/fakePanel.mjs";
import { addDays } from "../date.ts";
import { netWorth, netWorthChange, netWorthSeries } from "../netWorth.ts";

const today = todayInSaoPaulo();
let vite, NetWorth, NetWorthCard;
before(async () => {
  vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  ({ default: NetWorth } = await vite.ssrLoadModule("/src/frontend/pages/NetWorth.tsx"));
  ({ NetWorthCard } = await vite.ssrLoadModule("/src/frontend/components/NetWorthCard.tsx"));
});
after(() => vite.close());

/** A connection of the fictitious bank, with its balance and reserve (null while the bank tells none). */
const link = (item, balance, reserve = null) => async ({ mock, account, owner }) => {
  await mock.query("insert into public.pluggy_items(user_id,item_id,connector_name,investments_status) values ($1,$2,'Banco Fictício','synced') on conflict (item_id) do nothing",
    [owner, item]);
  await mock.query(`insert into public.pluggy_accounts(user_id,item_id,pluggy_account_id,account_id,balance_cents,reserved_parts,reserved_at)
    values ($1,$2,$2,$3,$4,$5::text::bigint[],now())
    on conflict (pluggy_account_id) do update set balance_cents = excluded.balance_cents, reserved_parts = excluded.reserved_parts`,
  [owner, item, account, balance, reserve === null ? null : `{${reserve}}`]);
};
const remove = (item) => ({ mock }) => mock.query("delete from public.pluggy_items where item_id = $1", [item]);

/** Each step is [days ago, ...changes]; the sync's snapshot and arrivals are written and then dated back. */
async function scene(steps) {
  let data;
  await withPanel(async (panel) => {
    const { mock, owner } = panel;
    for (const [back, ...changes] of steps) {
      for (const change of changes) await change(panel);
      await mock.query("select public.record_net_worth($1)", [owner]);
      if (!back) continue;
      const date = addDays(today, -back);
      await mock.query("update public.net_worth_snapshots set snapshot_on = $1 where snapshot_on = $2", [date, today]);
      await mock.query("update public.reserve_arrivals set arrived_on = $1 where arrived_on = $2", [date, today]);
    }
  }, async ({ service }) => { data = await service.dashboard(today.slice(0, 7)); });
  return data;
}

const text = (html) => html.replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
/** The change in 1M, 3M, 6M, 1A and Tudo, cut as the Patrimônio does; the Início card uses 1M. */
const changes = (data) => [1, 3, 6, 12, 0].map((months) => {
  const from = months ? shiftMonth(today.slice(0, 7), -months) + today.slice(7) : "";
  return netWorthChange(netWorthSeries(data.netWorthHistory, netWorth(data), today, from), data.reserveArrivals).change;
});
const pages = (data) => [createElement(NetWorth, { data, navigate() {} }), createElement(NetWorthCard, { data, onOpen() {} })]
  .map((element) => text(renderToStaticMarkup(element)));

/** R$ 1.000 in the account all along; the reserve of R$ 500 was first seen 100 days ago. */
const history = [[200, link("um", 100000)], [100, link("um", 100000, 50000)], [40], [20]];

/** [steps, notes of something just seen on the page, which opens in 3M: after the first arrival]. */
const unchanged = {
  "religado no mesmo dia": [[...history, [0, remove("um"), link("dois", 100000, 50000)]], 0],
  "religado dias depois": [[...history, [10, remove("um")], [0, link("dois", 100000, 50000)]], 0],
  "uma segunda conexão do mesmo banco entra já com cofrinho": [[...history, [0, link("dois", 0, 30000)]], 1],
  "duas conexões do mesmo banco removidas e religadas": [[
    [200, link("um", 100000), link("dois", 0)], [100, link("um", 100000, 50000), link("dois", 0, 30000)], [20],
    [0, remove("um"), remove("dois"), link("tres", 100000, 50000), link("quatro", 0, 30000)]], 0],
};

for (const [name, [steps, notes]] of Object.entries(unchanged)) {
  test(name, async () => {
    const data = await scene(steps);
    assert.deepEqual(changes(data), [0, 0, 0, 0, 0]);
    const [page, card] = pages(data);
    for (const shown of [page, card]) {
      assert.match(shown, /R\$\s0,00 desde/);
      assert.doesNotMatch(shown, /[+-]R\$\s[\d.,]+ desde/);
    }
    assert.equal(page.match(/O salto de/g)?.length ?? 0, notes);
  });
}

test("religado com outro valor mostra só a diferença", async () => {
  const data = await scene([...history, [10, remove("um")], [0, link("dois", 100000, 80000)]]);
  assert.deepEqual(changes(data), [30000, 30000, 30000, 30000, 30000]);
  for (const shown of pages(data)) assert.match(shown, /\+R\$\s300,00 desde/);
});

// Removido e não religado: o dinheiro saiu da soma, como o saldo de um banco removido. Antes da chegada a queda é
// do saldo; depois dela, do saldo e do cofrinho.
test("removido e não religado sai da soma junto com o saldo", async () => {
  // Another connection with nothing in it keeps the Patrimônio on screen.
  const [first, ...rest] = history;
  const data = await scene([[...first, link("outro", 0)], ...rest, [0, remove("um")]]);
  assert.equal(netWorth(data).total, 0);
  assert.deepEqual(data.reserveArrivals, []);
  assert.deepEqual(changes(data), [-150000, -150000, -150000, -100000, -100000]);
});
