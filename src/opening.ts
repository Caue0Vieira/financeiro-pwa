/**
 * The opening (the icon, with the light going up its arrow) is drawn by index.html before any file of the app, and
 * public/assets/abertura-cintila-v2.js plays its way out. Here is the app's side: start after it is on
 * the screen, and say when there is something to show. It never decides access and never delays a request.
 */
declare global {
  interface Window { aberturaCintila?: { pronto: () => void } }
}

/**
 * checking: no session answer yet. loading: signed in, dashboard on the way.
 * panel: dashboard on screen. direct: signed in but another screen (load error, password setup).
 * offline: the offline screen. signed-out: welcome or login.
 */
export type OpeningState = "checking" | "loading" | "panel" | "direct" | "offline" | "signed-out";

/** Longest wait for the dashboard after the session answers; then the skeleton shows. */
export const panelCap = 1_200;
/** The way out takes 1.5 s at most: still there after this, its script broke. */
const outWithin = 3_000;

/** How long the opening still stays, in ms, once the app gets to `state`; undefined while there is nothing to show. */
export function openingStays(state: OpeningState): number | undefined {
  if (state === "checking") return undefined;
  return state === "loading" ? panelCap : 0;
}

const drawn = (page: Pick<Document, "getElementById"> = document) => page.getElementById("abertura");
export const isOpening = () => drawn() !== null;

/**
 * The first frame comes out between two calls of requestAnimationFrame. A page in the background has no
 * frames, so the app starts after `limit` anyway.
 */
export function afterFirstDrawing(page: Document, limit = 300): Promise<void> {
  if (!drawn(page)) return Promise.resolve();
  return new Promise((start) => {
    setTimeout(start, limit);
    requestAnimationFrame(() => requestAnimationFrame(() => start()));
  });
}

/** The app has something to show. Without the opening's script (it failed to download), it just goes. */
export function endOpening() {
  // This one, not whatever is there later: a reload right after may have its own over the app (coverReload).
  const opening = drawn();
  if (!window.aberturaCintila) return opening?.remove();
  window.aberturaCintila.pronto();
  setTimeout(() => opening?.remove(), outWithin);
}

/** Runs `then` once the opening has left the page; at once when there is none. */
export function afterOpening(then: () => void) {
  if (!isOpening()) return then();
  const watcher = new MutationObserver(() => {
    if (isOpening()) return;
    watcher.disconnect();
    then();
  });
  watcher.observe(document.body, { childList: true });
}

let still: HTMLElement | undefined;
/** Keeps a copy of the opening, before it leaves the page, for a reload on a new version. */
export function keepOpening() {
  still = drawn()?.cloneNode(true) as HTMLElement | undefined;
}

/** The fade in of .ac-parada (index.html), and a frame more. */
export const coveredIn = 200;

/**
 * Before the app reloads itself: the opening, still, fades in over the app, and the page that comes starts
 * from that same frame (index.html reads `ac-troca`). Nothing empty shows in between, however long it takes.
 * With the opening on the screen, the new page just opens again. Returns how long to wait, in ms.
 */
export function coverReload(memory: Pick<Storage, "setItem" | "removeItem">): number {
  const opening = drawn();
  try {
    if (opening) memory.removeItem("ac-abriu");
    else memory.setItem("ac-troca", "1");
  } catch {
    // Nothing kept on this device: the opening shows as on any start.
  }
  if (opening || !still) return 0;
  still.className = "ac-parada";
  document.documentElement.setAttribute("data-ac-troca", "");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", document.documentElement.dataset.theme === "dark" ? "#070f0f" : "#edf5f0");
  document.body.append(still);
  return coveredIn;
}
