// P0 watchlist and sync property tests (.kiro/specs/p0-history-gaps-replay-sync, design.md
// Correctness Properties 10–13 and 16; tasks 16.4, 18.5, 18.6, 18.8). One `describe` per property.
// This file holds Property 10 (task 16.4), the built-CSS check (task 16.6), Property 11
// (task 18.5), Property 13 (task 18.6) and Property 12 (task 18.8, at the end of the file).
// Property 16 lives in p0-preserve.test.mjs (tasks 3.5, 3.6).
//
// Property 10 runs the deterministic layout model desktop/tests/helpers/watchlist-layout.mjs on the
// live class strings of src/components/WatchlistPanel.tsx (the wrap rule of design.md section 13:
// flag button, SymbolLogoBadge, then a one-line flex-wrap box holding the ticker and the tag).
// Inputs come from the real sources:
//   - the catalog and broker tags: SYMBOL_CATALOG and findMeta from chart/watchlist.js, plus
//     uncatalogued FXCM symbols, which findMeta tags with the upper-cased prefix (FXCM);
//   - the short ticker: `it.symbol.split(':').slice(-1)[0] || it.symbol` (WatchlistPanel.tsx row);
//   - price strings: formatWatchPrice from chart/watchlist.js;
//   - Chg% strings: the row's `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%`, or the
//     broker tag when changePct is null (watchChgText in WatchlistPanel.tsx);
//   - the --wl-price-w / --wl-chg-w column widths: the panel's clamp rule (reproduced below in
//     wlColumnVars; a precondition test asserts the TSX still contains it);
//   - the row aria-label: the `rowLabel` expression, sliced from the TSX and run in vm.
// chart/watchlist.js imports browser modules at load time (toast, supabase-sync, workspace-cloud),
// so the test evaluates the three declarations it needs (SYMBOL_CATALOG, findMeta,
// formatWatchPrice) from the file text in a vm context, as p0-preserve.test.mjs does for
// formatWatchPrice. No DOM, no network, no key files.
//
// Clause (b) is checked independently of the model's line breaking: the ticker and tag widths are
// measured here with measureText from the font the TSX classes set (ticker 12px semibold; tag 9px
// semibold plus px-1 padding), the wrap box width is the symbol column minus the flag (16px), the
// logo (18px) and the two 6px cell gaps, and the 6px gap-x-1.5 sits between the two items. The
// precondition test asserts those classes.
//
// Known limitations, recorded and not asserted (outside the design caps of section 13):
//   - Chg% with |changePct| >= 1000 (for example `+1234.56%`, 9 characters) is capped at 8ch, so
//     its text overflows the Chg% column by about 6.6 px. The generator keeps |changePct| <= 999.99
//     (at most 8 formatted characters).
//   - Prices >= 10,000,000 format to 13+ characters (`10,000,000.00`) and exceed the 12ch price
//     cap. The generator keeps prices below 1e7.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import fc from 'fast-check';
import { createSyncEnv, importGlobalSync } from './helpers/sync-env.mjs';
import { countMatches, patchedChunk, readVendoredChunk } from './helpers/vela-patch.mjs';
import {
  GS_MASTER_KEY,
  GS_MIGRATION_KEY,
  GS_REPAIR_KEY,
  GS_USER_KEY,
  LAYOUT_SYNC_OFF_KEY,
  TABS_PREFIX,
  WIN_KEYS,
  bootChart,
  createHarness,
  persistKeyOf,
  readMountWiring,
  readVelaSyncPieces,
} from './helpers/sync-mount.mjs';
import * as syncSourcePatch from '../../vela-patches/sync-source.mjs';
import { syncPillState } from '../../chart/sync-status.js';
import { legacyPillState } from './helpers/p0-legacy.mjs';
import {
  createDrawingsSyncPersistListener,
  initialLayoutSync,
  shouldForceLayoutSync,
} from '../../chart/drawings-sync-policy.js';
import {
  LAYOUT_EPSILON,
  PANEL_WIDTHS,
  WATCHLIST_TSX,
  layoutWatchlist,
  measureText,
  readWatchlistClasses,
} from './helpers/watchlist-layout.mjs';

const NUM_RUNS = 200;
const WATCHLIST_JS = new URL('../../chart/watchlist.js', import.meta.url);

// ------------------------------------------------------------------ sources the panel uses

/** Source text from `start` through the first `end` after it. */
function sliceDecl(src, start, end, label) {
  const at = src.indexOf(start);
  assert.ok(at >= 0, `chart/watchlist.js still declares ${label}`);
  const stop = src.indexOf(end, at);
  assert.ok(stop > at, `chart/watchlist.js: end of ${label} found`);
  return src.slice(at, stop + end.length).replace(/^export\s+/, '');
}

function loadWatchlistJs() {
  const src = readFileSync(WATCHLIST_JS, 'utf8');
  const code = [
    sliceDecl(src, 'export const SYMBOL_CATALOG = [', '\n];', 'SYMBOL_CATALOG'),
    sliceDecl(src, 'export function findMeta(symbol) {', '\n}\n', 'findMeta'),
    sliceDecl(src, 'export function formatWatchPrice(n) {', '\n}\n', 'formatWatchPrice'),
    'globalThis.__out = { SYMBOL_CATALOG, findMeta, formatWatchPrice };',
  ].join('\n');
  const ctx = vm.createContext({});
  vm.runInContext(code, ctx, { filename: 'chart/watchlist.js (declarations)' });
  return ctx.__out;
}

const WL = loadWatchlistJs();
const TSX = readFileSync(WATCHLIST_TSX, 'utf8');

// Uncatalogued FXCM symbols the P0 spec names (bugfix.md, design.md D1 and Evidence). findMeta
// tags them `FXCM`, the widest tag in the watchlist.
const FXCM_SYMBOLS = ['XAUUSD', 'XAGUSD', 'USOIL', 'UKOIL', 'NAS100', 'SPX500', 'US30', 'GER30', 'EURUSD', 'BTCUSD', 'XRPUSD']
  .map(t => `FXCM:${t}`);

// The short ticker and tag as the row renders them (WatchlistPanel.tsx row map).
const shortTicker = symbol => symbol.split(':').slice(-1)[0] || symbol;
const SYMBOLS = [...WL.SYMBOL_CATALOG.map(it => it.symbol), ...FXCM_SYMBOLS];

// The panel's Chg% text (watchChgText and the Chg% cell): signed percentage, or the tag.
const chgText = (changePct, tag) => (changePct != null ? `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%` : tag);

// The panel's column rule (WatchlistPanel.tsx, task 16.2): widest visible formatted value in
// characters, a row without a quote counting 6 for the price Skeleton, clamped to 5–12 (Last) and
// 6–8 (Chg%), written as calc(<n>ch + 2px).
const WL_PRICE_CH = { min: 5, max: 12 };
const WL_CHG_CH = { min: 6, max: 8 };
const WL_SKELETON_PRICE_CH = 6;
const clampCh = (n, { min, max }) => Math.min(max, Math.max(min, n));
const textCh = s => Array.from(s).length;
function wlColumnVars(rows) {
  let priceCh = WL_PRICE_CH.min;
  let chgCh = WL_CHG_CH.min;
  for (const r of rows) {
    priceCh = Math.max(priceCh, r.price != null ? textCh(r.price) : WL_SKELETON_PRICE_CH);
    chgCh = Math.max(chgCh, textCh(r.chg));
  }
  priceCh = clampCh(priceCh, WL_PRICE_CH);
  chgCh = clampCh(chgCh, WL_CHG_CH);
  return { '--wl-price-w': `calc(${priceCh}ch + 2px)`, '--wl-chg-w': `calc(${chgCh}ch + 2px)` };
}

// The row aria-label expression, sliced from the TSX and compiled once. It must stay plain JS
// (no type annotations); the precondition test asserts its exact text.
const ROW_LABEL_START = 'const rowLabel = [';
const ROW_LABEL_END = ".join(', ');";
function compileRowLabel() {
  const at = TSX.indexOf(ROW_LABEL_START);
  assert.ok(at >= 0, 'WatchlistPanel.tsx still builds the row aria-label in `rowLabel`');
  const stop = TSX.indexOf(ROW_LABEL_END, at);
  assert.ok(stop > at, 'WatchlistPanel.tsx: end of the rowLabel expression found');
  const expr = TSX.slice(at + 'const rowLabel = '.length, stop + ROW_LABEL_END.length - 1);
  const fn = vm.runInNewContext(`(function (ticker, meta, quote, formatWatchPrice, watchChgText) { return ${expr}; })`, {}, {
    filename: 'WatchlistPanel.tsx (rowLabel)',
  });
  return (ticker, tag, quote) => fn(ticker, { tag }, quote, WL.formatWatchPrice, chgText);
}
const rowLabelOf = compileRowLabel();

// Geometry the TSX classes set (asserted by the precondition test).
const TICKER_FONT = { size: 12, weight: 600 }; // text-[12px] font-semibold
const TAG_FONT = { size: 9, weight: 600 }; // text-[9px] font-semibold
const TAG_PAD_PX = 2 * 4; // px-1 on both sides
const FLAG_PX = 16; // size-4
const LOGO_PX = 18; // SymbolLogoBadge size={18}
const CELL_GAP_PX = 6; // gap-1.5 in the symbol cell
const WRAP_GAP_PX = 6; // gap-x-1.5 in the wrap box

// ---------------------------------------------------------------------------- generators

// Panel widths (Vela panel border box, market-chart.js:658-666): any integer 250–420, with the
// minimum, the old 17rem edge, the default and the maximum weighted in.
const arbPanelWidth = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: PANEL_WIDTHS.min, max: PANEL_WIDTHS.max }) },
  { weight: 1, arbitrary: fc.constantFrom(PANEL_WIDTHS.min, 273, 274, 275, PANEL_WIDTHS.default, PANEL_WIDTHS.max) },
);

// Prices across the formatWatchPrice branches (<1, 1–10, 10–1000, >=1000 with grouping), below
// 1e7 so the text fits the 12ch cap; `null` is a row without a quote (price Skeleton).
const arbPrice = fc.option(
  fc.oneof(
    fc.double({ min: 0.00001, max: 0.99999, noNaN: true }),
    fc.double({ min: 1, max: 9.9999, noNaN: true }),
    fc.double({ min: 10, max: 999.99, noNaN: true }),
    fc.double({ min: 1000, max: 9_999_999.99, noNaN: true }),
  ),
  { nil: null, freq: 6 },
);

// Chg% values with at most 8 formatted characters (|changePct| <= 999.99), and null (no change:
// the cell shows the tag). A row without a quote has no change either (see toPanelRow).
const arbChg = fc.option(
  fc.oneof(
    fc.double({ min: -9.99, max: 9.99, noNaN: true }),
    fc.double({ min: -99.99, max: 99.99, noNaN: true }),
    fc.double({ min: -999.99, max: 999.99, noNaN: true }),
  ),
  { nil: null, freq: 6 },
);

const arbRow = fc.record({ symbol: fc.constantFrom(...SYMBOLS), price: arbPrice, changePct: arbChg, active: fc.boolean() });

// A visible watchlist: 1–8 rows (the panel sizes columns from every visible row).
const arbCase = fc.record({
  panelWidth: arbPanelWidth,
  rows: fc.array(arbRow, { minLength: 1, maxLength: 8 }),
});

/** The row as the panel sees it: a quote exists only with a price, and changePct lives on the quote. */
function toPanelRow(r) {
  const tag = WL.findMeta(r.symbol).tag;
  const quote = r.price != null ? { price: r.price, changePct: r.changePct } : undefined;
  return { ticker: shortTicker(r.symbol), tag, quote, active: r.active };
}

function toModelRow(p) {
  return {
    ticker: p.ticker,
    tag: p.tag,
    price: p.quote ? WL.formatWatchPrice(p.quote.price) : null,
    chg: chgText(p.quote?.changePct ?? null, p.tag),
    active: p.active,
  };
}

const px = v => Math.round(v * 1000) / 1000;
const near = (a, b) => Math.abs(a - b) <= LAYOUT_EPSILON;

/** The label the design asks for: "<ticker>, <tag>, <price>, <chg>", missing parts omitted. */
function expectedRowLabel(p) {
  const parts = [p.ticker, p.tag];
  if (p.quote) parts.push(WL.formatWatchPrice(p.quote.price)); // the price cell text
  if (p.quote?.changePct != null) parts.push(chgText(p.quote.changePct, p.tag)); // the Chg% cell text
  return parts.join(', ');
}

/**
 * Clause (c) truncation check, from CSS Overflow 3 text-overflow: ellipsis. The first character
 * always stays, then as many further characters as fit together with the ellipsis. When the box is
 * narrower than the first character, only that character shows, clipped ('first-glyph-clipped').
 * When the first character fits but the first character plus the ellipsis does not, both render and
 * the ellipsis itself is clipped at the box edge ('ellipsis-clipped', for example "B…" in an 18.9 px
 * box, where "B…" is 19.4 px). Returns '' when the shown text and state match the rule, else why not.
 */
function truncationFault(ticker, shown, state, box) {
  const chars = Array.from(ticker);
  const ell = measureText('…', TICKER_FONT);
  const w = n => measureText(chars.slice(0, n).join(''), TICKER_FONT);
  let want;
  if (w(1) > box + LAYOUT_EPSILON) want = { text: chars[0], state: 'first-glyph-clipped' };
  else {
    let k = 1;
    while (k < chars.length - 1 && w(k + 1) + ell <= box + LAYOUT_EPSILON) k += 1;
    const fits = w(k) + ell <= box + LAYOUT_EPSILON;
    want = { text: `${chars.slice(0, k).join('')}…`, state: fits ? 'ellipsis' : 'ellipsis-clipped' };
  }
  if (shown === want.text && state === want.state) return '';
  return `expected ${JSON.stringify(want.text)} (${want.state})`;
}

/** Every violated clause of Property 10 for one case, as readable strings. */
function property10Faults({ panelWidth, rows }, classes) {
  const panelRows = rows.map(toPanelRow);
  const modelRows = panelRows.map(toModelRow);
  const vars = wlColumnVars(modelRows);
  const out = layoutWatchlist({ panelWidth, rows: modelRows, vars, classes });
  const faults = [];
  const head = out.header.columns;
  out.rows.forEach((r, i) => {
    const label = `panel ${panelWidth} row ${i} ${r.ticker}·${r.tag} [${vars['--wl-price-w']}, ${vars['--wl-chg-w']}]`;

    // Independent widths: the ticker and tag text in the fonts the TSX sets, and the wrap box as
    // the symbol column minus the flag, the logo and the two cell gaps.
    const tickerFull = measureText(r.ticker, TICKER_FONT);
    const tagFull = measureText(r.tag, TAG_FONT) + TAG_PAD_PX;
    const wrapBox = r.columns[0].width - FLAG_PX - LOGO_PX - 2 * CELL_GAP_PX;
    if (!near(tickerFull, r.tickerContent) || !near(tagFull, r.tagFullWidth) || r.wrapBoxWidth == null || !near(wrapBox, r.wrapBoxWidth)) {
      faults.push(`${label}: model widths differ from the class-derived ones (ticker ${px(r.tickerContent)} vs ${px(tickerFull)}, tag ${px(r.tagFullWidth)} vs ${px(tagFull)}, wrap box ${r.wrapBoxWidth == null ? 'none' : px(r.wrapBoxWidth)} vs ${px(wrapBox)})`);
    }
    const tickerFits = tickerFull <= wrapBox + LAYOUT_EPSILON;
    const tagFits = tickerFull + WRAP_GAP_PX + tagFull <= wrapBox + LAYOUT_EPSILON;

    // (a) Whenever the tag is visible (not wrapped), the ticker gets its full text width.
    if (r.tagVisible && r.tickerClipped) {
      faults.push(`${label}: (a) ticker ${px(r.tickerWidth)} px of ${px(r.tickerContent)} px (shows ${JSON.stringify(r.tickerVisible)}) while the tag is visible at ${px(r.tagWidth)} px`);
    }
    // (b) The tag is visible exactly when it fits at full width beside the full ticker on the
    // first line of the wrap box, and a visible tag is never shrunk or clipped.
    if (r.tagVisible !== tagFits) {
      faults.push(`${label}: (b) tag ${r.tagVisible ? 'visible' : 'hidden'} but ticker ${px(tickerFull)} + gap ${WRAP_GAP_PX} + tag ${px(tagFull)} = ${px(tickerFull + WRAP_GAP_PX + tagFull)} px ${tagFits ? 'fits' : 'does not fit'} the ${px(wrapBox)} px wrap box`);
    }
    if (r.tagVisible === r.tagWrapped) faults.push(`${label}: (b) tag visible=${r.tagVisible} and wrapped=${r.tagWrapped} disagree`);
    if (r.tagVisible && (r.tagClipped || !near(r.tagWidth, tagFull))) {
      faults.push(`${label}: (b) visible tag drawn at ${px(r.tagWidth)} px of ${px(tagFull)} px`);
    }
    // (c) The ticker truncates exactly when it alone does not fit; then it ends in an ellipsis
    // (or keeps a clipped first glyph in a box narrower than one character) and the tag is hidden.
    if (r.tickerClipped === tickerFits) {
      faults.push(`${label}: (c) ticker ${r.tickerClipped ? 'clipped' : 'full'} (${px(r.tickerWidth)} px) but its ${px(tickerFull)} px text ${tickerFits ? 'fits' : 'does not fit'} the ${px(wrapBox)} px wrap box`);
    }
    if (!tickerFits) {
      if (r.tagVisible) faults.push(`${label}: (c) ticker does not fit alone but the tag is visible`);
      const why = truncationFault(r.ticker, r.tickerVisible, r.tickerVisibleState, wrapBox);
      if (!r.tickerEllipsis || why) {
        faults.push(`${label}: (c) truncated ticker shows ${JSON.stringify(r.tickerVisible)} (${r.tickerVisibleState}, ellipsis ${r.tickerEllipsis}) in the ${px(wrapBox)} px wrap box: ${why || 'no text-overflow: ellipsis'}`);
      }
    } else if (r.tickerVisible !== r.ticker) {
      faults.push(`${label}: (c) ticker fits but shows ${JSON.stringify(r.tickerVisible)}`);
    }
    // (d) The header's Last and Chg% columns sit at the same x-positions and widths as the row's.
    for (const [col, name] of [[1, 'Last'], [2, 'Chg%']]) {
      const h = head[col];
      const c = r.columns[col];
      if (!near(h.x, c.x) || !near(h.width, c.width)) {
        faults.push(`${label}: (d) header ${name} at x ${px(h.x)} w ${px(h.width)}, row at x ${px(c.x)} w ${px(c.width)}`);
      }
    }
    // Row aria-label (design section 13): "<ticker>, <tag>, <price>, <chg>" with missing parts
    // omitted, the price and Chg% parts equal to the cell text.
    const p = panelRows[i];
    const got = rowLabelOf(p.ticker, p.tag, p.quote);
    const want = expectedRowLabel(p);
    if (got !== want) faults.push(`${label}: aria-label ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  });
  return faults;
}

// Pinned cases (fast-check `examples`):
//   - the shrink-rule counterexample of the first attempt: DOGEUSDT beside the SPOT tag at 274 px
//     with 7ch/6ch columns read "DOGEUS…";
//   - wide columns (12ch price, 8ch Chg%), where a 17rem threshold still clipped XAUUSD·FXCM up to a
//     315 px panel and BANKNIFTY·NSE up to 329 px (design section 13).
const WIDE = { price: 1_234_567.89, changePct: -123.45 }; // "1,234,567.89" (12ch), "-123.45%" (8ch)
const PINNED = [
  { panelWidth: 274, rows: [{ symbol: 'BINANCE:DOGEUSDT', price: 0.00001, changePct: null, active: false }] },
  { panelWidth: 315, rows: [{ symbol: 'FXCM:XAUUSD', ...WIDE, active: false }] },
  { panelWidth: 316, rows: [{ symbol: 'FXCM:XAUUSD', ...WIDE, active: true }] },
  { panelWidth: 329, rows: [{ symbol: 'INDIA:BANKNIFTY', ...WIDE, active: false }] },
  { panelWidth: 330, rows: [{ symbol: 'INDIA:BANKNIFTY', ...WIDE, active: false }, { symbol: 'FXCM:USOIL', price: 72.5, changePct: 1.25, active: false }] },
  { panelWidth: PANEL_WIDTHS.min, rows: [{ symbol: 'FXCM:XAUUSD', price: 2650.12, changePct: 0.5, active: false }, { symbol: 'FXCM:USOIL', price: null, changePct: null, active: false }] },
  // Seed 551607886: widest columns at the 250 px minimum ("1,000,000.00" is 12ch, "-100.00%" is 8ch)
  // leave an 18.893 px wrap box. "B" (7.910 px) fits but "B…" (19.382 px) does not, so the browser
  // paints "B" and a clipped ellipsis ('ellipsis-clipped'). Clause (c) once accepted only 'ellipsis'
  // and 'first-glyph-clipped' and reported this correct truncation as a fault.
  {
    panelWidth: PANEL_WIDTHS.min,
    rows: [
      { symbol: 'BINANCE:BTCUSDT', price: 0.00001, changePct: -99.995, active: false },
      { symbol: 'BINANCE:BTCUSDT', price: 999_999.995, changePct: null, active: false },
    ],
  },
];

// Replay a reported failure: P10_SEED=<seed> node --test desktop/tests/p0-ui-sync.test.mjs
const P10_SEED = /^-?\d+$/.test(process.env.P10_SEED ?? '') ? { seed: Number(process.env.P10_SEED) } : {};

// ---------------------------------------------------------------------------------- tests

describe('Property 10: Bug Condition - Watchlist rows show the full short ticker first', () => {
  test('P10 precondition: the panel still uses the wrap rule, column rule, label and value formats this test reproduces', () => {
    const has = (label, text) => assert.ok(TSX.includes(text), `WatchlistPanel.tsx still contains the ${label}: ${text}`);
    has('formatter import', "import { findMeta, formatWatchPrice } from '../../chart/watchlist.js';");
    // Column rule (task 16.2).
    has('shared grid', "const WL_GRID = 'grid grid-cols-[minmax(0,1fr)_var(--wl-price-w,70px)_var(--wl-chg-w,56px)] items-center gap-1 text-[11.5px]';");
    has('price clamp', 'const WL_PRICE_CH = { min: 5, max: 12 };');
    has('Chg% clamp', 'const WL_CHG_CH = { min: 6, max: 8 };');
    has('Skeleton price width', 'const WL_SKELETON_PRICE_CH = 6;');
    has('clamp helper', 'const clampCh = (n: number, { min, max }: { min: number; max: number }) => Math.min(max, Math.max(min, n));');
    has('character count', 'const textCh = (s: string) => Array.from(s).length;');
    has('Chg% text helper', "return changePct != null ? `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%` : tag;");
    has('price start', 'let priceCh = WL_PRICE_CH.min;');
    has('Chg% start', 'let chgCh = WL_CHG_CH.min;');
    has('collapsed sections skipped', 'if (sec.collapsed) continue;');
    has('price width rule', 'priceCh = Math.max(priceCh, quote ? textCh(formatWatchPrice(quote.price)) : WL_SKELETON_PRICE_CH);');
    has('Chg% width rule', 'chgCh = Math.max(chgCh, textCh(watchChgText(quote?.changePct, findMeta(it.symbol).tag)));');
    has('price clamp call', 'priceCh = clampCh(priceCh, WL_PRICE_CH);');
    has('Chg% clamp call', 'chgCh = clampCh(chgCh, WL_CHG_CH);');
    has('column variables', "({ '--wl-price-w': `calc(${priceCh}ch + 2px)`, '--wl-chg-w': `calc(${chgCh}ch + 2px)` })");
    // Cell text.
    has('short ticker', "const ticker = it.symbol.split(':').slice(-1)[0] || it.symbol;");
    has('price cell', '{quote ? formatWatchPrice(quote.price) : <Skeleton className="ml-auto h-3 w-11" />}');
    has('Chg% cell text', "? `${quote.changePct >= 0 ? '+' : ''}${quote.changePct.toFixed(2)}%`");
    has('Chg% cell tag fallback', ': meta.tag}');
    // Symbol cell, wrap rule (task 16.3, design section 13).
    has('symbol cell', '<div className="flex items-center gap-1.5 min-w-0">');
    has('flag button classes', 'className="inline-flex size-4 shrink-0 items-center justify-center rounded border-0 p-0 !bg-transparent hover:!bg-[var(--c-surface-2)]"');
    assert.match(TSX, /<\/button>\s*<SymbolLogoBadge symbol=\{it\.symbol\} size=\{18\} \/>/, 'the flag button sits directly before SymbolLogoBadge (size 18)');
    has('wrap box', '<div className="flex h-[18px] min-w-0 flex-1 flex-wrap content-start items-center gap-x-1.5 gap-y-[18px] overflow-hidden">');
    has('ticker', '<span className="min-w-0 truncate whitespace-nowrap text-[12px] font-semibold text-[var(--foreground)]">{ticker}</span>');
    has('tag', '<span className="inline-flex shrink-0 whitespace-nowrap rounded bg-[var(--c-surface-2)] px-1 py-px text-[9px] font-semibold text-[var(--foreground)]/75">');
    const tagOpen = TSX.slice(TSX.indexOf('<span className="inline-flex shrink-0 whitespace-nowrap'));
    const tagClass = /^<span className="([^"]*)"/.exec(tagOpen)[1].split(/\s+/);
    for (const banned of ['truncate', 'hidden']) assert.ok(!tagClass.includes(banned), `the tag has no ${banned} class`);
    assert.ok(!TSX.includes('@container/wl'), 'WatchlistPanel.tsx no longer declares the @container/wl query container');
    assert.ok(!TSX.includes('@min-[17rem]/wl:'), 'WatchlistPanel.tsx no longer uses the @min-[17rem]/wl: variant');
    // The layout model reads the same structure.
    const classes = readWatchlistClasses();
    assert.ok(classes.wrap, 'the layout model finds the wrap box');
    assert.deepEqual(classes.symbolItems.map(it => `${it.role}${it.inWrap ? ' (wrap)' : ''}`), ['flag', 'logo', 'ticker (wrap)', 'tag (wrap)']);
    // Row aria-label (design section 13).
    const flat = TSX.replace(/\s+/g, ' ');
    assert.ok(
      flat.includes("const rowLabel = [ ticker, meta.tag, quote ? formatWatchPrice(quote.price) : null, quote?.changePct != null ? watchChgText(quote.changePct, meta.tag) : null, ] .filter(Boolean) .join(', ');"),
      'WatchlistPanel.tsx still builds rowLabel from ticker, tag, price and Chg%',
    );
    has('row aria-label', 'aria-label={rowLabel}');
    // The reproduced Chg% text equals the panel's for both branches.
    assert.equal(chgText(1.5, 'FXCM'), '+1.50%');
    assert.equal(chgText(-0, 'FXCM'), '+0.00%');
    assert.equal(chgText(null, 'FXCM'), 'FXCM');
    // Catalog sanity: the pool covers FXCM, the cTrader brokers, crypto and India.
    const tags = new Set(SYMBOLS.map(s => WL.findMeta(s).tag));
    for (const t of ['FXCM', 'PEPP', 'ICM', 'BBL', 'SPOT', 'CB', 'KRK', 'PERP', 'NSE']) assert.ok(tags.has(t), `tag ${t} is in the generated pool`);
  });

  test('P10 aria-label: ticker, tag, price and Chg% with missing parts omitted', () => {
    assert.equal(rowLabelOf('XAUUSD', 'FXCM', { price: 2650.1234, changePct: 0.5 }), 'XAUUSD, FXCM, 2,650.12, +0.50%');
    assert.equal(rowLabelOf('USOIL', 'FXCM', { price: 72.5, changePct: -1.234 }), 'USOIL, FXCM, 72.50, -1.23%');
    assert.equal(rowLabelOf('DOGEUSDT', 'SPOT', { price: 0.00001, changePct: null }), 'DOGEUSDT, SPOT, 0.00001');
    assert.equal(rowLabelOf('BANKNIFTY', 'NSE', undefined), 'BANKNIFTY, NSE');
  });

  /**
   * Property 10: Bug Condition - Watchlist rows show the full short ticker first
   * **Validates: Requirements 2.12**
   *
   * For any panel width from 250 to 420 px, any short ticker and broker tag from the catalog and
   * any visible price and Chg% strings, the layout model built from the class strings in
   * WatchlistPanel.tsx gives the ticker its full text width whenever the tag is visible (a); shows
   * the tag only when it fits at full width beside the full ticker on the first line (b); truncates
   * the ticker and shows no tag when the ticker alone does not fit (c); and places the header's Last
   * and Chg% columns at the same x-positions as the row columns (d). The row aria-label carries the
   * ticker, tag, price and Chg% text.
   */
  test('P10 property: full ticker first, tag only when it fits beside it, header columns aligned with rows', () => {
    const classes = readWatchlistClasses();
    fc.assert(
      fc.property(arbCase, c => {
        const faults = property10Faults(c, classes);
        assert.deepEqual(faults, [], faults.join('\n'));
      }),
      { numRuns: NUM_RUNS, examples: PINNED.map(c => [c]), ...P10_SEED },
    );
  });
});

// Task 16.6: the built stylesheet holds the wrap-box rules, and the TSX no longer uses the
// container query. public/shadcn.css is a build output (public/ is in .gitignore), written by
// `npm run build` (build:css: tailwindcss -i src/styles/shadcn.css -o public/shadcn.css --minify).
// The test never builds; it only reads the file.
//
// A dead `@container wl (min-width:17rem)` rule may still be generated, because Tailwind v4's
// automatic source detection scans the whole project (no @source directives), including
// .kiro/specs and desktop/tests, which still mention the old classes. Its absence is not asserted.
const SHADCN_CSS = new URL('../../public/shadcn.css', import.meta.url);

/** Escape a Tailwind class name the way it appears as a CSS selector. */
const cssSelector = cls => '.' + cls.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`);
const reEscape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when the stylesheet has a rule whose selector is exactly `.cls` with the declaration. */
function hasUtilityRule(css, cls, prop, value) {
  const re = new RegExp(`${reEscape(cssSelector(cls))}\\s*\\{[^}]*\\b${reEscape(prop)}\\s*:\\s*${reEscape(value)}\\s*[;}]`);
  return re.test(css);
}

describe('Task 16.6: built CSS holds the watchlist wrap-box rules', () => {
  test('16.6 public/shadcn.css has the flex-wrap, h-[18px], gap-y-[18px] and content-start rules', () => {
    let css;
    try {
      css = readFileSync(SHADCN_CSS, 'utf8');
    } catch (err) {
      assert.fail(`public/shadcn.css is missing (${err.code}). It is a build output: run \`npm run build\` before this test.`);
    }
    // The classes must still be on the wrap box, so the CSS check tests what the panel uses.
    const wrapBox = /<div className="([^"]*\bflex-wrap\b[^"]*)">/.exec(TSX);
    assert.ok(wrapBox, 'WatchlistPanel.tsx has the flex-wrap wrap box');
    const wrapClasses = wrapBox[1].split(/\s+/);
    for (const [cls, prop, value] of [
      ['flex-wrap', 'flex-wrap', 'wrap'],
      ['h-[18px]', 'height', '18px'],
      ['gap-y-[18px]', 'row-gap', '18px'],
      ['content-start', 'align-content', 'flex-start'],
    ]) {
      assert.ok(wrapClasses.includes(cls), `the wrap box uses ${cls}`);
      assert.ok(hasUtilityRule(css, cls, prop, value), `public/shadcn.css has ${cssSelector(cls)}{${prop}:${value}}`);
    }
  });

  test('16.6 WatchlistPanel.tsx no longer uses @container/wl or @min-[17rem]/wl:', () => {
    assert.ok(!TSX.includes('@container/wl'), 'no @container/wl in WatchlistPanel.tsx');
    assert.ok(!TSX.includes('@min-[17rem]/wl:'), 'no @min-[17rem]/wl: variant in WatchlistPanel.tsx');
  });
});

// ---------------------------------------------------------------------------------------------
// Property 11 (task 18.5): only explicit user toggles change Global Sync.
//
// The harness composes the real pieces the way market-chart.js does, one "chart" per fake Mac
// window (helpers/sync-env.mjs: shared localStorage, cross-window `storage` events,
// __ncSyncGuardInstalled = true, BroadcastChannel undefined):
//   - chart/global-sync.js: a fresh instance per window boot (importGlobalSync, `?case=N`);
//   - chart/drawings-sync-policy.js: initialLayoutSync, shouldForceLayoutSync and
//     createDrawingsSyncPersistListener, imported directly;
//   - market-chart.js: the source text of shouldForceActiveLayoutSync, the mountWorkspace sync
//     statements (initialLayoutSync call, listener removal, forced sync-all block, policy listener
//     assignment and attach, the first statement of the layout:changed handler), the top-level
//     noobchart:global-sync-changed handler and the bridge's setGlobalSync, sliced from the file
//     and run in one vm context per window. The precondition test pins each slice, their order
//     around `new VelaWorkspace(` and the absence of other Global Sync or layout-key writers, so
//     the harness cannot drift from the file silently;
//   - chunk-4RHDE7YW.js patched by vela-patches/sync-source.mjs: the patched applySyncSetting
//     (sliced with extractMethod), the constructor's `const sync = boot?.sync ?? opts.sync` plus
//     the "boot" applySyncSetting loop, applyState's "restore" loop, the `this.sync` control
//     surface ("api") and the two "user" call sites (layout dropdown onToggleSync, toolbar
//     onDrawingsSync), all run in a vm context whose globalThis.dispatchEvent is the window's.
// The fake workspace is the minimal object those methods touch (no cells, no topbar). The SYNC_KINDS
// loops run over 'drawings' only, because the other kinds need cell renderers and never emit the
// drawings-sync event. Vela's persisted layout state is a Map from persist key to the sync object
// that markStateDirty writes, which the next mount of that tab reads as `boot.sync`.
//
// Each generated case seeds storage (master key, migration flag, repair marker, user record,
// legacy layout key, tabs state per window with optional layout choices, saved layout sync per
// tab), boots the main window and a second window (nc_win=w2), then runs 1–16 actions: window
// reloads, tab switches, new tabs, cloud-hydrated applyState calls, layout:changed, API sync.set
// calls, user layout toggles (dropdown or toolbar) and user Global Sync toggles (bridge
// setGlobalSync), in either window. After every step (env.flush() delivers storage events and
// microtasks) the clauses below are checked.

// The harness (market-chart.js and patched Vela slices, fake workspace, window boots, seeding)
// lives in helpers/sync-mount.mjs, shared with the task 20.7 integration test.

async function runAction(h, a) {
  const chart = h.charts.get(a.w);
  const ws = chart.ctx.workspace;
  h.expectLayout = null;
  switch (a.t) {
    case 'boot':
      await bootChart(h, a.w);
      break;
    case 'switchTab': { // bridge switchTab: destroy, switchActiveTabState, mount
      const tabs = chart.gs.getTabsState().tabs;
      ws.destroyed = true;
      chart.ctx.workspace = null;
      chart.gs.switchActiveTabState(tabs[a.tab % tabs.length].id);
      chart.mc.mount();
      break;
    }
    case 'newTab': // bridge newTab: destroy, createNewTabState, mount
      ws.destroyed = true;
      chart.ctx.workspace = null;
      chart.gs.createNewTabState({ symbol: 'FXCM:USOIL', timeframe: '15' });
      chart.mc.mount();
      break;
    case 'hydrate': { // cloud hydration rewrites the persisted layout and calls applyState
      const st = { sync: a.on ? { drawings: true } : {} };
      h.saved.set(ws.persistKey, { ...st.sync });
      chart.vela.restoreSync.call(ws, st);
      break;
    }
    case 'layoutChanged':
      ws.emit('layout:changed');
      break;
    case 'api':
      h.apiCall = true;
      try { ws.sync.set('drawings', a.on); } finally { h.apiCall = false; }
      break;
    case 'userLayout': {
      const tabId = chart.gs.getActiveTab().id;
      let on;
      if (a.via === 'dropdown') {
        on = !ws.syncOpts.drawings;
        chart.user.onToggleSync('drawings');
      } else {
        on = a.on;
        chart.user.onDrawingsSync(a.on);
      }
      h.expectLayout = on;
      h.choices.get(a.w).set(tabId, on ? 'on' : 'off');
      break;
    }
    case 'userGlobal':
      chart.mc.bridge.setGlobalSync(a.on);
      h.lastUser = a.on ? '1' : '0';
      break;
    default:
      throw new Error(`unknown action ${a.t}`);
  }
}

/** Every violated clause of Property 11 after one step. */
function property11Faults(h, a, label) {
  const faults = [];
  const ls = h.env.snapshot();
  const master = ls[GS_MASTER_KEY] ?? null;
  for (const e of h.log) {
    const firstBoot = e.phase === 'gs-boot' && e.bootIndex === 0;
    if (e.key === GS_MASTER_KEY) {
      // (1) The master key changes only on a user Global Sync toggle, written by the toggling
      // window with the chosen value (the other window mirrors it without writing), or once at the
      // first boot (fresh-install migration, absent -> '1', or the one-time repair).
      const userToggle = a.t === 'userGlobal' && e.winKey === a.w && e.after === (a.on ? '1' : '0');
      if (!userToggle && !firstBoot) faults.push(`${label}: (1) master key ${e.before} -> ${e.after} written by ${e.winKey} (phase ${e.phase ?? 'none'}, boot #${e.bootIndex})`);
    } else {
      // (2) Boot, restore and API events never write the legacy layout key. It changes only on a
      // user layout toggle, in the forced sync-all of a mount that may force (Global Sync on, no
      // recorded 'off'), or in the first-boot migration.
      const userLayout = a.t === 'userLayout' && e.winKey === a.w && e.after === (h.expectLayout ? '0' : '1');
      const forced = e.phase === 'force' && e.after === '0' && e.forceOk;
      const migration = firstBoot && e.after === '0';
      if (!userLayout && !forced && !migration) faults.push(`${label}: (2) legacy layout key ${e.before} -> ${e.after} written by ${e.winKey} (phase ${e.phase ?? 'none'}, force allowed ${e.forceOk})`);
    }
  }
  // (3) The master key equals the last user choice, or the initial or repaired value without one.
  const expected = h.lastUser ?? h.initialMaster;
  if (master !== expected) faults.push(`${label}: (3) master key ${master}, expected ${expected} (${h.lastUser == null ? 'initial or repaired value' : 'last user choice'})`);
  for (const [winKey, c] of h.charts) {
    // (4) Every window mirrors the master key (through `storage` events), on every tab.
    const on = c.gs.isGlobalSyncEnabled();
    if (on !== (master !== '0')) faults.push(`${label}: (4) ${winKey} has Global Sync ${on} but the master key is ${master}`);
    const st = JSON.parse(ls[TABS_PREFIX + winKey]);
    for (const t of st.tabs) {
      if (t.globalSync !== (master !== '0')) faults.push(`${label}: (4) ${winKey} ${t.id} stores globalSync ${t.globalSync} but the master key is ${master}`);
      // (5) A layout choice is recorded only for source 'user': each tab entry holds the choice
      // of its last user layout toggle (or its seeded choice), nothing else.
      const want = h.choices.get(winKey).get(t.id) ?? null;
      const got = t.drawingsSync ?? null;
      if (want !== got) faults.push(`${label}: (5) ${winKey} ${t.id} records layout choice ${got}, expected ${want}`);
    }
  }
  // (6) A user layout toggle writes the legacy key ('0' on, '1' off).
  if (a.t === 'userLayout') {
    const want = h.expectLayout ? '0' : '1';
    if ((ls[LAYOUT_SYNC_OFF_KEY] ?? null) !== want) faults.push(`${label}: (6) legacy layout key ${ls[LAYOUT_SYNC_OFF_KEY] ?? null} after a user toggle to ${h.expectLayout ? 'on' : 'off'}`);
  }
  // (7) Layout drawings sync is forced on only while Global Sync is on and the layout has no
  // recorded 'off' choice (mount sync-all, layout:changed and global-sync-changed sites).
  for (const x of h.forced) {
    if (!x.globalSync || x.choice === 'off') faults.push(`${label}: (7) ${x.winKey} forced sync.set(${x.kind}, ${x.setting}) with Global Sync ${x.globalSync} and layout choice ${x.choice}`);
  }
  return faults;
}

/** Boots both windows and runs the actions; returns every fault and the trace. */
async function runSyncCase(init, actions) {
  const h = createHarness(init);
  const faults = [];
  const step = async (a, label, fn) => {
    h.log.length = 0;
    h.forced.length = 0;
    await fn();
    h.env.flush();
    faults.push(...property11Faults(h, a, label));
  };
  try {
    for (const w of WIN_KEYS) {
      const a = { t: 'boot', w };
      await step(a, `setup boot ${w}`, () => bootChart(h, w));
    }
    for (const [i, a] of actions.entries()) {
      await step(a, `step ${i} ${JSON.stringify(a)}`, () => runAction(h, a));
    }
    return { faults, h, snapshot: h.env.snapshot() };
  } finally {
    h.env.dispose();
  }
}

// ---------------------------------------------------------------------------- generators

const arbTabsInit = fc.option(
  fc.record({
    tabs: fc.array(
      fc.record({ choice: fc.constantFrom(undefined, 'on', 'off'), saved: fc.constantFrom('none', 'on', 'off'), globalSync: fc.boolean() }),
      { minLength: 1, maxLength: 3 },
    ),
    active: fc.nat({ max: 2 }),
  }),
  { nil: null },
);

// Every combination of the boot inputs: migration flag, master key, repair marker, user record,
// legacy layout key, and per-window tabs state with optional layout choices and saved layouts.
const arbSyncInit = fc.record({
  migration: fc.constantFrom(null, '1', '1', '1'),
  master: fc.constantFrom(null, '0', '1'),
  marker: fc.boolean(),
  user: fc.constantFrom(null, '0', '1'),
  legacy: fc.constantFrom(null, '0', '1'),
  main: arbTabsInit,
  w2: arbTabsInit,
});

const arbWin = fc.constantFrom(...WIN_KEYS);
const arbSyncAction = fc.oneof(
  { weight: 1, arbitrary: fc.record({ t: fc.constant('boot'), w: arbWin }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('switchTab'), w: arbWin, tab: fc.nat({ max: 3 }) }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('newTab'), w: arbWin }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('hydrate'), w: arbWin, on: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('layoutChanged'), w: arbWin }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('api'), w: arbWin, on: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('userLayout'), w: arbWin, via: fc.constantFrom('dropdown', 'toolbar'), on: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('userGlobal'), w: arbWin, on: fc.boolean() }) },
);

// ---------------------------------------------------------------------------------- tests

describe('Property 11: Bug Condition - Only explicit user toggles change Global Sync', () => {
  test('P11 precondition: market-chart.js and the patched Vela chunk still wire sync the way the harness models it', () => {
    const wiring = readMountWiring();
    const { lines } = wiring;
    assert.ok(lines.m1 < lines.m2 && lines.m2 < lines.ctor && lines.ctor < lines.m3 && lines.m3 < lines.m4 && lines.m4 <= lines.m5 && lines.m5 < lines.m6Handler,
      `mountWorkspace order: initialLayoutSync, removal, new VelaWorkspace(, sync-all, listener, attach, layout:changed (${JSON.stringify(lines)})`);
    readVelaSyncPieces();
  });

  // Tab 2 has a recorded 'off' while Global Sync is on: switching tabs, a restore of a layout
  // with drawings off, the layout:changed event and re-enabling Global Sync never force it back
  // on or turn Global Sync off; a Global Sync toggle in w2 mirrors into the main window.
  test('P11 example: a recorded off layout stays off and restores never touch Global Sync', async () => {
    const init = {
      migration: '1', master: '1', marker: true, user: null, legacy: '0',
      main: { tabs: [{ choice: undefined, saved: 'on', globalSync: true }, { choice: undefined, saved: 'none', globalSync: true }], active: 0 },
      w2: null,
    };
    const actions = [
      { t: 'switchTab', w: 'main', tab: 1 },
      { t: 'userLayout', w: 'main', via: 'toolbar', on: false },
      { t: 'switchTab', w: 'main', tab: 0 },
      { t: 'hydrate', w: 'main', on: false },
      { t: 'switchTab', w: 'main', tab: 1 },
      { t: 'layoutChanged', w: 'main' },
      { t: 'userGlobal', w: 'main', on: true },
      { t: 'userGlobal', w: 'w2', on: false },
    ];
    const { faults, h, snapshot } = await runSyncCase(init, actions);
    assert.deepEqual(faults, [], faults.join('\n'));
    assert.equal(snapshot[GS_MASTER_KEY], '0', "w2's user toggle turned Global Sync off");
    assert.equal(h.charts.get('main').gs.isGlobalSyncEnabled(), false, 'the main window mirrors it');
    assert.equal(h.charts.get('main').ctx.workspace.sync.get('drawings'), undefined, "tab 2's recorded off was not forced back on");
    const mainTabs = JSON.parse(snapshot[TABS_PREFIX + 'main']).tabs;
    assert.deepEqual(mainTabs.map(t => t.drawingsSync ?? null), [null, 'off']);
    // The legacy key is one global value: the user's off on tab 2 wrote '1', and the forced
    // sync-all of the next tab-1 mount (no recorded choice, Global Sync on) wrote '0' again.
    assert.equal(snapshot[LAYOUT_SYNC_OFF_KEY], '0');
  });

  /**
   * Property 11: Bug Condition - Only explicit user toggles change Global Sync
   * **Validates: Requirements 2.13, 2.14**
   *
   * For any sequence of boots, tab switches, layout restores, cloud-hydrated applyState calls,
   * API sync.set calls, user toggles of layout drawings sync and user toggles of Global Sync in
   * this or another window, the master key changes only on a user Global Sync toggle (or its
   * storage mirror in another window) and ends at the last user choice (or the initial or
   * repaired value when there was none); a layout choice is recorded only for source 'user'; and
   * layout drawings sync is forced on only when the layout has no recorded 'off' choice.
   */
  test('P11 property: boot, restore, hydration and API events never change Global Sync; user toggles do and are mirrored', async () => {
    readMountWiring();
    readVelaSyncPieces();
    await fc.assert(
      fc.asyncProperty(arbSyncInit, fc.array(arbSyncAction, { minLength: 1, maxLength: 16 }), async (init, actions) => {
        const { faults } = await runSyncCase(init, actions);
        assert.deepEqual(faults, [], faults.join('\n'));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

// ================================================================================================
// Property 13: Bug Condition - One-time lossless Global Sync repair (task 18.6)
// ================================================================================================
//
// The harness drives chart/global-sync.js directly: one fresh module instance per window boot
// (importGlobalSync, `?case=N`), on fake windows of one origin that share localStorage and deliver
// cross-window `storage` events on env.flush() (helpers/sync-env.mjs). A boot is the first
// getTabsState() call of an instance, which runs defaultGlobalSyncForBoot() and with it the
// fresh-install migration or repairGlobalSyncOnce(). A user toggle is
// setGlobalSyncEnabled(on, true, 'user'), the call the bridge's setGlobalSync makes (Property 11
// pins that the bridge is the only caller in market-chart.js). A concurrent boot opens and imports
// two windows, then boots both before any `storage` event is delivered. The desktop build has
// __ncSyncGuardInstalled = true on every window; the web build has it absent.
//
// Every setItem, removeItem and clear call on every window's localStorage is logged with the
// action that caused it (boot, toggle or flush) and the fake clock. Each boot also records the
// full store before and after. The clauses checked are listed in p13Faults.
//
// The initial combinations (master key absent/'1'/'0'/garbage, migration flag absent/'1', marker
// absent/valid/garbage, user record absent/'1'/'0', legacy layout key absent/'0'/'1', tabs state
// seeded or not, desktop or web) are enumerated exhaustively with a fixed boot/toggle script, and
// fast-check (numRuns 200) generates boot, concurrent-boot, toggle, close, flush and clock-advance
// sequences over the same domain.
//
// Combination not asserted for clause (c) at its first boot: migration flag absent with a user
// record present. The fixed build always sets the migration flag on the desktop boot that could
// write a user record, so the combination is unreachable; there the pre-existing fresh-install
// migration writes master '1', which the expected first-boot value models.

const GS_TOMBSTONES_KEY = 'nc_w2_drawing_tombstones_v1';
const GS_UPLOAD_AT_KEY = 'w2-drawing-upload-at';
const P13_SEARCH = Object.freeze({ main: '', w2: '?nc_win=w2', w3: '?nc_win=w3' });
const P13_WINS = Object.freeze(Object.keys(P13_SEARCH));
const P13_MASTER = Object.freeze([null, '1', '0', 'garbage']);
const P13_MIGRATION = Object.freeze([null, '1']);
const P13_MARKER = Object.freeze(['absent', 'valid', 'garbage']);
const P13_USER = Object.freeze([null, '1', '0']);
const P13_LEGACY = Object.freeze([null, '0', '1']);
const P13_MARKER_SEED = Object.freeze({ absent: null, valid: JSON.stringify({ at: 1, changed: false }), garbage: '{not json' });
const P13_TOMBSTONES = JSON.stringify({ 'FXCM:XAUUSD': { 'd-1': 1767600000000 } });
const P13_UPLOAD_AT = '1767600000000';
// Keys the repair, the boot and the toggles may write; everything else must stay untouched.
const P13_WRITABLE = new Set([GS_MASTER_KEY, GS_REPAIR_KEY, GS_USER_KEY, GS_MIGRATION_KEY, LAYOUT_SYNC_OFF_KEY, ...P13_WINS.map(w => TABS_PREFIX + w)]);

function p13SeededTabs(winKey) {
  return JSON.stringify({
    activeTabId: 'tab-2',
    nextIndex: 3,
    tabs: [
      { id: 'tab-1', title: 'Tab 1', symbol: 'FXCM:XAUUSD', timeframe: '15', persistKey: persistKeyOf(winKey, 'tab-1'), globalSync: false, drawingsSync: 'off', extra: 'keep' },
      { id: 'tab-2', title: 'Tab 2', symbol: 'FXCM:USOIL', timeframe: 'D', persistKey: persistKeyOf(winKey, 'tab-2'), globalSync: true },
    ],
  });
}

function p13Seed(init) {
  const storage = {
    [GS_MASTER_KEY]: init.master,
    [GS_MIGRATION_KEY]: init.migration,
    [GS_REPAIR_KEY]: P13_MARKER_SEED[init.marker],
    [GS_USER_KEY]: init.user,
    [LAYOUT_SYNC_OFF_KEY]: init.legacy,
    [GS_TOMBSTONES_KEY]: P13_TOMBSTONES,
    [GS_UPLOAD_AT_KEY]: P13_UPLOAD_AT,
  };
  for (const w of init.tabs) storage[TABS_PREFIX + w] = p13SeededTabs(w);
  return storage;
}

/** What the first boot must do for an initial storage (design section 14). */
function p13Expect(init) {
  const desktop = init.desktop;
  const markerAbsent = init.marker === 'absent';
  const migrated = init.migration === '1';
  // The repair proper: migration done, no marker, master '0', no user record.
  const repair = desktop && migrated && markerAbsent && init.master === '0' && init.user == null;
  let master = init.master;
  if (desktop) master = !migrated || repair ? '1' : (init.master ?? '1');
  return {
    master, // master key after the first boot
    repair, // the first boot flips '0' -> '1' through the repair
    markerWrite: desktop && markerAbsent, // the first boot writes the marker (repair or fresh-install migration)
    markerChanged: repair, // the marker's `changed` field
  };
}

function p13Watch(h, win, winKey) {
  const s = win.localStorage;
  const setItem = s.setItem.bind(s);
  const removeItem = s.removeItem.bind(s);
  const clear = s.clear.bind(s);
  const rec = (op, key, value, before) => h.log.push({ op, key, value, before, after: key == null ? null : s.getItem(key), winKey, ctx: h.ctx, at: h.env.now() });
  s.setItem = (k, v) => { const key = String(k); const before = s.getItem(key); setItem(k, v); rec('set', key, String(v), before); };
  s.removeItem = k => { const key = String(k); const before = s.getItem(key); removeItem(k); rec('remove', key, null, before); };
  s.clear = () => { clear(); rec('clear', null, null, null); };
}

async function p13Open(h, winKey) {
  const old = h.charts.get(winKey);
  if (old) h.env.closeWindow(old.win);
  const win = h.env.openWindow({ search: P13_SEARCH[winKey], syncGuard: h.init.desktop });
  p13Watch(h, win, winKey);
  const gs = await importGlobalSync(h.env, { window: win });
  const c = { winKey, win, gs, booted: false };
  h.charts.set(winKey, c);
  return c;
}

function p13Boot(h, c) {
  const before = h.env.snapshot();
  const index = h.boots++;
  const from = h.log.length;
  h.ctx = { kind: 'boot', winKey: c.winKey, index, migrationBefore: before[GS_MIGRATION_KEY] ?? null };
  try { c.gs.getTabsState(); } finally { h.ctx = null; }
  c.booted = true;
  h.bootRecords.push({ index, winKey: c.winKey, before, after: h.env.snapshot(), writes: h.log.slice(from), migrationBefore: before[GS_MIGRATION_KEY] ?? null });
}

function p13Flush(h) {
  h.ctx = { kind: 'flush' };
  try { h.env.flush(); } finally { h.ctx = null; }
  // After delivery, every booted desktop window mirrors the master key (2.16: on after the repair).
  if (!h.init.desktop) return;
  const master = h.env.snapshot()[GS_MASTER_KEY] ?? null;
  for (const c of h.charts.values()) {
    if (c.booted && c.gs.isGlobalSyncEnabled() !== (master !== '0')) {
      h.faults.push(`(h) ${c.winKey} has Global Sync ${c.gs.isGlobalSyncEnabled()} after delivery, master key ${master}`);
    }
  }
}

async function p13Run(h, a) {
  switch (a.t) {
    case 'boot':
      p13Boot(h, await p13Open(h, a.w));
      break;
    case 'concurrent': {
      const first = await p13Open(h, a.a);
      const second = await p13Open(h, a.b);
      p13Boot(h, a.firstBootsSecond ? second : first);
      p13Boot(h, a.firstBootsSecond ? first : second);
      break;
    }
    case 'toggle': {
      const c = h.charts.get(a.w);
      if (!c?.booted) break;
      // A click is a later task than the `storage` events already queued by earlier boots, so they
      // are delivered first. (Without this, a stale event from a boot, newValue '1', reaches the
      // toggling window after its own toggle off; the mirror trusts ev.newValue. That is a
      // pre-existing cross-window ordering effect of the storage listener, outside Property 13.)
      p13Flush(h);
      h.ctx = { kind: 'toggle', winKey: a.w, on: a.on, index: h.toggles++ };
      try { c.gs.setGlobalSyncEnabled(a.on, true, 'user'); } finally { h.ctx = null; }
      if (h.init.desktop) h.lastUser = a.on ? '1' : '0';
      break;
    }
    case 'close': {
      const c = h.charts.get(a.w);
      if (!c) break;
      h.env.closeWindow(c.win);
      h.charts.delete(a.w);
      break;
    }
    case 'flush':
      p13Flush(h);
      break;
    case 'advance':
      h.ctx = { kind: 'flush' };
      try { h.env.advance(a.ms); } finally { h.ctx = null; }
      break;
    default:
      throw new Error(`unknown action ${a.t}`);
  }
}

const p13Parse = v => { try { return JSON.parse(v); } catch { return undefined; } };
const p13StripGlobal = st => st && { ...st, tabs: Array.isArray(st.tabs) ? st.tabs.map(({ globalSync, ...rest }) => rest) : st.tabs };

/** Every violated clause of Property 13 over the whole run. */
function p13Faults(h) {
  const f = [...h.faults];
  const { init } = h;
  // Without any boot nothing may happen at all (a toggle needs a booted window).
  const exp = h.boots > 0 ? p13Expect(init) : { master: init.master, repair: false, markerWrite: false, markerChanged: false };
  const ls = h.env.snapshot();
  const seed = p13Seed(init);
  const isToggle = e => e.ctx?.kind === 'toggle';
  const isBoot0 = e => e.ctx?.kind === 'boot' && e.ctx.index === 0;

  // (a) At most one repair: outside user toggles, the master key flips '0' -> '1' at most once per
  // install, and through the repair (migration already done) exactly when the first boot expects it.
  const masterFlips = h.log.filter(e => e.key === GS_MASTER_KEY && !isToggle(e) && e.before === '0' && e.after === '1');
  if (masterFlips.length > 1) f.push(`(a) master key flipped '0' -> '1' ${masterFlips.length} times outside user toggles`);
  const repairFlips = masterFlips.filter(e => e.ctx?.kind === 'boot' && e.ctx.migrationBefore === '1');
  if (repairFlips.length !== (exp.repair ? 1 : 0)) f.push(`(a) repair flipped the master key ${repairFlips.length} times, expected ${exp.repair ? 1 : 0}`);
  for (const e of repairFlips) if (!isBoot0(e)) f.push(`(a) repair flip at boot #${e.ctx.index}, not the first boot`);

  // (b) The marker is written at most once, on the first fixed boot, and only when it was absent.
  const markerWrites = h.log.filter(e => e.key === GS_REPAIR_KEY);
  if (markerWrites.length !== (exp.markerWrite ? 1 : 0)) f.push(`(b) marker written ${markerWrites.length} times, expected ${exp.markerWrite ? 1 : 0}`);
  for (const e of markerWrites) if (!isBoot0(e)) f.push(`(b) marker written outside the first boot (${e.ctx?.kind} #${e.ctx?.index})`);

  // (c) Never after a user toggle: outside the first boot, only user toggles write the master key,
  // each by the toggling window with the chosen value (the other windows mirror without writing);
  // the first boot may only produce its expected value; no master change outside a toggle follows
  // the first toggle; the user record is written only by user toggles.
  const firstToggleAt = h.log.findIndex(isToggle);
  for (const [i, e] of h.log.entries()) {
    if (e.key === GS_MASTER_KEY) {
      if (isToggle(e)) {
        if (e.winKey !== e.ctx.winKey || e.value !== (e.ctx.on ? '1' : '0')) f.push(`(c) toggle ${e.ctx.winKey}->${e.ctx.on} wrote master ${e.value} through ${e.winKey}`);
      } else if (!isBoot0(e)) {
        f.push(`(c) master key ${e.before} -> ${e.after} written by ${e.winKey} in ${e.ctx?.kind ?? 'no action'} #${e.ctx?.index ?? '-'}`);
      } else if (e.after !== exp.master) {
        f.push(`(c) first boot wrote master ${e.after}, expected ${exp.master}`);
      }
      if (firstToggleAt >= 0 && i > firstToggleAt && !isToggle(e) && e.before !== e.after) f.push(`(c) master key changed ${e.before} -> ${e.after} after a user toggle, outside a toggle`);
    }
    if (e.key === GS_USER_KEY && (!isToggle(e) || e.value !== (e.ctx.on ? '1' : '0'))) f.push(`(c) user record ${e.value} written in ${e.ctx?.kind ?? 'no action'}`);
  }

  // (d) Never on the web build: no boot or toggle writes the master key, the marker, the user
  // record, the migration flag or the legacy layout key.
  if (!init.desktop) {
    for (const e of h.log) if (e.key !== null && !e.key.startsWith(TABS_PREFIX)) f.push(`(d) web build wrote ${e.key} = ${e.value}`);
  }

  // (e) Marker format: {"at": <number>, "changed": <boolean>}, `at` the boot's clock and `changed`
  // true exactly when the repair flipped the master key.
  for (const e of markerWrites) {
    const m = p13Parse(e.value);
    const ok = m && typeof m === 'object' && !Array.isArray(m)
      && JSON.stringify(Object.keys(m).sort()) === '["at","changed"]'
      && typeof m.at === 'number' && Number.isFinite(m.at) && m.at === e.at
      && typeof m.changed === 'boolean' && m.changed === exp.markerChanged;
    if (!ok) f.push(`(e) marker ${e.value} (clock ${e.at}, expected changed ${exp.markerChanged})`);
  }

  // (f) Key names and value formats unchanged: only setItem on the known keys; master key and user
  // record values are '0' or '1'; the tombstones and upload-at keys keep their seeded values; no
  // other key appears.
  for (const e of h.log) {
    if (e.op !== 'set') f.push(`(f) ${e.op}(${e.key ?? ''}) called`);
    else if (!P13_WRITABLE.has(e.key)) f.push(`(f) unexpected key written: ${e.key}`);
    if ((e.key === GS_MASTER_KEY || e.key === GS_USER_KEY) && e.value !== '0' && e.value !== '1') f.push(`(f) ${e.key} written as ${JSON.stringify(e.value)}`);
  }
  if (ls[GS_TOMBSTONES_KEY] !== P13_TOMBSTONES) f.push(`(f) tombstones changed to ${ls[GS_TOMBSTONES_KEY]}`);
  if (ls[GS_UPLOAD_AT_KEY] !== P13_UPLOAD_AT) f.push(`(f) upload-at changed to ${ls[GS_UPLOAD_AT_KEY]}`);
  for (const k of Object.keys(ls)) if (!(k in seed && seed[k] != null) && !P13_WRITABLE.has(k)) f.push(`(f) new key ${k}`);

  // (g) Lossless boot: a boot changes only the master key, the marker and its own tabs state, plus
  // the migration flag and the legacy layout key on the fresh-install migration (desktop, flag
  // absent before the boot). The tabs state keeps every field of a seeded entry except globalSync.
  for (const b of h.bootRecords) {
    const allowed = new Set([GS_MASTER_KEY, GS_REPAIR_KEY, TABS_PREFIX + b.winKey]);
    if (init.desktop && b.migrationBefore !== '1') { allowed.add(GS_MIGRATION_KEY); allowed.add(LAYOUT_SYNC_OFF_KEY); }
    if (!init.desktop) { allowed.delete(GS_MASTER_KEY); allowed.delete(GS_REPAIR_KEY); }
    const keys = new Set([...Object.keys(b.before), ...Object.keys(b.after)]);
    for (const k of keys) {
      if ((b.before[k] ?? null) !== (b.after[k] ?? null) && !allowed.has(k)) f.push(`(g) boot #${b.index} (${b.winKey}) changed ${k}: ${b.before[k] ?? null} -> ${b.after[k] ?? null}`);
    }
    const tk = TABS_PREFIX + b.winKey;
    if (b.before[tk] != null) {
      const was = p13StripGlobal(p13Parse(b.before[tk]));
      const now = p13StripGlobal(p13Parse(b.after[tk]));
      try { assert.deepEqual(now, was); } catch { f.push(`(g) boot #${b.index} (${b.winKey}) rewrote its tabs state beyond globalSync: ${b.after[tk]}`); }
    }
  }

  // Final state: desktop ends at the last user choice, or the first boot's value without one; the
  // user record holds the last user choice or its seed; the marker holds the one written value or
  // its seed. The web build leaves all three as seeded.
  if (h.boots > 0) {
    const master = ls[GS_MASTER_KEY] ?? null;
    const user = ls[GS_USER_KEY] ?? null;
    const marker = ls[GS_REPAIR_KEY] ?? null;
    const wantMaster = init.desktop ? (h.lastUser ?? exp.master) : init.master;
    const wantUser = init.desktop ? (h.lastUser ?? init.user) : init.user;
    const wantMarker = markerWrites.length ? markerWrites[0].value : P13_MARKER_SEED[init.marker];
    if (master !== wantMaster) f.push(`(final) master key ${master}, expected ${wantMaster}`);
    if (user !== wantUser) f.push(`(final) user record ${user}, expected ${wantUser}`);
    if (marker !== wantMarker) f.push(`(final) marker ${marker}, expected ${wantMarker}`);
    if (init.desktop && marker == null) f.push('(final) no marker after a desktop boot');
  }
  return f;
}

async function p13Case(init, actions) {
  const env = createSyncEnv({ storage: p13Seed(init), windows: [], syncGuard: init.desktop });
  const h = { env, init, log: [], ctx: null, boots: 0, toggles: 0, bootRecords: [], charts: new Map(), lastUser: null, faults: [] };
  try {
    for (const a of actions) await p13Run(h, a);
    p13Flush(h);
    return { faults: p13Faults(h), h, snapshot: env.snapshot() };
  } finally {
    env.dispose();
  }
}

function* p13Inits() {
  let n = 0;
  for (const desktop of [true, false]) for (const master of P13_MASTER) for (const migration of P13_MIGRATION)
    for (const marker of P13_MARKER) for (const user of P13_USER) for (const legacy of P13_LEGACY) {
      // Tabs state alternates over the four seeded/unseeded shapes of the two booting windows.
      const tabs = [[], ['main'], ['w2'], ['main', 'w2']][n++ % 4];
      yield { desktop, master, migration, marker, user, legacy, tabs };
    }
}

// Concurrent first boot of two windows, a reload, a user toggle off in the other window, then
// reloads of both windows: the repair runs once, and a reload after the toggle does not undo it.
const P13_SCRIPT = Object.freeze([
  { t: 'concurrent', a: 'main', b: 'w2', firstBootsSecond: false },
  { t: 'flush' },
  { t: 'boot', w: 'main' },
  { t: 'flush' },
  { t: 'advance', ms: 1000 },
  { t: 'toggle', w: 'w2', on: false },
  { t: 'flush' },
  { t: 'boot', w: 'w2' },
  { t: 'boot', w: 'main' },
]);

const arbP13Init = fc.record({
  desktop: fc.constantFrom(true, true, true, false),
  master: fc.constantFrom(...P13_MASTER),
  migration: fc.constantFrom(...P13_MIGRATION),
  marker: fc.constantFrom(...P13_MARKER),
  user: fc.constantFrom(...P13_USER),
  legacy: fc.constantFrom(...P13_LEGACY),
  tabs: fc.subarray([...P13_WINS]),
});
const arbP13Win = fc.constantFrom(...P13_WINS);
const arbP13Action = fc.oneof(
  { weight: 3, arbitrary: fc.record({ t: fc.constant('boot'), w: arbP13Win }) },
  {
    weight: 2,
    arbitrary: fc.tuple(arbP13Win, arbP13Win, fc.boolean())
      .filter(([a, b]) => a !== b)
      .map(([a, b, firstBootsSecond]) => ({ t: 'concurrent', a, b, firstBootsSecond })),
  },
  { weight: 3, arbitrary: fc.record({ t: fc.constant('toggle'), w: arbP13Win, on: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('close'), w: arbP13Win }) },
  { weight: 2, arbitrary: fc.constant({ t: 'flush' }) },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('advance'), ms: fc.integer({ min: 1, max: 86_400_000 }) }) },
);

describe('Property 13: Bug Condition - One-time lossless Global Sync repair', () => {
  test('P13 example: master \'0\' with no marker and no user record is repaired once and stays the user\'s after a toggle', async () => {
    const init = { desktop: true, master: '0', migration: '1', marker: 'absent', user: null, legacy: '1', tabs: ['main'] };
    const { faults, h, snapshot } = await p13Case(init, P13_SCRIPT);
    assert.deepEqual(faults, [], faults.join('\n'));
    const marker = JSON.parse(snapshot[GS_REPAIR_KEY]);
    assert.deepEqual(marker, { at: Date.UTC(2026, 0, 5, 15, 0, 0), changed: true }, 'the first boot wrote the marker with changed: true');
    assert.equal(snapshot[GS_MASTER_KEY], '0', "the user's toggle off survives two reloads");
    assert.equal(snapshot[GS_USER_KEY], '0');
    assert.equal(snapshot[LAYOUT_SYNC_OFF_KEY], '1', 'the repair leaves the legacy layout key alone');
    assert.equal(h.bootRecords.length, 5, 'two concurrent first boots and three reloads');
  });

  test('P13 example: a user record of \'0\' blocks the repair', async () => {
    const init = { desktop: true, master: '0', migration: '1', marker: 'absent', user: '0', legacy: null, tabs: [] };
    const { faults, snapshot } = await p13Case(init, [{ t: 'boot', w: 'main' }]);
    assert.deepEqual(faults, [], faults.join('\n'));
    assert.equal(snapshot[GS_MASTER_KEY], '0');
    assert.deepEqual(JSON.parse(snapshot[GS_REPAIR_KEY]).changed, false);
  });

  /**
   * Property 13: Bug Condition - One-time lossless Global Sync repair
   * **Validates: Requirements 2.16**
   *
   * Exhaustive over the initial storage combinations: the repair sets the master key to '1' at
   * most once and only when it is '0' and both the marker and the user record are absent; writes
   * the marker on the first fixed boot; never changes the master key after a user toggle; and
   * leaves the names and value formats of the master key, tombstones and upload-at keys unchanged.
   */
  test('P13 exhaustive: every initial storage combination through a concurrent boot, reloads and a toggle', async () => {
    let cases = 0;
    const failures = [];
    for (const init of p13Inits()) {
      cases += 1;
      const { faults } = await p13Case(init, P13_SCRIPT);
      if (faults.length) failures.push(`${JSON.stringify(init)}\n  ${faults.join('\n  ')}`);
    }
    assert.equal(cases, 2 * 4 * 2 * 3 * 3 * 3);
    assert.deepEqual(failures, [], failures.slice(0, 5).join('\n'));
  });

  /**
   * Property 13: Bug Condition - One-time lossless Global Sync repair
   * **Validates: Requirements 2.16**
   *
   * For any initial storage and any later sequence of boots (single, reloads and concurrent boots
   * of two windows), window closes, `storage` delivery, clock advances and user toggles in any
   * window, every clause of p13Faults holds.
   */
  test('P13 property: generated boot and toggle sequences repair at most once and never after a user toggle', async () => {
    await fc.assert(
      fc.asyncProperty(arbP13Init, fc.array(arbP13Action, { minLength: 1, maxLength: 14 }), async (init, actions) => {
        const { faults } = await p13Case(init, actions);
        assert.deepEqual(faults, [], faults.join('\n'));
      }),
      { numRuns: NUM_RUNS },
    );
  });
});

// ------------------------------------------------------------------ Property 12 (task 18.8)
//
// Expected values come from the design.md section 15 table and tooltip text, written out here as
// an independent oracle (p12Expected); they are not read from chart/sync-status.js. The web build
// row ("Sync (today)", "today's rule") is the unfixed pill, taken from legacyPillState in
// helpers/p0-legacy.mjs (TerminalQuickBar.tsx at git 409b3cda).
//
// Cloud input domain: the six __ncDrawingCloudState() strings of workspace-cloud.mjs:41-47 and ''
// for the web build. Robustness inputs: unknown strings, undefined and null. TerminalQuickBar reads
// the cloud as `__ncDrawingCloudState?.() ?? ''`, so undefined and null are expected to behave like
// the web build (''); an unknown non-empty string is taken literally by the table: it is not
// 'Local only', so it counts as signed in, and it is not a busy state, so its dot is emerald.

const P12_CLOUD_STATES = Object.freeze(['Local only', 'Connecting', 'Saving', 'Retry pending', 'Offline', 'Cloud synced']);
const P12_BUSY = new Set(['Saving', 'Connecting', 'Retry pending', 'Offline']); // section 15: amber
const P12_LABELS = new Set(['Sync', 'Global Sync', 'Layout Sync', 'Cloud Sync', 'Sync off']);
const P12_DOTS = new Set(['amber', 'emerald', 'dim']);
// "Global Sync on or off with today's wording": today's desktop tooltip text for each state.
const P12_GS_WORDING = Object.freeze({
  on: 'Same symbol across all tabs, layouts and windows',
  off: 'Drawings stay in this tab',
});
const P12_LOCAL_ONLY_LINE = 'Saved locally · Sign in for cloud sync';

/** The cloud value as the pill sees it: TerminalQuickBar maps a missing state to ''. */
const p12CloudOf = cloud => (typeof cloud === 'string' ? cloud : '');

/** Section 15 table: label and dot for one input (independent of the implementation). */
function p12Expected({ globalSync, layoutSync, cloud }) {
  const c = p12CloudOf(cloud);
  if (c === '') {
    // Web build: today's label, dot, tooltip and aria-label.
    const today = legacyPillState({ globalSyncOn: globalSync, cloud: '' });
    return { web: true, label: today.label, dot: today.dot, tooltip: today.tooltip, ariaLabel: today.ariaLabel };
  }
  const cloudDot = P12_BUSY.has(c) ? 'amber' : 'emerald';
  if (globalSync) return { web: false, label: 'Global Sync', dot: cloudDot };
  if (layoutSync) return { web: false, label: 'Layout Sync', dot: cloudDot };
  if (c !== 'Local only') return { web: false, label: 'Cloud Sync', dot: cloudDot };
  return { web: false, label: 'Sync off', dot: 'dim' };
}

/** Every clause of Property 12 for one input; returns the list of violated clauses. */
function p12Faults(input) {
  const faults = [];
  const where = JSON.stringify(input, (_, v) => (v === undefined ? '<undefined>' : v));
  let s;
  try {
    s = syncPillState(input);
  } catch (err) {
    return [`${where}: syncPillState threw ${err?.message ?? err}`];
  }
  const exp = p12Expected(input);
  const c = p12CloudOf(input.cloud);

  // Shape: one of the five labels, one of the three dots, a non-empty list of string lines and
  // a string aria-label (robustness for every input, unexpected cloud strings included).
  if (!s || typeof s !== 'object') return [`${where}: result is not an object`];
  if (!P12_LABELS.has(s.label)) faults.push(`${where}: label ${JSON.stringify(s.label)} is not a pill label`);
  if (!P12_DOTS.has(s.dot)) faults.push(`${where}: dot ${JSON.stringify(s.dot)} is not amber, emerald or dim`);
  if (!Array.isArray(s.tooltip) || s.tooltip.length === 0 || s.tooltip.some(l => typeof l !== 'string' || l === '')) {
    faults.push(`${where}: tooltip is not a non-empty list of non-empty strings`);
  }
  if (typeof s.ariaLabel !== 'string' || s.ariaLabel === '') faults.push(`${where}: ariaLabel is not a non-empty string`);
  if (faults.length) return faults;

  // Clause: the label of the section 15 table.
  if (s.label !== exp.label) faults.push(`${where}: label ${s.label}, table says ${exp.label}`);
  // Clause: the dot of the section 15 table (web: today's rule).
  if (s.dot !== exp.dot) faults.push(`${where}: dot ${s.dot}, table says ${exp.dot}`);
  // Clause: never 'Sync off' while layout drawings sync is on or the account is signed in to Cloud
  // Sync; on desktop 'Sync off' appears only when both switches are off and the state is local only.
  if (s.label === 'Sync off') {
    if (input.layoutSync === true) faults.push(`${where}: 'Sync off' while layout drawings sync is on`);
    if (c !== '' && c !== 'Local only') faults.push(`${where}: 'Sync off' while signed in to Cloud Sync (${c})`);
    if (input.globalSync === true) faults.push(`${where}: 'Sync off' while Global Sync is on`);
    if (c === '') faults.push(`${where}: 'Sync off' on the web build (today's label is 'Sync')`);
  }

  if (exp.web) {
    // Clause: the web build (no cloud state) keeps today's label, tooltip (one line), dot and
    // aria-label.
    if (JSON.stringify(s.tooltip) !== JSON.stringify(exp.tooltip)) {
      faults.push(`${where}: web tooltip ${JSON.stringify(s.tooltip)}, today ${JSON.stringify(exp.tooltip)}`);
    }
    if (s.ariaLabel !== exp.ariaLabel) faults.push(`${where}: web ariaLabel ${s.ariaLabel}, today ${exp.ariaLabel}`);
    return faults;
  }

  // Clause: three tooltip lines on desktop.
  if (s.tooltip.length !== 3) {
    faults.push(`${where}: desktop tooltip has ${s.tooltip.length} lines, expected 3`);
    return faults;
  }
  const [gsLine, layoutLine, cloudLine] = s.tooltip;
  // Line 1: Global Sync on or off with today's wording.
  const gsWord = input.globalSync === true ? 'on' : 'off';
  if (!gsLine.startsWith(`Global Sync ${gsWord}`) || !gsLine.includes(P12_GS_WORDING[gsWord])) {
    faults.push(`${where}: tooltip line 1 ${JSON.stringify(gsLine)} does not state Global Sync ${gsWord} with today's wording`);
  }
  // Line 2: "This layout: drawings sync on/off".
  const layoutWant = `This layout: drawings sync ${input.layoutSync === true ? 'on' : 'off'}`;
  if (layoutLine !== layoutWant) faults.push(`${where}: tooltip line 2 ${JSON.stringify(layoutLine)}, expected ${JSON.stringify(layoutWant)}`);
  // Line 3: the cloud state, or the local-only hint for 'Local only'.
  const cloudWant = c === 'Local only' ? P12_LOCAL_ONLY_LINE : c;
  if (cloudLine !== cloudWant) faults.push(`${where}: tooltip line 3 ${JSON.stringify(cloudLine)}, expected ${JSON.stringify(cloudWant)}`);

  // Clause: the aria-label carries the state the label summarizes: today's Global Sync (ON/OFF)
  // prefix (aria-pressed mirrors it), the layout sync state and the cloud state, so a screen
  // reader hears every input behind 'Layout Sync', 'Cloud Sync' or 'Sync off'.
  const gsAria = `Global Sync (${input.globalSync === true ? 'ON' : 'OFF'})`;
  if (!s.ariaLabel.startsWith(gsAria)) faults.push(`${where}: ariaLabel ${JSON.stringify(s.ariaLabel)} lacks ${gsAria}`);
  if (!s.ariaLabel.includes(layoutWant)) faults.push(`${where}: ariaLabel lacks the layout state ${JSON.stringify(layoutWant)}`);
  if (!s.ariaLabel.includes(cloudWant)) faults.push(`${where}: ariaLabel lacks the cloud state ${JSON.stringify(cloudWant)}`);
  return faults;
}

const TERMINAL_QUICK_BAR_TSX = new URL('../../src/components/TerminalQuickBar.tsx', import.meta.url);
const P12_EVENTS = Object.freeze([
  'noobchart:global-sync-changed',
  'noobchart:drawings-sync-changed',
  'noobchart:cloud-state',
  'noobchart:tabs-changed',
  'noobchart:workspace-mounted',
  'storage',
]);

/** `window.<method>('<event>', <handler>)` pairs in source order. */
function listenerPairs(src, method) {
  const re = new RegExp(`window\\.${method}\\(\\s*'([^']+)'\\s*,\\s*([A-Za-z_$][\\w$]*)\\s*\\)`, 'g');
  return [...src.matchAll(re)].map(m => `${m[1]} -> ${m[2]}`);
}

/** Source of the pill `<Button …>` opening tag that carries data-nc-global-sync-pill. */
function pillButtonTag(src) {
  const marker = src.indexOf('data-nc-global-sync-pill');
  assert.ok(marker > 0, 'TerminalQuickBar.tsx renders data-nc-global-sync-pill');
  const start = src.lastIndexOf('<Button', marker);
  const end = src.indexOf('>', marker);
  assert.ok(start > 0 && end > marker, 'the pill attribute sits on a <Button> tag');
  return { start, end, tag: src.slice(start, end + 1) };
}

describe('Property 12: Bug Condition - Sync pill shows the combined state', () => {
  test('P12 examples: the section 15 table rows', () => {
    const cases = [
      [{ globalSync: true, layoutSync: true, cloud: 'Cloud synced' }, 'Global Sync', 'emerald'],
      [{ globalSync: true, layoutSync: false, cloud: 'Saving' }, 'Global Sync', 'amber'],
      [{ globalSync: true, layoutSync: false, cloud: 'Local only' }, 'Global Sync', 'emerald'],
      [{ globalSync: false, layoutSync: true, cloud: 'Cloud synced' }, 'Layout Sync', 'emerald'], // E14 input
      [{ globalSync: false, layoutSync: true, cloud: 'Local only' }, 'Layout Sync', 'emerald'],
      [{ globalSync: false, layoutSync: true, cloud: 'Offline' }, 'Layout Sync', 'amber'],
      [{ globalSync: false, layoutSync: false, cloud: 'Cloud synced' }, 'Cloud Sync', 'emerald'],
      [{ globalSync: false, layoutSync: false, cloud: 'Retry pending' }, 'Cloud Sync', 'amber'],
      [{ globalSync: false, layoutSync: false, cloud: 'Connecting' }, 'Cloud Sync', 'amber'],
      [{ globalSync: false, layoutSync: false, cloud: 'Local only' }, 'Sync off', 'dim'],
      [{ globalSync: true, layoutSync: false, cloud: '' }, 'Sync', 'emerald'],
      [{ globalSync: false, layoutSync: true, cloud: '' }, 'Sync', 'dim'],
    ];
    for (const [input, label, dot] of cases) {
      const s = syncPillState(input);
      assert.equal(s.label, label, JSON.stringify(input));
      assert.equal(s.dot, dot, JSON.stringify(input));
      assert.deepEqual(p12Faults(input), []);
    }
    assert.deepEqual(syncPillState({ globalSync: false, layoutSync: false, cloud: 'Local only' }).tooltip, [
      'Global Sync off · Drawings stay in this tab',
      'This layout: drawings sync off',
      P12_LOCAL_ONLY_LINE,
    ]);
    assert.deepEqual(syncPillState({ globalSync: false, layoutSync: false, cloud: '' }).tooltip, [
      'Global Sync OFF — independent chart (click to sync drawings globally)',
    ]);
  });

  /**
   * Property 12: Bug Condition - Sync pill shows the combined state
   * **Validates: Requirements 2.15**
   *
   * Exhaustive over Global Sync × layout drawings sync × cloud state (six desktop states and ''
   * for the web build): 2 × 2 × 7 = 28 cases, every clause of p12Faults.
   */
  test('P12 exhaustive: every Global Sync, layout sync and cloud state combination follows the section 15 table', () => {
    let cases = 0;
    const failures = [];
    for (const globalSync of [false, true]) {
      for (const layoutSync of [false, true]) {
        for (const cloud of [...P12_CLOUD_STATES, '']) {
          cases += 1;
          failures.push(...p12Faults({ globalSync, layoutSync, cloud }));
        }
      }
    }
    assert.equal(cases, 28);
    assert.deepEqual(failures, [], failures.join('\n'));
  });

  /**
   * Property 12: Bug Condition - Sync pill shows the combined state
   * **Validates: Requirements 2.15**
   *
   * The same domain plus unexpected cloud values (unknown strings, undefined, null): the result is
   * always a well-formed pill state and every clause of p12Faults holds.
   */
  test('P12 property: generated inputs, unexpected cloud values included, follow the table', () => {
    const arbCloud = fc.oneof(
      { weight: 6, arbitrary: fc.constantFrom(...P12_CLOUD_STATES) },
      { weight: 2, arbitrary: fc.constant('') },
      { weight: 1, arbitrary: fc.constantFrom(undefined, null) },
      { weight: 1, arbitrary: fc.constantFrom('Unknown', 'cloud synced', 'LOCAL ONLY', ' ', 'Signing in') },
      { weight: 1, arbitrary: fc.string({ maxLength: 16 }) },
    );
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), arbCloud, (globalSync, layoutSync, cloud) => {
        const faults = p12Faults({ globalSync, layoutSync, cloud });
        assert.deepEqual(faults, [], faults.join('\n'));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  test('P12 static: TerminalQuickBar renders label, dot, aria-label and tooltip from syncPillState', () => {
    const src = readFileSync(TERMINAL_QUICK_BAR_TSX, 'utf8');
    assert.match(src, /import\s*\{\s*syncPillState\s*\}\s*from\s*'\.\.\/\.\.\/chart\/sync-status\.js'/);
    assert.match(src, /const pill = syncPillState\(\{\s*globalSync: globalSyncOn,\s*layoutSync: layoutSyncOn,\s*cloud\s*\}\)/);
    const { tag } = pillButtonTag(src);
    assert.match(tag, /aria-label=\{pill\.ariaLabel\}/, 'aria-label comes from the pill state');
    const body = src.slice(src.indexOf('data-nc-global-sync-pill'), src.indexOf('</TooltipContent>', src.indexOf('data-nc-global-sync-pill')));
    assert.match(body, /<span className="hidden md:inline">\{pill\.label\}<\/span>/, 'label comes from the pill state');
    assert.match(body, /SYNC_DOT_CLASS\[pill\.dot\]/, 'dot comes from the pill state');
    assert.match(body, /<TooltipContent side="bottom">\s*\{pill\.tooltip\.map\(/, 'tooltip lines come from the pill state');
    // The unfixed inline expressions are gone.
    assert.ok(!src.includes("'Sync off'"), "no inline 'Sync off' label remains");
    assert.ok(!/cloud \? \(globalSyncOn/.test(src), 'the unfixed label expression is gone');
    assert.ok(!src.includes("cloud !== 'Cloud synced'"), 'the unfixed dot expression is gone');
    // SYNC_DOT_CLASS maps the three dot names to today's classes.
    const map = src.match(/const SYNC_DOT_CLASS = \{([\s\S]*?)\} as const;/);
    assert.ok(map, 'SYNC_DOT_CLASS is declared');
    const entries = Object.fromEntries([...map[1].matchAll(/(\w+):\s*'([^']*)'/g)].map(m => [m[1], m[2]]));
    const today = name => legacyPillState(
      name === 'amber' ? { globalSyncOn: true, cloud: 'Saving' } : name === 'emerald' ? { globalSyncOn: true, cloud: '' } : { globalSyncOn: false, cloud: '' },
    );
    for (const name of P12_DOTS) {
      assert.equal(today(name).dot, name);
      assert.equal(entries[name], today(name).dotClass, `SYNC_DOT_CLASS.${name} keeps today's class`);
    }
    assert.deepEqual(Object.keys(entries).sort(), [...P12_DOTS].sort());
  });

  test('P12 static: TerminalQuickBar listens for the six pill events and removes every listener it adds', () => {
    const src = readFileSync(TERMINAL_QUICK_BAR_TSX, 'utf8');
    const adds = listenerPairs(src, 'addEventListener');
    const removes = listenerPairs(src, 'removeEventListener');
    for (const ev of P12_EVENTS) {
      assert.ok(adds.some(p => p.startsWith(`${ev} -> `)), `listens for ${ev}`);
    }
    assert.deepEqual([...removes].sort(), [...adds].sort(), 'every (event, handler) added is removed with the same handler');
    // The handlers re-read the pill inputs: cloud-state refreshes the cloud value; the others reach
    // syncGridState (directly or through onWorkspaceOrTab / onDrawingsSync), which reads Global Sync
    // and layout sync from the bridge.
    assert.ok(adds.includes('noobchart:cloud-state -> refresh'));
    assert.match(src, /const refresh = \(\) => setCloud\(readCloud\(\)\)/);
    assert.match(src, /getLayoutDrawingsSync\(\)/);
    assert.match(src, /getGlobalSync\(\)/);
  });

  test('P12 static: a pill click toggles Global Sync through the bridge and nothing else', () => {
    const src = readFileSync(TERMINAL_QUICK_BAR_TSX, 'utf8');
    const { tag } = pillButtonTag(src);
    const m = tag.match(/onClick=\{\(\) => \{([\s\S]*?)\}\}/);
    assert.ok(m, 'the pill has an onClick block');
    const lines = m[1].split(/;\s*/).map(l => l.trim()).filter(Boolean);
    assert.deepEqual(lines, [
      'const next = !globalSyncOn',
      'setGlobalSyncOn(next)',
      'window.__ncChartBridge?.setGlobalSync?.(next)',
    ]);
    // The bridge marks the toggle as a user choice (task 18.4).
    const mc = readFileSync(new URL('../../market-chart.js', import.meta.url), 'utf8');
    assert.match(mc, /setGlobalSync: \(on\) => setGlobalSyncEnabled\(Boolean\(on\), true, 'user'\)/);
  });
});

// ------------------------------------------------------------------------- task 18.9
//
// Unit tests for the sync tables and patches (design.md sections 14 and 15). Literal rows only;
// the generated and exhaustive checks are Properties 11–13 above. Where an earlier test already
// pins a fact, this block references it instead of keeping a second copy:
//   - the raw vendored match count of every sync-source.mjs pair (== its expectedCount) and the
//     apply-throws guard: vela-patch-helper.test.mjs, the per-module loops over PATCH_MODULES;
//   - the market-chart.js wiring slices: readMountWiring() above (P11 precondition), reused here.

describe('Task 18.9: sync tables and patches', () => {
  const GS_ON_LINE = 'Global Sync on · Same symbol across all tabs, layouts and windows';
  const GS_OFF_LINE = 'Global Sync off · Drawings stay in this tab';

  // Rows not already covered literally by the P12 examples: full tooltip and aria-label text.
  test('18.9 syncPillState: literal section 15 rows with tooltip and aria-label', () => {
    const rows = [
      [{ globalSync: true, layoutSync: true, cloud: 'Cloud synced' }, {
        label: 'Global Sync', dot: 'emerald',
        tooltip: [GS_ON_LINE, 'This layout: drawings sync on', 'Cloud synced'],
        ariaLabel: 'Global Sync (ON) · This layout: drawings sync on · Cloud synced',
      }],
      [{ globalSync: true, layoutSync: false, cloud: 'Local only' }, {
        label: 'Global Sync', dot: 'emerald',
        tooltip: [GS_ON_LINE, 'This layout: drawings sync off', 'Saved locally · Sign in for cloud sync'],
        ariaLabel: 'Global Sync (ON) · This layout: drawings sync off · Saved locally · Sign in for cloud sync',
      }],
      [{ globalSync: true, layoutSync: false, cloud: 'Connecting' }, {
        label: 'Global Sync', dot: 'amber',
        tooltip: [GS_ON_LINE, 'This layout: drawings sync off', 'Connecting'],
        ariaLabel: 'Global Sync (ON) · This layout: drawings sync off · Connecting',
      }],
      [{ globalSync: false, layoutSync: true, cloud: 'Saving' }, {
        label: 'Layout Sync', dot: 'amber',
        tooltip: [GS_OFF_LINE, 'This layout: drawings sync on', 'Saving'],
        ariaLabel: 'Global Sync (OFF) · This layout: drawings sync on · Saving',
      }],
      [{ globalSync: false, layoutSync: true, cloud: 'Cloud synced' }, {
        label: 'Layout Sync', dot: 'emerald',
        tooltip: [GS_OFF_LINE, 'This layout: drawings sync on', 'Cloud synced'],
        ariaLabel: 'Global Sync (OFF) · This layout: drawings sync on · Cloud synced',
      }],
      [{ globalSync: false, layoutSync: false, cloud: 'Offline' }, {
        label: 'Cloud Sync', dot: 'amber',
        tooltip: [GS_OFF_LINE, 'This layout: drawings sync off', 'Offline'],
        ariaLabel: 'Global Sync (OFF) · This layout: drawings sync off · Offline',
      }],
      [{ globalSync: false, layoutSync: false, cloud: 'Cloud synced' }, {
        label: 'Cloud Sync', dot: 'emerald',
        tooltip: [GS_OFF_LINE, 'This layout: drawings sync off', 'Cloud synced'],
        ariaLabel: 'Global Sync (OFF) · This layout: drawings sync off · Cloud synced',
      }],
      [{ globalSync: false, layoutSync: false, cloud: 'Local only' }, {
        label: 'Sync off', dot: 'dim',
        tooltip: [GS_OFF_LINE, 'This layout: drawings sync off', 'Saved locally · Sign in for cloud sync'],
        ariaLabel: 'Global Sync (OFF) · This layout: drawings sync off · Saved locally · Sign in for cloud sync',
      }],
      // Web build (cloud ''): today's single-line pill; layout sync does not change it.
      [{ globalSync: true, layoutSync: true, cloud: '' }, {
        label: 'Sync', dot: 'emerald',
        tooltip: ['Global Sync ON — drawings sync across tabs & windows (click to isolate this chart)'],
        ariaLabel: 'Global Sync (ON)',
      }],
      [{ globalSync: false, layoutSync: true, cloud: '' }, {
        label: 'Sync', dot: 'dim',
        tooltip: ['Global Sync OFF — independent chart (click to sync drawings globally)'],
        ariaLabel: 'Global Sync (OFF)',
      }],
    ];
    for (const [input, want] of rows) assert.deepEqual(syncPillState(input), want, JSON.stringify(input));
    // No argument: the web pill with Global Sync off.
    assert.deepEqual(syncPillState(), rows.at(-1)[1]);
  });

  test('18.9 initialLayoutSync: the recorded choice wins, else today\'s (desktop && Global Sync) || legacyOff !== \'1\'', () => {
    // [desktop, globalSync, legacyOff, expected] with no recorded choice (today's rule).
    const noChoice = [
      [false, false, '1', false],
      [false, false, '0', true],
      [false, false, null, true],
      [false, true, '1', false],
      [false, true, '0', true],
      [false, true, null, true],
      [true, false, '1', false],
      [true, false, '0', true],
      [true, false, null, true],
      [true, true, '1', true],
      [true, true, '0', true],
      [true, true, null, true],
    ];
    for (const [desktop, globalSync, legacyOff, expected] of noChoice) {
      const args = { desktop, globalSync, legacyOff };
      assert.equal(initialLayoutSync(args), expected, `no choice ${JSON.stringify(args)}`);
      // Values that are not a recorded choice fall back to the same rule.
      for (const layoutChoice of [undefined, null, '', 'ON', 'Off', true, false, 1]) {
        assert.equal(initialLayoutSync({ ...args, layoutChoice }), expected, `choice ${JSON.stringify(layoutChoice)} ${JSON.stringify(args)}`);
      }
      // A recorded choice wins over every other input.
      assert.equal(initialLayoutSync({ ...args, layoutChoice: 'on' }), true, `choice on ${JSON.stringify(args)}`);
      assert.equal(initialLayoutSync({ ...args, layoutChoice: 'off' }), false, `choice off ${JSON.stringify(args)}`);
    }
    assert.equal(initialLayoutSync(), true, 'no input: legacy key absent, so sync on');
  });

  test('18.9 shouldForceLayoutSync: only desktop with Global Sync on and no recorded off', () => {
    // [desktop, globalSync, layoutChoice, expected]
    const rows = [
      [true, true, undefined, true],
      [true, true, null, true],
      [true, true, 'on', true],
      [true, true, 'off', false],
      [true, false, undefined, false],
      [true, false, 'on', false],
      [true, false, 'off', false],
      [false, true, undefined, false],
      [false, true, 'on', false],
      [false, true, 'off', false],
      [false, false, undefined, false],
      [false, false, 'on', false],
      [false, false, 'off', false],
    ];
    for (const [desktop, globalSync, layoutChoice, expected] of rows) {
      assert.equal(shouldForceLayoutSync({ desktop, globalSync, layoutChoice }), expected, JSON.stringify({ desktop, globalSync, layoutChoice }));
    }
    assert.equal(shouldForceLayoutSync(), false, 'no input: not desktop');
  });

  test('18.9 createDrawingsSyncPersistListener: acts on source "user" only, ignores malformed events, swallows writer errors', () => {
    const calls = [];
    const listener = createDrawingsSyncPersistListener({
      recordLayoutChoice: c => calls.push(['record', c]),
      writeLegacyOff: v => calls.push(['legacy', v]),
    });
    listener({ detail: { active: true, source: 'user' } });
    listener({ detail: { active: false, align: true, source: 'user' } });
    assert.deepEqual(calls, [['record', 'on'], ['legacy', '0'], ['record', 'off'], ['legacy', '1']]);

    calls.length = 0;
    const ignored = [
      { detail: { active: true, source: 'boot' } },
      { detail: { active: false, source: 'restore' } },
      { detail: { active: false, source: 'api' } },
      { detail: { active: false } },
      { detail: { active: false, source: 'USER' } },
      { detail: { active: false, source: ' user' } },
      { detail: { active: 'false', source: 'user' } },
      { detail: { active: 0, source: 'user' } },
      { detail: { source: 'user' } },
      { detail: null },
      { detail: 'user' },
      {},
      null,
      undefined,
    ];
    for (const ev of ignored) assert.doesNotThrow(() => listener(ev), JSON.stringify(ev));
    assert.deepEqual(calls, [], 'boot, restore, api, missing source and malformed events write nothing');

    // A throwing writer neither escapes nor stops the other writer.
    const after = [];
    const throwing = createDrawingsSyncPersistListener({
      recordLayoutChoice: () => { throw new Error('record failed'); },
      writeLegacyOff: v => { after.push(v); throw new Error('legacy failed'); },
    });
    assert.doesNotThrow(() => throwing({ detail: { active: false, source: 'user' } }));
    assert.deepEqual(after, ['1']);
    // Missing or non-function writers are skipped.
    assert.doesNotThrow(() => createDrawingsSyncPersistListener()({ detail: { active: true, source: 'user' } }));
    assert.doesNotThrow(() => createDrawingsSyncPersistListener({ recordLayoutChoice: 'x', writeLegacyOff: 1 })({ detail: { active: true, source: 'user' } }));

    // The policy module never reads storage or Global Sync itself; callers inject the writers.
    const src = readFileSync(new URL('../../chart/drawings-sync-policy.js', import.meta.url), 'utf8').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
    for (const name of ['localStorage', 'window', 'globalThis', GS_MASTER_KEY, 'setGlobalSyncEnabled', 'import ']) {
      assert.ok(!src.includes(name), `drawings-sync-policy.js code does not reference ${name}`);
    }
  });

  test('18.9 sync-source.mjs: declared counts (layout toggle 2, others 1) and the patched call sites', () => {
    // The raw vendored chunk matches each `from` exactly expectedCount times: asserted for every
    // module by vela-patch-helper.test.mjs. Here the expected counts themselves are pinned.
    const counts = Object.fromEntries(syncSourcePatch.ORDER.map(n => [n, syncSourcePatch.PAIRS[n][2]]));
    assert.deepEqual(counts, {
      applySyncSetting: 1,
      bootSyncSource: 1,
      restoreSyncSource: 1,
      layoutToggleUserSource: 2,
      toolbarDrawingsSyncUserSource: 1,
    });

    const vendored = readVendoredChunk('chunk-4RHDE7YW.js');
    const patched = patchedChunk('chunk-4RHDE7YW.js', ['sync-source']);
    // Each USER_CALL_SITES entry: absent from the vendored chunk, exactly its count after apply,
    // and part of the pair that introduces it.
    const owner = [syncSourcePatch.layoutToggleUserSource, syncSourcePatch.toolbarDrawingsSyncUserSource];
    assert.equal(syncSourcePatch.USER_CALL_SITES.length, 2);
    syncSourcePatch.USER_CALL_SITES.forEach(([site, expected], i) => {
      assert.equal(expected, owner[i][2], `${site}: count equals its pair's count`);
      assert.ok(owner[i][1].includes(site), `${site}: comes from its pair`);
      assert.equal(countMatches(vendored, site), 0, `${site}: absent from the vendored chunk`);
      assert.equal(countMatches(patched, site), expected, `${site}: patched count`);
    });
    // No other "user" source and the replaced this.sync.set calls are gone from those handlers.
    assert.equal(countMatches(vendored, '"user"'), 0);
    assert.equal(countMatches(patched, '"user"'), 3, 'the three USER_CALL_SITES are the only "user" sources');
    assert.equal(countMatches(patched, syncSourcePatch.layoutToggleUserSource[0]), 0);
    assert.equal(countMatches(patched, syncSourcePatch.toolbarDrawingsSyncUserSource[0]), 0);
    assert.equal(countMatches(patched, 'false, "boot");'), 1);
    assert.equal(countMatches(patched, 'false, "restore");'), 1);

    // this.sync.set keeps the vendored call with no source, so it gets the default "api".
    const syncSet = 'set: (kind, setting) => this.applySyncSetting(kind, setting === false ? void 0 : setting, true),';
    assert.equal(countMatches(vendored, syncSet), 1);
    assert.equal(countMatches(patched, syncSet), 1, 'this.sync.set passes no source');
    assert.equal(countMatches(patched, 'applySyncSetting(kind, setting, align = false, source = "api")'), 1, 'the default source is "api"');
    assert.equal(countMatches(patched, 'align: !!align, source } }'), 1, 'the event detail carries the source');
  });

  test('18.9 market-chart.js removes the persist listener before new VelaWorkspace( (same check as P11 precondition)', () => {
    const { lines } = readMountWiring();
    assert.ok(lines.m2 < lines.ctor, `listener removal at line ${lines.m2}, new VelaWorkspace( at line ${lines.ctor}`);
  });

  test('18.9 build.mjs: the chunk-4RHDE7YW.js guard checks the "user" call sites and the source field after sync-source apply', () => {
    const build = readFileSync(new URL('../../build.mjs', import.meta.url), 'utf8');
    assert.match(build, /^import \* as syncSourcePatches from '\.\/vela-patches\/sync-source\.mjs';$/m);
    const onLoad = build.indexOf('buildApi.onLoad({ filter: /@luxalgo\\/vela\\/dist\\/chunk-4RHDE7YW\\.js$/ }');
    assert.ok(onLoad > 0, 'the chunk-4RHDE7YW.js onLoad exists');
    const nextOnLoad = build.indexOf('buildApi.onLoad(', onLoad + 1);
    assert.ok(nextOnLoad > onLoad, 'another onLoad follows');
    const body = build.slice(onLoad, nextOnLoad);
    const applyAt = body.indexOf('src = syncSourcePatches.apply(src);');
    const loopAt = body.indexOf('for (const [site, expected] of syncSourcePatches.USER_CALL_SITES) {');
    const sourceAt = body.indexOf("if (!src.includes('align: !!align, source } }')) {");
    const returnAt = body.lastIndexOf("return { contents: src, loader: 'js' };");
    assert.ok(applyAt > 0 && applyAt < loopAt && loopAt < sourceAt && sourceAt < returnAt,
      `apply ${applyAt} < "user" loop ${loopAt} < source check ${sourceAt} < return ${returnAt}`);
    assert.equal(countMatches(body, 'syncSourcePatches.apply(src)'), 1);
    const loop = body.slice(loopAt, sourceAt);
    assert.match(loop, /const matched = src\.split\(site\)\.length - 1;\n\s+if \(matched !== expected\) \{\n\s+throw new Error\(`chunk-4RHDE7YW\.js: drawings-sync "user" call site matched \$\{matched\}, expected \$\{expected\}`\);/);
    assert.match(body.slice(sourceAt, returnAt), /throw new Error\('chunk-4RHDE7YW\.js: noobchart:drawings-sync-changed detail has no source'\);/);
  });
});
