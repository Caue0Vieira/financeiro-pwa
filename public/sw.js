const CACHE_NAME = 'financeiro-static-v14';
/** The app's page: every screen is the same HTML. Kept so the app opens without internet. */
const SHELL_PATH = '/';
const OFFLINE_PATH = '/offline.html';
const STATIC_PATHS = new Set([
  OFFLINE_PATH,
  '/offline.css',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable.png',
  '/icons/apple-touch-icon.png',
]);

self.addEventListener('install', (event) => {
  event.waitUntil(Promise.all([
    caches.open(CACHE_NAME).then((cache) => cache.addAll([OFFLINE_PATH, '/offline.css'])),
    // The first visit loads before the worker takes over: keep the app's page from here too, so it
    // already opens without internet. Failing only postpones it to the next visit.
    fetch(SHELL_PATH).then((response) => (response.ok && !response.redirected ? keepShell(response) : undefined)).catch(() => {}),
  ]));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    self.clients.claim(),
    caches.keys().then((keys) => Promise.all(keys
      .filter((key) => key.startsWith('financeiro-static-') && key !== CACHE_NAME)
      .map((key) => caches.delete(key)))),
  ]));
});

/** A cached response as a new one: navigations refuse redirected and re-encoded responses. */
const fresh = (cached) => {
  const headers = new Headers(cached.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(cached.body, { status: cached.status, headers });
};

// The page is only kept after the files it needs are: a kept page always opens. It holds no
// account data, which the app keeps (and deletes) by itself.
const keepShell = async (response) => {
  const cache = await caches.open(CACHE_NAME);
  const html = await response.clone().text();
  const files = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]))];
  await Promise.all(files.map(async (path) => {
    if (await cache.match(path)) return;
    // Right after a deploy the host can answer a file with the page for a few seconds.
    const file = await fetch(path);
    if (!file.ok || file.headers.get('content-type')?.includes('text/html')) throw new Error(path);
    await cache.put(path, file);
  }));
  await cache.put(SHELL_PATH, response);
};

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    const isApp = url.pathname === SHELL_PATH;
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (isApp && response.ok && !response.redirected && response.headers.get('content-type')?.includes('text/html')) {
          event.waitUntil(keepShell(response.clone()).catch(() => {}));
        }
        return response;
      } catch {
        // Hosts can redirect .html to a clean URL. Use a fresh response when
        // serving the cached page to a navigation with a manual redirect mode.
        const page = (isApp && await caches.match(SHELL_PATH)) || await caches.match(OFFLINE_PATH);
        return page ? fresh(page) : Response.error();
      }
    })());
    return;
  }

  // The manifest is never cached: the Worker answers it with the icon chosen in the app.
  const isStatic = STATIC_PATHS.has(url.pathname)
    || url.pathname.startsWith('/assets/')
    || url.pathname.startsWith('/icons/');
  if (!isStatic) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && !response.headers.get('content-type')?.includes('text/html')) {
      await cache.put(request, response.clone());
    }
    return response;
  })());
});

// Push notifications (sent by the Worker, see src/worker/notifications.ts). The payload is
// { title, body, url, tag }; `url` is a screen of the app such as "/?abrir=commitments".
const appUrl = (value) => {
  try {
    const url = new URL(value || '/', self.location.origin);
    return url.origin === self.location.origin ? url.pathname + url.search : '/';
  } catch {
    return '/';
  }
};

self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    message = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(self.registration.showNotification(message.title || 'Cintila', {
    body: message.body || '',
    tag: message.tag || undefined,
    icon: '/icons/icon-192.png',
    lang: 'pt-BR',
    data: { url: appUrl(message.url) },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = appUrl(event.notification.data && event.notification.data.url);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
    // An open app switches screens itself (FinanceApp listens); otherwise open it on that screen.
    if (open) {
      open.postMessage({ type: 'open', url });
      return open.focus();
    }
    return self.clients.openWindow(url);
  })());
});
