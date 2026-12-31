import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig, type Plugin } from 'vite';

/**
 * Nothing may hold back the opening drawn by index.html: the styles go after it. The app (main.tsx)
 * only runs once it is on the screen (start.ts), but its files are in the page: they come right away,
 * and the service worker and the updates read there what a version is made of.
 *
 * With the general styles in the body, those of a lazy screen have to go there too: Vite adds them to the
 * head, where they would come first and lose every tie of specificity. Last in the body, they also hold
 * back nothing that is already on the screen.
 */
function openingFirst(): Plugin {
  const inHead = 'document.head.appendChild(link)';
  let lazyLast = false;
  return {
    name: 'opening-first',
    apply: 'build',
    transform: {
      filter: { id: /vite\/preload-helper/ },
      handler(code) {
        if (!code.includes(inHead)) throw new Error('Vite no longer adds the styles of a lazy screen the way vite.config.ts expects');
        lazyLast = true;
        return { code: code.replace(inHead, 'document.body.appendChild(link)'), map: null };
      },
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle, chunk: entry }) {
        const root = '<div id="root">';
        const chunks = Object.values(bundle ?? {}).filter((file) => file.type === 'chunk');
        const main = chunks.find((chunk) => chunk.facadeModuleId?.endsWith('/src/main.tsx'));
        if (!main || !html.includes(root)) throw new Error('main.tsx is not a file of its own, or the page lost its #root');
        if (!lazyLast) throw new Error('the styles of the lazy screens would come before the general ones');
        const inline = [...html.replace(/\r\n/g, '\n').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, script]) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`);
        const policy = /script-src ([^;]*);/.exec(readFileSync(new URL('./public/_headers', import.meta.url), 'utf8'))?.[1];
        if (policy !== ["'self'", ...inline].join(' ')) throw new Error(`the built page needs script-src 'self' ${inline.join(' ')} in public/_headers`);
        const files = new Set<string>();
        const add = (name: string) => {
          if (name === entry?.fileName || files.has(name)) return;
          files.add(name);
          chunks.find((chunk) => chunk.fileName === name)?.imports.forEach(add);
        };
        add(main.fileName);
        const styles = new Set(chunks.filter((chunk) => files.has(chunk.fileName)).flatMap((chunk) => [...chunk.viteMetadata?.importedCss ?? []]));
        const kept = html.match(/<link rel="stylesheet"[^>]*>/g) ?? [];
        for (const link of kept) html = html.replace(link, '');
        const links = [
          ...kept,
          ...[...styles].map((file) => `<link rel="stylesheet" crossorigin href="/${file}">`),
          ...[...files].filter((file) => !html.includes(file)).map((file) => `<link rel="modulepreload" crossorigin href="/${file}">`),
        ];
        return html.replace(root, () => `${links.join('\n')}\n${root}`);
      },
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: command === 'build' ? [cloudflare(), openingFirst()] : [],
  build: { target: 'safari16.4' },
}));
