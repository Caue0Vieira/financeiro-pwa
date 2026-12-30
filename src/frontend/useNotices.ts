import { useCallback, useEffect, useRef, useState } from "react";
import type { AppNotice, Notices } from "../contracts";
import { idsOf } from "../backend/noticeGroups";
import { appendOlder, firstShown, mergeNewest, moreStep, withRead } from "./noticeList";
import { todayInSaoPaulo } from "../date";

/** The latest notices kept on this device, to be read without internet. */
export type KeptNotices = {
  read: () => AppNotice[] | null;
  save: (items: AppNotice[]) => void;
};

type List = {
  items: AppNotice[];
  /** Where the server goes on after `items`, when it has older ones. */
  next?: string;
  status: "idle" | "loading" | "ready" | "failed";
  /** `items` is the copy of this device: the server has not answered since the app opened. */
  fromDevice: boolean;
};

/** Coming back to the app asks for the count again, at most this often. */
const recountMs = 30_000;

/**
 * The bell's number and its list. It lives with the app, not with the screen, so opening a notice and
 * coming back finds the list as it was. The count is only asked for once the panel is on screen.
 * `revision` changes whenever the panel is read again.
 */
export function useNotices(source: Notices | undefined, kept: KeptNotices | undefined, revision: unknown) {
  const [list, setList] = useState<List>(() => {
    const items = kept?.read() ?? [];
    return { items, status: "idle", fromDevice: items.length > 0 };
  });
  const [unread, setUnread] = useState(() => list.items.filter(({ read }) => !read).length);
  const [extra, setExtra] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const latest = useRef(list);
  latest.current = list;
  const alive = useRef(true);
  /** Changes when something is marked here: a count asked for before that is already old. */
  const marks = useRef({ version: 0, pending: 0 });
  const countedAt = useRef(0);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const change = useCallback((next: (current: List) => List) => {
    if (!alive.current) return;
    latest.current = next(latest.current);
    setList(latest.current);
  }, []);
  const keep = useCallback(() => {
    if (alive.current && !latest.current.fromDevice) kept?.save(latest.current.items);
  }, [kept]);

  const count = useCallback(async () => {
    if (!source || !navigator.onLine) return;
    countedAt.current = Date.now();
    const { version, pending } = marks.current;
    if (pending) return;
    try {
      const total = await source.unread();
      if (alive.current && marks.current.version === version) setUnread(total);
    } catch {
      // The number on screen stays; the next opening asks again.
    }
  }, [source]);

  useEffect(() => { void count(); }, [count, revision]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - countedAt.current > recountMs) void count();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", count);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", count);
    };
  }, [count]);

  /** Reads the newest page; what is in hand stays on screen meanwhile. */
  const load = useCallback(async () => {
    if (latest.current.status === "loading") return;
    if (!source) return change((current) => ({ ...current, status: "ready" }));
    if (!navigator.onLine) return change((current) => ({ ...current, status: "failed" }));
    change((current) => ({ ...current, status: "loading" }));
    try {
      const page = await source.list();
      change((current) => {
        const { items, keptOlder } = mergeNewest(current.items, page.items);
        // The copy of the device says nothing about what comes after it.
        const known = keptOlder && !current.fromDevice;
        return { items: known ? items : items.slice(0, page.items.length), next: known ? current.next : page.next, status: "ready", fromDevice: false };
      });
      keep();
      void count();
    } catch {
      change((current) => ({ ...current, status: "failed" }));
    }
  }, [source, change, keep, count]);

  /** Shows more of what is in hand and reads the next page when that is not enough. Rejects when it can't. */
  async function showMore() {
    if (loadingMore) return;
    const wanted = firstShown(latest.current.items, todayInSaoPaulo()) + extra + moreStep;
    if (source && latest.current.next && latest.current.items.length < wanted) {
      setLoadingMore(true);
      try {
        const page = await source.list(latest.current.next);
        change((current) => ({ ...current, items: appendOlder(current.items, page.items), next: page.next }));
      } finally {
        if (alive.current) setLoadingMore(false);
      }
    }
    if (alive.current) setExtra((current) => current + moreStep);
  }

  /** Marks at once on screen; when the server does not take it, goes back to how it was. */
  async function mark(items: AppNotice[], total: number, save: () => Promise<void>) {
    const ids = new Set(items.map(({ id }) => id));
    marks.current.version++;
    marks.current.pending++;
    change((current) => ({ ...current, items: withRead(current.items, ids, true) }));
    setUnread((current) => Math.max(0, current - total));
    try {
      await save();
      keep();
    } catch (error) {
      change((current) => ({ ...current, items: withRead(current.items, ids, false) }));
      if (alive.current) setUnread((current) => current + total);
      throw error;
    } finally {
      marks.current.version++;
      marks.current.pending--;
    }
  }

  return {
    ...list,
    more: Boolean(list.next),
    unread,
    loadingMore,
    shown: firstShown(list.items, todayInSaoPaulo()) + extra,
    load,
    showMore,
    /** The list opened anew starts on the last days again. */
    restart: () => setExtra(0),
    markRead: async (item: AppNotice) => {
      if (!source || item.read || !navigator.onLine) return;
      await mark([item], 1, () => source.markRead(idsOf(item)));
    },
    markAllRead: async () => {
      if (!source || !unread) return;
      await mark(list.items.filter(({ read }) => !read), unread, () => source.markAllRead());
    },
  };
}

export type NoticesState = ReturnType<typeof useNotices>;
