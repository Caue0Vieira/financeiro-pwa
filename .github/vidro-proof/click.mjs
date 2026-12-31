// Late click after a drag (iOS), before and after, and the screens with the glass switched off.
import { alertsOn, center, engines, glass, open, serve, tab, tabbar } from './lib.mjs';

const engine = process.argv[2];
const builds = { bloqueado: await serve('dist-antes'), novo: await serve('dist-depois'), desligado: await serve('dist-off') };
const browser = await engines[engine]();
let failed = 0;

// The browser's own click is swallowed and one is sent 40 ms after the finger lifts, where it went down.
function lateClick() {
  let armed = false;
  let target = null;
  addEventListener('pointerdown', (e) => { if (armed) target = e.target.closest('button, input'); }, true);
  addEventListener('click', (e) => { if (armed && e.isTrusted) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  addEventListener('pointerup', () => {
    if (!armed) return;
    const at = target;
    setTimeout(() => { armed = false; at.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); }, 40);
  });
  window.__late = () => { armed = true; };
}

async function slide(page, from, dx, { late = true } = {}) {
  if (late) await page.evaluate(() => window.__late());
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.waitForTimeout(150);
  await page.mouse.move(from.x + dx, from.y, { steps: 6 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(700);
}

async function run(build, name, path, work) {
  const { ctx, page, log } = await open(browser, builds[build].url, path, { init: lateClick });
  const lines = [];
  const check = (what, ok) => {
    lines.push(`${ok ? 'ok   ' : 'FALHA'} ${what}`);
    if (!ok && build !== 'bloqueado') failed++;
  };
  try {
    if (path.includes('settings-alerts')) await alertsOn(page);
    if (build !== 'desligado' && (await glass(page)) === null) throw new Error('o vidro não subiu');
    await page.waitForTimeout(500);
    await work(page, check);
    const errors = log.errors.filter((e) => e.startsWith('pageerror'));
    check('sem erro de página', !errors.length);
    if (build === 'desligado') {
      const files = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
      check('o desenhador não é baixado', !files.some((f) => /\/runtime-/.test(f)));
    }
  } catch (error) {
    check(String(error.message ?? error).slice(0, 300), false);
  }
  console.log(`== ${engine} ${build} ${name}\n${lines.join('\n')}`);
  await ctx.close();
}

// The knob's centre is 21 px in from the end it rests on.
const knob = async (input) => {
  const box = await input.boundingBox();
  const on = await input.isChecked();
  return { on, dir: on ? -1 : 1, at: { x: on ? box.x + box.width - 21 : box.x + 21, y: box.y + box.height / 2 } };
};

async function switches(page, check, late) {
  const input = page.getByRole('switch').first();
  for (const px of [12, 18, 22]) {
    for (let n = 0; n < 4; n++) {
      const { on, dir, at } = await knob(input);
      await slide(page, at, dir * px, { late });
      check(`arrasto ${px} px (${on ? 'desligar' : 'ligar'})`, (await input.isChecked()) !== on);
    }
  }
}

const flips = async (input, check, what, act) => {
  const before = await input.isChecked();
  await act();
  await input.page().waitForTimeout(700);
  check(what, (await input.isChecked()) !== before);
};

for (const build of ['bloqueado', 'novo']) {
  await run(build, 'interruptor, clique 40 ms depois', '/?abrir=settings-alerts', async (page, check) => {
    const input = page.getByRole('switch').first();
    await switches(page, check, true);
    const { at, dir } = await knob(input);
    await flips(input, check, 'toque que treme 4 px alterna', () => slide(page, at, dir * 4));
    await flips(input, check, 'toque', () => input.tap());
    await flips(input, check, 'tecla logo após o arrasto', async () => {
      const k = await knob(input);
      const before = k.on;
      await page.evaluate(() => window.__late());
      await page.mouse.move(k.at.x, k.at.y);
      await page.mouse.down();
      await page.mouse.move(k.at.x + k.dir * 18, k.at.y, { steps: 4 });
      await page.mouse.up();
      await page.waitForTimeout(80);
      await input.press('Space');
      await page.waitForTimeout(500);
      check('arrasto e tecla: volta ao estado de antes', (await input.isChecked()) === before);
      await input.press('Space');
    });
  });
}

const periods = (page) => page.getByRole('group', { name: 'Período da análise' });
const pressed = (page) => periods(page).locator('[aria-pressed="true"]').textContent();
const current = (page) => tabbar(page).locator('.tabbar-row [aria-current="page"]').textContent();

// From 6 px inside one item to 8 px inside its neighbour: less than iOS needs to drop the click.
async function across(page, from, to) {
  const [a, b] = [await from.boundingBox(), await to.boundingBox()];
  const right = b.x > a.x;
  const start = right ? a.x + a.width - 6 : a.x + 6;
  const end = right ? b.x + 8 : b.x + b.width - 8;
  await slide(page, { x: start, y: a.y + a.height / 2 }, end - start);
}

for (const build of ['bloqueado', 'novo']) {
  await run(build, 'abas de período, clique 40 ms depois', '/?abrir=analytics', async (page, check) => {
    const button = (name) => periods(page).getByRole('button', { name });
    for (const [a, b] of [['Semana', 'Mês'], ['Ano', 'Mês'], ['Mês', 'Ano'], ['Mês', 'Semana']]) {
      await across(page, button(a), button(b));
      check(`arrasto ${a} → ${b} (ficou em ${await pressed(page)})`, (await pressed(page)) === b);
    }
    await button('Ano').tap();
    await page.waitForTimeout(700);
    check('toque novo', (await pressed(page)) === 'Ano');
  });
  await run(build, 'barra, clique 40 ms depois', '/', async (page, check) => {
    for (const [a, b] of [['Início', 'Orçamento'], ['Metas', 'Perfil']]) {
      await across(page, tab(page, a), tab(page, b));
      check(`arrasto ${a} → ${b} (ficou em ${await current(page)})`, (await current(page)) === b);
    }
    await tab(page, 'Início').tap();
    await page.waitForTimeout(700);
    check('toque novo', (await current(page)) === 'Início');
  });
}

await run('desligado', 'interruptor', '/?abrir=settings-alerts', async (page, check) => {
  const input = page.getByRole('switch').first();
  await flips(input, check, 'toque', () => input.tap());
  await flips(input, check, 'rótulo', () => page.locator('.cfg-switches .switch-row strong').first().click());
  await flips(input, check, 'teclado', () => input.press('Space'));
  await flips(input, check, 'arrasto de 14 px (checkbox nativo)', async () => {
    const { at, dir } = await knob(input);
    await slide(page, at, dir * 14, { late: false });
  });
  check('tem o tamanho do interruptor', (await input.boundingBox()).width >= 60);
});
await run('desligado', 'abas de período', '/?abrir=analytics', async (page, check) => {
  for (const name of ['Semana', 'Ano', 'Mês']) {
    await periods(page).getByRole('button', { name }).tap();
    await page.waitForTimeout(500);
    check(`toque em ${name}`, (await pressed(page)) === name);
  }
});
await run('desligado', 'barra', '/', async (page, check) => {
  for (const name of ['Orçamento', 'Metas', 'Perfil', 'Início']) {
    await tab(page, name).tap();
    await page.waitForTimeout(700);
    check(`toque em ${name}`, (await current(page)) === name);
  }
  await tab(page, 'Novo lançamento').tap();
  await page.getByRole('dialog').first().waitFor({ timeout: 5000 });
  check('Novo abre o lançamento', true);
});

await browser.close();
for (const server of Object.values(builds)) server.close();
console.log(`${engine}: ${failed} falha(s) no novo e no desligado`);
if (failed) process.exit(1);
