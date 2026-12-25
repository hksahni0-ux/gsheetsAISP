// Builds the Google Sheets (Apps Script) edition into apps-script/dist:
//   Code.gs          server functions (from apps-script/src/server.js)
//   Sidebar.html     the shared panel UI + CSS + bundled JS, inlined (Apps Script can't load module files)
//   appsscript.json  manifest with OAuth scopes
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'apps-script/dist');
fs.mkdirSync(out, { recursive: true });

const { outputFiles } = await build({
  entryPoints: [path.join(root, 'apps-script/src/client.js')],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  write: false,
  legalComments: 'none',
});
const js = outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

const panel = fs.readFileSync(path.join(root, 'extension/sidepanel.html'), 'utf8');
const bodyMatch = panel.match(/<body([^>]*)>([\s\S]*)<\/body>/);
if (!bodyMatch) throw new Error('extension/sidepanel.html has no <body>');
const bodyAttrs = bodyMatch[1];
const body = bodyMatch[2].replace(/<script[^>]*sidepanel\.js[^>]*><\/script>/, '');
if (/<(html|head)[\s>]/i.test(body)) throw new Error('Extracted body unexpectedly contains <html> or <head>');
const css = fs.readFileSync(path.join(root, 'extension/sidepanel.css'), 'utf8');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<base target="_blank">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
${css}
/* Sheets sidebar is ~300px wide */
.top-actions .icon-btn { width: 28px; }
.mode { max-width: 128px; }
</style>
</head>
<body${bodyAttrs}>
${body}
<script type="application/json" id="boot-data"><?!= boot ?></script>
<script>
${js}
</script>
</body>
</html>
`;

// Sidebar.html is an Apps Script template: any "<?" other than the boot preload would be run as a scriptlet.
if (html.split('<?').length !== 2) throw new Error('Sidebar.html must contain exactly one "<?" (the boot preload).');
fs.writeFileSync(path.join(out, 'Sidebar.html'), html);
fs.copyFileSync(path.join(root, 'apps-script/src/server.js'), path.join(out, 'Code.gs'));
fs.copyFileSync(path.join(root, 'apps-script/src/appsscript.json'), path.join(out, 'appsscript.json'));
console.log(`Built apps-script/dist (Sidebar.html ${(html.length / 1024).toFixed(0)} KB)`);
