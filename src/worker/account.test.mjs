import assert from 'node:assert/strict';
import { test } from 'node:test';
import { consumeNixQuota, inviteLink, nixQuota, isAdmin, normalEmail } from './account.ts';

test('only e-mails listed in ADMIN_EMAILS are admins, whatever the case or separator', () => {
  assert.equal(isAdmin('Dono@Exemplo.com', 'dono@exemplo.com, outra@exemplo.com'), true);
  assert.equal(isAdmin('outra@exemplo.com', 'dono@exemplo.com;outra@exemplo.com'), true);
  assert.equal(isAdmin('intrusa@exemplo.com', 'dono@exemplo.com'), false);
  assert.equal(isAdmin('dono@exemplo.com', undefined), false);
  assert.equal(isAdmin(undefined, 'dono@exemplo.com'), false);
  assert.equal(isAdmin('', ''), false);
});

test('e-mails are trimmed, lowercased and checked', () => {
  assert.equal(normalEmail('  Pessoa@Exemplo.COM '), 'pessoa@exemplo.com');
  assert.equal(normalEmail('sem-arroba'), null);
  assert.equal(normalEmail('a b@exemplo.com'), null);
  assert.equal(normalEmail(42), null);
});

const fakeAuth = (results) => {
  const calls = [];
  return {
    calls,
    auth: { admin: { async generateLink(params) { calls.push(params.type); return results[params.type]; } } },
  };
};

test('an invite link for a new e-mail, a reset link when the account exists', async () => {
  const fresh = fakeAuth({ invite: { data: { properties: { action_link: 'https://x/invite' } }, error: null } });
  assert.deepEqual(await inviteLink(fresh, 'a@b.co', 'https://app'), { link: 'https://x/invite', kind: 'invite' });

  const existing = fakeAuth({
    invite: { data: {}, error: { status: 422, message: 'A user with this email address has already been registered' } },
    recovery: { data: { properties: { action_link: 'https://x/reset' } }, error: null },
  });
  assert.deepEqual(await inviteLink(existing, 'a@b.co', 'https://app'), { link: 'https://x/reset', kind: 'recovery' });
  assert.deepEqual(existing.calls, ['invite', 'recovery']);

  const broken = fakeAuth({ invite: { data: {}, error: { status: 500, message: 'boom' } } });
  await assert.rejects(() => inviteLink(broken, 'a@b.co', 'https://app'), { message: 'boom' });
});

test('the Nix quota follows the database answer and surfaces errors', async () => {
  const db = (data, error = null) => ({ async rpc(name, args) { db.last = { name, args }; return { data, error }; } });
  const ok = db(true);
  assert.equal(await consumeNixQuota(ok, 'u1', '2026-12-11', 3), true);
  assert.deepEqual(db.last, { name: 'consume_ai_quota', args: { p_user: 'u1', p_day: '2026-12-11', p_limit: 3 } });
  assert.equal(await consumeNixQuota(db(false), 'u1', '2026-12-11'), false);
  await assert.rejects(() => consumeNixQuota(db(null, new Error('missing function')), 'u1', '2026-12-11'));
});

test('the Nix quota closes when the database cannot be read', async () => {
  const db = (data, error = null) => ({ rpc: async () => ({ data, error }) });
  assert.equal(await nixQuota(db(true), 'u1', '2026-12-11'), 'ok');
  assert.equal(await nixQuota(db(false), 'u1', '2026-12-11'), 'exceeded');
  assert.equal(await nixQuota(db(null, new Error('database down')), 'u1', '2026-12-11'), 'unavailable');
  assert.equal(await nixQuota({ rpc: async () => { throw new TypeError('fetch failed'); } }, 'u1', '2026-12-11'), 'unavailable');
});
