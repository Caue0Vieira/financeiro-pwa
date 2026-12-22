import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';

// appIcon.ts imports its neighbours without extension (Vite resolves them); give node the same.
register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier.startsWith('.') && !/\\.[a-z]+$/.test(specifier)) {
      try { return await next(specifier + '.ts', context); } catch {}
    }
    return next(specifier, context);
  }`));

const link = (attributes) => {
  const stored = { ...attributes };
  return { dataset: {}, getAttribute: (name) => stored[name] ?? null, setAttribute: (name, value) => { stored[name] = value; }, stored };
};
const favicons = [
  link({ rel: 'icon', type: 'image/svg+xml', href: '/icons/favicon.svg?v=6' }),
  link({ rel: 'icon', type: 'image/png', href: '/icons/favicon-32.png?v=6' }),
];
const touch = link({ rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.png?v=6' });
globalThis.document = {
  cookie: '',
  documentElement: { dataset: {} },
  head: {
    querySelectorAll: (selector) => (selector === 'link[rel="icon"]' ? favicons : []),
    querySelector: (selector) => (selector === 'link[rel="apple-touch-icon"]' ? touch : null),
  },
};
globalThis.location = { protocol: 'http:' };
const { applyAppIcon } = await import('./appIcon.ts');

test('the default icon keeps its own favicon files; a colour variant points every favicon at its 192 px icon, and going back restores them', () => {
  applyAppIcon('esmeralda');
  assert.deepEqual(favicons.map((l) => [l.stored.href, l.stored.type]), [['/icons/favicon.svg?v=6', 'image/svg+xml'], ['/icons/favicon-32.png?v=6', 'image/png']]);
  assert.equal(touch.stored.href, '/icons/apple-touch-icon.png?v=6');

  applyAppIcon('rubi');
  assert.deepEqual(favicons.map((l) => [l.stored.href, l.stored.type]), [['/icons/rubi/icon-192.png?v=6', 'image/png'], ['/icons/rubi/icon-192.png?v=6', 'image/png']]);
  assert.equal(touch.stored.href, '/icons/rubi/apple-touch-icon.png?v=6');
  assert.equal(document.documentElement.dataset.accent, 'rubi');
  assert.match(document.cookie, /app_icon=rubi/);

  applyAppIcon('esmeralda');
  assert.deepEqual(favicons.map((l) => [l.stored.href, l.stored.type]), [['/icons/favicon.svg?v=6', 'image/svg+xml'], ['/icons/favicon-32.png?v=6', 'image/png']]);
});
