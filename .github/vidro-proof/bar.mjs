// What shows through the tab bar: why the blur is or is not drawn, and whether any text behind the
// bar stays sharp, at rest and while held, before and after, on the three screens.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG, alertsOn, builds, center, engines, glass, open, out, save, serve, tab, tabbar } from './lib.mjs';

const engine = process.argv[2];
const name = `${engine}-${process.platform === 'darwin' ? 'macos' : 'linux'}`;
const servers = {};
for (const [build, dir] of Object.entries(builds)) servers[build] = await serve(dir);
const browser = await engines[engine]();

const luminance = (r, g, b) => {
  const f = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const round = (v) => Math.round(v * 100) / 100;

/** `sharp`: strongest step between pixels 2 CSS px apart (a letter's edge). `range`: lightest against darkest. */
function measure(buffer) {
  const { width, height, data } = PNG.sync.read(buffer);
  const l = new Float64Array(width * height);
  for (let i = 0; i < l.length; i++) l[i] = luminance(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
  let sharp = 1, low = 1, high = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = l[y * width + x];
      low = Math.min(low, v);
      high = Math.max(high, v);
      if (x >= 4) sharp = Math.max(sharp, ratio(v, l[y * width + x - 4]));
      if (y >= 4) sharp = Math.max(sharp, ratio(v, l[(y - 4) * width + x]));
    }
  }
  return { sharp: round(sharp), range: round(ratio(high, low)) };
}

// What the build really ships for the bar.
const built = {};
for (const [build, dir] of Object.entries(builds)) {
  const assets = join(dir, 'assets');
  const css = readdirSync(assets).filter((f) => f.endsWith('.css')).map((f) => readFileSync(join(assets, f), 'utf8')).join('\n');
  built[build] = (css.match(/[^{}]*\.tabbar(?![-\w])[^{}]*\{[^{}]*\}/g) ?? [])
    .filter((rule) => /backdrop-filter|--tab-fill|--tab-tint/.test(rule))
    .map((rule) => rule.slice(0, 80).split('{')[0] + ' { ' + (rule.match(/(--tab-fill|--tab-tint|background|(-webkit-)?backdrop-filter):[^;}]+/g) ?? []).join('; ') + ' }');
}

// A bare page: black text under a panel that asks for nothing but the blur.
async function bare() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 300 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.setContent(`<body style="margin:0;background:#fff;color:#000;font:700 22px sans-serif">
    ${'<div style="padding:4px 12px">Moradia R$ 1.880,00 Salario Hoje</div>'.repeat(9)}
    <div style="position:fixed;left:0;right:0;top:150px;height:150px;background:rgba(255,255,255,.2);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px)"></div>`);
  await page.waitForTimeout(800);
  const result = {
    outsideThePanel: measure(await page.screenshot({ clip: { x: 0, y: 0, width: 390, height: 120 } })),
    underThePanel: measure(await page.screenshot({ clip: { x: 40, y: 190, width: 310, height: 80 } })),
  };
  await page.screenshot({ path: join(out, `${name}-pagina-minima.png`) });
  await ctx.close();
  return result;
}

// The hardest case: black text on white and white on black, both behind the bar.
const worst = () => {
  const block = document.createElement('div');
  block.style.cssText = 'position:fixed;left:0;right:0;bottom:0;height:130px;z-index:5;font:700 20px sans-serif;overflow:hidden;background:#fff';
  block.innerHTML = Array.from({ length: 8 }, (_, i) => `<div style="white-space:nowrap;padding:0 6px;${i % 2 ? 'background:#000;color:#fff' : 'color:#000'}">Moradia R$ 1.880,00 Salario Hoje + R$ 1.200,00</div>`).join('');
  document.querySelector('nav.tabbar').before(block);
};
const scenes = [
  ['pior', '/', null, 'Início'],
  ['inicio', '/', 'Salário', 'Início'],
  ['avisos', '/?abrir=settings-alerts', 'Dia de aporte', 'Perfil'],
  ['analise', '/?abrir=analytics', 'Moradia', 'Orçamento'],
];
const rows = [];
let why = null;
// The glass rules against the order of the sheets in the build: what the page really computes.
const css = [];
for (const [build] of Object.entries(builds)) {
  for (const theme of ['light', 'dark']) {
    for (const [screen, path, text, current] of scenes) {
      const { ctx, page } = await open(browser, servers[build].url, path, { theme, scale: 2 });
      try {
        if (screen === 'avisos') await alertsOn(page);
        await page.waitForTimeout(3000);
        if (build === 'depois') await glass(page);
        const nav = tabbar(page);
        if (build === 'depois') css.push({ screen, theme, ...(await page.evaluate(() => {
          const of = (selector, ...names) => {
            const el = document.querySelector(selector);
            return el && Object.fromEntries(names.map((n) => [n, getComputedStyle(el)[n]]));
          };
          return {
            bar: of('nav.tabbar', 'backgroundColor', 'position', 'borderTopLeftRadius'),
            knob: of('.gswitch-input', 'width', 'height', 'appearance', 'backgroundColor'),
            group: of('.cfg-switches', 'overflowX'),
            track: of('.period-glass', 'borderTopLeftRadius', 'backgroundColor', 'paddingTop'),
            pill: of('.period-glass > [aria-pressed="true"]', 'backgroundColor', 'backgroundImage', 'borderTopLeftRadius', 'boxShadow'),
          };
        })) });
        let bar = await nav.boundingBox();
        if (!text) await page.evaluate(worst);
        // The line of text goes right behind the bar's names.
        // The one on this screen: the other panel of a swiped page holds the same names off to the side.
        const matches = page.getByText(text ?? 'Início');
        const onScreen = await matches.evaluateAll((nodes) => nodes.findIndex((n) => {
          const r = n.getBoundingClientRect();
          return r.width > 0 && r.left >= 0 && r.right <= 390;
        }));
        const behind = matches.nth(Math.max(0, onScreen));
        if (text) await behind.evaluate((node, middle) => {
          const box = node.getBoundingClientRect();
          window.scrollBy(0, box.top + box.height / 2 - middle);
        }, bar.y + bar.height * 0.6);
        await page.waitForTimeout(700);
        bar = await nav.boundingBox();
        const target = text ? await behind.boundingBox() : null;
        const isBehind = !text || (!!target && target.y < bar.y + bar.height && target.y + target.height > bar.y);
        why ??= await nav.evaluate((el) => {
          const style = getComputedStyle(el);
          const ancestors = [];
          for (let node = el.parentElement; node; node = node.parentElement) {
            const s = getComputedStyle(node);
            const found = Object.entries({ filter: s.filter, opacity: s.opacity, transform: s.transform, willChange: s.willChange, mixBlendMode: s.mixBlendMode, contain: s.contain, isolation: s.isolation })
              .filter(([, v]) => v && !['none', '1', 'auto', 'normal'].includes(v));
            if (found.length) ancestors.push(`${node.tagName.toLowerCase()}.${node.className}: ${found.map((f) => f.join('=')).join(', ')}`);
          }
          return {
            supportsBackdropFilter: CSS.supports('backdrop-filter', 'blur(2px)'),
            supportsWebkitBackdropFilter: CSS.supports('-webkit-backdrop-filter', 'blur(2px)'),
            computed: style.backdropFilter ?? null,
            computedWebkit: style.webkitBackdropFilter ?? null,
            background: style.backgroundColor,
            ancestors,
          };
        });
        const clip = { x: 0, y: bar.y - 30, width: 390, height: Math.min(bar.height + 44, 844 - bar.y + 30) };
        const inside = { x: bar.x + 30, y: bar.y + 4, width: bar.width - 60, height: bar.height - 8 };
        const bare = async () => {
          const put = (hide) => nav.evaluate((el, hide) => {
            for (const part of el.querySelectorAll('.tabbar-row, .tabbar-pill, .lens-glass')) {
              if (hide) part.style.setProperty('visibility', 'hidden', 'important');
              else part.style.removeProperty('visibility');
            }
          }, hide);
          await put(true);
          await page.waitForTimeout(300);
          const value = measure(await page.screenshot({ clip: inside }));
          await put(false);
          await page.waitForTimeout(200);
          return value;
        };
        const file = (state) => join(out, `${name}-${build}-barra-${screen}-${state}-${theme}.png`);
        await page.screenshot({ path: file('parada'), clip });
        rows.push({ build, theme, screen, state: 'parada', isBehind, ...(await bare()) });
        const at = await center(tab(page, current));
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.waitForTimeout(900);
        await page.screenshot({ path: file('toque'), clip });
        const lens = await nav.evaluate((el) => el.dataset.lens ?? null);
        rows.push({ build, theme, screen, state: 'toque', isBehind, lens, ...(await bare()) });
        await page.mouse.up();
      } catch (error) {
        rows.push({ build, theme, screen, failure: String(error.message ?? error).slice(0, 200) });
      }
      await ctx.close();
    }
  }
}
const wrong = css.flatMap(({ screen, theme, bar, knob, group, track, pill }) => {
  const bad = [];
  if (bar.position !== 'fixed' || bar.backgroundColor === 'rgba(0, 0, 0, 0)') bad.push('barra');
  if (screen === 'avisos' && (knob?.width !== '64px' || knob.height !== '28px' || group?.overflowX !== 'clip')) bad.push('interruptores');
  if (screen === 'analise' && (track?.borderTopLeftRadius !== '999px' || track.paddingTop !== '2px' || pill?.borderTopLeftRadius !== '999px' || pill.backgroundImage !== 'none' || pill.boxShadow !== 'none')) bad.push('abas');
  return bad.map((what) => `${screen} ${theme}: ${what}`);
});
const report = { css, wrong, browser: `${engine} ${browser.version()} on ${process.platform}`, built, why, barePage: await bare(), rows };
save(`barra-${name}.json`, report);
console.log(JSON.stringify({ ...report, rows: undefined }, null, 1));
console.log(`CSS do vidro fora do esperado: ${wrong.length ? wrong.join('; ') : 'nada'}`);
if (wrong.length || !css.length) process.exitCode = 1;
for (const r of rows) console.log([r.build, r.theme, r.screen, r.state, r.failure ?? `sharp ${r.sharp} range ${r.range}${r.isBehind ? '' : ' (texto fora da barra)'}${r.state === 'toque' ? ` lens ${r.lens}` : ''}`].join(' | '));
await browser.close();
// The check: after the change, nothing behind the bar keeps an edge sharp enough to be a letter.
const readable = rows.filter((r) => r.build === 'depois' && (r.failure || r.sharp > 1.01));
console.log(`texto legível atrás da barra (depois): ${readable.length} de ${rows.filter((r) => r.build === 'depois').length}`);
if (readable.length) process.exitCode = 1;
for (const server of Object.values(servers)) server.close();
