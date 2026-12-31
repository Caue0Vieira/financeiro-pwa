// Screenshots (390 and 1440, light and dark), the lens in the middle of a gesture, the bar's
// contrast over strong colours, and a video of a cold open with a running clock.
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { PNG, alertsOn, builds, center, drag, engines, glass, open, out, save, serve, tab, tabbar } from './lib.mjs';

const engine = process.argv[2];
const servers = {};
for (const [name, dir] of Object.entries(builds)) servers[name] = await serve(dir);
const browser = await engines[engine]();
const routes = [['inicio', '/'], ['analise', '/?abrir=analytics'], ['avisos', '/?abrir=settings-alerts']];
const file = (name) => join(out, `${engine}-${name}.png`);
const problems = [];

async function session(build, path, options, work) {
  const s = await open(browser, servers[build].url, path, { scale: 2, ...options });
  try {
    if (path.includes('settings-alerts')) await alertsOn(s.page);
    await s.page.waitForTimeout(3000);
    if (build === 'depois') await glass(s.page);
    await s.page.waitForTimeout(800);
    await work(s.page);
  } catch (error) {
    problems.push(`${build} ${path}: ${String(error.message ?? error).slice(0, 200)}`);
  }
  await s.ctx.close();
}

for (const build of Object.keys(builds)) {
  for (const theme of ['light', 'dark']) {
    for (const [screen, path] of routes) {
      for (const width of [390, 1440]) {
        await session(build, path, { theme, width, height: width === 390 ? 844 : 900 }, async (page) => {
          await page.screenshot({ path: file(`${build}-${screen}-${width}-${theme}`) });
        });
      }
    }
    // The bar while held and while dragged.
    await session(build, '/', { theme }, async (page) => {
      const bar = await tabbar(page).boundingBox();
      const clip = { x: 0, y: bar.y - 24, width: 390, height: bar.height + 38 };
      const from = await center(tab(page, 'Início'));
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.waitForTimeout(600);
      await page.screenshot({ path: file(`${build}-barra-segurando-${theme}`), clip });
      for (const [step, name] of [['Orçamento', 'orcamento'], ['Novo lançamento', 'novo'], ['Metas', 'metas']]) {
        const to = await center(tab(page, step));
        await page.mouse.move(to.x - 12, to.y, { steps: 8 });
        await page.waitForTimeout(350);
        await page.screenshot({ path: file(`${build}-barra-arrastando-${name}-${theme}`), clip });
      }
      await page.mouse.up();
    });
    await session(build, '/?abrir=analytics', { theme }, async (page) => {
      const group = page.getByRole('group', { name: 'Período da análise' });
      const box = await group.boundingBox();
      const clip = { x: 0, y: box.y - 20, width: 390, height: box.height + 40 };
      const from = await center(group.getByRole('button', { name: 'Mês' }));
      const to = await center(group.getByRole('button', { name: 'Ano' }));
      await drag(page, from, { x: (from.x + to.x) / 2, y: to.y }, { hold: true, wait: 500 });
      await page.waitForTimeout(400);
      await page.screenshot({ path: file(`${build}-abas-arrastando-${theme}`), clip });
      await page.mouse.up();
    });
    await session(build, '/?abrir=settings-alerts', { theme }, async (page) => {
      const input = page.getByRole('switch').first();
      const box = await input.boundingBox();
      const clip = { x: box.x - 220, y: box.y - 24, width: 220 + box.width + 30, height: box.height + 52 };
      await page.screenshot({ path: file(`${build}-interruptor-parado-${theme}`), clip });
      const at = await center(input);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.waitForTimeout(600);
      await page.screenshot({ path: file(`${build}-interruptor-apertado-${theme}`), clip });
      await page.mouse.up();
    });
  }
}

// Contrast of the bar's names over strong colours: the names are hidden, and every pixel that was
// behind each one is compared with its ink.
const luminance = ([r, g, b]) => {
  const f = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const backs = { preto: '#000000', azul: '#2a6fd6', verde: '#0b5a47', laranja: '#f08c1e', branco: '#ffffff', faixas: 'repeating-linear-gradient(90deg,#000 0 22px,#fff 22px 44px)' };
const contrast = [];
for (const build of Object.keys(builds)) {
  for (const theme of ['light', 'dark']) {
    for (const [name, color] of Object.entries(backs)) {
      await session(build, '/', { theme }, async (page) => {
        await page.evaluate((color) => {
          const block = document.createElement('div');
          block.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:130px;z-index:5;background:${color}`;
          document.querySelector('nav.tabbar').before(block);
        }, color);
        await page.waitForTimeout(300);
        const bar = await tabbar(page).boundingBox();
        await page.screenshot({ path: file(`${build}-contraste-${name}-${theme}`), clip: { x: 0, y: bar.y - 16, width: 390, height: bar.height + 30 } });
        const labels = await page.evaluate(() => {
          const draw = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          return [...document.querySelectorAll('nav.tabbar > .tabbar-row:not(.tabbar-zoom) > button')].map((button) => {
            const span = button.querySelector(':scope > span:last-child');
            const range = document.createRange();
            range.selectNodeContents(span);
            const r = range.getBoundingClientRect();
            draw.clearRect(0, 0, 1, 1);
            draw.fillStyle = getComputedStyle(span).color;
            draw.fillRect(0, 0, 1, 1);
            return { text: span.textContent, ink: [...draw.getImageData(0, 0, 1, 1).data], box: { x: r.x, y: r.y + 1, width: r.width, height: r.height - 2 } };
          });
        });
        // The names are compared with what is behind them: their own ink and the round "+" above are put away.
        await page.evaluate(() => {
          for (const el of document.querySelectorAll('.tabbar-item, .tabbar-item > span')) {
            el.style.setProperty('transition', 'none', 'important');
            el.style.setProperty('color', 'transparent', 'important');
          }
          for (const orb of document.querySelectorAll('.tabbar-add-orb')) orb.style.visibility = 'hidden';
        });
        await page.waitForTimeout(200);
        for (const { text, ink, box } of labels) {
          const png = PNG.sync.read(await page.screenshot({ clip: box, scale: 'css' }));
          let worst = 21;
          for (let i = 0; i < png.data.length; i += 4) {
            const back = [png.data[i], png.data[i + 1], png.data[i + 2]];
            const alpha = ink[3] / 255;
            const mixed = back.map((v, c) => ink[c] * alpha + v * (1 - alpha));
            worst = Math.min(worst, ratio(luminance(mixed), luminance(back)));
          }
          contrast.push({ build, theme, back: name, label: text, ratio: Math.round(worst * 10) / 10 });
        }
      });
    }
  }
}
const worst = {};
for (const row of contrast) {
  const key = `${row.build} ${row.theme}`;
  if (!worst[key] || row.ratio < worst[key].ratio) worst[key] = row;
}
save(`contraste-${engine}.json`, { worst, contrast });
console.log('pior contraste dos nomes da barra', JSON.stringify(worst, null, 1));

// Cold open on video. The clock is redrawn every frame: a freeze shows as a stopped number.
const clock = () => {
  addEventListener('DOMContentLoaded', () => {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;top:2px;left:2px;z-index:99999;padding:2px 6px;background:#000;color:#0f0;font:12px monospace;pointer-events:none';
    document.body.append(el);
    const tick = () => {
      el.textContent = `${(performance.now() / 1000).toFixed(2)} s`;
      requestAnimationFrame(tick);
    };
    tick();
  });
  addEventListener('pointerdown', (e) => {
    const dot = document.createElement('div');
    dot.style.cssText = `position:fixed;left:${e.clientX - 12}px;top:${e.clientY - 12}px;width:24px;height:24px;border-radius:50%;background:#ffd40099;z-index:99999;pointer-events:none`;
    document.body.append(dot);
    setTimeout(() => dot.remove(), 350);
  }, true);
};
{
  const { ctx, page } = await open(browser, servers.depois.url, '/', { scale: 1, init: clock, recordVideo: { dir: join(out, 'video'), size: { width: 390, height: 844 } } });
  const video = page.video();
  const tap = async (locator) => {
    const at = await center(locator);
    await page.touchscreen.tap(at.x, at.y);
    await page.waitForTimeout(900);
  };
  try {
    await page.waitForTimeout(4500);
    await tap(tab(page, 'Metas'));
    await drag(page, await center(tab(page, 'Metas')), await center(tab(page, 'Início')), { steps: 30 });
    await page.waitForTimeout(900);
    await tap(tab(page, 'Orçamento'));
    await tap(page.getByRole('tab', { name: 'Análise' }).or(page.getByRole('button', { name: 'Análise', exact: true })).first());
    const group = page.getByRole('group', { name: 'Período da análise' });
    await tap(group.getByRole('button', { name: 'Semana' }));
    await drag(page, await center(group.getByRole('button', { name: 'Semana' })), await center(group.getByRole('button', { name: 'Ano' })), { steps: 30 });
    await page.waitForTimeout(900);
    await tap(tab(page, 'Perfil'));
    await tap(page.getByRole('button', { name: /Notificações/ }).first());
    await alertsOn(page);
    await page.waitForTimeout(800);
    await tap(page.getByRole('switch').first());
    await tap(page.getByRole('switch').first());
  } catch (error) {
    problems.push(`video: ${String(error.message ?? error).slice(0, 200)}`);
  }
  await ctx.close();
  renameSync(await video.path(), join(out, `video-frio-${engine}-390.webm`));
}
save(`telas-problemas-${engine}.json`, problems);
console.log('problemas', JSON.stringify(problems, null, 1));
await browser.close();
for (const server of Object.values(servers)) server.close();
