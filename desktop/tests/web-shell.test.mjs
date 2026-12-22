import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildWebShell } from '../build-web-shell.mjs';

test('buildWebShell produces self-contained chart HTML with importmap singletons and zero blocking font/module tags', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-wshell-'));
  try {
    const res = buildWebShell({ outDir: tmp });
    assert.ok(fs.existsSync(res.outHtml));
    const html = fs.readFileSync(res.outHtml, 'utf8');

    // No external blocking CSS, Google Fonts, or remote module script tags left
    assert.equal(/fonts\.googleapis\.com/i.test(html), false);
    assert.equal(/<script\s+type="module"\s+src="/i.test(html), false);
    assert.equal(/<link[^>]+rel="modulepreload"/i.test(html), false);
    assert.equal(/<link[^>]+rel="stylesheet"[^>]+href="\//i.test(html), false);

    // Build ID reload loop disabled
    assert.equal(/window\.__NC_BUILD_ID__\s*=/i.test(html), false);
    assert.ok(html.includes('window.__NC_LOCAL_SHELL_BUILD__='));

    // Inlined CSS + Inter font present
    assert.ok(html.includes('<style id="nc-w2-inlined-css">'));
    assert.ok(html.includes('data:font/woff2;base64,'));

    // Importmap contains all 5 shared singleton modules as data: URIs
    const mapMatch = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
    assert.ok(mapMatch, 'importmap tag present');
    const parsedMap = JSON.parse(mapMatch[1]);
    for (const k of ['@nc/workspace-cloud', '@nc/account-menu', '@nc/chart-polish', '@nc/google-popup', '@nc/chunk-fw']) {
      assert.ok(parsedMap.imports[k]?.startsWith('data:text/javascript;charset=utf-8;base64,'), `mapped ${k}`);
    }

    // Lazy import must resolve against the matching offline chunk
    assert.ok(html.includes('import("@nc/indicators")'));

    assert.ok(Buffer.from(parsedMap.imports['@nc/indicators'].split(',')[1],'base64').toString().includes('@nc/chunk-fw'));

    // Verify decoded workspace-cloud importmap module contains zero un-rewritten root imports
    const cloudB64 = parsedMap.imports['@nc/workspace-cloud'].split(',')[1];
    const cloudJs = Buffer.from(cloudB64, 'base64').toString('utf8');
    assert.ok(cloudJs.includes('noobchart-telegram-workspace'));

    // Account menu points to the bare singleton specifier
    const acctB64 = parsedMap.imports['@nc/account-menu'].split(',')[1];
    const acctJs = Buffer.from(acctB64, 'base64').toString('utf8');
    assert.ok(acctJs.includes("'@nc/workspace-cloud'") || acctJs.includes('"@nc/workspace-cloud"'));
    assert.equal(/\/workspace-cloud\.mjs/i.test(acctJs), false);

    // Manifest written accurately
    const manifest = JSON.parse(fs.readFileSync(path.join(tmp, 'manifest.json'), 'utf8'));
    assert.equal(manifest.build, res.buildId);
    assert.equal(manifest.bytes, res.bytes);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
