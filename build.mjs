// Bundles src/main.js -> dist/game.js for the Electron renderer.
// Usage: node build.mjs [--prod] [--watch]
//        node build.mjs --web [--prod] [--out=dist-web] [--build=N] [--musicDir=music]   browser/PWA static site
//        (scripts/web/build-web.mjs, docs/handoff/FIX-WEB.md; the exe bundle below is not affected)
import * as esbuild from 'esbuild';
import fs from 'node:fs';

if (process.argv.includes('--web')) {
  const { buildWeb } = await import('./scripts/web/build-web.mjs');
  await buildWeb({ argv: process.argv });
  process.exit(0);
}

const prod = process.argv.includes('--prod');
const watch = process.argv.includes('--watch');

const nodeBuiltins = [
  'fs', 'path', 'os', 'dgram', 'net', 'crypto', 'child_process', 'url', 'util', 'events', 'stream',
  'electron', 'node:*',
];

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));

const options = {
  entryPoints: ['src/main.js'],
  bundle: true,
  outfile: 'dist/game.js',
  format: 'iife',
  platform: 'browser',
  target: 'chrome130',
  external: nodeBuiltins,
  sourcemap: prod ? false : 'linked',
  minify: prod,
  legalComments: 'none',
  define: {
    __GAME_VERSION__: JSON.stringify(pkg.version),
    __PROD__: JSON.stringify(prod),
  },
  logLevel: 'info',
  loader: { '.wasm': 'binary', '.glsl': 'text', '.ttf': 'dataurl', '.woff2': 'dataurl', '.png': 'dataurl' },
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('watching...');
} else {
  await esbuild.build(options);
}
