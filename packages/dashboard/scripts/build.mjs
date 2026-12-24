import { copyFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'app-dist');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Two entries: the developer dashboard, and the customer page that must stay light and keyless.
const result = await build({
  entryPoints: {
    app: join(root, 'app/main.ts'),
    checkout: join(root, 'app/checkout.ts'),
    reconciliation: join(root, 'app/reconciliation.ts'),
    'app-styles': join(root, 'app/styles.css'),
  },
  outdir: out,
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  loader: { '.woff2': 'file' },
  assetNames: '[name]-[hash]',
  publicPath: '/assets/',
  metafile: true,
  logLevel: 'warning',
});
// esbuild names the CSS bundle after its entry
renameSync(join(out, 'app-styles.css'), join(out, 'app.css'));
const fonts = Object.keys(result.metafile.outputs).filter((f) => f.endsWith('.woff2')).map((f) => basename(f));
writeFileSync(join(out, 'fonts.json'), JSON.stringify(fonts));
copyFileSync(join(root, 'app/index.html'), join(out, 'index.html'));
copyFileSync(join(root, 'app/checkout.html'), join(out, 'checkout.html'));
copyFileSync(join(root, 'app/reconciliation.html'), join(out, 'reconciliation.html'));
console.log(`dashboard: built app-dist/ (${fonts.length} font files)`);
