import type { SupabaseClient } from '@supabase/supabase-js';
import type { ContributionReminder, ContributionReminders } from '../contracts';
import { notMigrated } from './panel.ts';

const off: ContributionReminder = { enabled: false, day: null, note: '' };

/** "Dia de aporte" of the account (table contribution_reminders, RLS: each account reads and writes its own). */
export function supabaseContribution(db: SupabaseClient): ContributionReminders {
  return {
    async load() {
      const { data, error } = await db.from('contribution_reminders').select('enabled, day_of_month, note').maybeSingle();
      // Before the migration the option stays hidden.
      if (error && notMigrated(error)) return null;
      if (error) throw error;
      return data ? { enabled: data.enabled, day: data.day_of_month, note: data.note } : { ...off };
    },
    async save({ enabled, day, note }) {
      // user_id comes from the column default (auth.uid()): one row per account.
      const { error } = await db.from('contribution_reminders')
        .upsert({ enabled, day_of_month: day, note: note.trim() }, { onConflict: 'user_id' });
      if (error) throw error;
    },
  };
}

/** Demo: the choice lives while the page is open; nothing is sent. */
export function demoContribution(): ContributionReminders {
  let reminder = { ...off };
  return {
    async load() { return { ...reminder }; },
    async save(next) { reminder = { ...next, note: next.note.trim() }; },
  };
}
