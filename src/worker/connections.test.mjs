import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appOwnsItem, canReachPluggy, DatabaseError, errorDetail, isDatabaseError, itemRefusalMessage, staleConnections, usableWebhookToken, webhookTokenOf } from './connections.ts';

/** Minimal stand-in for `from("pluggy_items").select().eq().order().limit()`. */
function itemsDb(rows) {
  return {
    from(table) {
      assert.equal(table, 'pluggy_items');
      const q = { filters: [], order: null, limit: null };
      const chain = {
        select: () => chain,
        eq: (column, value) => { q.filters.push([column, value]); return chain; },
        order: (column, options) => { q.order = [column, options]; return chain; },
        limit: (count) => { q.limit = count; return chain; },
        then(resolve) {
          let out = rows.filter((row) => q.filters.every(([column, value]) => row[column] === value));
          const [column, { nullsFirst }] = q.order;
          out = [...out].sort((a, b) => {
            if (a[column] === b[column]) return 0;
            if (a[column] == null) return nullsFirst ? -1 : 1;
            if (b[column] == null) return nullsFirst ? 1 : -1;
            return a[column].localeCompare(b[column]);
          }).slice(0, q.limit);
          return resolve({ data: out, error: null });
        },
      };
      return chain;
    },
  };
}

const old = (id, at) => ({ item_id: id, user_id: 'u', own_app: false, last_synced_at: at });
const fresh = (id, at) => ({ item_id: id, user_id: 'u', own_app: true, last_synced_at: at });
const rows = [
  old('old-inter', '2026-12-11T09:00:00Z'), old('old-mp', '2026-12-11T11:00:00Z'), old('old-nu', '2026-12-11T07:00:00Z'),
  fresh('new-inter', '2026-12-23T01:00:00Z'), fresh('new-mp', '2026-12-23T02:00:00Z'), fresh('new-nu', null),
];

test('cron: with no server app, connections that can never be synced do not fill the window and starve the new ones', async () => {
  const picked = await staleConnections(itemsDb(rows), false);
  assert.deepEqual(picked.map((row) => row.item_id), ['new-nu', 'new-inter', 'new-mp'], 'oldest first, never synced first, and only own_app = true');
  assert.ok(picked.every((row) => row.own_app === true));
});

test('cron: with the server app present the old connections still take their turn', async () => {
  const picked = await staleConnections(itemsDb(rows), true);
  assert.deepEqual(picked.map((row) => row.item_id), ['new-nu', 'old-nu', 'old-inter']);
});

test('disconnecting: Pluggy is only called when the Worker holds credentials for the connection', () => {
  assert.equal(canReachPluggy(true, false), true, 'own application');
  assert.equal(canReachPluggy(false, true), true, 'server application still configured');
  assert.equal(canReachPluggy(false, false), false, 'server application gone: only the local row is removed');
  assert.equal(canReachPluggy(true, true), true);
});

test('webhook: the token comes from the header, or from ?t= for a webhook made in the Passport (URL only)', () => {
  const token = 'a'.repeat(64);
  assert.equal(webhookTokenOf(token, 'https://app.example/api/pluggy/webhook'), token);
  assert.equal(webhookTokenOf(null, `https://app.example/api/pluggy/webhook?t=${token}`), token);
  assert.equal(webhookTokenOf('from-header', `https://app.example/api/pluggy/webhook?t=${token}`), 'from-header', 'the header wins');
  assert.equal(webhookTokenOf(null, 'https://app.example/api/pluggy/webhook'), null);
  assert.equal(webhookTokenOf(null, 'https://app.example/api/pluggy/webhook?other=1'), null);
});

test('webhook: no token, or a short one, is refused (401) before any lookup', () => {
  assert.equal(usableWebhookToken(null), null);
  assert.equal(usableWebhookToken(''), null);
  assert.equal(usableWebhookToken('curto'), null);
  assert.equal(usableWebhookToken('a'.repeat(31)), null);
  assert.equal(usableWebhookToken('a'.repeat(32)), 'a'.repeat(32));
  assert.equal(usableWebhookToken(`  ${'b'.repeat(64)}
`), 'b'.repeat(64), 'blanks around a pasted token are ignored');
  assert.equal(usableWebhookToken(webhookTokenOf(null, 'https://app.example/api/pluggy/webhook')), null, 'a call with neither header nor ?t=');
});

test('webhook: a user token only moves the connections of that same user, and the server app only the old ones', () => {
  const mine = { user_id: 'me', own_app: true };
  const theirs = { user_id: 'other', own_app: true };
  const server = { user_id: 'me', own_app: false };
  assert.equal(appOwnsItem({ own: true, userId: 'me' }, mine), true);
  assert.equal(appOwnsItem({ own: true, userId: 'me' }, theirs), false, 'a token of another user is ignored');
  assert.equal(appOwnsItem({ own: true, userId: 'me' }, server), false, 'an old server-app connection is not reachable with a user app token');
  assert.equal(appOwnsItem({ own: true, userId: 'me' }, null), false, 'unknown item');
  assert.equal(appOwnsItem({ own: false }, server), true);
  assert.equal(appOwnsItem({ own: false }, mine), false, 'the server app cannot speak for a user app connection');
});

test('link: when Pluggy refuses the item (400, 401, 403, 404) the message says to release it in the Passport', () => {
  for (const status of [400, 401, 403, 404]) {
    assert.match(itemRefusalMessage(status), /não está liberada para esta aplicação no Passport.*Conexões na API/, String(status));
  }
  for (const status of [200, 429, 500, 502, 503]) assert.equal(itemRefusalMessage(status), null, String(status));
});

test('errors: an unexpected error shows a short one-line detail', () => {
  assert.equal(errorDetail(new Error('duplicate key value violates unique constraint "x"')), 'duplicate key value violates unique constraint "x"');
  assert.equal(errorDetail(new Error('linha 1\n  linha 2')), 'linha 1 linha 2');
  assert.equal(errorDetail('texto solto'), 'texto solto');
  assert.equal(errorDetail({ message: 'connection reset', code: '08006' }), 'connection reset', 'a Supabase error is a plain object with a message');
  assert.equal(errorDetail(new Error('x'.repeat(500))).length, 120);
});

test('errors: only Supabase errors are recognised as database errors (the others get the generic message)', () => {
  assert.equal(isDatabaseError(new DatabaseError('duplicate key')), true);
  assert.equal(isDatabaseError({ code: '23505', message: 'duplicate key', details: 'Key (x)=(1) already exists.', hint: null }), true, 'the PostgREST error object the routes throw as it is');
  assert.equal(isDatabaseError(Object.assign(new Error('x'), { name: 'PostgrestError' })), true);
  assert.equal(isDatabaseError(new Error('Cannot read properties of undefined')), false);
  assert.equal(isDatabaseError(new TypeError('fetch failed')), false);
  assert.equal(isDatabaseError({ message: 'solto' }), false);
  assert.equal(isDatabaseError('texto'), false);
  assert.equal(isDatabaseError(null), false);
});
