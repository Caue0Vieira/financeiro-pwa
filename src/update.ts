/**
 * Keeps the app on the published version without anyone closing it. Installed on an iPhone, it comes
 * back from the background with the old page still in memory, days later. When it comes to the front
 * (and when it opens), the files of the published page are compared with the ones running; if they
 * changed, it reloads by itself, never while that would lose something.
 */

import { coverReload } from "./opening.ts";

/** At most one look a minute; a reload that didn't bring the version waits longer to be tried again. */
export const checkEvery = 60_000;
const reloadEvery = 10 * 60_000;
const insistEvery = 60 * 60_000;
/** The network of a phone that just woke up often fails at first. */
const tries = [0, 2_000, 6_000];
/** How long a reload waits for the app to be free; after that, it is left for the next return. */
const freeWithin = 5_000;
const freeStep = 500;
const attemptKey = "cintila-atualizacao";

/** The app's files a page asks for. Any change to the code or the styles changes one of their names. */
export const filesOf = (html: string): string[] =>
  [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]))];

let holds = 0;
/** Says a reload now would lose something (a save on its way, an answer arriving). Call the result once it is over. */
export function holdUpdate(): () => void {
  holds++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds--;
  };
}

export const heldUpdates = () => holds;

/** `fetch` that holds the update while something is being sent, and a moment longer: a save may take several requests. */
export const sendingFetch: typeof fetch = async (input, init) => {
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (/^(GET|HEAD)$/i.test(method)) return fetch(input, init);
  const release = holdUpdate();
  try {
    return await fetch(input, init);
  } finally {
    setTimeout(release, 1_000);
  }
};

type Field = Pick<HTMLInputElement, "type" | "value" | "isConnected" | "getAttribute"> & { form: unknown };
const notText = /^(checkbox|radio|month|date|file|range|color|select-one|select-multiple)$/;
/**
 * Text left in a field, or any choice made in a form that was not sent. Filters outside a form lose nothing.
 * Goes by the type written in the page: a browser without a month or date picker calls those "text".
 */
export const keepsTyping = (field: Field): boolean =>
  field.isConnected && (notText.test(field.getAttribute("type") ?? field.type) ? Boolean(field.form) : field.value.trim() !== "");

type Attempt = { files: string; at: number };

export type UpdateEnv = {
  /** Files of the page that is running. */
  running: string[];
  /** The published page, never from a cache. Throws when it can't be had. */
  page: () => Promise<string>;
  /** Brings a file of the new version, so the reload opens on it. Throws when it is not there yet. */
  bring: (file: string) => Promise<void>;
  /** Something would be lost by reloading. */
  busy: () => boolean;
  visible: () => boolean;
  online: () => boolean;
  reload: () => void;
  /** Survives the reload. Throws when the device keeps nothing. */
  memory: Pick<Storage, "getItem" | "setItem">;
  now: () => number;
  wait: (ms: number) => Promise<void>;
};

export function createUpdater(env: UpdateEnv) {
  let checkedAt = -Infinity;
  /** The version the last look found and that did not open yet. */
  let waiting: string | undefined;
  let round = 0;
  let recovering: Promise<boolean> | undefined;

  /** The files of the published version when it is another one, all of them already here. */
  async function published(): Promise<string | undefined> {
    const files = filesOf(await env.page());
    if (!files.length) throw new Error("not the app's page");
    const fresh = files.filter((file) => !env.running.includes(file));
    await Promise.all(fresh.map(env.bring));
    return fresh.length ? files.join() : undefined;
  }

  /** Never in a loop: what was tried is remembered across the reload, and without memory nothing is tried. */
  function mayReload(files: string): boolean {
    try {
      const last: Attempt | null = JSON.parse(env.memory.getItem(attemptKey) ?? "null");
      if (last && env.now() - last.at < (last.files === files ? insistEvery : reloadEvery)) return false;
      env.memory.setItem(attemptKey, JSON.stringify({ files, at: env.now() } satisfies Attempt));
      return true;
    } catch {
      return false;
    }
  }

  async function reloadWhenFree(files: string, still: () => boolean): Promise<boolean> {
    for (let waited = 0; env.busy(); waited += freeStep) {
      if (waited >= freeWithin) return false;
      await env.wait(freeStep);
      if (!still()) return false;
    }
    if (!env.online() || !mayReload(files)) return false;
    env.reload();
    return true;
  }

  return {
    /** The app came to the front. Fails in silence: the running version goes on. */
    async check(): Promise<void> {
      if (!env.visible()) return;
      const recent = env.now() - checkedAt < checkEvery;
      if (recent && !waiting) return;
      const mine = ++round;
      const still = () => mine === round && env.visible();
      if (recent && waiting) return void await reloadWhenFree(waiting, still);
      // Counted from the start: one return may fire more than one event.
      checkedAt = env.now();
      waiting = undefined;
      for (const delay of tries) {
        if (delay) await env.wait(delay);
        if (!still()) break;
        if (!env.online()) continue;
        try {
          const files = await published();
          if (mine !== round) return;
          waiting = files;
          if (files && still()) await reloadWhenFree(files, still);
          return;
        } catch {
          // Offline, or in the middle of a deploy: tried again, then left for the next return.
        }
      }
      // Nothing was learned: the next return looks again.
      if (mine === round) checkedAt = -Infinity;
    },

    /** A file of this version didn't come. True when that is because of a new version, which is opening. */
    recover(): Promise<boolean> {
      return recovering ??= (async () => {
        try {
          const files = env.online() ? await published() : undefined;
          return files ? await reloadWhenFree(files, env.visible) : false;
        } catch {
          return false;
        } finally {
          recovering = undefined;
        }
      })();
    },
  };
}

/**
 * What the reload gives back to the account that was open: the screen, whether the balance was hidden
 * (never a value) and the months chosen, the app's and the one of Lançamentos.
 */
export type Place = { owner: string; link: string; hidden: boolean; month?: string; activityMonth?: string };

let place: Place | undefined;
export function rememberPlace(now: Place): () => void {
  place = now;
  return () => { place = undefined; };
}

type Memory = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/**
 * What goes through a reload and ends when the app is closed: opened by hand, it starts clean. Not the
 * history entry: WebKit sometimes loses its state in a reload, and the hidden balance would show.
 */
export const session: Memory = {
  getItem: (key) => sessionStorage.getItem(key),
  setItem: (key, value) => sessionStorage.setItem(key, value),
  removeItem: (key) => sessionStorage.removeItem(key),
};
const placeKey = "cintila-volta";

export function keepPlace(memory: Memory, { link: _address, ...kept }: Place) {
  try {
    memory.setItem(placeKey, JSON.stringify(kept));
  } catch {
    // The device keeps nothing: it opens as if by hand.
  }
}

const read = (kept: string) => {
  try {
    return JSON.parse(kept);
  } catch {
    return null;
  }
};
const monthOf = (value: unknown) => (typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : undefined);

/** What this opening gives back; undefined when the app was not reloaded for this account. In doubt, the balance stays hidden. */
export function placeKept(memory: Memory, owner: string): Omit<Place, "link" | "owner"> | undefined {
  let text: string | null;
  try {
    text = memory.getItem(placeKey);
  } catch {
    return undefined;
  }
  if (text === null) return undefined;
  const kept = read(text);
  if (typeof kept?.owner === "string" && kept.owner !== owner) return undefined;
  return { hidden: kept?.hidden !== false, month: monthOf(kept?.month), activityMonth: monthOf(kept?.activityMonth) };
}

/** Used once, and never by another account. True when there was something. */
export function forgetPlace(memory: Memory): boolean {
  try {
    const had = memory.getItem(placeKey) !== null;
    memory.removeItem(placeKey);
    return had;
  } catch {
    return false;
  }
}

/** The only way the app reloads itself, under the opening. */
export function reloadApp() {
  if (place) {
    keepPlace(session, place);
    history.replaceState(history.state, "", place.link);
  }
  setTimeout(() => location.reload(), coverReload(session));
}

let updater: ReturnType<typeof createUpdater> | undefined;

/** For a screen's file that failed to download: true (and the page about to go) when a new version replaced it. */
export async function recoverMissingFile(): Promise<boolean> {
  return await updater?.recover() ?? false;
}

const answerWithin = 8_000;
async function get(path: string, init?: RequestInit) {
  const response = await fetch(path, { ...init, signal: AbortSignal.timeout(answerWithin) });
  if (!response.ok) throw new Error(path);
  return { response, html: response.headers.get("content-type")?.includes("text/html") ?? false };
}

/** Starts watching. Only for the published app: in development there are no versions. */
export function watchUpdates() {
  // Read now: the screens opened later add files of their own to the page.
  // The whole page: the styles and the opening's script are in the body, after the opening.
  const running = filesOf(document.documentElement.innerHTML);
  if (!running.length) return;

  const edited = new Set<Field>();
  document.addEventListener("input", (event) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) {
      edited.add(event.target);
    }
  }, true);
  const typing = () => {
    for (const field of edited) if (!field.isConnected) edited.delete(field);
    return [...edited].some(keepsTyping);
  };

  const current = updater = createUpdater({
    running,
    page: async () => {
      const { response, html } = await get("/", { cache: "no-store" });
      if (!html) throw new Error("/");
      return response.text();
    },
    bring: async (file) => {
      const { response, html } = await get(file);
      // Right after a deploy the host can answer a file with the page.
      if (html) throw new Error(file);
      await response.arrayBuffer();
    },
    busy: () => heldUpdates() > 0 || document.querySelector("dialog[open]") !== null || typing(),
    visible: () => document.visibilityState === "visible",
    online: () => navigator.onLine,
    reload: reloadApp,
    memory: session,
    now: () => Date.now(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  const front = () => void current.check();
  document.addEventListener("visibilitychange", front);
  // Some returns of the installed iPhone app only fire one of these.
  window.addEventListener("pageshow", (event) => { if (event.persisted) front(); });
  window.addEventListener("focus", front);
  window.addEventListener("online", front);
  // An invite or reset link is still being read from the address: a reload would lose it.
  if (!location.hash) front();
}
