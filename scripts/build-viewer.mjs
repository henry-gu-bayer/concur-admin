/**
 * Build `viewer.html` in the project root from `viewer/`.
 *
 * The output is one self-contained file: CSS and JS are inlined, there is no
 * network request and no build step at open time. That is the whole point — the
 * package and the reader can be handed to someone who does not have this app.
 *
 * Run: node scripts/build-viewer.mjs   (also wired into `npm run build`)
 */
import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'viewer.html');

const result = await build({
  entryPoints: [join(root, 'viewer', 'viewer.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'ConcurExportViewer',
  target: ['es2020'],
  minify: true,
  legalComments: 'none',
  write: false,
});

const script = result.outputFiles[0].text;
const styles = await readFile(join(root, 'viewer', 'viewer.css'), 'utf-8');

// A closing script tag inside the bundle would end the inline block early.
const safeScript = script.replace(/<\/script/gi, '<\\/script');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Configuration export viewer</title>
<style>
${styles}
</style>
</head>
<body>
<div id="viewer"></div>
<script>
${safeScript}
ConcurExportViewer.mount(document.getElementById('viewer'));
</script>
</body>
</html>
`;

await writeFile(output, html, 'utf-8');
console.log(`viewer.html written (${(html.length / 1024).toFixed(1)} KB)`);
