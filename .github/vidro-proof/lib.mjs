// Temporary browser proof of dev4/vidro, run on the CI runner only. Removed before the PR is closed.
// Demo mode with invented data: nothing here reaches a server or uses a secret.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const tools = resolve(process.env.PROOF_TOOLS);
export const { chromium, webkit } = await import(pathToFileURL(join(tools, 'node_modules/playwright/index.mjs')).href);
export const { PNG } = (await import(pathToFileURL(join(tools, 'node_modules/pngjs/lib/png.js')).href)).default;

export const out = 'vidro-out';
mkdirSync(out, { recursive: true });
export const builds = { antes: 'dist-antes', depois: 'dist-depois' };

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

/** Serves a build with the production headers (CSP included) and gzip, as Cloudflare does. */
export async function serve(root) {
  const lines = readFileSync('public/_headers', 'utf8').split(/\r?\n/);
  const headers = {};
  for (let i = lines.indexOf('/*') + 1; i < lines.length && /^\s+\S/.test(lines[i]); i++) {
    const at = lines[i].indexOf(':');
    headers[lines[i].slice(0, at).trim()] = lines[i].slice(at + 1).trim();
  }
  const zipped = new Map();
  const server = createServer(async (req, res) => {
    let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
    if (!path || !extname(path)) path = 'index.html';
    try {
      const body = await readFile(join(root, path));
      const zip = /\.(html|js|css|svg|json)$/.test(path);
      if (zip && !zipped.has(path)) zipped.set(path, gzipSync(body));
      res.writeHead(200, { ...headers, 'Content-Type': types[extname(path)] ?? 'application/octet-stream', ...(zip ? { 'Content-Encoding': 'gzip' } : {}) });
      res.end(zip ? zipped.get(path) : body);
    } catch {
      res.writeHead(404, headers);
      res.end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

export const engines = {
  // The runner has no graphics card: WebGL runs in software (SwiftShader).
  chromium: () => chromium.launch({ channel: 'chromium', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }),
  webkit: () => webkit.launch(),
};

/** Runs before the page: frame gaps, long tasks, GL call times, what canvases write, tap delay. */
function probe() {
  const p = (window.__p = { csp: [], gaps: [], tasks: [], gl: [], texts: {}, contexts: [], glass: null, parallel: null, lat: [], delay: [], shell: null });
  // When the app first put its screen up: what happens before is the app starting, with or without glass.
  new MutationObserver((_, watcher) => {
    if (!document.querySelector('.app-shell:not([aria-busy="true"])')) return;
    p.shell = Math.round(performance.now());
    watcher.disconnect();
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy', 'class'] });
  document.addEventListener('securitypolicyviolation', (e) => p.csp.push(`${e.violatedDirective} ${e.blockedURI.slice(0, 40)}`));
  let last = performance.now();
  const frame = () => {
    const now = performance.now();
    if (now - last > 50) p.gaps.push({ at: Math.round(last), ms: Math.round(now - last) });
    last = now;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) p.tasks.push({ at: Math.round(e.startTime), ms: Math.round(e.duration) });
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const start = performance.now();
    const context = get.call(this, type, ...rest);
    if (type === 'webgl2') {
      p.gl.push({ name: 'getContext', at: Math.round(start), ms: performance.now() - start });
      if (context && !p.contexts.includes(context)) p.contexts.push(context);
    }
    if (type === '2d' && /lens-glass|gswitch-glass/.test(this.className) && p.glass === null) p.glass = Math.round(start);
    return context;
  };
  if (window.WebGL2RenderingContext) {
    const proto = WebGL2RenderingContext.prototype;
    for (const name of ['compileShader', 'linkProgram', 'getProgramParameter', 'getShaderParameter', 'drawArrays', 'texImage2D', 'generateMipmap', 'getExtension']) {
      const real = proto[name];
      proto[name] = function (...args) {
        const start = performance.now();
        const value = real.apply(this, args);
        const ms = performance.now() - start;
        if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') p.parallel = !!value;
        if (ms >= 2) p.gl.push({ name: name === 'getProgramParameter' ? `${name}:${args[1]}` : name, at: Math.round(start), ms });
        return value;
      };
    }
  }
  const fill = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
    p.texts[text] = true;
    return fill.call(this, text, ...rest);
  };
  // Time from a finger event to the second frame after it: what the person waits to see.
  for (const type of ['pointerdown', 'pointerup']) {
    window.addEventListener(type, (event) => {
      const start = performance.now();
      // How long the finger waited for the page to be free.
      p.delay.push(Math.max(0, Math.round(start - event.timeStamp)));
      requestAnimationFrame(() => requestAnimationFrame(() => p.lat.push({ type, ms: Math.round(performance.now() - start) })));
    }, { capture: true, passive: true });
  }
  // Desktop WebKit and headless runs may lack Web Push: a stand-in lets the demo screen turn it on.
  if (!window.Notification || Notification.permission !== 'granted') {
    let permission = 'default';
    window.Notification = class { static get permission() { return permission; } static async requestPermission() { return (permission = 'granted'); } };
  }
  if (!window.PushManager) window.PushManager = function PushManager() {};
}

export async function open(browser, base, path = '/', { width = 390, height = 844, theme = 'light', scale = 3, rate = 0, init, block, ...context } = {}) {
  const phone = width < 821;
  const ctx = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: phone ? scale : 1, hasTouch: phone, isMobile: phone,
    locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', colorScheme: theme, ...(block ? { serviceWorkers: 'block' } : {}), ...context,
  });
  if (block) await ctx.route(block, (route) => route.abort());
  await ctx.addInitScript(probe);
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const log = { errors: [], warnings: [] };
  page.on('console', (m) => (m.type() === 'error' ? log.errors : m.type() === 'warning' ? log.warnings : []).push(m.text().slice(0, 200)));
  page.on('pageerror', (e) => log.errors.push(`pageerror ${e.message.slice(0, 200)}`));
  let cdp = null;
  if (browser.browserType().name() === 'chromium') {
    cdp = await ctx.newCDPSession(page);
    if (rate) await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  }
  await page.goto(base + path, { waitUntil: 'load' });
  await page.locator('.app-shell:not([aria-busy="true"])').first().waitFor({ timeout: 30000 }).catch(() => {});
  // The opening covers the app until it has left.
  await page.waitForFunction(() => !document.getElementById('abertura'), null, { timeout: 15000 });
  // The period tabs live on the second tab of "Orçamento e Análise".
  if (path.includes('analytics')) {
    await page.getByRole('tab', { name: 'Análise' }).click({ timeout: 30000 });
    await page.getByRole('group', { name: 'Período da análise' }).waitFor({ timeout: 30000 });
    // The panel slides in: a finger aimed before it stops lands beside the control.
    await still(page.getByRole('group', { name: 'Período da análise' }));
  }
  return { ctx, page, log, cdp };
}

/** Turns the demo's notifications on, so the switches show. */
export async function alertsOn(page) {
  const button = page.getByRole('button', { name: 'Ativar notificações' });
  await button.or(page.getByRole('switch').first()).first().waitFor({ timeout: 30000 });
  if (await button.isVisible()) await button.click();
  await page.getByRole('switch').first().waitFor({ timeout: 30000 });
}

/** Waits for the glass to be set up; null where it never is (the build without it). */
export async function glass(page, limit = 20000) {
  await page.waitForFunction(() => window.__p.glass !== null, null, { timeout: limit }).catch(() => {});
  return page.evaluate(() => window.__p.glass);
}

/** Waits until the element stops moving. */
export async function still(locator) {
  let box = await locator.boundingBox();
  for (let i = 0; i < 50; i++) {
    await locator.page().waitForTimeout(200);
    const next = await locator.boundingBox();
    // Inside the screen too: before the slide starts the panel also holds still, off to the side.
    const inside = next && next.x >= 0 && next.x + next.width <= locator.page().viewportSize().width + 0.5;
    if (inside && box && Math.abs(next.x - box.x) < 0.5 && Math.abs(next.y - box.y) < 0.5) break;
    box = next;
  }
}

export const center = async (locator) => {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

export const tabbar = (page) => page.getByRole('navigation', { name: 'Navegação principal' });
export const tab = (page, name) => tabbar(page).getByRole('button', { name });

/** Press on one place, carry to another, and (unless `hold`) let go. */
export async function drag(page, from, to, { hold = false, steps = 10, wait = 250 } = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.waitForTimeout(wait);
  await page.mouse.move(to.x, to.y, { steps });
  await page.waitForTimeout(120);
  if (!hold) await page.mouse.up();
}

export const save = (name, data) => writeFileSync(join(out, name), JSON.stringify(data, null, 2));
export const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0);
  return { n: sorted.length, median: at(0.5), p95: at(0.95), max: at(1) };
};
