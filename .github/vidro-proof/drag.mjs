// The bar's gestures with the glass switched off, against master and the SHA before the fix.
import { engines, open, PNG, serve, tab, tabbar } from './lib.mjs';

const engine = process.argv[2];
const builds = { master: await serve('dist-master'), antes: await serve('dist-antes'), desligado: await serve('dist-off'), ligado: await serve('dist-depois') };
const browser = await engines[engine]();
let failed = 0;

const names = ['Início', 'Orçamento', 'Novo lançamento', 'Metas', 'Perfil'];
const current = (page) => tabbar(page).locator('.tabbar-row:not(.tabbar-zoom) [aria-current="page"]').textContent();

// [start item, start offset from its centre, end item, end offset]: items are about 70 px wide.
const gestures = [
  ['Início', 28, 'Orçamento', -28], ['Orçamento', -28, 'Início', 28], ['Início', 14, 'Orçamento', -18], ['Orçamento', -18, 'Início', 14],
  ['Metas', 28, 'Perfil', -28], ['Perfil', -28, 'Metas', 28], ['Início', 0, 'Perfil', 0], ['Perfil', 0, 'Início', 0],
  ['Início', 0, 'Metas', 0], ['Metas', 0, 'Orçamento', 0], ['Novo lançamento', -24, 'Orçamento', 20], ['Novo lançamento', 24, 'Metas', -20],
];

async function session(build) {
  const { ctx, page, log, cdp } = await open(browser, builds[build].url, '/');
  // Chromium gets real touches; Playwright has no touch drag for WebKit, so a mouse drags there.
  const finger = cdp
    ? (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    : async (type, x, y) => {
        if (type === 'touchStart') { await page.mouse.move(x, y); await page.mouse.down(); }
        else if (type === 'touchMove') await page.mouse.move(x, y);
        else await page.mouse.up();
      };
  const centre = async (name) => {
    const box = await tab(page, name).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const slide = async (from, to, { hold, wait = 100 } = {}) => {
    await finger('touchStart', from.x, from.y);
    await page.waitForTimeout(wait);
    for (let i = 1; i <= 6; i++) await finger('touchMove', from.x + ((to.x - from.x) * i) / 6, from.y);
    await page.waitForTimeout(150);
    if (!hold) await finger('touchEnd', to.x, from.y);
  };
  return { ctx, page, log, finger, centre, slide };
}

const rest = {};
for (const build of Object.keys(builds)) {
  const { ctx, page, log, finger, centre, slide } = await session(build);
  await page.waitForTimeout(build === 'ligado' ? 5000 : 1500);
  rest[build] = await tabbar(page).screenshot({ animations: 'disabled' });
  const wrong = [];
  let right = 0;
  const check = async (what, expected) => {
    await page.waitForTimeout(800);
    const now = await current(page);
    if (now === expected) right++;
    else wrong.push(`${what} (ficou em ${now}, esperado ${expected})`);
  };
  const go = async (name) => {
    if ((await current(page)) !== name) await tab(page, name).tap();
    await page.waitForTimeout(700);
  };
  for (const [a, da, b, db] of gestures) {
    // From a tab that is neither end, so that a gesture that does nothing shows.
    await go(['Início', 'Orçamento', 'Metas', 'Perfil'].find((n) => n !== a && n !== b));
    const from = await centre(a);
    const to = await centre(b);
    from.x += da;
    to.x += db;
    await slide(from, to);
    await check(`arrasto ${a} → ${b}, ${Math.round(Math.abs(to.x - from.x))} px`, b);
  }
  for (const name of ['Orçamento', 'Perfil']) {
    await go('Início');
    await tab(page, name).tap();
    await check(`toque ${name}`, name);
  }
  await go('Início');
  const held = await centre('Metas');
  await finger('touchStart', held.x, held.y);
  await page.waitForTimeout(700);
  await finger('touchEnd', held.x, held.y);
  await check('segurar Metas', 'Metas');
  await go('Início');
  await slide(await centre('Orçamento'), await centre('Novo lançamento'));
  await check('soltar no Novo', 'Início');
  const total = right + wrong.length;
  console.log(`== ${engine} ${build}: ${right}/${total}${wrong.length ? `\n  ${wrong.join('\n  ')}` : ''}`);
  if (build === 'desligado' && wrong.length) failed++;

  if (build === 'desligado' || build === 'ligado') {
    await go('Início');
    await tab(page, 'Novo lançamento').tap();
    const opened = await page.getByRole('dialog').first().waitFor({ timeout: 5000 }).then(() => true, () => false);
    console.log(`  toque em Novo abre: ${opened}`);
    if (!opened) failed++;
  }
  const errors = log.errors.filter((e) => e.startsWith('pageerror'));
  if (errors.length) { console.log(`  erros: ${errors.join(' | ')}`); failed++; }
  if (build === 'desligado') {
    const files = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
    const downloaded = files.some((f) => /\/runtime-/.test(f));
    console.log(`  baixou o desenhador: ${downloaded}`);
    if (downloaded) failed++;
  }
  await ctx.close();
}

// The marking goes with the finger while it is still down.
{
  const { ctx, page, centre, slide } = await session('desligado');
  await page.waitForTimeout(1000);
  await slide(await centre('Início'), await centre('Metas'), { hold: true });
  await page.waitForTimeout(900);
  const pill = await page.locator('.tabbar-pill').boundingBox();
  const metas = await centre('Metas');
  const off = Math.abs(pill.x + pill.width / 2 - metas.x);
  const ink = await page.evaluate(() => document.querySelector('.tabbar-item[data-over]')?.textContent);
  console.log(`marcação com o dedo ainda na tela: pílula a ${off.toFixed(1)} px de Metas, destaque em ${ink}`);
  if (off > 2 || ink !== 'Metas') failed++;
  await tabbar(page).screenshot({ path: `vidro-out/arrastando-${engine}.png` });
  await ctx.close();
}

// At rest nothing changed, pixel by pixel, against the SHA before this fix with the glass off.
const [a, b] = [PNG.sync.read(rest.antes), PNG.sync.read(rest.desligado)];
let different = a.width === b.width && a.height === b.height ? 0 : -1;
if (!different) for (let i = 0; i < a.data.length; i += 4) if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) different++;
console.log(`barra em repouso, antes x depois: ${different} px diferentes (${names.length} itens)`);
if (different) failed++;

await browser.close();
for (const server of Object.values(builds)) server.close();
console.log(`${engine}: ${failed} falha(s)`);
if (failed) process.exit(1);
