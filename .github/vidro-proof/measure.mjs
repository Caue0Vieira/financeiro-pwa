// Cold opens (fresh browser context each), before and after, turn about on the same machine.
import { alertsOn, builds, center, drag, engines, glass, open, save, serve, stats, tab } from './lib.mjs';

const engine = process.argv[2];
const opens = Number(process.argv[3] ?? 40);
const rate = Number(process.argv[4] ?? 0);
const routes = [['inicio', '/'], ['analise', '/?abrir=analytics'], ['avisos', '/?abrir=settings-alerts']];
const servers = {};
for (const [name, dir] of Object.entries(builds)) servers[name] = await serve(dir);
const browser = await engines[engine]();
const rows = [];

for (let i = 0; i < opens; i++) {
  const [screen, path] = routes[i % routes.length];
  for (const build of i % 2 ? ['depois', 'antes'] : ['antes', 'depois']) {
    const { ctx, page, log } = await open(browser, servers[build].url, path, { rate });
    let failure = null;
    try {
      if (screen === 'avisos') await alertsOn(page);
      // The same untouched wait for both builds; the glass sets itself up inside it.
      await page.waitForTimeout(3500);
      const ready = build === 'depois' ? await glass(page) : null;
      await page.waitForTimeout(500);
      const from = await page.evaluate(() => performance.now());
      await page.evaluate(() => ((window.__p.lat = []), (window.__p.delay = [])));
      // First use of each control of the screen, the moment the glass first has to draw.
      if (screen === 'analise') {
        const tabs = page.getByRole('group', { name: 'Período da análise' });
        await drag(page, await center(tabs.getByRole('button', { name: 'Mês' })), await center(tabs.getByRole('button', { name: 'Ano' })));
      } else if (screen === 'avisos') {
        const first = await center(page.getByRole('switch').first());
        await page.touchscreen.tap(first.x, first.y);
      }
      await page.waitForTimeout(500);
      await drag(page, await center(tab(page, /In[ií]cio|Perfil|Orçamento/).first()), await center(tab(page, 'Metas')));
      await page.waitForTimeout(700);
      const goal = await center(tab(page, 'Início'));
      await page.touchscreen.tap(goal.x, goal.y);
      await page.waitForTimeout(900);
      const p = await page.evaluate(() => ({ ...window.__p, contexts: window.__p.contexts.length }));
      const block = (list) => Math.max(0, ...list.map((e) => e.ms));
      rows.push({
        build, screen, i, ready,
        gap: block(p.gaps), task: block(p.tasks),
        gapUse: block(p.gaps.filter((e) => e.at >= from)),
        // A gap that began before the screen was up is the app starting; the rest is counted apart.
        gapStart: block(p.gaps.filter((e) => e.at <= (p.shell ?? 0))),
        gapAfter: block(p.gaps.filter((e) => e.at > (p.shell ?? 0))),
        taskAfter: block(p.tasks.filter((e) => e.at > (p.shell ?? 0))),
        // Whatever blocked while the glass was setting itself up.
        gapSetUp: p.glass === null ? 0 : block(p.gaps.filter((e) => e.at + e.ms >= p.glass - 150 && e.at <= p.glass + 1500)),
        shell: p.shell,
        delay: p.delay,
        lat: p.lat.map((e) => e.ms),
        gl: Math.round(Math.max(0, ...p.gl.map((e) => e.ms))),
        glCalls: p.gl.map((e) => ({ ...e, ms: Math.round(e.ms) })).filter((e) => e.ms >= 10),
        parallel: p.parallel, csp: p.csp.length, errors: log.errors.filter((e) => !/Content Security Policy/.test(e)),
      });
    } catch (error) {
      failure = String(error).slice(0, 300);
      rows.push({ build, screen, i, failure });
    }
    await ctx.close();
  }
  if (i % 5 === 4) {
    console.log(`${engine}: ${i + 1}/${opens}`);
    report();
  }
}
await browser.close();
for (const server of Object.values(servers)) server.close();
console.log(JSON.stringify(report(), null, 1));

// Written as it goes: a run cut short still leaves what it measured.
function report() {
const summary = {};
for (const build of Object.keys(builds)) {
  const mine = rows.filter((r) => r.build === build && !r.failure);
  const byName = {};
  for (const call of mine.flatMap((r) => r.glCalls)) (byName[call.name] ??= []).push(call.ms);
  summary[build] = {
    opens: mine.length,
    failures: rows.filter((r) => r.build === build && r.failure).length,
    frameGapWholeOpen: stats(mine.map((r) => r.gap)),
    longTask: stats(mine.map((r) => r.task)),
    frameGapOnFirstUse: stats(mine.map((r) => r.gapUse)),
    opensOver500ms: mine.filter((r) => Math.max(r.gap, r.task) > 500).length,
    firstUseOver500ms: mine.filter((r) => r.gapUse > 500).length,
    gapWhileAppStarts: stats(mine.map((r) => r.gapStart)),
    gapAfterScreenUp: stats(mine.map((r) => r.gapAfter)),
    longTaskAfterScreenUp: stats(mine.map((r) => r.taskAfter)),
    afterScreenUpOver500ms: mine.filter((r) => Math.max(r.gapAfter, r.taskAfter) > 500).length,
    gapWhileGlassSetsUp: build === 'depois' ? stats(mine.map((r) => r.gapSetUp)) : null,
    fingerWait: stats(mine.flatMap((r) => r.delay)),
    tapToPaint: stats(mine.flatMap((r) => r.lat)),
    glassSetUpAt: build === 'depois' ? stats(mine.filter((r) => r.ready).map((r) => r.ready)) : null,
    glassNeverSetUp: build === 'depois' ? mine.filter((r) => !r.ready).length : null,
    parallelCompile: build === 'depois' ? mine.some((r) => r.parallel) : null,
    slowestGlCalls: Object.fromEntries(Object.entries(byName).map(([name, list]) => [name, stats(list)])),
    errors: [...new Set(mine.flatMap((r) => r.errors))].slice(0, 10),
    cspViolations: Math.max(0, ...mine.map((r) => r.csp)),
  };
}
save(`aberturas-${engine}${rate ? `-cpu${rate}x` : ''}.json`, { summary, rows });
return summary;
}
