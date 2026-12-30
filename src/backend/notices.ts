import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppNotice, Notices } from '../contracts';
import { countJoined, daysOf, joinedKind, joinNotices } from './noticeGroups.ts';
import { notMigrated } from './panel.ts';

/** Rows in a page of the list; one more is read to know whether there is a "ver mais". */
export const noticePage = 30;

type Row = { id: number | string; kind: AppNotice['kind']; title: string; body: string | null; url: string | null; created_at: string; read_at: string | null };

/** The list behind the bell (table notices, RLS: each account reads its own and only marks it read). */
export function supabaseNotices(db: SupabaseClient): Notices {
  /** Rows without a title are only the memory of what was already told. */
  const shown = (columns: string, count?: 'exact') => db.from('notices').select(columns, { count }).not('title', 'is', null);
  const mark = () => db.from('notices').update({ read_at: new Date().toISOString() }).is('read_at', null).not('title', 'is', null);
  const done = ({ error }: { error: { code?: string } | null }) => {
    if (error && !notMigrated(error)) throw error;
  };
  const columns = 'id, kind, title, body, url, created_at, read_at';
  const toNotice = (row: Row): AppNotice => ({
    id: String(row.id), kind: row.kind, title: row.title, body: row.body ?? '', url: row.url ?? '/?abrir=home',
    createdAt: row.created_at, read: row.read_at !== null,
  });
  /** Every row the list joins in the days of these ones, up to the newest row already read. */
  async function sameDays(rows: AppNotice[], newest?: string) {
    const { from, before } = daysOf(rows);
    let query = shown(columns).eq('kind', joinedKind).gte('created_at', from).lt('created_at', before).order('id', { ascending: false });
    // One that arrives between the two reads waits for the next opening of the list.
    if (newest) query = query.lte('id', newest);
    const { data, error } = await query;
    if (error) throw error;
    return (data as unknown as Row[]).map(toNotice);
  }
  return {
    async list(after) {
      let next = after;
      do {
        let query = shown(columns).order('id', { ascending: false }).limit(noticePage + 1);
        if (next) query = query.lt('id', next);
        const { data, error } = await query;
        // Before the migration there is no list.
        done({ error });
        const rows = ((data ?? []) as unknown as Row[]).map(toNotice);
        const page = rows.slice(0, noticePage);
        const joined = page.filter(({ kind }) => kind === joinedKind);
        const whole = !next && rows.length <= noticePage;
        const items = joinNotices(page, joined.length && !whole ? await sameDays(joined, next ? undefined : page[0].id) : joined);
        next = rows.length > noticePage ? page.at(-1)!.id : undefined;
        // A page can be only the rest of a notice already shown: on to the next one.
        if (items.length || !next) return { items, next };
      } while (true);
    },
    async unread() {
      // Not HEAD requests: without a body, a missing table would not say what is wrong.
      const [others, joined] = await Promise.all([
        shown('id', 'exact').is('read_at', null).neq('kind', joinedKind).limit(1),
        shown('created_at').is('read_at', null).eq('kind', joinedKind),
      ]);
      done(others);
      done(joined);
      return (others.count ?? 0) + countJoined(((joined.data ?? []) as unknown as Pick<Row, 'created_at'>[]).map((row) => row.created_at));
    },
    async markRead(ids) {
      done(await mark().in('id', ids));
    },
    async markAllRead() {
      done(await mark());
    },
  };
}
