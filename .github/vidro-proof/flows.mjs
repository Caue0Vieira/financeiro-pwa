// What must work, with and without the glass.
import { alertsOn, center, drag, engines, glass, open, out, save, serve, tab, tabbar } from './lib.mjs';

const engine = process.argv[2];
const after = await serve('dist-depois');
const off = engine === 'chromium' ? await serve('dist-off') : null;
const browser = await engines[engine]();
const results = [];
const expect = (ok, what) => {
  if (!ok) throw new Error(what);
};

async function check(name, path, options, work) {
  const session = await open(browser, options.base ?? after.url, path, options);
  try {
    if (path.includes('settings-alerts')) await alertsOn(session.page);
    const note = await work(session.page, session);
    const errors = session.log.errors.filter((e) => e.startsWith('pageerror'));
    expect(!errors.length, errors.join(' | '));
    results.push({ name, ok: true, note });
  } catch (error) {
    const seen = await session.page.evaluate(() => `${location.pathname}${location.search} | ${[...document.querySelectorAll('h1')].map((h) => h.textContent).join(', ')} | ${[...document.querySelectorAll('[role=tab]')].map((t) => `${t.textContent}=${t.getAttribute('aria-selected')}`).join(', ')}`).catch(() => '');
    await session.page.screenshot({ path: `${out}/falha-${engine}-${results.length}.png` }).catch(() => {});
    results.push({ name, ok: false, note: `${String(error.message ?? error).slice(0, 300)} [${seen}]` });
  }
  await session.ctx.close();
}

const current = (page) => tabbar(page).locator('.tabbar-row [aria-current="page"]').textContent();
// The lens comes up with its first frame: waits for it, since the runner's frames are slow.
const lensUp = (locator) =>
  locator.evaluate((el) => new Promise((resolve) => {
    const start = performance.now();
    const look = () => (el.dataset.lens === 'up' ? resolve(true) : performance.now() - start > 3000 ? resolve(false) : requestAnimationFrame(look));
    look();
  }));
const lensNow = (locator) => locator.evaluate((el) => el.dataset.lens === 'up');
const shown = (locator) => locator.evaluate((el) => getComputedStyle(el).display !== 'none');
// The runner draws in software, a few frames a second at times: wait for the lens itself.
const settle = async (page) => {
  await page.waitForTimeout(600);
  await page.waitForFunction(() => !document.querySelector('[data-lens]'), null, { timeout: 10000 }).catch(() => {});
};
const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const ready = async (page) => expect((await glass(page)) !== null, 'glass was never set up');
const periods = (page) => page.getByRole('group', { name: 'Período da análise' });
const pressed = (page) => periods(page).locator('[aria-pressed="true"]').textContent();

await check('barra: Novo é botão, sem papéis de aba', '/', {}, async (page) => {
  await tab(page, 'Novo lançamento').waitFor();
  expect((await tabbar(page).getByRole('button').count()) === 5, 'não são 5 botões');
  expect((await tabbar(page).locator('[role="tab"], [role="tablist"]').count()) === 0, 'há papel de aba');
});
await check('barra: seta do teclado não troca de tela', '/', {}, async (page) => {
  await ready(page);
  await tab(page, 'Início').focus();
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft']) await page.keyboard.press(key);
  await page.waitForTimeout(400);
  expect((await current(page)) === 'Início', `foi para ${await current(page)}`);
});
await check('barra: Enter no botão troca de tela', '/', {}, async (page) => {
  await tab(page, 'Metas').focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  expect((await current(page)) === 'Metas', `ficou em ${await current(page)}`);
});
await check('barra: toque em cada aba', '/', {}, async (page) => {
  await ready(page);
  for (const name of ['Orçamento', 'Metas', 'Perfil', 'Início']) {
    const at = await center(tab(page, name));
    await page.touchscreen.tap(at.x, at.y);
    await page.waitForTimeout(900);
    expect((await current(page)) === name, `toque em ${name} deu ${await current(page)}`);
  }
  await settle(page);
  expect(!(await lensNow(tabbar(page))), 'a lente não baixou');
});
await check('barra: arrastar leva a lente e escolhe', '/', {}, async (page) => {
  await ready(page);
  expect(!(await shown(tabbar(page).locator('canvas'))), 'canvas visível em repouso');
  await drag(page, await center(tab(page, 'Início')), await center(tab(page, 'Metas')), { hold: true });
  expect(await lensUp(tabbar(page)), 'sem lente no arrasto');
  expect(await shown(tabbar(page).locator('canvas')), 'canvas escondido no arrasto');
  expect((await wide(page)) <= 0, `tela alargou ${await wide(page)} px`);
  await page.mouse.up();
  await settle(page);
  expect((await current(page)) === 'Metas', `deu ${await current(page)}`);
  expect(!(await lensNow(tabbar(page))), 'a lente não baixou');
  expect(!(await shown(tabbar(page).locator('canvas'))), 'canvas ficou visível');
});
await check('barra: segurar sem mover escolhe', '/', {}, async (page) => {
  await ready(page);
  const at = await center(tab(page, 'Perfil'));
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await settle(page);
  expect((await current(page)) === 'Perfil', `deu ${await current(page)}`);
});
await check('barra: soltar no Novo não navega nem abre', '/', {}, async (page) => {
  await ready(page);
  await drag(page, await center(tab(page, 'Início')), await center(tab(page, 'Novo lançamento')));
  await settle(page);
  expect((await current(page)) === 'Início', `deu ${await current(page)}`);
  expect((await page.getByRole('dialog').count()) === 0, 'abriu um diálogo');
});
await check('barra: toque em Novo abre o lançamento', '/', {}, async (page) => {
  await ready(page);
  const at = await center(tab(page, 'Novo lançamento'));
  await page.touchscreen.tap(at.x, at.y);
  await page.getByRole('dialog').first().waitFor({ timeout: 5000 });
});
await check('abas de período: toque e arrasto', '/?abrir=analytics', {}, async (page) => {
  await ready(page);
  const button = (name) => periods(page).getByRole('button', { name });
  const week = await center(button('Semana'));
  await page.touchscreen.tap(week.x, week.y);
  await page.waitForTimeout(1500);
  expect((await pressed(page)) === 'Semana', `toque deu ${await pressed(page)}`);
  await drag(page, await center(button('Semana')), await center(button('Ano')), { hold: true });
  expect(await lensUp(periods(page)), 'sem lente no arrasto');
  expect((await wide(page)) <= 0, `tela alargou ${await wide(page)} px`);
  await page.mouse.up();
  await settle(page);
  expect((await pressed(page)) === 'Ano', `arrasto deu ${await pressed(page)}`);
  expect(!(await lensNow(periods(page))), 'a lente não baixou');
  await button('Ano').focus();
  await page.keyboard.press('ArrowLeft');
  expect((await pressed(page)) === 'Ano', 'a seta trocou o período');
  await button('Mês').focus();
  await page.keyboard.press('Space');
  await page.waitForTimeout(500);
  expect((await pressed(page)) === 'Mês', 'Espaço não escolheu');
});
await check('interruptor: toque, rótulo, teclado e arrasto alternam uma vez', '/?abrir=settings-alerts', {}, async (page) => {
  await ready(page);
  const input = page.getByRole('switch').first();
  const flips = async (how, act) => {
    const before = await input.isChecked();
    await act();
    await page.waitForTimeout(1400);
    expect((await input.isChecked()) === !before, `${how} não alternou uma vez`);
  };
  await flips('toque', async () => {
    const at = await center(input);
    await page.touchscreen.tap(at.x, at.y);
  });
  await flips('rótulo', () => page.locator('.cfg-switches .switch-row strong').first().click());
  await flips('teclado', async () => {
    await input.focus();
    await page.keyboard.press('Space');
  });
  const box = await input.boundingBox();
  const ends = [{ x: box.x + 16, y: box.y + box.height / 2 }, { x: box.x + box.width - 16, y: box.y + box.height / 2 }];
  for (let n = 0; n < 2; n++) {
    await flips('arrasto', async () => {
      const on = await input.isChecked();
      await drag(page, ends[on ? 1 : 0], ends[on ? 0 : 1], { wait: 100 });
    });
  }
  const before = await input.isChecked();
  const knob = ends[before ? 1 : 0];
  await drag(page, knob, { x: knob.x + (before ? -6 : 6), y: knob.y }, { wait: 100 });
  await page.waitForTimeout(1400);
  expect((await input.isChecked()) === before, 'arrasto que não sai do lado alternou');
  await input.tap();
  await page.waitForTimeout(100);
  expect((await wide(page)) <= 0, `tela alargou ${await wide(page)} px`);
});
await check('interruptor: sem conexão não muda', '/?abrir=settings-alerts', {}, async (page, { ctx }) => {
  await ready(page);
  const input = page.getByRole('switch').first();
  await ctx.setOffline(true);
  await page.waitForTimeout(500);
  const before = await input.isChecked();
  const at = await center(input);
  await page.touchscreen.tap(at.x, at.y);
  await page.waitForTimeout(600);
  expect((await input.isDisabled()) && (await input.isChecked()) === before, 'mudou sem conexão');
});
await check('menos movimento: só CSS', '/', { reducedMotion: 'reduce' }, async (page) => {
  await ready(page);
  await drag(page, await center(tab(page, 'Início')), await center(tab(page, 'Metas')), { hold: true });
  expect(!(await lensNow(tabbar(page))), 'lente com menos movimento');
  await page.mouse.up();
  const at = await center(tab(page, 'Perfil'));
  await page.touchscreen.tap(at.x, at.y);
  await page.waitForTimeout(600);
  expect((await current(page)) === 'Perfil', 'o toque não navegou');
});

const noWebgl = () => {
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    return type === 'webgl2' ? null : get.call(this, type, ...rest);
  };
};
const cssWorks = async (page) => {
  await page.waitForTimeout(4500);
  await drag(page, await center(tab(page, 'Início')), await center(tab(page, 'Metas')), { hold: true });
  expect(!(await lensNow(tabbar(page))), 'lente sem vidro');
  await page.mouse.up();
  const at = await center(tab(page, 'Perfil'));
  await page.touchscreen.tap(at.x, at.y);
  await page.waitForTimeout(600);
  expect((await current(page)) === 'Perfil', 'o toque não navegou');
};
await check('sem WebGL2: fica o CSS', '/', { init: noWebgl }, cssWorks);
await check('pedaço do vidro não carrega: fica o CSS', '/', { block: '**/assets/runtime-*.js' }, cssWorks);
await check('WebGL perdido: fica o CSS e o vidro volta sozinho', '/', {}, async (page) => {
  await ready(page);
  await page.waitForTimeout(500);
  const had = await page.evaluate(() => {
    window.__lose = window.__p.contexts[0]?.getExtension('WEBGL_lose_context');
    window.__lose?.loseContext();
    return !!window.__lose;
  });
  expect(had, 'sem WEBGL_lose_context');
  await page.waitForTimeout(1600);
  await drag(page, await center(tab(page, 'Início')), await center(tab(page, 'Metas')), { hold: true });
  expect(!(await lensNow(tabbar(page))), 'lente com o contexto perdido');
  await page.mouse.up();
  await page.waitForTimeout(600);
  await page.evaluate(() => window.__lose.restoreContext());
  await page.waitForTimeout(2500);
  await drag(page, await center(tab(page, 'Metas')), await center(tab(page, 'Perfil')), { hold: true });
  expect(await lensUp(tabbar(page)), 'o vidro não voltou');
  await page.mouse.up();
});
await check('saldo escondido: o vidro só desenha nomes', '/', {}, async (page) => {
  await ready(page);
  const hide = page.getByRole('button', { name: /(Ocultar|Esconder).*(valor|saldo)/i }).first();
  const hidden = (await hide.count()) > 0;
  if (hidden) await hide.click();
  await drag(page, await center(tab(page, 'Início')), await center(tab(page, 'Metas')));
  await settle(page);
  const texts = Object.keys(await page.evaluate(() => window.__p.texts));
  const names = ['Início', 'Orçamento', 'Novo', 'Metas', 'Perfil'];
  expect(texts.length > 0 && texts.every((t) => names.includes(t)), `desenhou ${texts.join(', ')}`);
  return `textos no canvas: ${texts.join(', ')}; botão de esconder ${hidden ? 'acionado' : 'não achado'}`;
});
await check('355 px: sem rolagem de lado', '/?abrir=settings-alerts', { width: 355, height: 700 }, async (page) => {
  await ready(page);
  const at = await center(page.getByRole('switch').first());
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.waitForTimeout(300);
  expect((await wide(page)) <= 0, `tela alargou ${await wide(page)} px`);
  await page.mouse.up();
  await drag(page, await center(tab(page, 'Perfil')), await center(tab(page, 'Metas')), { hold: true });
  expect((await wide(page)) <= 0, `tela alargou ${await wide(page)} px na barra`);
  await page.mouse.up();
});
await check('1440: barra escondida, abas e interruptor', '/?abrir=analytics', { width: 1440, height: 900 }, async (page) => {
  expect(!(await page.locator('nav.tabbar').isVisible()), 'barra visível no computador');
  await ready(page);
  const button = (name) => periods(page).getByRole('button', { name });
  await drag(page, await center(button('Mês')), await center(button('Ano')), { hold: true });
  expect(await lensUp(periods(page)), 'sem lente nas abas');
  await page.mouse.up();
  await settle(page);
  expect((await pressed(page)) === 'Ano', `deu ${await pressed(page)}`);
  await button('Mês').click();
  await page.waitForTimeout(500);
  expect((await pressed(page)) === 'Mês', 'clique não escolheu');
});
if (engine === 'chromium') {
  await check('arrastar o dedo nas abas de período não troca para Orçamento', '/?abrir=analytics', {}, async (page, { cdp }) => {
    const group = periods(page);
    const from = await center(group.getByRole('button', { name: 'Ano' }));
    const to = await center(group.getByRole('button', { name: 'Semana' }));
    const hit = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.period-glass'), from);
    expect(hit, `o dedo não caiu nas abas (${Math.round(from.x)}, ${Math.round(from.y)})`);
    const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: from.y }] });
    await touch('touchStart', from.x);
    for (let i = 1; i <= 8; i++) await touch('touchMove', from.x + ((to.x - from.x) * i) / 8);
    await touch('touchEnd');
    await settle(page);
    expect((await page.getByRole('tab', { name: 'Análise' }).getAttribute('aria-selected')) === 'true', 'voltou para Orçamento');
  });
}
if (off) {
  await check('chave desligada: nada da lib é baixado', '/', { base: off.url }, async (page) => {
    await page.waitForTimeout(5000);
    const files = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
    expect(!files.some((f) => /\/runtime-/.test(f)), 'baixou o desenhador');
    expect((await page.evaluate(() => window.__p.glass)) === null, 'criou o vidro');
    await cssWorks(page);
  });
}

save(`fluxos-${engine}.json`, results);
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FALHA'} ${r.name}${r.note ? ` — ${r.note}` : ''}`);
console.log(`${engine}: ${results.filter((r) => r.ok).length}/${results.length}`);
await browser.close();
after.close();
off?.close();
if (results.some((r) => !r.ok)) process.exit(1);
