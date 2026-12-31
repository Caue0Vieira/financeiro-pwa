// Supabase de mentira para testes: Postgres em memória (PGlite) com as migrations reais e um tradutor mínimo do
// PostgREST (só o que o Worker usa), respondendo a `fetch`. Dados fictícios.
import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';

export const owner = '00000000-0000-4000-8000-000000000001';

/** `until` leaves out the migrations from that name on: a database not migrated yet. */
export async function mockSupabase({ until } = {}) {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated,anon,service_role; grant execute on function auth.uid() to authenticated,anon,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
    grant usage on schema storage to authenticated; grant all on storage.objects to authenticated;`);
  const dir = new URL('./migrations/', import.meta.url);
  for (const name of (await readdir(dir)).filter((n) => n.endsWith('.sql') && !(until && n >= until)).sort()) {
    await db.exec((await readFile(new URL(name, dir), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
  }
  await db.query('insert into auth.users(id) values ($1)', [owner]);
  await db.exec(`grant usage on schema public to service_role; grant all on all tables in schema public to service_role;
    grant execute on all functions in schema public to service_role;`);

  // PGlite é uma conexão só: as consultas entram em fila.
  let queue = Promise.resolve();
  const sql = (text, params) => {
    const next = queue.catch(() => {}).then(async () => (await db.query(text, params)).rows);
    queue = next;
    return next;
  };

  const ident = (name) => {
    if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`coluna ${name}`);
    return `"${name}"`;
  };
  const split = (text) => {
    const out = [];
    let depth = 0, current = '', quoted = false;
    for (const char of text) {
      if (char === '"') quoted = !quoted;
      if (!quoted && char === '(') depth++;
      if (!quoted && char === ')') depth--;
      if (char === ',' && !depth && !quoted) { out.push(current); current = ''; } else current += char;
    }
    if (current) out.push(current);
    return out;
  };
  const unquote = (value) => value.replace(/^"(.*)"$/, '$1');
  const condition = (column, expression, params) => {
    const not = expression.startsWith('not.');
    const rest = not ? expression.slice(4) : expression;
    const op = rest.slice(0, rest.indexOf('.'));
    const value = rest.slice(rest.indexOf('.') + 1);
    const name = ident(column);
    const bind = (x) => `$${params.push(x)}`;
    const plain = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
    let out;
    if (plain[op]) out = `${name} ${plain[op]} ${bind(unquote(value))}`;
    else if (op === 'is') out = `${name} is ${value}`;
    else if (op === 'imatch') out = `${name} ~* ${bind(value)}`;
    else if (op === 'in') {
      const list = split(value.slice(1, -1)).map(unquote);
      out = list.length ? `${name} in (${list.map(bind).join(',')})` : 'false';
    } else throw new Error(`operador ${op}`);
    return not ? `not (${out})` : out;
  };
  const where = (search, params) => {
    const out = [];
    for (const [key, value] of search) {
      if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(key)) continue;
      if (key === 'or') {
        out.push(`(${split(value.slice(1, -1)).map((part) => condition(part.slice(0, part.indexOf('.')), part.slice(part.indexOf('.') + 1), params)).join(' or ')})`);
      } else out.push(condition(key, value, params));
    }
    return out.length ? ` where ${out.join(' and ')}` : '';
  };
  const columns = (select) => (!select || select === '*' ? '*' : split(select).map((s) => ident(s.trim())).join(','));

  async function rest(method, url, headers, body) {
    const path = url.pathname.slice('/rest/v1/'.length);
    const prefer = headers.get('prefer') ?? '';
    const single = (headers.get('accept') ?? '').includes('vnd.pgrst.object');
    const search = url.searchParams;
    const reply = (value, status = 200) => {
      if (value == null) return new Response(null, { status: status === 201 ? 201 : 204 });
      if (single && Array.isArray(value)) {
        if (value.length !== 1) return new Response(JSON.stringify({ code: 'PGRST116', message: 'no rows', details: null, hint: null }), { status: 406 });
        [value] = value;
      }
      return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    };
    // Objetos viram jsonb; listas simples ficam como lista do Postgres (colunas text[]).
    const param = (x) => (x !== null && typeof x === 'object' && !(Array.isArray(x) && x.every((v) => typeof v !== 'object')) ? JSON.stringify(x) : x);
    if (path.startsWith('rpc/')) {
      const args = JSON.parse(body || '{}');
      const keys = Object.keys(args);
      const call = `public.${ident(path.slice(4))}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(',')})`;
      // Lista de textos é lista do Postgres (p_users); o resto vai como jsonb.
      const value = (x) => (Array.isArray(x) && x.length && x.every((v) => typeof v !== 'object') ? x : x !== null && typeof x === 'object' ? JSON.stringify(x) : x);
      // Uma função que devolve tabela responde com a lista, como no PostgREST.
      const [fn] = await sql('select proretset from pg_proc where pronamespace = $1::regnamespace and proname = $2', ['public', path.slice(4)]);
      const query = fn?.proretset ? `select coalesce(json_agg(q), '[]') as r from ${call} q` : `select to_json(${call}) as r`;
      const rows = await sql(query, keys.map((k) => value(args[k])));
      return reply(rows[0].r);
    }
    const table = `public.${ident(path)}`;
    const params = [];
    if (method === 'GET' || method === 'HEAD') {
      const order = search.get('order');
      const orderSql = order ? ` order by ${order.split(',').map((o) => { const [c, way] = o.split('.'); return `${ident(c)} ${way === 'desc' ? 'desc' : 'asc'}`; }).join(',')}` : '';
      const range = `limit ${Math.min(Number(search.get('limit') ?? 1000), 1000)} offset ${Number(search.get('offset') ?? 0)}`;
      const filter = where(search, params);
      if (method === 'HEAD') {
        const [{ n }] = await sql(`select count(*)::int as n from ${table}${filter}`, params);
        return new Response(null, { status: 200, headers: { 'content-range': `0-0/${n}` } });
      }
      const rows = await sql(`select coalesce(json_agg(q), '[]') as r from (select ${columns(search.get('select'))} from ${table}${filter}${orderSql} ${range}) q`, params);
      if (!prefer.includes('count=exact')) return reply(rows[0].r);
      const again = [];
      const [{ n }] = await sql(`select count(*)::int as n from ${table}${where(search, again)}`, again);
      return Response.json(rows[0].r, { headers: { 'content-range': `0-0/${n}` } });
    }
    const returning = prefer.includes('return=representation') ? columns(search.get('select')) : null;
    // PostgREST 12.2 a 14.1: numa gravação que devolve linhas, o or= só enxerga as colunas do select.
    if (returning && returning !== '*' && search.has('or')) {
      const hidden = split(search.get('or').slice(1, -1)).map((part) => part.slice(0, part.indexOf('.'))).find((column) => !returning.includes(ident(column)));
      if (hidden) throw Object.assign(new Error(`column ${path}.${hidden} does not exist`), { code: '42703' });
    }
    const run = async (statement) => {
      const rows = await sql(returning ? `with w as (${statement} returning *) select coalesce(json_agg(q), '[]') as r from (select ${returning} from w) q` : statement, params);
      return returning ? rows[0].r : null;
    };
    const bind = (x) => `$${params.push(param(x))}`;
    if (method === 'POST') {
      const data = [JSON.parse(body)].flat();
      const names = [...new Set(data.flatMap((row) => Object.keys(row)))];
      const values = data.map((row) => `(${names.map((c) => (c in row ? bind(row[c]) : 'default')).join(',')})`).join(',');
      let conflict = '';
      if (prefer.includes('resolution=')) {
        const keys = search.get('on_conflict')?.split(',') ?? (await sql(`select a.attname from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey) where i.indrelid='${table}'::regclass and i.indisprimary`)).map((r) => r.attname);
        const set = names.filter((c) => !keys.includes(c)).map((c) => `${ident(c)}=excluded.${ident(c)}`).join(',');
        conflict = ` on conflict (${keys.map(ident).join(',')}) do ${prefer.includes('ignore') || !set ? 'nothing' : `update set ${set}`}`;
      }
      return reply(await run(`insert into ${table} (${names.map(ident).join(',')}) values ${values}${conflict}`), 201);
    }
    if (method === 'PATCH') {
      const set = Object.entries(JSON.parse(body)).map(([c, value]) => `${ident(c)}=${bind(value)}`).join(',');
      return reply(await run(`update ${table} set ${set}${where(search, params)}`));
    }
    return reply(await run(`delete from ${table}${where(search, params)}`));
  }

  const failures = [];
  return {
    db,
    query: sql,
    /** Queries the translator or the database refused, for the test to show. */
    failures,
    async fetch(url, method, headers, body) {
      if (url.pathname.startsWith('/auth/v1/')) {
        return Response.json({ id: owner, aud: 'authenticated', role: 'authenticated', email: 'ficticio@example.test', app_metadata: {}, user_metadata: {} });
      }
      try {
        return await rest(method, url, headers, body);
      } catch (error) {
        failures.push(`${method} ${url.pathname}${url.search.slice(0, 120)}: ${error.message}`);
        return new Response(JSON.stringify({ message: error.message, code: error.code ?? 'XX000', details: null, hint: null }), { status: 400 });
      }
    },
  };
}
