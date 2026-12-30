import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppNotice, Notices } from '../contracts';
import { notMigrated } from './panel.ts';

/** Page of the list; one more is read to know whether there is a "ver mais". */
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
  return {
    async list(after) {
      let query = shown('id, kind, title, body, url, created_at, read_at').order('id', { ascending: false }).limit(noticePage + 1);
      if (after) query = query.lt('id', after);
      const { data, error } = await query;
      // Before the migration there is no list.
      done({ error });
      const rows = (data ?? []) as unknown as Row[];
      return {
        items: rows.slice(0, noticePage).map((row) => ({
          id: String(row.id), kind: row.kind, title: row.title, body: row.body ?? '', url: row.url ?? '/?abrir=home',
          createdAt: row.created_at, read: row.read_at !== null,
        })),
        more: rows.length > noticePage,
      };
    },
    async unread() {
      // Not a HEAD request: without a body, a missing table would not say what is wrong.
      const { count, error } = await shown('id', 'exact').is('read_at', null).limit(1);
      done({ error });
      return count ?? 0;
    },
    async markRead(id) {
      done(await mark().eq('id', id));
    },
    async markAllRead() {
      done(await mark());
    },
  };
}
