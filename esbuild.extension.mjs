import * as esbuild from 'esbuild';
import * as fs from 'node:fs';
import * as path from 'node:path';

const watch = process.argv.includes('--watch');

fs.mkdirSync('dist', { recursive: true });

function copyHelperScript() {
  const src = path.resolve('src/extension/scripts/rebaseEditorHelper.cjs');
  const dest = path.resolve('dist/rebaseEditorHelper.cjs');
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dest);
  }
}

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: ['src/extension/extension.ts'],
  bundle: true,
  outfile: 'dist/extension.js',
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  sourcemap: true,
  logLevel: 'info',
  plugins: [
    {
      name: 'copy-rebase-helper',
      setup(build) {
        build.onEnd(() => {
          copyHelperScript();
        });
      },
    },
  ],
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
