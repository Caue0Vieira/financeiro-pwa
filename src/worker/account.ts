import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Accounts for other people: invites (only admins, listed in the ADMIN_EMAILS secret), account
 * deletion and the per-user daily Nix quota. Sign-ups stay disabled in Supabase; an admin makes
 * an invite link here and sends it to the person, who opens it and chooses a password.
 */

/** Nix answers per user per day (São Paulo date). Workers AI's free allowance is shared by all. */
export const nixDailyLimit = 40;

/** ADMIN_EMAILS: comma or space separated e-mails allowed to invite people. */
export function isAdmin(email: string | undefined, adminEmails: string | undefined) {
  if (!email) return false;
  const list = (adminEmails ?? "").split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  return list.includes(email.trim().toLowerCase());
}

export function normalEmail(value: unknown) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export class AccountError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Invite link for a new account. Supabase creates the user unconfirmed; the link signs the
 * person in once (it expires per the project's OTP setting) and the app asks for a password.
 * No e-mail is sent, so it works without custom SMTP: the admin shares the link.
 */
export async function inviteLink(db: SupabaseClient, email: string, redirectTo: string) {
  const invite = await db.auth.admin.generateLink({ type: "invite", email, options: { redirectTo } });
  if (!invite.error) return { link: actionLink(invite.data), kind: "invite" as const };
  if (!(invite.error.status === 422 || /already|registered|exists/i.test(invite.error.message))) throw invite.error;
  // The account exists: a reset link lets the person choose a new password (no SMTP needed).
  const reset = await db.auth.admin.generateLink({ type: "recovery", email, options: { redirectTo } });
  if (reset.error) throw reset.error;
  return { link: actionLink(reset.data), kind: "recovery" as const };
}

function actionLink(data: { properties?: { action_link?: string } | null }) {
  const link = data.properties?.action_link;
  if (!link) throw new AccountError(502, "O Supabase não devolveu o link. Tente de novo.");
  return link;
}

/**
 * Checks the password with a throwaway client (signing in on the shared service client would
 * swap its key for the user's token).
 */
export async function passwordMatches(fresh: SupabaseClient, email: string, password: string) {
  if (!password) return false;
  const { data, error } = await fresh.auth.signInWithPassword({ email, password });
  return !error && Boolean(data.session);
}

/**
 * Removes the user's files and then the user: every table references auth.users with
 * ON DELETE CASCADE (pluggy_items, credentials, transactions, ...). Storage objects don't
 * cascade, so they go first.
 */
export async function deleteAccountData(db: SupabaseClient, userId: string) {
  const [receipts, profile] = await Promise.all([
    db.from("receipts").select("path, thumb_path").eq("user_id", userId),
    db.from("profiles").select("avatar_path").eq("user_id", userId).maybeSingle(),
  ]);
  if (receipts.error) throw receipts.error;
  if (profile.error) throw profile.error;
  const files = (receipts.data ?? []).flatMap((row) => [row.path, ...(row.thumb_path ? [row.thumb_path] : [])]) as string[];
  for (let i = 0; i < files.length; i += 500) {
    const removed = await db.storage.from("receipts").remove(files.slice(i, i + 500));
    if (removed.error) throw removed.error;
  }
  const avatar = profile.data?.avatar_path as string | null | undefined;
  if (avatar) await db.storage.from("avatars").remove([avatar]);
  const { error } = await db.auth.admin.deleteUser(userId);
  if (error) throw error;
}

/** Whether the Nix may answer now: the quota is checked, and an unreadable quota closes the chat (no unlimited use). */
export async function nixQuota(db: SupabaseClient, userId: string, day: string, limit = nixDailyLimit) {
  try {
    return (await consumeNixQuota(db, userId, day, limit)) ? "ok" as const : "exceeded" as const;
  } catch (error) {
    console.error("nix quota", error instanceof Error ? error.message : error);
    return "unavailable" as const;
  }
}

/** Counts one Nix request; false when the user already used today's quota. */
export async function consumeNixQuota(db: SupabaseClient, userId: string, day: string, limit = nixDailyLimit) {
  const { data, error } = await db.rpc("consume_ai_quota", { p_user: userId, p_day: day, p_limit: limit });
  if (error) throw error;
  return data === true;
}
