// Self-test for desktop/tests/helpers/watchlist-layout.mjs, the deterministic layout model of the
// watchlist rows in src/components/WatchlistPanel.tsx (spec p0-history-gaps-replay-sync, task 1.7).
// Reads the TSX and src/lib/symbol-icons.tsx read-only; variants of the TSX live in memory only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CH_EM,
  PANEL_BORDER_PX,
  SYMBOL_ICONS_TSX,
  WATCHLIST_TSX,
  breakFlexLines,
  chPx,
  describeWatchlistClasses,
  layoutWatchlist,
  measureText,
  readWatchlistClasses,
  resolveFlexLine,
  sizeGridColumns,
} from './helpers/watchlist-layout.mjs';

const near = (actual, expected, tol = 1e-6, label = '') =>
  assert.ok(Math.abs(actual - expected) <= tol, `${label} expected ${expected}, got ${actual}`);

const SOURCE = readFileSync(WATCHLIST_TSX, 'utf8');
const CLASSES = readWatchlistClasses();
const FXCM_ROWS = [
  { ticker: 'XAUUSD', tag: 'FXCM', price: '4,129.46', chg: '+0.52%' },
  { ticker: 'USOIL', tag: 'FXCM', price: '82.41', chg: '-1.07%' },
];
// Text widths from the fixed Inter table (sum of advances, no kerning).
const XAUUSD_12 = 51.5028; // (0.7196 + 0.7277 + 0.7361 * 2 + 0.6504 + 0.7220) em * 12 px
const USOIL_12 = 35.964; // (0.7361 + 0.6504 + 0.7685 + 0.2766 + 0.5654) em * 12 px
const FXCM_TAG = 34.6985; // (0.5880 + 0.7196 + 0.7366 + 0.9223) em * 9 px + px-1 padding (4 + 4)

/** In-memory copy of the TSX with `from` replaced once by `to`. */
function variant(...pairs) {
  let src = SOURCE;
  for (let i = 0; i < pairs.length; i += 2) {
    assert.equal(src.split(pairs[i]).length - 1, 1, `variant anchor ${JSON.stringify(pairs[i])} must match once`);
    src = src.replace(pairs[i], () => pairs[i + 1]);
  }
  return readWatchlistClasses({ source: src, file: '<variant>' });
}

// Task 16.3 classes in the live TSX (wrap rule, design section 13), and in-memory variants:
//   UNFIXED_CELL  the flat symbol cell of the unfixed code (ticker `truncate`, tag `shrink-0`, no
//                 wrap box) on the live 16.1 grid with its 70px / 56px fallbacks, so the hand-worked
//                 unfixed cases keep running;
//   SHRINK_CELL   the earlier 16.3 shrink rule (root `@container/wl`, ticker `shrink`, tag
//                 `shrink-[1000]` hidden below `@min-[17rem]/wl:`), kept to test the container-query
//                 modelling.
const FIXED_ROOT = 'className="flex h-full w-full flex-col overflow-hidden text-[var(--c-text)]"';
const CONTAINER_ROOT = 'className="@container/wl flex h-full w-full flex-col overflow-hidden text-[var(--c-text)]"';
const FIXED_WRAP_CLASS = 'flex h-[18px] min-w-0 flex-1 flex-wrap content-start items-center gap-x-1.5 gap-y-[18px] overflow-hidden';
const FIXED_WRAP = `className="${FIXED_WRAP_CLASS}"`;
const FIXED_TICKER_CLASS = 'min-w-0 truncate whitespace-nowrap text-[12px] font-semibold text-[var(--foreground)]';
const FIXED_TICKER = `className="${FIXED_TICKER_CLASS}"`;
const FIXED_TAG_CLASS = 'inline-flex shrink-0 whitespace-nowrap rounded bg-[var(--c-surface-2)] px-1 py-px text-[9px] font-semibold text-[var(--foreground)]/75';
const UNFIXED_TICKER_CLASS = 'truncate text-[12px] font-semibold text-[var(--foreground)]';
const UNFIXED_TAG_CLASS = 'shrink-0 rounded bg-[var(--c-surface-2)] px-1 py-px text-[9px] font-semibold text-[var(--foreground)]/75';
const SHRINK_TICKER_CLASS = 'min-w-0 shrink truncate whitespace-nowrap text-[12px] font-semibold text-[var(--foreground)]';
const SHRINK_TAG_CLASS = 'min-w-0 shrink-[1000] truncate hidden @min-[17rem]/wl:inline-flex rounded bg-[var(--c-surface-2)] px-1 py-px text-[9px] font-semibold text-[var(--foreground)]/75';

/** The live wrap box (comment, wrap div, ticker, tag) as one source block. */
const WRAP_BLOCK = (() => {
  const start = SOURCE.indexOf('{/* Wrap box:');
  const div = SOURCE.indexOf(`<div ${FIXED_WRAP}>`, start);
  const end = SOURCE.indexOf('</div>', div) + '</div>'.length;
  assert.ok(start > 0 && div > start && end > div, 'the live TSX has the task 16.3 wrap box');
  return SOURCE.slice(start, end);
})();
/** A flat symbol cell (no wrap box) with the given ticker and tag classes. */
const flatCell = (tickerClass, tagClass) =>
  `<span className="${tickerClass}">{ticker}</span>\n<span className="${tagClass}">\n{meta.tag}\n</span>`;
const UNFIXED_CELL = variant(WRAP_BLOCK, flatCell(UNFIXED_TICKER_CLASS, UNFIXED_TAG_CLASS));
const SHRINK_CELL = variant(FIXED_ROOT, CONTAINER_ROOT, WRAP_BLOCK, flatCell(SHRINK_TICKER_CLASS, SHRINK_TAG_CLASS));

test('reads the header, row and symbol-cell class strings from the live TSX', () => {
  const lines = SOURCE.split('\n');
  // Task 16.1: the header and the rows share the WL_GRID module constant.
  assert.ok(SOURCE.includes("const WL_GRID = 'grid grid-cols-[minmax(0,1fr)_var(--wl-price-w,70px)_var(--wl-chg-w,56px)] items-center gap-1 text-[11.5px]';"));
  assert.ok(CLASSES.header.className.startsWith('`${WL_GRID} border-b border-[var(--c-border)] px-[13px] py-1'), CLASSES.header.className);
  assert.ok(CLASSES.row.className.startsWith('`${WL_GRID} group/row relative rounded-md border px-2 py-1.5'), CLASSES.row.className);
  assert.ok(CLASSES.row.className.includes('isActive'), 'the row class is a template literal with the isActive ternary');
  assert.deepEqual(
    CLASSES.symbolItems.map((it) => it.role),
    ['flag', 'logo', 'ticker', 'tag'],
  );
  const [flag, logo, ticker, tag] = CLASSES.symbolItems;
  assert.match(flag.className, /\bsize-4 shrink-0\b/);
  assert.equal(logo.size, 18);
  // Task 16.3 (wrap rule): no query container on the root; the ticker and the tag sit in the wrap
  // box after the flag and the logo, the ticker first.
  assert.equal(CLASSES.root.className, FIXED_ROOT.slice('className="'.length, -1));
  assert.ok(!SOURCE.includes('@container/wl') && !SOURCE.includes('/wl:'), 'no @container/wl or /wl: variant left in the TSX');
  assert.equal(CLASSES.wrap?.className, FIXED_WRAP_CLASS);
  assert.deepEqual(CLASSES.symbolItems.map((it) => it.inWrap), [false, false, true, true]);
  assert.ok(flag.line < logo.line && logo.line < CLASSES.wrap.line && CLASSES.wrap.line < ticker.line);
  assert.equal(ticker.className, FIXED_TICKER_CLASS);
  assert.equal(tag.className, FIXED_TAG_CLASS);
  assert.equal(CLASSES.rowsBox.className, 'space-y-0.5 px-1');
  assert.equal(CLASSES.cells.symbol.className, 'flex items-center gap-1.5 min-w-0');
  assert.equal(CLASSES.headerItems.length, 3);
  // Every reported line is the line where that element's tag opens.
  for (const node of describeWatchlistClasses(CLASSES)) {
    assert.ok(node.line > 0, node.role);
    const opener = node.role === 'logo' ? '<SymbolLogoBadge' : /^ScrollArea$/.test(node.role) ? '<ScrollArea' : '<';
    assert.ok(lines[node.line - 1].includes(opener), `${node.role} at line ${node.line}: ${lines[node.line - 1].trim()}`);
  }
  // The header comes before the row in the file, and the ticker and tag sit next to each other.
  assert.ok(CLASSES.header.line < CLASSES.row.line);
  assert.equal(tag.line, ticker.line + 1);
});

test('SymbolLogoBadge always renders a fixed-width, non-shrinking span (the model reads only `size`)', () => {
  const src = readFileSync(SYMBOL_ICONS_TSX, 'utf8');
  const start = src.indexOf('export function SymbolLogoBadge');
  assert.ok(start >= 0);
  const next = src.indexOf('\nexport ', start + 10);
  const body = src.slice(start, next < 0 ? src.length : next);
  assert.match(body, /const s = `\$\{size\}px`;\s*const style: React\.CSSProperties = \{ width: s, height: s \};/);
  const returns = body.match(/return \(/g) || [];
  const spans = [...body.matchAll(/return \(\s*<span\s+style=\{(?:style|\{\s*\.\.\.style[^}]*\})\}\s+className="([^"]*)"/g)];
  assert.ok(returns.length > 0);
  assert.equal(spans.length, returns.length, 'every branch returns <span style={style} className=...>');
  for (const m of spans) assert.match(m[1], /\bshrink-0\b/, m[1]);
});

test('text table calibration: Inter SemiBold XAUUSD 12px and the 9px FXCM tag', () => {
  // design.md section 13 estimates "XAUUSD about 48 px" and "the FXCM tag about 34 px". The table
  // holds advances measured from public/inter.woff2: the tag matches, XAUUSD is 3.5 px wider.
  near(measureText('XAUUSD', { size: 12, weight: 600 }), XAUUSD_12, 1e-9, 'XAUUSD');
  near(measureText('USOIL', { size: 12, weight: 600 }), USOIL_12, 1e-9, 'USOIL');
  const at304 = layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes: CLASSES }).rows[0];
  near(at304.tagFullWidth, FXCM_TAG, 1e-9, 'FXCM tag');
  near(at304.tagTextWidth, FXCM_TAG - 8, 1e-9, 'FXCM tag text');
  // Tabular digits share one width; `1ch` is the proportional zero.
  assert.equal(measureText('0', { size: 10, weight: 600 }), measureText('8', { size: 10, weight: 600 }));
  near(chPx({ size: 13, weight: 400 }), 13 * CH_EM[400], 1e-12, '1ch at 13px');
  near(chPx({ size: 13, weight: 400 }), 8.2017, 1e-9, '1ch at 13px');
  near(measureText('AB', { size: 10, weight: 400, letterSpacing: 0.5 }), (0.6899 + 0.6543) * 10 + 1, 1e-9, 'letter-spacing');
  assert.throws(() => measureText('X', { size: 12, weight: 500 }), /no Inter width table for font-weight 500/);
  assert.throws(() => measureText('€', { size: 12, weight: 600 }), /not in the Inter width table/);
});

test('grid track sizing on hand-computed cases', () => {
  const ctx = { fontSize: 11.5, ch: chPx({ size: 11.5, weight: 400 }), vars: { '--w': 'calc(6ch + 2px)' } };
  // content 200, gap 4: fixed tracks 8ch + 2px = 8 * 7.25535 + 2 = 60.0428 and 6ch + 2px = 45.5321;
  // fr track = 200 - 60.0428 - 45.5321 - 2 * 4 = 86.4251.
  const g = sizeGridColumns('minmax(0,1fr) calc(8ch + 2px) var(--w)', '0.25rem', { ...ctx, percentBase: 200 });
  near(g.tracks[1], 60.0428, 1e-9, 'price track');
  near(g.tracks[2], 45.5321, 1e-9, 'chg track');
  near(g.tracks[0], 86.4251, 1e-9, 'fr track');
  // Free space below zero: the fr track keeps its minimum (0 here, 40 px in the second case).
  assert.equal(sizeGridColumns('minmax(0,1fr) 70px 56px', '4px', { ...ctx, percentBase: 100 }).tracks[0], 0);
  assert.equal(sizeGridColumns('minmax(40px,1fr) 70px', '4px', { ...ctx, percentBase: 90 }).tracks[0], 40);
  // Two fr tracks share the free space 1 : 2 after the 30 px track: (300 - 30) / 3 = 90.
  assert.deepEqual(sizeGridColumns('minmax(0,1fr) 30px minmax(0,2fr)', '0px', { ...ctx, percentBase: 300 }).tracks, [90, 30, 180]);
  // repeat(3, minmax(0, 1fr)) from grid-cols-3, with 2 gaps of 6: (100 - 12) / 3.
  near(sizeGridColumns('repeat(3, minmax(0, 1fr))', '6px', { ...ctx, percentBase: 100 }).tracks[0], 88 / 3, 1e-9, 'grid-cols-3');
  assert.throws(() => sizeGridColumns('1fr 70px', '0px', { ...ctx, percentBase: 100 }), /auto minimum/);
  assert.throws(() => sizeGridColumns('auto 70px', '0px', { ...ctx, percentBase: 100 }), /intrinsic track auto/);
  assert.throws(() => sizeGridColumns('minmax(0,1fr) var(--missing)', '0px', { ...ctx, percentBase: 100 }), /--missing is not supplied/);
});

test('flex shrink on hand-computed cases', () => {
  // Overflow 30 shared by shrink x base: 100 - 30 * 100/150 = 80 and 50 - 30 * 50/150 = 40.
  assert.deepEqual(resolveFlexLine(120, 0, [
    { base: 100, extra: 0, min: 0, max: null, grow: 0, shrink: 1 },
    { base: 50, extra: 0, min: 0, max: null, grow: 0, shrink: 1 },
  ]).sizes, [80, 40]);
  // The second item freezes at its 45 px minimum; the first takes the rest: 120 - 45 = 75.
  assert.deepEqual(resolveFlexLine(120, 0, [
    { base: 100, extra: 0, min: 0, max: null, grow: 0, shrink: 1 },
    { base: 50, extra: 0, min: 45, max: null, grow: 0, shrink: 1 },
  ]).sizes, [75, 45]);
  // shrink-0 items keep their size; one gap of 6 and 8 px of padding count as outer size:
  // 100 - 6 - (40 + 8) = 46 for the shrinking item, whose base is 60.
  const r = resolveFlexLine(100, 6, [
    { base: 40, extra: 8, min: 0, max: null, grow: 0, shrink: 0 },
    { base: 60, extra: 0, min: 0, max: null, grow: 0, shrink: 1 },
  ]);
  assert.deepEqual(r.sizes, [40, 46]);
  assert.equal(r.overflow, 0);
  // A shrink-[1000] item absorbs almost all of the shrink: scaled 1000 * 30 vs 1 * 50, overflow 10.
  const [tag, ticker] = resolveFlexLine(70, 0, [
    { base: 30, extra: 0, min: 0, max: null, grow: 0, shrink: 1000 },
    { base: 50, extra: 0, min: 0, max: null, grow: 0, shrink: 1 },
  ]).sizes;
  near(tag, 30 - (10 * 30000) / 30050, 1e-9, 'tag');
  near(ticker, 50 - (10 * 50) / 30050, 1e-9, 'ticker');
});

test('unfixed layout at 304 px and 250 px, worked through by hand', () => {
  // Panel 304 - 2 px panel border = 302 px root. Without --wl-* variables the WL_GRID fallbacks give
  // the 70px / 56px columns of the unfixed code.
  //   Header (task 16.1): content 302 - 2 * 13 (px-[13px]) = 276; column 1 = 276 - 70 - 56 - 2 * 4
  //   (gap-1) = 142; x = 13, 159, 233, the same as the rows.
  //   Rows: rows box content 302 - 2 * 4 (px-1) = 294; row content 294 - 2 * 1 (border) - 2 * 8 (px-2)
  //   = 276; column 1 = 276 - 126 - 8 = 142; x = 4 + 1 + 8 = 13, 13 + 142 + 4 = 159, 159 + 70 + 4 = 233.
  //   Symbol cell: flag 16 + logo 18 + tag 34.6985 + 3 gaps * 6 (gap-1.5) = 86.6985 fixed, so the
  //   ticker has 142 - 86.6985 = 55.3015 and XAUUSD (51.5028) fits.
  // UNFIXED_CELL: the unfixed root, ticker and tag classes on the live 16.1 grid.
  const a = layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes: UNFIXED_CELL });
  assert.equal(a.rootWidth, 304 - PANEL_BORDER_PX);
  assert.equal(a.header.contentWidth, 276);
  assert.deepEqual(a.header.columns, [{ x: 13, width: 142 }, { x: 159, width: 70 }, { x: 233, width: 56 }]);
  const row = a.rows[0];
  assert.equal(row.rowContent, 276);
  assert.deepEqual(row.columns, [{ x: 13, width: 142 }, { x: 159, width: 70 }, { x: 233, width: 56 }]);
  // The header's Last and Chg% columns sit over the row columns (13 px inset on both).
  assert.deepEqual(a.header.columns, row.columns);
  assert.equal(row.flagWidth, 16);
  assert.equal(row.logoWidth, 18);
  assert.equal(row.symbolGap, 6);
  near(row.tickerWidth, XAUUSD_12, 1e-9, 'ticker at 304');
  assert.equal(row.tickerClipped, false);
  assert.equal(row.tickerVisible, 'XAUUSD');
  // `1ch` in the row and the header resolves against WL_GRID's 11.5px regular font: 0.6309 * 11.5.
  near(row.ch, 7.25535, 1e-9, 'row ch');
  near(a.header.ch, row.ch, 1e-12, 'header ch');
  // 4,129.46 at 11.5px semibold: (6 * 0.6470 + 2 * 0.2686) em = 50.8208 px, inside the 70 px column.
  near(row.priceContent, 50.8208, 1e-9, 'price');
  assert.equal(row.priceOverflow, false);
  assert.equal(row.chgOverflow, false);

  // Panel 250: root 248, column 1 = 248 - 8 - 2 - 16 - 126 - 8 = 88, ticker 88 - 86.6985 = 1.3015.
  const b = layoutWatchlist({ panelWidth: 250, rows: FXCM_ROWS, classes: UNFIXED_CELL });
  assert.equal(b.rows[0].symbolCol, 88);
  near(b.rows[0].tickerWidth, 88 - 16 - 18 - FXCM_TAG - 18, 1e-9, 'ticker at 250');
  assert.equal(b.rows[0].symbolOverflow, 0);

  // The active row only changes colors.
  const active = layoutWatchlist({ panelWidth: 250, rows: [{ ...FXCM_ROWS[0], active: true }], classes: UNFIXED_CELL });
  assert.deepEqual({ ...active.rows[0], active: false }, b.rows[0]);

  // Radix table wrapper: at a 100 px panel the rows' min-content (70 + 56 + 2 * 4 + 16 + 2 = 152, plus
  // the 8 px rows-box padding) is wider than the 98 px viewport, so the table grows to 160 and the
  // symbol column is 0.
  const narrow = layoutWatchlist({ panelWidth: 100, rows: FXCM_ROWS, classes: UNFIXED_CELL });
  assert.equal(narrow.scrollTableWidth, 160);
  assert.equal(narrow.rows[0].symbolCol, 0);
});

test('the @min-[17rem]/wl container variant switches at a 272 px root width (earlier shrink rule)', () => {
  // SHRINK_CELL: the earlier 16.3 shrink-rule classes on the root, the ticker and the tag.
  const classes = SHRINK_CELL;
  const at = (panelWidth, panelBorder = 0) => layoutWatchlist({ panelWidth, panelBorder, rows: FXCM_ROWS, classes });
  const below = at(271);
  const edge = at(272);
  assert.equal(below.containers.wl, 271);
  assert.equal(below.rows[0].tagVisible, false);
  assert.equal(below.rows[0].tagWidth, 0);
  assert.equal(edge.containers.wl, 272);
  assert.equal(edge.rows[0].tagVisible, true);
  // With the default 2 px panel border the root reaches 272 px at a 274 px panel.
  assert.equal(at(273, PANEL_BORDER_PX).rows[0].tagVisible, false);
  assert.equal(at(274, PANEL_BORDER_PX).rows[0].tagVisible, true);
  // At 272 px: column 1 = 272 - 8 - 2 - 16 - 126 - 8 = 112. Outer sizes 16 + 18 + 51.5028 +
  // (26.6985 + 8) + 3 * 6 = 138.2013, so 26.2013 px must go. Scaled shrink: tag 1000 * 26.6985,
  // ticker 1 * 51.5028, sum 26750.0028. Tag inner 26.6985 - 26.2013 * 26698.5 / 26750.0028 =
  // 0.5476; ticker 51.5028 - 26.2013 * 51.5028 / 26750.0028 = 51.4524.
  const r = edge.rows[0];
  assert.equal(r.symbolCol, 112);
  near(r.tagWidth, 0.5476 + 8, 1e-4, 'tag at 272');
  near(r.tickerWidth, 51.4524, 1e-4, 'ticker at 272');
  assert.ok(r.tagClipped);
  // An inline-flex tag is a flex container, so text-overflow: ellipsis does not apply to it.
  // At 271 px the hidden tag leaves the ticker 111 - 16 - 18 - 2 * 6 = 65 px.
  assert.equal(below.rows[0].symbolCol, 111);
  assert.equal(below.rows[0].tickerClipped, false);
  near(below.rows[0].tickerWidth, XAUUSD_12, 1e-9, 'ticker below 272');

  // Without an ancestor `@container/wl` the variant never applies.
  const noContainer = variant(WRAP_BLOCK, flatCell(SHRINK_TICKER_CLASS, SHRINK_TAG_CLASS));
  assert.equal(layoutWatchlist({ panelWidth: 420, rows: FXCM_ROWS, classes: noContainer }).rows[0].tagVisible, false);
});

test('flex line breaking on hand-computed cases', () => {
  const item = (base, extra = 0, min = 0) => ({ base, extra, min, max: null });
  // 50 + 6 + 30 = 86 fits in 86; in 85 the second item starts line 1.
  assert.deepEqual(breakFlexLines(86, 6, [item(50), item(22, 8)]), [0, 0]);
  assert.deepEqual(breakFlexLines(85, 6, [item(50), item(22, 8)]), [0, 1]);
  // The first item of a line always goes on it, even when it alone is wider than the line.
  assert.deepEqual(breakFlexLines(40, 6, [item(50), item(10)]), [0, 1]);
  // Hypothetical sizes are clamped by min-width before breaking: base 10, min 30 counts as 30.
  assert.deepEqual(breakFlexLines(60, 0, [item(30), item(10, 0, 30), item(1)]), [0, 0, 1]);
});

test('wrap rule (task 16.3) at 304, 300 and 250 px, worked through by hand', () => {
  // Without --wl-* variables the WL_GRID fallbacks give 70px / 56px columns, so column 1 is the
  // unfixed 142 px at 304, 138 at 300 and 88 at 250 (see the unfixed test). The symbol cell holds
  // flag 16 + logo 18 + two 6 px gaps = 46 px before the wrap box, which takes the rest (flex-1).
  // XAUUSD·FXCM needs 51.5028 + 6 (gap-x-1.5) + 34.6985 = 92.2013 px on the first line.
  const at = (panelWidth, rows = FXCM_ROWS) => layoutWatchlist({ panelWidth, rows, classes: CLASSES }).rows;
  const [x304, u304] = at(304);
  assert.equal(x304.wrapBoxWidth, 142 - 46);
  assert.deepEqual([x304.tickerVisible, x304.tickerClipped, x304.tagVisible, x304.tagWrapped], ['XAUUSD', false, true, false]);
  near(x304.tickerWidth, XAUUSD_12, 1e-9, 'XAUUSD at 304');
  near(x304.tagWidth, FXCM_TAG, 1e-9, 'tag keeps its full width');
  assert.equal(x304.tagClipped, false);
  assert.equal(x304.symbolOverflow, 0);
  assert.deepEqual([u304.tickerVisible, u304.tagVisible], ['USOIL', true]);
  // 300 px: the box is 92 px, 0.2013 px short of ticker + gap + tag, so the tag wraps away whole and
  // the ticker keeps its full width; USOIL·FXCM (76.6625 px) still shows its tag.
  const [x300, u300] = at(300);
  assert.equal(x300.wrapBoxWidth, 92);
  assert.deepEqual([x300.tickerVisible, x300.tickerClipped, x300.tagVisible, x300.tagWrapped, x300.tagWidth], ['XAUUSD', false, false, true, 0]);
  near(x300.tickerWidth, XAUUSD_12, 1e-9, 'XAUUSD at 300');
  assert.deepEqual([u300.tagVisible, u300.tagWrapped], [true, false]);
  // 250 px: the box is 42 px. XAUUSD alone (51.5028) does not fit, so it shrinks to the box and
  // truncates with an ellipsis, and the tag is wrapped out of sight. USOIL (35.964) fits alone.
  const [x250, u250] = at(250);
  assert.equal(x250.wrapBoxWidth, 42);
  assert.equal(x250.tickerWidth, 42);
  assert.deepEqual([x250.tickerClipped, x250.tickerVisibleState, x250.tagVisible, x250.tagWrapped], [true, 'ellipsis', false, true]);
  assert.match(x250.tickerVisible, /^XAUU?S?…$/);
  assert.deepEqual([u250.tickerVisible, u250.tickerClipped, u250.tagVisible, u250.tagWrapped], ['USOIL', false, false, true]);

  // Task 16.4 counterexample of the shrink rule: panel 274, BINANCE:DOGEUSDT, price 0.00001 (7ch),
  // Chg% null (the cell shows SPOT, 6ch). The wrap rule shows DOGEUSDT in full and wraps SPOT away.
  const doge = layoutWatchlist({
    panelWidth: 274,
    vars: { '--wl-price-w': 'calc(7ch + 2px)', '--wl-chg-w': 'calc(6ch + 2px)' },
    rows: [{ ticker: 'DOGEUSDT', tag: 'SPOT', price: '0.00001', chg: 'SPOT' }],
    classes: CLASSES,
  }).rows[0];
  assert.deepEqual([doge.tickerVisible, doge.tickerClipped, doge.tagVisible, doge.tagWrapped], ['DOGEUSDT', false, false, true]);
  // The SHRINK_CELL rule shows "DOGEUS…" beside the SPOT tag there.
  const dogeShrink = layoutWatchlist({
    panelWidth: 274,
    vars: { '--wl-price-w': 'calc(7ch + 2px)', '--wl-chg-w': 'calc(6ch + 2px)' },
    rows: [{ ticker: 'DOGEUSDT', tag: 'SPOT', price: '0.00001', chg: 'SPOT' }],
    classes: SHRINK_CELL,
  }).rows[0];
  assert.deepEqual([dogeShrink.tickerClipped, dogeShrink.tagVisible], [true, true]);
});

test('wrap boxes the model cannot lay out throw', () => {
  const swap = (to) => variant(FIXED_WRAP, `className="${to}"`);
  const run = (classes) => layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes });
  assert.throws(() => run(swap(FIXED_WRAP_CLASS.replace(' overflow-hidden', ''))), /needs overflow hidden/);
  assert.throws(() => run(swap(FIXED_WRAP_CLASS.replace('flex-wrap', 'flex-nowrap'))), /needs flex-wrap: wrap/);
  assert.throws(() => run(swap(FIXED_WRAP_CLASS.replace('h-[18px] ', ''))), /needs a fixed height/);
  assert.throws(() => run(swap(FIXED_WRAP_CLASS.replace('content-start ', ''))), /needs content-start/);
  assert.throws(() => run(swap(FIXED_WRAP_CLASS.replace('gap-y-[18px]', 'gap-y-1'))), /row gap of 4 px below its 18 px height/);
});

test('the unfixed layout clips FXCM tickers the way bugfix.md 1.10 describes', () => {
  const at = (panelWidth, rows = FXCM_ROWS) => layoutWatchlist({ panelWidth, rows, classes: UNFIXED_CELL }).rows;
  // 250 px minimum: bugfix.md "the ticker gets about 4 px". The model gives 1.30 px (2 px panel
  // border, tag 34.70 px) while the tag stays whole.
  for (const row of at(250)) {
    assert.equal(row.tickerClipped, true, row.ticker);
    near(row.tickerWidth, 1.3015, 1e-9, `${row.ticker} at 250`);
    assert.equal(row.tagClipped, false);
    near(row.tagWidth, FXCM_TAG, 1e-9, 'tag stays whole');
    // CSS Overflow 3 keeps the first character: only a 1.3 px sliver of X or U is painted.
    assert.equal(row.tickerVisibleState, 'first-glyph-clipped');
  }
  // "X." (bugfix.md screenshot): the X plus the first dot of a clipped ellipsis, at 258-268 px.
  assert.deepEqual([at(257)[0].tickerVisibleState, at(258)[0].tickerVisible, at(258)[0].tickerVisibleState, at(268)[0].tickerVisibleState, at(269)[0].tickerVisibleState],
    ['first-glyph-clipped', 'X…', 'ellipsis-clipped', 'ellipsis-clipped', 'ellipsis']);
  // Clip threshold for XAUUSD·FXCM: bugfix.md and design.md estimate "below about 294 px"; the model
  // clips through 300 px and shows the full ticker from 301 px (XAUUSD is 51.5 px, not 48, and the
  // panel border takes 2 px). USOIL·FXCM clips through 284 px.
  const firstFull = (i) => {
    for (let w = 250; w <= 420; w++) if (!at(w)[i].tickerClipped) return w;
    return null;
  };
  assert.equal(firstFull(0), 301);
  assert.equal(firstFull(1), 285);
  // The 304 px default shows both tickers in full, so the screenshots came from a narrower sidebar.
  assert.deepEqual(at(304).map((r) => [r.tickerVisible, r.tickerClipped]), [['XAUUSD', false], ['USOIL', false]]);
  // FXCM is the widest tag in the catalog sample, so FXCM rows clip first.
  const tags = ['FXCM', 'PEPP', 'ICM', 'SPOT', 'GOLD', 'PERP', 'KRK', 'FX', 'CB'];
  const widths = at(304, tags.map((tag) => ({ ticker: 'XAUUSD', tag }))).map((r) => r.tagFullWidth);
  assert.equal(Math.max(...widths), widths[0]);
});

test('cn() with a module constant, var() columns and ch resolve on the grid element', () => {
  // In-memory variant of the live file: WL_GRID without var() fallbacks, and the header built with cn().
  const header = 'className={`${WL_GRID} border-b border-[var(--c-border)] px-[13px] py-1 uppercase text-[var(--c-muted)] select-none`}';
  const classes = variant(
    "const WL_GRID = 'grid grid-cols-[minmax(0,1fr)_var(--wl-price-w,70px)_var(--wl-chg-w,56px)] items-center gap-1 text-[11.5px]';",
    "const WL_GRID = 'grid grid-cols-[minmax(0,1fr)_var(--wl-price-w)_var(--wl-chg-w)] items-center gap-1 text-[11.5px]';",
    header,
    "className={cn(WL_GRID, 'border-b px-[13px] py-1 text-[10.5px] text-[11.5px] font-semibold uppercase tracking-wider')}",
  );
  const vars = { '--wl-price-w': 'calc(8ch + 2px)', '--wl-chg-w': 'calc(6ch + 2px)' };
  const out = layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, vars, classes });
  // cn() resolves the repeated text size last-wins: 11.5px semibold, so 1ch = 0.6597 * 11.5 = 7.58655.
  near(out.header.ch, 7.58655, 1e-9, 'header ch');
  // Price 8 * 7.58655 + 2 = 62.6924, Chg% 6 * 7.58655 + 2 = 47.5193; content 302 - 2 * 13 = 276;
  // column 1 = 276 - 62.6924 - 47.5193 - 8 = 157.7883; x = 13, 174.7883, 241.4807.
  near(out.header.tracks[1], 62.6924, 1e-9, 'price');
  near(out.header.tracks[2], 47.5193, 1e-9, 'chg');
  near(out.header.columns[0].width, 157.7883, 1e-9, 'symbol');
  assert.equal(out.header.columns[0].x, 13);
  near(out.header.columns[2].x, 241.4807, 1e-9, 'chg x');
  // The header starts at the row inset (the rows resolve ch against their own regular font).
  assert.equal(out.header.columns[0].x, out.rows[0].columns[0].x);
  assert.throws(() => layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes }), /--wl-price-w is not supplied/);
});

test('unknown or unmodelled utilities and layout-changing conditions throw', () => {
  const tickerClass = FIXED_TICKER;
  const unknown = variant(tickerClass, 'className="truncate text-[12px] font-semibold foo-bar"');
  const tickerLine = CLASSES.symbolItems[2].line;
  assert.throws(() => layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes: unknown }), new RegExp(`unknown utility "foo-bar" on the ticker \\(line ${tickerLine}\\)`));
  const unmodelled = variant(tickerClass, 'className="truncate text-[12px] font-semibold col-span-2"');
  assert.throws(() => layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes: unmodelled }), /"col-span-2" on the ticker .* does not cover/);
  const hoverWidth = variant(tickerClass, 'className="truncate text-[12px] font-semibold hover:w-10"');
  assert.throws(() => layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes: hoverWidth }), /state or viewport variant/);
  const conflict = variant(tickerClass, 'className="truncate text-[12px] text-[13px]"');
  assert.throws(() => layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes: conflict }), /both set fontSize/);

  // A condition the model does not know must be supplied when its branches differ in layout.
  const dense = variant(
    "isActive\n                                    ? 'is-active border-[#2bb693]/40 bg-[var(--c-accent-soft)]'\n                                    : 'border-transparent hover:bg-[var(--c-surface-2)]'",
    "dense ? 'mx-1' : 'border-transparent'",
  );
  assert.throws(() => layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes: dense }), /condition "dense" changes the layout of the row/);
  const plain = layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes: dense, conditions: { dense: false } });
  const inset = layoutWatchlist({ panelWidth: 304, rows: FXCM_ROWS, classes: dense, conditions: { dense: true } });
  // mx-1 takes 2 * 4 px from the row and moves its columns 4 px right: 142 - 8 = 134, x = 13 + 4.
  assert.equal(plain.rows[0].symbolCol, 142);
  assert.equal(inset.rows[0].symbolCol, 134);
  assert.equal(inset.rows[0].columns[0].x, 17);
});
