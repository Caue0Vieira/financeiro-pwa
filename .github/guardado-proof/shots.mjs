// Temporary browser proof of dev3/guardado, run on the CI runner only. Removed before the PR is closed.
// Demo mode with invented data: nothing here reaches a server or uses a secret.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const tools = resolve(process.env.PROOF_TOOLS);
const { chromium } = await import(pathToFileURL(join(tools, 'node_modules/playwright/index.mjs')).href);
const out = 'guardado-out';
mkdirSync(out, { recursive: true });

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

/** Serves a build with the production headers (CSP included). */
async function serve(root) {
  const lines = readFileSync('public/_headers', 'utf8').split(/\r?\n/);
  const headers = {};
  for (let i = lines.indexOf('/*') + 1; i < lines.length && /^\s+\S/.test(lines[i]); i++) {
    const at = lines[i].indexOf(':');
    headers[lines[i].slice(0, at).trim()] = lines[i].slice(at + 1).trim();
  }
  const server = createServer(async (req, res) => {
    let path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
    if (!path || !extname(path)) path = 'index.html';
    try {
      const body = await readFile(join(root, path));
      res.writeHead(200, { ...headers, 'Content-Type': types[extname(path)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404, headers);
      res.end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const screens = { inicio: ['home', '.networth-card'], patrimonio: ['networth', '.portfolio-overview'], contas: ['cards', '.bank-group'] };
const sizes = { 390: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, 1440: { viewport: { width: 1440, height: 900 } } };
const browser = await chromium.launch();
const measures = [];
const problems = [];

async function open(url, size, theme) {
  const context = await browser.newContext({ ...sizes[size], colorScheme: theme, reducedMotion: 'reduce', locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await context.addInitScript((value) => {
    localStorage.setItem('finance-welcome-seen', 'yes');
    localStorage.setItem('finance-theme', value);
  }, theme === 'dark' ? 'dark' : 'light');
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`${url} ${error.message}`));
  page.on('console', (message) => message.type() === 'error' && problems.push(`${url} ${message.text()}`));
  return { context, page };
}

const settle = async (page, selector) => {
  await page.waitForSelector(selector, { state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(2500);
};

async function shot(page, name) {
  const found = await page.evaluate(() => ({
    height: document.scrollingElement.scrollHeight,
    overflow: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth,
  }));
  measures.push({ name, ...found });
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
}

for (const [build, root] of [['depois', 'dist-depois'], ['estados', 'dist-estados']]) {
  const server = await serve(root);
  for (const size of Object.keys(sizes)) {
    for (const [theme, label] of [['light', 'claro'], ['dark', 'escuro']]) {
      for (const [screen, [target, selector]] of Object.entries(screens)) {
        const { context, page } = await open(server.url, size, theme);
        await page.goto(`${server.url}/?abrir=${target}`);
        await settle(page, selector);
        await shot(page, `${build}-${screen}-${size}-${label}`);
        await context.close();
      }
    }
  }
  if (build === 'estados') {
    // Eye closed on Início, then in-app to Patrimônio and Contas: the reserve stays hidden.
    for (const size of Object.keys(sizes)) {
      const { context, page } = await open(server.url, size, 'light');
      await page.goto(`${server.url}/?abrir=home`);
      await settle(page, '.networth-card');
      await page.getByRole('button', { name: 'Ocultar valores' }).first().click();
      await shot(page, `olho-inicio-${size}`);
      await page.locator('.networth-card').click();
      await settle(page, '.portfolio-overview');
      await shot(page, `olho-patrimonio-${size}`);
      await page.getByRole('button', { name: /Cofrinho/ }).click();
      await settle(page, '.bank-group');
      await shot(page, `olho-contas-${size}`);
      await context.close();
    }
  }
  server.close();
}

await browser.close();
writeFileSync(join(out, 'medidas.json'), JSON.stringify({ measures, problems }, null, 2));
console.log(JSON.stringify({ measures, problems }, null, 2));
