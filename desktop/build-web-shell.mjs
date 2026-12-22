// Build a single self-contained chart-standalone.html from public/ so NoobChart Worker 2
// opens instantaneously (<0.5s) via WKWebView.loadSimulatedRequest at origin https://www.noobchart.com
// with zero Vercel CSS/JS/font revalidation stalls (live assets serve max-age=0, must-revalidate).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB_DIR = path.join(ROOT, 'public');
const OUT_DIR = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(ROOT, 'desktop', 'build', 'web-shell');

function escapeInlineJs(js) {
  return js.replace(/<\/script/gi, '<\\/script');
}
function escapeInlineCss(css) {
  return css.replace(/<\/style/gi, '<\\/style');
}
function toDataJsUrl(js) {
  return `data:text/javascript;charset=utf-8;base64,${Buffer.from(js, 'utf8').toString('base64')}`;
}

export function buildWebShell({ pubDir = PUB_DIR, outDir = OUT_DIR } = {}) {
  let html = fs.readFileSync(path.join(pubDir, 'chart.html'), 'utf8');
  const buildIdRaw = fs.existsSync(path.join(pubDir, 'build-id.json'))
    ? JSON.parse(fs.readFileSync(path.join(pubDir, 'build-id.json'), 'utf8'))
    : {};
  const buildId = String(buildIdRaw?.build || 'local');

  // 1. Inline local Inter font (0ms, no network stall)
  const fontPath = path.join(pubDir, 'inter.woff2');
  let fontCss = '';
  if (fs.existsSync(fontPath)) {
    const b64 = fs.readFileSync(fontPath).toString('base64');
    fontCss = `@font-face{font-family:"Inter";font-style:normal;font-weight:100 900;font-display:swap;src:url("data:font/woff2;base64,${b64}") format("woff2");}`;
  }

  // 2. Strip render-blocking Google Fonts & modulepreload tags (all core modules are bundled locally)
  html = html.replace(/\s*<link[^>]+href="https:\/\/fonts\.googleapis\.com[^"]*"[^>]*>/gi, '');
  html = html.replace(/\s*<link[^>]+href="https:\/\/fonts\.gstatic\.com[^"]*"[^>]*>/gi, '');
  html = html.replace(/\s*<link[^>]+rel="preload"[^>]+href="\/inter\.woff2"[^>]*>/gi, '');
  html = html.replace(/\s*<link[^>]+rel="modulepreload"[^>]*>/gi, '');

  // 3. Inline all 5 local stylesheets in exact order
  const cssFiles = [
    'chart-workspace.css',
    'workspace-ui.css',
    'account-menu.css',
    'chart-polish.css',
    'shadcn.css',
  ];
  const inlinedCssParts = fontCss ? [fontCss] : [];
  for (const f of cssFiles) {
    const re = new RegExp(`<link[^>]+href="/${f.replace(/\./g, '\\.')}(?:\\?[^"]*)?"[^>]*>`, 'i');
    const cssPath = path.join(pubDir, f);
    if (fs.existsSync(cssPath)) {
      const css = escapeInlineCss(fs.readFileSync(cssPath, 'utf8'));
      inlinedCssParts.push(`/* ${f} */\n${css}`);
      html = html.replace(re, '');
    }
  }
  const combinedStyle = `<style id="nc-w2-inlined-css">\n${inlinedCssParts.join('\n')}\n</style>`;
  html = html.replace('</head>', `${combinedStyle}\n</head>`);

  // 4. Disable hosted __NC_BUILD_ID__ reload loop so local shell never reloads into slow network
  html = html.replace(/<script>\s*window\.__NC_BUILD_ID__\s*=\s*"[^"]*"\s*;?\s*<\/script>/gi, `<script>window.__NC_LOCAL_SHELL_BUILD__=${JSON.stringify(buildId)};</script>`);

  // 5. Rewrite shared ES modules to bare specifiers mapped via importmap to single data: URLs.
  // Using bare specifiers guarantees identical singleton module identity in WebKit/Chrome and
  // avoids opaque-origin relative resolution errors inside data: URL modules.
  const chunks = fs.readdirSync(path.join(pubDir,'chunks'));
  function chunkFile(prefix) {
    const files = chunks.filter(f=>f.startsWith(prefix+'-') && f.endsWith('.js'));
    if (files.length !== 1) throw new Error('Expected one '+prefix+' chunk');
    return path.join(pubDir,'chunks',files[0]);
  }
  const rewriteImports = (src) =>
    src
      .replace(/(["'])\/workspace-cloud\.mjs(?:\?[^"']*)?\1/g, '$1@nc/workspace-cloud$1')
      .replace(/(["'])\/account-menu\.mjs(?:\?[^"']*)?\1/g, '$1@nc/account-menu$1')
      .replace(/(["'])\/chart-polish\.mjs(?:\?[^"']*)?\1/g, '$1@nc/chart-polish$1')
      .replace(/(["'])\/google-popup\.mjs(?:\?[^"']*)?\1/g, '$1@nc/google-popup$1')
      .replace(/(["'])\.\/(?:chunks\/)?chunk-[A-Z0-9]+\.js(?:\?[^"']*)?\1/g, '$1@nc/chunk-fw$1')
      .replace(/import\(\s*(["'])\.\/chunks\/dist-[A-Z0-9]+\.js\1\s*\)/g, 'import("@nc/indicators")');

  const cloudSrc = rewriteImports(fs.readFileSync(path.join(pubDir, 'workspace-cloud.mjs'), 'utf8'));
  const accountSrc = rewriteImports(fs.readFileSync(path.join(pubDir, 'account-menu.mjs'), 'utf8'));
  const polishSrc = rewriteImports(fs.readFileSync(path.join(pubDir, 'chart-polish.mjs'), 'utf8'));
  const googleSrc = rewriteImports(fs.readFileSync(path.join(pubDir, 'google-popup.mjs'), 'utf8'));
  const chunkFwSrc = rewriteImports(fs.readFileSync(chunkFile('chunk'), 'utf8'));

  const importMap = {
    imports: {
      '@nc/workspace-cloud': toDataJsUrl(cloudSrc),
      '@nc/account-menu': toDataJsUrl(accountSrc),
      '@nc/chart-polish': toDataJsUrl(polishSrc),
      '@nc/google-popup': toDataJsUrl(googleSrc),
      '@nc/chunk-fw': toDataJsUrl(chunkFwSrc),
      '@nc/indicators': toDataJsUrl(rewriteImports(fs.readFileSync(chunkFile('dist'),'utf8'))),
    },
  };
  const importMapTag = `<script type="importmap">${escapeInlineJs(JSON.stringify(importMap))}</script>`;
  html = html.replace('</head>', `${importMapTag}\n</head>`);

  // 6. Inline entry module scripts (market-chart.js, workspace-ui.js, chart-ui.js)
  const entries = [
    'market-chart.js',
    'workspace-ui.js',
    'chart-ui.js',
  ];
  for (const f of entries) {
    const src = escapeInlineJs(rewriteImports(fs.readFileSync(path.join(pubDir, f), 'utf8')));
    const re = new RegExp(`<script\\s+type="module"\\s+src="/${f.replace(/\./g, '\\.')}(?:\\?[^"]*)?"\\s*>\\s*</script>`, 'i');
    if (!re.test(html)) throw new Error(`Missing module script tag for ${f} in chart.html`);
    html = html.replace(re, () => `<script type="module">\n${src}\n</script>`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const outHtml = path.join(outDir, 'chart-standalone.html');
  fs.writeFileSync(outHtml, html, 'utf8');
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify({
    build: buildId,
    generatedAt: Date.now(),
    bytes: Buffer.byteLength(html, 'utf8'),
  }, null, 2), 'utf8');
  return { outHtml, buildId, bytes: Buffer.byteLength(html, 'utf8') };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = buildWebShell();
  console.log(`Built web-shell (${res.buildId}, ${(res.bytes / 1024 / 1024).toFixed(2)} MB) -> ${res.outHtml}`);
}
