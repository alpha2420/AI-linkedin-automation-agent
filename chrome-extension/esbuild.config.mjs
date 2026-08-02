import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const watch = process.argv.includes('--watch');
// `http://localhost:5050/*` in manifest.json's host_permissions is dev-only
// (the local backend) — fine for `build`/`watch`, but an unnecessary
// attack-surface/store-review nit in a shipped build. `--production` strips it.
const production = process.argv.includes('--production');

const entryPoints = [
  { in: path.join(root, 'src/background/index.ts'), out: 'background/index' },
  { in: path.join(root, 'src/content/index.ts'), out: 'content/index' },
  { in: path.join(root, 'src/popup/popup.ts'), out: 'popup/popup' },
  { in: path.join(root, 'src/options/options.ts'), out: 'options/options' }
];

function writeManifest() {
  const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  if (production) {
    manifest.host_permissions = manifest.host_permissions.filter(
      (origin) => !origin.startsWith('http://localhost')
    );
  }
  writeFileSync(path.join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

function copyStaticAssets() {
  mkdirSync(dist, { recursive: true });
  writeManifest();
  cpSync(path.join(root, 'icons'), path.join(dist, 'icons'), { recursive: true });

  for (const dir of ['popup', 'options']) {
    for (const ext of ['html', 'css']) {
      const src = path.join(root, 'src', dir, `${dir}.${ext}`);
      if (existsSync(src)) {
        mkdirSync(path.join(dist, dir), { recursive: true });
        cpSync(src, path.join(dist, dir, `${dir}.${ext}`));
      }
    }
  }
}

const buildOptions = {
  entryPoints,
  bundle: true,
  outdir: dist,
  // IIFE, not ESM: content scripts and popup/options <script> tags run as classic
  // scripts, so top-level `import`/`export` syntax in the output would throw a
  // SyntaxError. IIFE keeps every bundle self-contained with no module semantics.
  format: 'iife',
  target: 'chrome115',
  sourcemap: true,
  logLevel: 'info',
  // panel.css is imported as a raw string and inlined into a Shadow DOM
  // <style> tag at runtime (see content/panel/panel.ts) instead of being
  // loaded via a <link> to a chrome-extension:// URL — that keeps the
  // content script fully self-contained with no need for
  // `web_accessible_resources` in the manifest.
  loader: { '.css': 'text' }
};

copyStaticAssets();

if (watch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log('Watching for changes...');
} else {
  await esbuild.build(buildOptions);
  console.log('Build complete.');
}
