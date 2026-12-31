// Weight of what an open downloads, and processor time while scrolling and while idle.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { builds, engines, glass, open, save, serve, stats } from './lib.mjs';

const result = {};
const servers = {};
for (const [name, dir] of Object.entries(builds)) servers[name] = await serve(dir);
const browser = await engines.chromium();
const gz = (file) => gzipSync(readFileSync(file)).length;

for (const [build, dir] of Object.entries(builds)) {
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  const first = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
  const all = readdirSync(join(dir, 'assets')).filter((f) => /\.(js|css)$/.test(f));
  const sum = (list, ext) => list.filter((f) => f.endsWith(ext)).reduce((t, f) => t + gz(f), 0);
  const { ctx, page } = await open(browser, servers[build].url, '/');
  const before = new Set();
  await page.waitForTimeout(500);
  for (const url of await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name))) before.add(url);
  await page.waitForTimeout(6000);
  const after = (await page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name))).filter((u) => !before.has(u));
  await ctx.close();
  result[build] = {
    htmlJsGzip: sum(first.map((f) => join(dir, f)), '.js'),
    htmlCssGzip: sum(first.map((f) => join(dir, f)), '.css'),
    allJsGzip: sum(all.map((f) => join(dir, 'assets', f)), '.js'),
    allCssGzip: sum(all.map((f) => join(dir, 'assets', f)), '.css'),
    fetchedLater: after.filter((u) => /\.js$/.test(u)).map((u) => ({ file: u.split('/').pop(), gzip: gz(join(dir, 'assets', u.split('/').pop())) })),
  };
}

// Home, processor slowed 4x, the same finger gestures; `glass` is set up before measuring.
const runs = { antes: { scroll: [], idle: [] }, depois: { scroll: [], idle: [] } };
for (let i = 0; i < 6; i++) {
  for (const build of i % 2 ? ['depois', 'antes'] : ['antes', 'depois']) {
    const { ctx, page, cdp } = await open(browser, servers[build].url, '/', { rate: 4 });
    await page.waitForTimeout(4000);
    if (build === 'depois') await glass(page);
    await page.waitForTimeout(3000);
    await cdp.send('Performance.enable');
    const busy = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value;
    const measure = async (work) => {
      const [a, start] = [await busy(), Date.now()];
      await work();
      return ((await busy()) - a) * 1000 / ((Date.now() - start) / 1000);
    };
    runs[build].idle.push(await measure(() => page.waitForTimeout(4000)));
    runs[build].scroll.push(await measure(async () => {
      for (let n = 0; n < 4; n++) {
        for (const distance of [-700, 700]) {
          await cdp.send('Input.synthesizeScrollGesture', { x: 195, y: 500, yDistance: distance, speed: 900, gestureSourceType: 'touch' });
        }
      }
    }));
    await ctx.close();
  }
}
for (const build of Object.keys(builds)) {
  result[build].mainThreadMsPerSecondScrolling = stats(runs[build].scroll);
  result[build].mainThreadMsPerSecondIdle = stats(runs[build].idle);
}
save('custo.json', result);
console.log(JSON.stringify(result, null, 1));
await browser.close();
for (const server of Object.values(servers)) server.close();
