// Deterministic layout model of the watchlist rows in src/components/WatchlistPanel.tsx, for the
// P0 watchlist tests (.kiro/specs/p0-history-gaps-replay-sync: E11, Property 10, design.md
// section 13). No DOM, no canvas, no network.
//
// The model reads the class strings from the TSX source at call time (readWatchlistClasses), so
// the same code measures the unfixed layout and the layout after the watchlist fix. It parses the
// JSX opening tags on the path root > header and root > ScrollArea > rows > row > cells, resolves
// `className` expressions (string literals, template literals, ternaries, `&&`, cn/clsx calls and
// module-level string constants) and maps the Tailwind utilities to CSS declarations. A utility it
// does not know throws, so a later TSX change cannot be misread silently.
//
// What the model computes (horizontal axis only)
//   - Box widths down the element chain: Vela panel > watchlist root > header grid, and
//     root > ScrollArea > rows box > row grid > symbol cell flex row > flag, logo, ticker, tag.
//   - CSS grid track sizing for fixed tracks (px, rem, em, ch, %, calc(), var()) and
//     minmax(<fixed>, <n>fr) tracks: the fr tracks share the space left after fixed tracks and
//     gaps, never below their minimum (CSS Grid 1 section 12.7). Intrinsic tracks (auto,
//     min-content, max-content, plain 1fr whose minimum is auto) throw.
//   - The flexbox "resolve flexible lengths" loop (CSS Flexbox 1 section 9.7) for the symbol cell:
//     shrink weighted by flex-shrink x inner flex base size, min/max clamping with freezing,
//     min-width: auto as 0 for scroll containers (truncate, overflow-hidden) and as the
//     content-based minimum otherwise.
//   - text-overflow: ellipsis per CSS Overflow 3: the first character always stays (clipped when
//     even it does not fit), then as many characters as fit with the ellipsis. Ellipsis only works
//     on a block container; a flex item whose display is inline-flex/flex clips without ellipsis.
//   - The wrap box of task 16.3 (design.md section 13): a symbol-cell child <div> holding only the
//     ticker and the tag. It is a flex item of the cell (flex-1 takes the space after the flag and
//     the logo) and a flex-wrap container with a fixed height, overflow hidden, content-start and a
//     row gap at least its height. Items break into lines by their outer hypothetical size (CSS
//     Flexbox 1 section 9.3 step 5, breakFlexLines); the first item of a line always goes on it.
//     Lines after the first start at or below the box's bottom edge and are clipped, so an item is
//     visible exactly when it is on line 1, and line 1 is sized with the shrink loop (a first item
//     wider than the box shrinks to it and truncates). A wrap box of any other shape throws.
//     Without a wrap box (the unfixed cell) the ticker and tag are direct flex items of the cell.
//   - Container queries: `@container/<name>` marks a query container (its content-box width), and
//     `@min-[<len>]/<name>:` / `@max-[<len>]/<name>:` apply only when the nearest ancestor container
//     with that name matches (Tailwind v4: `width >= len` and `width < len`). Without such an
//     ancestor the variant never applies.
//
// Inputs and constants (sources checked in this repo)
//   - Vela panel: `.vela-panel { width: var(--vela-panel-w); box-sizing: border-box;
//     font-size: 13px }` (node_modules/@luxalgo/vela/dist/chunk-HOHWIPZ6.js:7330-7341), and
//     chart-workspace.css:290-295 gives a column panel `border: 1px solid` on both sides. The panel
//     body is the watchlist mount, whose class list chart/watchlist.js:368 replaces with
//     `wl-panel-root nc-ui`, so Vela's `.vela-panel-body { padding: 8px }` does not apply. The
//     watchlist root therefore gets `panelWidth - 2` px (PANEL_BORDER_PX). Panel widths:
//     default 304, minimum 250, maximum 420 (market-chart.js:658-666).
//   - Fonts: `.wl-panel-root` sets Inter with font-feature-settings "cv02", "cv03", "cv04", "cv11"
//     and font-variant-numeric: tabular-nums (chart-workspace.css:71-80, workspace-ui.css:36-47);
//     the app ships Inter as public/inter.woff2 (workspace-ui.css:1-6, inlined by
//     desktop/build-web-shell.mjs). Inherited font size is Vela's 13px, weight 400 (PANEL_FONT).
//   - Tailwind v4.3.5: `--spacing: 0.25rem` (node_modules/tailwindcss/theme.css:325), not
//     overridden by src/styles/shadcn.css, design-tokens.css or the app stylesheets. No stylesheet
//     sets an html font-size, so 1rem = 16px (ROOT_FONT_PX).
//   - Box sizing is border-box everywhere (chart-workspace.css:44 `* { box-sizing: border-box }`
//     and `.nc-ui *` in src/styles/shadcn.css). `.nc-ui button` resets button padding and border
//     to 0 (src/styles/shadcn.css), so buttons carry no UA padding.
//   - ScrollArea is Radix (src/components/ui/scroll-area.tsx): the viewport is 100% wide, wraps its
//     children in `display: table; min-width: 100%` (node_modules/@radix-ui/react-scroll-area/
//     dist/index.mjs:210) and draws its scrollbar absolutely positioned. The table is as wide as the
//     viewport unless the rows' min-content width exceeds it (fr tracks count 0 there); the model
//     applies that rule. Section headers are not part of that min-content check.
//   - SymbolLogoBadge renders a span with an inline `width: <size>px` and `shrink-0`
//     (src/lib/symbol-icons.tsx; the self-test checks every branch), and desktop/macos/
//     symbol-icons.js:917 keeps that width when it swaps in a logo image. The model reads `size`
//     from the JSX.
//
// Text widths (INTER_EM, measureText)
//   Per-character advance widths of public/inter.woff2 (Inter 4, UPM 2048, one `wght` axis) in em,
//   at weight 400 and 600, with the features the watchlist turns on (tnum, cv02, cv03, cv04, cv11).
//   They were measured once with CoreText on macOS (CTFontManagerCreateFontDescriptorsFromData,
//   kCTFontVariationAttribute wght, kCTFontFeatureSettingsAttribute) and are fixed here, so the
//   model never loads a font. Kerning is not applied: a string is the sum of its advances (plus
//   letter-spacing). That overstates uppercase tickers by up to about 0.5 px (XAUUSD 51.50 px
//   summed vs 51.27 px kerned at 12px; the FXCM tag text 26.70 vs 26.28 px at 9px).
//   Calibration against design.md section 13: the FXCM tag (9px semibold text plus px-1 padding)
//   comes out at 34.70 px, matching "about 34 px". XAUUSD at 12px semibold comes out at 51.50 px,
//   above the design's estimate of "about 48 px". The table keeps the measured font values; no
//   single scale factor can match both design estimates (their ratio is 1.85, the font's 1.93).
//
// `1ch` (CH_EM)
//   CSS resolves `ch` with the advance of the "0" glyph found through cmap, without OpenType
//   features (WebKit FontMetrics::zeroWidth, Blink SimpleFontData zero glyph). So 1ch is the
//   proportional zero: 0.6309 em at weight 400 and 0.6597 em at weight 600, while the tabular
//   digits the cells draw are 0.6484 em (400) and 0.6470 em (600). Examples: 13px regular (the
//   unfixed row) 1ch = 8.2017 px; 11.5px regular 7.2554 px; 11.5px semibold 7.5866 px.
//
// Clipping tolerance: a box clips its text when the text is wider by more than 1/64 px
// (LAYOUT_EPSILON, the WebKit and Blink LayoutUnit).

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const WATCHLIST_TSX = fileURLToPath(new URL('../../../src/components/WatchlistPanel.tsx', import.meta.url));
export const SYMBOL_ICONS_TSX = fileURLToPath(new URL('../../../src/lib/symbol-icons.tsx', import.meta.url));

export const ROOT_FONT_PX = 16;
export const SPACING_REM = 0.25;
export const PANEL_BORDER_PX = 2;
export const PANEL_FONT = Object.freeze({ size: 13, weight: 400 });
export const PANEL_WIDTHS = Object.freeze({ min: 250, default: 304, max: 420 });
export const LAYOUT_EPSILON = 1 / 64;

// ------------------------------------------------------------------------------------ font table

const CHARSET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,-+%/_!&()…:·—–$#'=?";
// prettier-ignore
const EM_600 = [
  0.7277, 0.6592, 0.7366, 0.7220, 0.6053, 0.5880, 0.7491, 0.7456, 0.2766, 0.5798, 0.7033, 0.5654, 0.9223, // A-M
  0.7592, 0.7685, 0.6450, 0.7727, 0.6523, 0.6504, 0.6603, 0.7361, 0.7277, 1.0202, 0.7196, 0.7135, 0.6525, // N-Z
  0.5742, 0.6243, 0.5827, 0.6243, 0.5914, 0.3887, 0.6256, 0.6122, 0.2615, 0.2615, 0.5696, 0.2615, 0.9002, // a-m
  0.6119, 0.6087, 0.6243, 0.6243, 0.3970, 0.5495, 0.3532, 0.6122, 0.5871, 0.8395, 0.5687, 0.5886, 0.5658, // n-z
  0.6470, 0.6470, 0.6470, 0.6470, 0.6470, 0.6470, 0.6470, 0.6470, 0.6470, 0.6470, // 0-9 (tnum)
  0.2686, 0.2686, 0.2686, 0.6470, 0.6470, 1.0043, 0.3790, 0.4694, 0.3212, 0.6625, 0.3906, 0.3906, // space . , - + % / _ ! & ( )
  0.9560, 0.2686, 0.3187, 1.0000, 0.5000, 0.6504, 0.6437, 0.3258, 0.6470, 0.5434, // … : · — – $ # ' = ?
];
// prettier-ignore
const EM_400 = [
  0.6899, 0.6543, 0.7305, 0.7217, 0.6011, 0.5903, 0.7461, 0.7432, 0.2686, 0.5708, 0.6719, 0.5654, 0.9033,
  0.7534, 0.7646, 0.6387, 0.7646, 0.6436, 0.6416, 0.6455, 0.7441, 0.6899, 0.9854, 0.6821, 0.6787, 0.6289,
  0.5615, 0.6123, 0.5713, 0.6123, 0.5830, 0.3701, 0.6133, 0.5913, 0.2422, 0.2422, 0.5488, 0.2422, 0.8760,
  0.5908, 0.5996, 0.6123, 0.6123, 0.3765, 0.5278, 0.3271, 0.5913, 0.5620, 0.8184, 0.5459, 0.5620, 0.5522,
  0.6484, 0.6484, 0.6484, 0.6484, 0.6484, 0.6484, 0.6484, 0.6484, 0.6484, 0.6484,
  0.2686, 0.2686, 0.2686, 0.6484, 0.6484, 0.9819, 0.3604, 0.4561, 0.2876, 0.6440, 0.3906, 0.3906,
  0.8643, 0.2686, 0.2881, 1.0000, 0.5000, 0.6416, 0.6333, 0.2998, 0.6484, 0.5112,
];
function charTable(values) {
  const chars = [...CHARSET];
  if (chars.length !== values.length) throw new Error('watchlist-layout: font table length mismatch');
  return Object.freeze(Object.fromEntries(chars.map((c, i) => [c, values[i]])));
}
/** Advance widths in em of Inter (public/inter.woff2) with tnum and cv02-cv04, cv11, by weight. */
export const INTER_EM = Object.freeze({ 400: charTable(EM_400), 600: charTable(EM_600) });
/** Proportional "0" advance in em, which CSS uses for `1ch`, by weight. */
export const CH_EM = Object.freeze({ 400: 0.6309, 600: 0.6597 });

function fontTable(weight) {
  const table = INTER_EM[weight];
  if (!table) throw new Error(`watchlist-layout: no Inter width table for font-weight ${weight} (have 400, 600)`);
  return table;
}

/** Width in px of `text` drawn in Inter. font = {size, weight = 400, letterSpacing = 0 (px), textTransform}. */
export function measureText(text, font) {
  const { size, weight = 400, letterSpacing = 0, textTransform = 'none' } = font || {};
  if (!(size > 0)) throw new Error('watchlist-layout: measureText needs a font size in px');
  const table = fontTable(weight);
  let s = String(text);
  if (textTransform === 'uppercase') s = s.toUpperCase();
  else if (textTransform === 'lowercase') s = s.toLowerCase();
  let em = 0;
  let n = 0;
  for (const ch of s) {
    const w = table[ch];
    if (w === undefined) throw new Error(`watchlist-layout: character ${JSON.stringify(ch)} is not in the Inter width table`);
    em += w;
    n += 1;
  }
  return em * size + n * letterSpacing;
}

/** px value of `1ch` for an Inter font {size, weight}. */
export function chPx(font) {
  const em = CH_EM[font.weight ?? 400];
  if (em === undefined) throw new Error(`watchlist-layout: no ch value for font-weight ${font.weight}`);
  return em * font.size;
}

// ------------------------------------------------------------------------------ source scanning

function lineAt(src, pos) {
  let line = 1;
  for (let i = 0; i < pos && i < src.length; i++) if (src.charCodeAt(i) === 10) line += 1;
  return line;
}

function skipQuoted(src, i) {
  const q = src[i];
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === '\\') {
      j += 1;
      continue;
    }
    if (c === q) return j + 1;
    if (c === '\n') break;
  }
  throw new Error(`watchlist-layout: unterminated string at offset ${i}`);
}

function skipTemplate(src, i) {
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === '\\') {
      j += 1;
      continue;
    }
    if (c === '`') return j + 1;
    if (c === '$' && src[j + 1] === '{') j = skipBracket(src, j + 1) - 1;
  }
  throw new Error(`watchlist-layout: unterminated template literal at offset ${i}`);
}

const CLOSERS = { '(': ')', '[': ']', '{': '}' };

/** src[i] is ( [ or {; returns the index after the matching closer (JS mode). */
function skipBracket(src, i) {
  const close = CLOSERS[src[i]];
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === "'" || c === '"') j = skipQuoted(src, j);
    else if (c === '`') j = skipTemplate(src, j);
    else if (c === '/' && src[j + 1] === '/') {
      const e = src.indexOf('\n', j);
      j = e < 0 ? src.length : e;
    } else if (c === '/' && src[j + 1] === '*') {
      const e = src.indexOf('*/', j + 2);
      if (e < 0) throw new Error(`watchlist-layout: unterminated comment at offset ${j}`);
      j = e + 2;
    } else if (CLOSERS[c]) j = skipBracket(src, j);
    else if (c === close) return j + 1;
    else if (c === ')' || c === ']' || c === '}') {
      throw new Error(`watchlist-layout: unbalanced "${c}" at offset ${j} (line ${lineAt(src, j)})`);
    } else j += 1;
  }
  throw new Error(`watchlist-layout: unbalanced "${src[i]}" at offset ${i} (line ${lineAt(src, i)})`);
}

function parseOpenTag(src, i) {
  const m = /^<([A-Za-z][\w.]*)/.exec(src.slice(i, i + 120));
  if (!m) throw new Error(`watchlist-layout: no JSX tag at line ${lineAt(src, i)}`);
  const name = m[1];
  const attrs = {};
  let j = i + m[0].length;
  for (;;) {
    while (/\s/.test(src[j])) j += 1;
    if (src[j] === '/' && src[j + 1] === '>') return { name, attrs, start: i, openEnd: j + 2, selfClosing: true };
    if (src[j] === '>') return { name, attrs, start: i, openEnd: j + 1, selfClosing: false };
    if (src[j] === '{') {
      j = skipBracket(src, j);
      continue;
    }
    const am = /^[A-Za-z_][\w:.-]*/.exec(src.slice(j, j + 120));
    if (!am) throw new Error(`watchlist-layout: cannot read JSX attribute at line ${lineAt(src, j)}`);
    const attr = am[0];
    j += attr.length;
    while (/\s/.test(src[j])) j += 1;
    if (src[j] !== '=') {
      attrs[attr] = { kind: 'bool', value: true, pos: j };
      continue;
    }
    j += 1;
    while (/\s/.test(src[j])) j += 1;
    if (src[j] === '"' || src[j] === "'") {
      const e = src.indexOf(src[j], j + 1);
      attrs[attr] = { kind: 'string', value: src.slice(j + 1, e), pos: j + 1 };
      j = e + 1;
    } else if (src[j] === '{') {
      const e = skipBracket(src, j);
      attrs[attr] = { kind: 'expr', value: src.slice(j + 1, e - 1).trim(), pos: j + 1 };
      j = e;
    } else {
      throw new Error(`watchlist-layout: unsupported value for JSX attribute ${attr} at line ${lineAt(src, j)}`);
    }
  }
}

function parseElement(src, i) {
  const tag = parseOpenTag(src, i);
  const node = { kind: 'element', ...tag, children: [], end: tag.openEnd };
  if (tag.selfClosing) return node;
  let j = tag.openEnd;
  while (j < src.length) {
    const c = src[j];
    if (c === '<' && src[j + 1] === '/') {
      const close = /^<\/([\w.]*)\s*>/.exec(src.slice(j, j + 120));
      if (!close || close[1] !== tag.name) {
        throw new Error(`watchlist-layout: <${tag.name}> (line ${lineAt(src, i)}) closed by ${close ? `</${close[1]}>` : 'nothing'} at line ${lineAt(src, j)}`);
      }
      node.end = j + close[0].length;
      return node;
    }
    if (c === '<') {
      const child = parseElement(src, j);
      node.children.push(child);
      j = child.end;
    } else if (c === '{') {
      const e = skipBracket(src, j);
      node.children.push({ kind: 'expr', value: src.slice(j + 1, e - 1).trim(), start: j, end: e });
      j = e;
    } else {
      let k = j;
      while (k < src.length && src[k] !== '<' && src[k] !== '{') k += 1;
      const text = src.slice(j, k).trim();
      if (text) node.children.push({ kind: 'text', value: text, start: j, end: k });
      j = k;
    }
  }
  throw new Error(`watchlist-layout: <${tag.name}> at line ${lineAt(src, i)} is never closed`);
}

const elementChildren = (node) => node.children.filter((c) => c.kind === 'element');
const sourceOf = (src, node) => src.slice(node.start, node.end);

function elementBefore(src, anchor, tagName, label) {
  const at = src.indexOf(anchor);
  if (at < 0) throw new Error(`watchlist-layout: cannot find ${label} (anchor ${JSON.stringify(anchor)}) in the TSX`);
  const start = src.lastIndexOf(`<${tagName}`, at);
  if (start < 0) throw new Error(`watchlist-layout: no <${tagName}> before ${label}`);
  const node = parseElement(src, start);
  if (node.end < at) throw new Error(`watchlist-layout: <${tagName}> at line ${lineAt(src, start)} does not contain ${label}`);
  return node;
}

/** Elements that open between `outer`'s opening tag and `inner` and enclose `inner`. */
function wrappersBetween(src, outer, inner) {
  const out = [];
  const re = /<([A-Za-z][\w.]*)(?=[\s>/])/g;
  re.lastIndex = outer.openEnd;
  for (let m = re.exec(src); m && m.index < inner.start; m = re.exec(src)) {
    const el = parseElement(src, m.index);
    if (el.end >= inner.end) out.push(el);
  }
  return out;
}

// ----------------------------------------------------------------- className expressions to parts

function topLevelScan(expr, onChar) {
  let i = 0;
  while (i < expr.length) {
    const c = expr[i];
    if (c === "'" || c === '"') i = skipQuoted(expr, i);
    else if (c === '`') i = skipTemplate(expr, i);
    else if (CLOSERS[c]) i = skipBracket(expr, i);
    else {
      const r = onChar(c, i);
      if (r === false) return;
      i += typeof r === 'number' ? r : 1;
    }
  }
}

function stripParens(expr) {
  let e = expr.trim();
  while (e.startsWith('(') && skipBracket(e, 0) === e.length) e = e.slice(1, -1).trim();
  return e;
}

function splitTopLevel(expr, sep) {
  const parts = [];
  let last = 0;
  topLevelScan(expr, (c, i) => {
    if (c === sep) {
      parts.push(expr.slice(last, i));
      last = i + 1;
    }
  });
  parts.push(expr.slice(last));
  return parts.map((p) => p.trim()).filter(Boolean);
}

function findTernary(expr) {
  let q = -1;
  let depth = 0;
  let colon = -1;
  topLevelScan(expr, (c, i) => {
    if (c === '?') {
      if (expr[i + 1] === '?') return 2; // ??
      if (expr[i + 1] === '.' && !/\d/.test(expr[i + 2] || '')) return 2; // ?.
      if (q < 0) q = i;
      else depth += 1;
      return 1;
    }
    if (c === ':' && q >= 0) {
      if (depth === 0) {
        colon = i;
        return false;
      }
      depth -= 1;
    }
    return 1;
  });
  return q >= 0 && colon > q ? { q, colon } : null;
}

function findLastTopLevel(expr, op) {
  let at = -1;
  topLevelScan(expr, (c, i) => {
    if (expr.startsWith(op, i)) {
      at = i;
      return op.length;
    }
    return 1;
  });
  return at;
}

function moduleConstInitializer(src, name) {
  const re = new RegExp(`(^|\\n)\\s*(?:export\\s+)?const\\s+${name}\\s*(?::[^=\\n]+)?=\\s*`);
  const m = re.exec(src);
  if (!m) return null;
  const start = m.index + m[0].length;
  let end = src.length;
  topLevelScan(src.slice(start), (c, i) => {
    if (c === ';' || c === '\n') {
      end = start + i;
      return false;
    }
    return 1;
  });
  return src.slice(start, end).trim();
}

/** Parts: {type: 'static', classes} | {type: 'cond', cond, then: Part[], else: Part[]}. */
function parseClassExpr(expr, ctx, depth = 0) {
  if (depth > 12) throw new Error(`watchlist-layout: className expression nests too deep at line ${ctx.line}`);
  const e = stripParens(expr);
  if (!e) return [];
  const str = /^(['"])([^'"\\]*)\1$/.exec(e);
  if (str) return [{ type: 'static', classes: str[2].split(/\s+/).filter(Boolean) }];
  if (e.startsWith('`') && skipTemplate(e, 0) === e.length) return parseTemplate(e, ctx, depth);
  const t = findTernary(e);
  if (t) {
    return [{
      type: 'cond',
      cond: e.slice(0, t.q).trim(),
      then: parseClassExpr(e.slice(t.q + 1, t.colon), ctx, depth + 1),
      else: parseClassExpr(e.slice(t.colon + 1), ctx, depth + 1),
    }];
  }
  if (findLastTopLevel(e, '||') >= 0 || findLastTopLevel(e, '??') >= 0) {
    throw new Error(`watchlist-layout: cannot resolve className expression ${JSON.stringify(e)} at line ${ctx.line}`);
  }
  const and = findLastTopLevel(e, '&&');
  if (and >= 0) {
    return [{ type: 'cond', cond: e.slice(0, and).trim(), then: parseClassExpr(e.slice(and + 2), ctx, depth + 1), else: [] }];
  }
  const call = /^(cn|clsx|cx|twMerge)\s*\(/.exec(e);
  if (call && skipBracket(e, call[0].length - 1) === e.length) {
    const args = splitTopLevel(e.slice(call[0].length, -1), ',');
    const parts = args.flatMap((arg) => (arg.startsWith('{') ? parseClassObject(arg, ctx, depth) : parseClassExpr(arg, ctx, depth + 1)));
    // cn() in src/lib/utils.ts is twMerge(clsx(...)); clsx and cx only join.
    return call[1] === 'cn' || call[1] === 'twMerge' ? [{ type: 'merge', parts }] : parts;
  }
  if (/^[A-Za-z_$][\w$]*$/.test(e)) {
    const init = moduleConstInitializer(ctx.src, e);
    if (init == null) throw new Error(`watchlist-layout: className identifier ${e} at line ${ctx.line} has no const initializer in the file`);
    return parseClassExpr(init, ctx, depth + 1);
  }
  throw new Error(`watchlist-layout: cannot resolve className expression ${JSON.stringify(e)} at line ${ctx.line}`);
}

function parseTemplate(e, ctx, depth) {
  const parts = [];
  let text = '';
  const flush = () => {
    if (text.trim()) parts.push({ type: 'static', classes: text.split(/\s+/).filter(Boolean) });
    text = '';
  };
  for (let j = 1; j < e.length - 1; j++) {
    const c = e[j];
    if (c === '$' && e[j + 1] === '{') {
      const close = skipBracket(e, j + 1);
      if (text && !/\s$/.test(text)) throw new Error(`watchlist-layout: class name glued to an interpolation at line ${ctx.line}`);
      if (close < e.length - 1 && !/\s/.test(e[close])) {
        throw new Error(`watchlist-layout: class name glued to an interpolation at line ${ctx.line}`);
      }
      flush();
      parts.push(...parseClassExpr(e.slice(j + 2, close - 1), ctx, depth + 1));
      j = close - 1;
    } else text += c;
  }
  flush();
  return parts;
}

function parseClassObject(arg, ctx, depth) {
  const body = arg.slice(1, -1);
  return splitTopLevel(body, ',').map((entry) => {
    const colon = findLastTopLevel(entry, ':');
    if (colon < 0) throw new Error(`watchlist-layout: cannot read class object entry ${JSON.stringify(entry)} at line ${ctx.line}`);
    const key = entry.slice(0, colon).trim().replace(/^(['"])(.*)\1$/, '$2');
    return { type: 'cond', cond: entry.slice(colon + 1).trim(), then: parseClassExpr(`'${key}'`, ctx, depth + 1), else: [] };
  });
}

// ------------------------------------------------------------------------- reading the TSX source

function classNode(src, el, role) {
  const attr = el.attrs.className;
  const line = lineAt(src, el.start);
  const ctx = { src, line };
  let className = null;
  let parts = [];
  if (attr?.kind === 'string') {
    className = attr.value;
    parts = [{ type: 'static', classes: attr.value.split(/\s+/).filter(Boolean) }];
  } else if (attr?.kind === 'expr') {
    className = attr.value;
    parts = parseClassExpr(attr.value, ctx);
  } else if (attr) {
    throw new Error(`watchlist-layout: unsupported className on ${role} at line ${line}`);
  }
  return { role, name: el.name, line, className, parts, attrs: el.attrs, el };
}

function requireOne(list, label) {
  if (list.length !== 1) throw new Error(`watchlist-layout: expected one ${label}, found ${list.length}`);
  return list[0];
}

/**
 * Reads the watchlist class strings from the TSX. `arg` is a file path (default
 * src/components/WatchlistPanel.tsx) or `{source, file}` for an in-memory variant of the file.
 */
export function readWatchlistClasses(arg = WATCHLIST_TSX) {
  const file = typeof arg === 'string' ? arg : arg.file || '<memory>';
  const src = typeof arg === 'string' ? readFileSync(arg, 'utf8') : arg.source;
  const fn = src.indexOf('function WatchlistPanelInner');
  if (fn < 0) throw new Error('watchlist-layout: function WatchlistPanelInner not found');
  const ret = /return\s*\(\s*</g;
  ret.lastIndex = fn;
  const rm = ret.exec(src);
  if (!rm) throw new Error('watchlist-layout: WatchlistPanelInner has no JSX return');
  const rootEl = parseElement(src, rm.index + rm[0].length - 1);

  const rootKids = elementChildren(rootEl);
  const headerEl = requireOne(rootKids.filter((k) => sourceOf(src, k).includes("toggleSort('symbol')")), "header (the element child of the root with toggleSort('symbol'))");
  const scrollEl = requireOne(rootKids.filter((k) => k.name === 'ScrollArea'), 'ScrollArea child of the root');
  const scrollContentEl = requireOne(elementChildren(scrollEl), 'element inside ScrollArea');

  const sectionEl = elementBefore(src, 'data-wl-section=', 'div', 'the section element');
  const rowsBoxEl = elementBefore(src, 'visibleItems.length === 0', 'div', 'the rows box');
  const rowEl = elementBefore(src, 'data-symbol=', 'div', 'the row element');
  if (!(sectionEl.start > scrollContentEl.start && sectionEl.end <= scrollContentEl.end)) {
    throw new Error('watchlist-layout: the section element is not inside the ScrollArea content');
  }
  if (!(rowsBoxEl.start > sectionEl.start && rowsBoxEl.end <= sectionEl.end)) throw new Error('watchlist-layout: the rows box is not inside the section');
  if (!(rowEl.start > rowsBoxEl.start && rowEl.end <= rowsBoxEl.end)) throw new Error('watchlist-layout: the row is not inside the rows box');
  for (const [outer, inner, allowed] of [
    [scrollContentEl, sectionEl, []],
    [sectionEl, rowsBoxEl, []],
    [rowsBoxEl, rowEl, ['ContextMenu', 'ContextMenuTrigger']],
  ]) {
    for (const w of wrappersBetween(src, outer, inner)) {
      if (!allowed.includes(w.name)) {
        throw new Error(`watchlist-layout: unmodelled wrapper <${w.name}> at line ${lineAt(src, w.start)} around line ${lineAt(src, inner.start)}`);
      }
      if (w.name === 'ContextMenuTrigger' && !w.attrs.asChild) {
        throw new Error(`watchlist-layout: <ContextMenuTrigger> at line ${lineAt(src, w.start)} renders its own element (no asChild)`);
      }
    }
  }

  const cells = elementChildren(rowEl);
  if (cells.length !== 3) throw new Error(`watchlist-layout: the row has ${cells.length} element children, expected 3 (symbol, price, chg)`);
  const [symbolEl, priceEl, chgEl] = cells;
  if (!sourceOf(src, symbolEl).includes('data-flag=')) throw new Error('watchlist-layout: the first row cell is not the symbol cell (no data-flag button)');
  if (!sourceOf(src, priceEl).includes('formatWatchPrice(')) throw new Error('watchlist-layout: the second row cell is not the price cell');
  if (!sourceOf(src, chgEl).includes('changePct')) throw new Error('watchlist-layout: the third row cell is not the Chg% cell');

  // Symbol cell children: the flag button, SymbolLogoBadge and either the ticker and tag spans
  // directly (unfixed layout) or a wrap box <div> that holds only the ticker and the tag (task 16.3,
  // design section 13). symbolItems stays the flat list [flag, logo, ticker, tag] in document order;
  // `wrap` is the wrap box node (null without one) and wrap items carry `inWrap: true`.
  const symbolItems = [];
  let wrap = null;
  const elementKids = (node, where) => {
    const out = [];
    for (const child of node.children) {
      if (child.kind === 'text') throw new Error(`watchlist-layout: unmodelled text ${JSON.stringify(child.value)} in the ${where}`);
      if (child.kind === 'expr') {
        if (/^\/\*[\s\S]*\*\/$/.test(child.value)) continue;
        throw new Error(`watchlist-layout: unmodelled expression child {${child.value}} at line ${lineAt(src, child.start)} in the ${where}`);
      }
      out.push(child);
    }
    return out;
  };
  const textRole = (child) => {
    const text = sourceOf(src, child);
    if (child.name === 'span' && child.children.length === 1 && child.children[0].kind === 'expr' && child.children[0].value === 'ticker') return 'ticker';
    if (child.name === 'span' && /\{\s*meta\.tag\s*\}/.test(text)) return 'tag';
    return null;
  };
  for (const child of elementKids(symbolEl, 'symbol cell')) {
    let role = null;
    if (child.name === 'button' && child.attrs['data-flag']) role = 'flag';
    else if (child.name === 'SymbolLogoBadge') role = 'logo';
    else role = textRole(child);
    if (!role && child.name === 'div') {
      if (wrap) throw new Error(`watchlist-layout: a second wrap box at line ${lineAt(src, child.start)} in the symbol cell`);
      wrap = classNode(src, child, 'wrap box');
      for (const inner of elementKids(child, 'wrap box')) {
        const innerRole = textRole(inner);
        if (!innerRole) throw new Error(`watchlist-layout: unmodelled wrap-box child <${inner.name}> at line ${lineAt(src, inner.start)}`);
        symbolItems.push({ ...classNode(src, inner, innerRole), inWrap: true });
      }
      continue;
    }
    if (!role) throw new Error(`watchlist-layout: unmodelled symbol-cell child <${child.name}> at line ${lineAt(src, child.start)}`);
    if (role === 'logo') {
      const size = child.attrs.size;
      const px = size?.kind === 'expr' ? Number(size.value) : size?.kind === 'string' ? Number(size.value) : NaN;
      if (!(px > 0)) throw new Error(`watchlist-layout: SymbolLogoBadge at line ${lineAt(src, child.start)} has no numeric size`);
      symbolItems.push({ role, name: child.name, line: lineAt(src, child.start), className: null, parts: [], size: px, inWrap: false });
    } else symbolItems.push({ ...classNode(src, child, role), inWrap: false });
  }
  for (const role of ['flag', 'logo', 'ticker', 'tag']) {
    if (symbolItems.filter((it) => it.role === role).length !== 1) throw new Error(`watchlist-layout: the symbol cell needs exactly one ${role}`);
  }
  if (wrap && symbolItems.filter((it) => it.inWrap).map((it) => it.role).sort().join() !== 'tag,ticker') {
    throw new Error('watchlist-layout: the wrap box must hold exactly the ticker and the tag');
  }

  const headerItems = elementChildren(headerEl).map((el, i) => classNode(src, el, `header item ${i + 1}`));
  return {
    file,
    source: src,
    root: classNode(src, rootEl, 'root'),
    header: classNode(src, headerEl, 'header'),
    headerItems,
    scroll: classNode(src, scrollEl, 'ScrollArea'),
    scrollContent: classNode(src, scrollContentEl, 'ScrollArea content'),
    section: classNode(src, sectionEl, 'section'),
    rowsBox: classNode(src, rowsBoxEl, 'rows box'),
    row: classNode(src, rowEl, 'row'),
    cells: { symbol: classNode(src, symbolEl, 'symbol cell'), price: classNode(src, priceEl, 'price cell'), chg: classNode(src, chgEl, 'chg cell') },
    symbolItems,
    wrap,
  };
}

/** [{role, line, className}] for every node the model reads, in document order. */
export function describeWatchlistClasses(model) {
  const cellItems = model.symbolItems.filter((it) => !it.inWrap);
  const wrapItems = model.symbolItems.filter((it) => it.inWrap);
  const nodes = [model.root, model.header, ...model.headerItems, model.scroll, model.scrollContent, model.section, model.rowsBox, model.row,
    model.cells.symbol, ...cellItems, ...(model.wrap ? [model.wrap, ...wrapItems] : []), model.cells.price, model.cells.chg];
  return nodes.map((n) => ({
    role: n.role,
    line: n.line,
    className: n.className != null ? n.className.replace(/\s+/g, ' ') : n.size ? `SymbolLogoBadge size={${n.size}}` : null,
  }));
}

// --------------------------------------------------------------------------- Tailwind utilities

const NAMED_TEXT = { xs: '0.75rem', sm: '0.875rem', base: '1rem', lg: '1.125rem', xl: '1.25rem', '2xl': '1.5rem', '3xl': '1.875rem' };
const WEIGHTS = { thin: 100, extralight: 200, light: 300, normal: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, black: 900 };
const TRACKING = { tighter: '-0.05em', tight: '-0.025em', normal: '0em', wide: '0.025em', wider: '0.05em', widest: '0.1em' };
const CONTAINER_SIZES = {
  '3xs': '16rem', '2xs': '18rem', xs: '20rem', sm: '24rem', md: '28rem', lg: '32rem', xl: '36rem',
  '2xl': '42rem', '3xl': '48rem', '4xl': '56rem', '5xl': '64rem', '6xl': '72rem', '7xl': '80rem',
};
const DISPLAY = { block: 'block', 'inline-block': 'inline-block', inline: 'inline', flex: 'flex', 'inline-flex': 'inline-flex', grid: 'grid', 'inline-grid': 'inline-grid', hidden: 'none', contents: 'contents' };
const CUSTOM_MARKERS = new Set(['is-active']);
const STATE_VARIANT = /^(hover|focus|focus-visible|focus-within|active|visited|disabled|enabled|checked|first|last|odd|even|empty|open|placeholder|dark|motion-safe|motion-reduce|print|rtl|ltr|starting|group-[\w-]+(\/[\w-]+)?|peer-[\w-]+(\/[\w-]+)?|aria-.+|data-.+|has-.+|not-.+|in-.+|supports-.+|\*)$/;
const VIEWPORT_VARIANT = /^(sm|md|lg|xl|2xl|max-(sm|md|lg|xl|2xl)|min-\[.+\]|max-\[.+\])$/;

const NON_LAYOUT = [
  /^(bg|from|via|to|fill|stroke|ring|ring-offset|outline|shadow|inset-shadow|decoration|accent|caret|backdrop|blur|brightness|drop-shadow)(-.*)?$/,
  /^rounded(-.*)?$/, /^opacity-.+$/, /^cursor-.+$/, /^select-.+$/, /^pointer-events-.+$/, /^touch-.+$/,
  /^transition(-.*)?$/, /^duration-.+$/, /^ease-.+$/, /^delay-.+$/, /^animate-.+$/, /^will-change-.+$/,
  /^z-.+$/, /^text-(left|right|center|justify|start|end)$/,
  /^(top|right|bottom|left|inset|inset-x|inset-y|start|end)-.+$/, /^(translate|translate-x|translate-y|scale|rotate|skew|origin)-.+$/,
  /^(min-h|max-h)-.+$/, /^(py|pt|pb|my|mt|mb|space-y)-.+$/, /^leading-.+$/,
  /^justify-(start|end|center|between|around|evenly|normal|stretch|baseline)$/,
  /^(tabular-nums|proportional-nums|lining-nums|oldstyle-nums|slashed-zero|normal-nums|diagonal-fractions|stacked-fractions|ordinal)$/,
  /^(antialiased|subpixel-antialiased|italic|not-italic|underline|overline|line-through|no-underline|visible|invisible|collapse)$/,
  /^(relative|static|sticky)$/, /^(group|peer)(\/[\w-]+)?$/, /^font-sans$/,
];

function spacing(tok) {
  if (tok === 'px') return '1px';
  if (tok === '0') return '0px';
  if (/^\d+(\.\d+)?$/.test(tok)) {
    const n = Number(tok);
    if (Math.abs(n * 4 - Math.round(n * 4)) > 1e-9) return null; // Tailwind v4 accepts multiples of 0.25 only
    return `${n * SPACING_REM}rem`;
  }
  if (/^\[.+\]$/.test(tok)) return tok.slice(1, -1).replace(/_/g, ' ');
  return null;
}

function sizeValue(tok) {
  if (tok === 'full') return '100%';
  if (tok === 'auto') return 'auto';
  const frac = /^(\d+)\/(\d+)$/.exec(tok);
  if (frac) return `${(Number(frac[1]) / Number(frac[2])) * 100}%`;
  return spacing(tok);
}

const isLengthLiteral = (v) => /^-?(\d+\.?\d*|\.\d+)(px|rem|em|ch|%)$/.test(v) || v === '0';

/** Declarations of one utility (no variants): [[prop, value], ...], [] when not layout-related, null when unknown. */
function utilityDecls(u) {
  if (CUSTOM_MARKERS.has(u)) return [];
  if (DISPLAY[u]) return [['display', DISPLAY[u]]];
  if (u === 'truncate') return [['overflowX', 'hidden'], ['textOverflow', 'ellipsis'], ['whiteSpace', 'nowrap']];
  if (u === 'text-ellipsis') return [['textOverflow', 'ellipsis']];
  if (u === 'text-clip') return [['textOverflow', 'clip']];
  if (u === 'text-nowrap') return [['whiteSpace', 'nowrap']];
  if (u === 'text-wrap') return [['whiteSpace', 'normal']];
  let m = /^whitespace-(normal|nowrap|pre|pre-line|pre-wrap|break-spaces)$/.exec(u);
  if (m) return [['whiteSpace', m[1]]];
  m = /^overflow(-x)?-(hidden|clip|auto|scroll|visible)$/.exec(u);
  if (m) return [['overflowX', m[2]]];
  if (/^overflow-y-(hidden|clip|auto|scroll|visible)$/.test(u)) return [];
  if (/^(uppercase|lowercase|capitalize|normal-case)$/.test(u)) return [['textTransform', u === 'normal-case' ? 'none' : u]];
  if (u === '@container') return [['containerName', '']];
  m = /^@container\/([\w-]+)$/.exec(u);
  if (m) return [['containerName', m[1]]];
  if (u === 'absolute' || u === 'fixed' || u === 'sr-only') return [['position', u === 'fixed' ? 'fixed' : 'absolute']];

  m = /^text-\[(.+)\](\/[\w.]+)?$/.exec(u);
  if (m) {
    const v = m[1].replace(/^length:/, '');
    if (isLengthLiteral(v)) return [['fontSize', v]];
    if (/^(var\(|#|rgb|hsl|oklch|color:|color-mix)/.test(m[1])) return [];
    return null;
  }
  m = /^text-(xs|sm|base|lg|xl|2xl|3xl)(\/[\w.]+)?$/.exec(u);
  if (m) return [['fontSize', NAMED_TEXT[m[1]]]];
  if (/^text-([a-z]+(-\d{2,3})?|transparent|current|inherit)(\/\d+)?$/.test(u)) return [];
  m = /^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/.exec(u);
  if (m) return [['fontWeight', WEIGHTS[m[1]]]];
  m = /^tracking-(tighter|tight|normal|wide|wider|widest)$/.exec(u);
  if (m) return [['letterSpacing', TRACKING[m[1]]]];
  m = /^tracking-\[(.+)\]$/.exec(u);
  if (m && isLengthLiteral(m[1])) return [['letterSpacing', m[1]]];

  m = /^(p|px|pl|pr|ps|pe)-(.+)$/.exec(u);
  if (m) {
    const v = spacing(m[2]);
    if (v == null) return null;
    const side = { p: ['paddingLeft', 'paddingRight'], px: ['paddingLeft', 'paddingRight'], pl: ['paddingLeft'], ps: ['paddingLeft'], pr: ['paddingRight'], pe: ['paddingRight'] }[m[1]];
    return side.map((p) => [p, v]);
  }
  m = /^(-?)(m|mx|ml|mr|ms|me)-(.+)$/.exec(u);
  if (m) {
    if (m[3] === 'auto') return [['marginAuto', true]];
    const v = spacing(m[3]);
    if (v == null) return null;
    const side = { m: ['marginLeft', 'marginRight'], mx: ['marginLeft', 'marginRight'], ml: ['marginLeft'], ms: ['marginLeft'], mr: ['marginRight'], me: ['marginRight'] }[m[2]];
    return side.map((p) => [p, m[1] ? `calc(-1 * ${v})` : v]);
  }
  // Vertical properties, read only by the wrap-box check (a one-line flex-wrap box whose later
  // lines are clipped). Height values the model cannot resolve (h-screen, h-dvh) carry no decl.
  m = /^gap-y-(.+)$/.exec(u);
  if (m) {
    const v = spacing(m[1]);
    return v == null ? null : [['rowGap', v]];
  }
  m = /^gap(-x)?-(.+)$/.exec(u);
  if (m) {
    const v = spacing(m[2]);
    return v == null ? null : [['columnGap', v]];
  }
  m = /^h-(.+)$/.exec(u);
  if (m) {
    const v = sizeValue(m[1]);
    return v == null ? [] : [['height', v]];
  }
  m = /^content-(start|end|center|between|around|evenly|normal|stretch|baseline)$/.exec(u);
  if (m) return [['alignContent', m[1]]];
  if (/^space-x-.+$/.test(u)) return [['unmodelled', u]];

  if (u === 'border') return [['borderLeftWidth', '1px'], ['borderRightWidth', '1px']];
  m = /^border-(\d+)$/.exec(u);
  if (m) return [['borderLeftWidth', `${m[1]}px`], ['borderRightWidth', `${m[1]}px`]];
  m = /^border-(x|l|r|s|e)(-(\d+))?$/.exec(u);
  if (m) {
    const w = `${m[3] ?? 1}px`;
    const side = { x: ['borderLeftWidth', 'borderRightWidth'], l: ['borderLeftWidth'], s: ['borderLeftWidth'], r: ['borderRightWidth'], e: ['borderRightWidth'] }[m[1]];
    return side.map((p) => [p, w]);
  }
  if (/^border-(t|b|y)(-\d+)?$/.test(u)) return [];
  m = /^border-(solid|dashed|dotted|double|hidden|none)$/.exec(u);
  if (m) return [['borderStyle', m[1]]];
  m = /^border-(?:(x|l|r|s|e|t|b|y)-)?\[(.+)\](\/\d+)?$/.exec(u);
  if (m) {
    if (isLengthLiteral(m[2])) {
      if (!m[1] || 'xlrse'.includes(m[1])) {
        const side = !m[1] || m[1] === 'x' ? ['borderLeftWidth', 'borderRightWidth'] : 'ls'.includes(m[1]) ? ['borderLeftWidth'] : ['borderRightWidth'];
        return side.map((p) => [p, m[2]]);
      }
      return [];
    }
    return [];
  }
  if (/^border-(?:(x|l|r|s|e|t|b|y)-)?([a-z]+(-\d{2,3})?|transparent|current|inherit)(\/\d+)?$/.test(u)) return [];

  m = /^(w|min-w|max-w|size)-(.+)$/.exec(u);
  if (m) {
    let v = sizeValue(m[2]);
    if (v == null && m[1] === 'max-w') {
      if (m[2] === 'none') v = 'none';
      else if (CONTAINER_SIZES[m[2]]) v = CONTAINER_SIZES[m[2]];
    }
    if (v == null) return null;
    if (m[1] === 'size') return [['width', v]];
    return [[{ w: 'width', 'min-w': 'minWidth', 'max-w': 'maxWidth' }[m[1]], v]];
  }

  if (u === 'shrink') return [['flexShrink', 1]];
  m = /^shrink-(\d+(\.\d+)?|\[(\d+(\.\d+)?)\])$/.exec(u);
  if (m) return [['flexShrink', Number(m[3] ?? m[1])]];
  if (u === 'grow') return [['flexGrow', 1]];
  m = /^grow-(\d+(\.\d+)?|\[(\d+(\.\d+)?)\])$/.exec(u);
  if (m) return [['flexGrow', Number(m[3] ?? m[1])]];
  m = /^basis-(.+)$/.exec(u);
  if (m) {
    const v = sizeValue(m[1]);
    return v == null ? null : [['flexBasis', v]];
  }
  const flexShort = { 'flex-1': [1, 1, '0%'], 'flex-auto': [1, 1, 'auto'], 'flex-initial': [0, 1, 'auto'], 'flex-none': [0, 0, 'auto'] }[u];
  if (flexShort) return [['flexGrow', flexShort[0]], ['flexShrink', flexShort[1]], ['flexBasis', flexShort[2]]];
  m = /^flex-(row|col|row-reverse|col-reverse)$/.exec(u);
  if (m) return [['flexDirection', m[1].startsWith('col') ? 'column' : 'row']];
  m = /^flex-(wrap|nowrap|wrap-reverse)$/.exec(u);
  if (m) return [['flexWrap', m[1]]];

  m = /^grid-cols-(\d+)$/.exec(u);
  if (m) return [['gridTemplateColumns', `repeat(${m[1]}, minmax(0, 1fr))`]];
  m = /^grid-cols-\[(.+)\]$/.exec(u);
  if (m) return [['gridTemplateColumns', m[1].replace(/_/g, ' ')]];
  if (u === 'grid-cols-none') return [['gridTemplateColumns', 'none']];

  m = /^items-(start|end|center|baseline|stretch|normal)$/.exec(u);
  if (m) return [['alignItems', m[1]]];
  m = /^self-(auto|start|end|center|baseline|stretch)$/.exec(u);
  if (m) return [['alignSelf', m[1]]];
  if (/^(justify-items|justify-self|place-items|place-self|place-content|col|col-span|col-start|col-end|grid-flow|auto-cols|order)-.+$/.test(u)) {
    return [['unmodelled', u]];
  }
  if (/^font-(mono|serif|\[.+\])$/.test(u)) return [['unmodelled', u]];

  for (const re of NON_LAYOUT) if (re.test(u)) return [];
  return null;
}

function splitVariants(cls) {
  const parts = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < cls.length; i++) {
    const c = cls[i];
    if (c === '[' || c === '(') depth += 1;
    else if (c === ']' || c === ')') depth -= 1;
    else if (c === ':' && depth === 0) {
      parts.push(cls.slice(last, i));
      last = i + 1;
    }
  }
  parts.push(cls.slice(last));
  const utility = parts.pop();
  return { variants: parts, utility };
}

function parseContainerVariant(v) {
  const m = /^@(min|max)-\[(.+)\](?:\/([\w-]+))?$/.exec(v) || /^@(min|max)-([\w]+)(?:\/([\w-]+))?$/.exec(v);
  if (m) {
    const len = CONTAINER_SIZES[m[2]] ?? m[2].replace(/_/g, ' ');
    return { kind: m[1], length: len, name: m[3] ?? null };
  }
  const named = /^@([\w]+)(?:\/([\w-]+))?$/.exec(v);
  if (named && CONTAINER_SIZES[named[1]]) return { kind: 'min', length: CONTAINER_SIZES[named[1]], name: named[2] ?? null };
  return null;
}

/** Parses one class into {cls, variants: {container: [...], other: [...]}, decls}. Throws on unknown utilities. */
function parseClass(cls, where) {
  const { variants, utility } = splitVariants(cls);
  let u = utility;
  if (u.startsWith('!')) u = u.slice(1);
  if (u.endsWith('!')) u = u.slice(0, -1);
  const decls = utilityDecls(u);
  if (decls == null) throw new Error(`watchlist-layout: unknown utility "${cls}" on the ${where.role} (line ${where.line})`);
  const container = [];
  const other = [];
  for (const v of variants) {
    const cq = parseContainerVariant(v);
    if (cq) container.push(cq);
    else if (STATE_VARIANT.test(v) || VIEWPORT_VARIANT.test(v)) other.push(v);
    else throw new Error(`watchlist-layout: unknown variant "${v}:" in "${cls}" on the ${where.role} (line ${where.line})`);
  }
  return { cls, container, other, decls };
}

// ------------------------------------------------------------------------------- CSS lengths

/** Evaluates a CSS length to px. ctx = {fontSize, ch, percentBase, vars}. */
export function evalLength(css, ctx) {
  if (typeof css === 'number') return css;
  const tokens = tokenizeLength(String(css));
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const expect = (v) => {
    const t = next();
    if (!t || t.v !== v) throw new Error(`watchlist-layout: expected "${v}" in length ${JSON.stringify(css)}`);
  };
  const toPx = (num, unit) => {
    switch (unit) {
      case 'px': return num;
      case 'rem': return num * ROOT_FONT_PX;
      case 'em': return num * ctx.fontSize;
      case 'ch': return num * ctx.ch;
      case '%':
        if (ctx.percentBase == null) throw new Error(`watchlist-layout: percentage in ${JSON.stringify(css)} has no base here`);
        return (num / 100) * ctx.percentBase;
      case '': return num;
      default: throw new Error(`watchlist-layout: unsupported unit "${unit}" in ${JSON.stringify(css)}`);
    }
  };
  function factor() {
    const t = next();
    if (!t) throw new Error(`watchlist-layout: truncated length ${JSON.stringify(css)}`);
    if (t.type === 'num') return { v: toPx(t.num, t.unit), unitless: t.unit === '' };
    if (t.v === '-') {
      const f = factor();
      return { v: -f.v, unitless: f.unitless };
    }
    if (t.v === '(') {
      const r = sum();
      expect(')');
      return r;
    }
    if (t.type === 'fn') {
      if (t.v === 'calc') {
        const r = sum();
        expect(')');
        return r;
      }
      if (t.v === 'min' || t.v === 'max') {
        const vals = [sum()];
        while (peek()?.v === ',') {
          next();
          vals.push(sum());
        }
        expect(')');
        return { v: Math[t.v](...vals.map((x) => x.v)), unitless: false };
      }
      if (t.v === 'var') {
        const name = next();
        if (!name || name.type !== 'ident' || !name.v.startsWith('--')) throw new Error(`watchlist-layout: bad var() in ${JSON.stringify(css)}`);
        let fallback = null;
        if (peek()?.v === ',') {
          next();
          fallback = sum();
        }
        expect(')');
        const value = ctx.vars?.[name.v];
        if (value === undefined || value === null) {
          if (fallback) return fallback;
          throw new Error(`watchlist-layout: CSS variable ${name.v} is not supplied (pass it in vars)`);
        }
        return { v: evalLength(value, ctx), unitless: false };
      }
    }
    throw new Error(`watchlist-layout: cannot evaluate ${JSON.stringify(css)}`);
  }
  function product() {
    let left = factor();
    while (peek()?.v === '*' || peek()?.v === '/') {
      const op = next().v;
      const right = factor();
      left = op === '*' ? { v: left.v * right.v, unitless: left.unitless && right.unitless } : { v: left.v / right.v, unitless: left.unitless };
    }
    return left;
  }
  function sum() {
    let left = product();
    while (peek()?.v === '+' || peek()?.v === '-') {
      const op = next().v;
      const right = product();
      left = { v: op === '+' ? left.v + right.v : left.v - right.v, unitless: false };
    }
    return left;
  }
  const r = sum();
  if (i !== tokens.length) throw new Error(`watchlist-layout: trailing input in length ${JSON.stringify(css)}`);
  return r.v;
}

function tokenizeLength(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)(e-?\d+)?([a-z]+|%)?/i.exec(s.slice(i));
    if (num) {
      out.push({ type: 'num', num: Number(num[1] + (num[2] || '')), unit: (num[3] || '').toLowerCase() });
      i += num[0].length;
      continue;
    }
    const fn = /^([a-z-]+)\(/i.exec(s.slice(i));
    if (fn && !fn[1].startsWith('--')) {
      out.push({ type: 'fn', v: fn[1].toLowerCase() });
      i += fn[0].length;
      continue;
    }
    const ident = /^--[\w-]+/.exec(s.slice(i));
    if (ident) {
      out.push({ type: 'ident', v: ident[0] });
      i += ident[0].length;
      continue;
    }
    if ('()+-*/,'.includes(c)) {
      out.push({ type: 'op', v: c });
      i += 1;
      continue;
    }
    throw new Error(`watchlist-layout: unexpected ${JSON.stringify(c)} in length ${JSON.stringify(s)}`);
  }
  return out;
}

// ---------------------------------------------------------------------------- element styles


/** Flattens parts to [{cls, merge}]; `merge` marks classes passed through cn()/twMerge(). */
function resolveParts(parts, conditions, where, resolveDecls, merge = false) {
  const out = [];
  for (const p of parts) {
    if (p.type === 'static') out.push(...p.classes.map((cls) => ({ cls, merge })));
    else if (p.type === 'merge') out.push(...resolveParts(p.parts, conditions, where, resolveDecls, true));
    else if (Object.prototype.hasOwnProperty.call(conditions, p.cond)) {
      out.push(...resolveParts(conditions[p.cond] ? p.then : p.else, conditions, where, resolveDecls, merge));
    } else {
      const a = resolveParts(p.then, conditions, where, resolveDecls, merge);
      const b = resolveParts(p.else, conditions, where, resolveDecls, merge);
      if (JSON.stringify(resolveDecls(a)) !== JSON.stringify(resolveDecls(b))) {
        throw new Error(`watchlist-layout: className condition "${p.cond}" changes the layout of the ${where.role} (line ${where.line}); pass conditions[${JSON.stringify(p.cond)}]`);
      }
      out.push(...a);
    }
  }
  return out;
}

/**
 * Computed layout declarations of a node. `containers` is the ancestor container stack
 * [{name, width}] (nearest last); `font` is the parent's computed font.
 */
function computeStyle(node, { conditions, containers, parentFont }) {
  const where = { role: node.role, line: node.line };
  const signature = (list) => list.map((c) => parseClass(c.cls, where)).filter((p) => p.decls.length).map((p) => [p.container, p.other, p.decls]);
  const resolved = resolveParts(node.parts, conditions, where, signature);
  const classes = resolved.map((c) => c.cls);
  const base = {};
  const variant = {};
  // Two classes that set one property with different values are ambiguous in a plain class
  // string (stylesheet order decides) and throw. Inside cn()/twMerge() the later class wins, which
  // approximates tailwind-merge for the utilities modelled here.
  const setDecl = (layer, prop, value, cls, merge) => {
    const prev = layer[prop];
    if (prev && JSON.stringify(prev.value) !== JSON.stringify(value) && !(merge && prev.merge)) {
      throw new Error(`watchlist-layout: "${prev.cls}" and "${cls}" both set ${prop} on the ${node.role} (line ${node.line})`);
    }
    layer[prop] = { value, cls, merge };
  };
  for (const { cls, merge } of resolved) {
    const p = parseClass(cls, where);
    if (!p.decls.length) continue;
    if (p.decls.some(([prop]) => prop === 'unmodelled')) {
      throw new Error(`watchlist-layout: "${cls}" on the ${node.role} (line ${node.line}) affects layout in a way the model does not cover`);
    }
    if (p.other.length) {
      throw new Error(`watchlist-layout: "${cls}" on the ${node.role} (line ${node.line}) changes layout under a state or viewport variant, which the model does not cover`);
    }
    if (!p.container.length) {
      for (const [prop, value] of p.decls) setDecl(base, prop, value, cls, merge);
      continue;
    }
    const applies = p.container.every((q) => {
      const host = [...containers].reverse().find((c) => q.name == null || c.name === q.name);
      if (!host) return false;
      const len = evalLength(q.length, { fontSize: parentFont.size, ch: chPx(parentFont) });
      return q.kind === 'min' ? host.width >= len : host.width < len;
    });
    if (applies) for (const [prop, value] of p.decls) setDecl(variant, prop, value, cls, merge);
  }
  const style = {};
  for (const [k, v] of Object.entries(base)) style[k] = v.value;
  for (const [k, v] of Object.entries(variant)) style[k] = v.value;
  if (style.marginAuto) throw new Error(`watchlist-layout: auto margins on the ${node.role} (line ${node.line}) are not modelled`);
  if (style.position === 'absolute' || style.position === 'fixed') {
    throw new Error(`watchlist-layout: the ${node.role} (line ${node.line}) is out of flow (position ${style.position}), which the model does not cover`);
  }
  // Inherited font properties.
  const font = { ...parentFont };
  if (style.fontSize != null) font.size = evalLength(style.fontSize, { fontSize: parentFont.size, ch: chPx(parentFont) });
  if (style.fontWeight != null) font.weight = style.fontWeight;
  if (style.letterSpacing != null) font.letterSpacing = evalLength(style.letterSpacing, { fontSize: font.size, ch: chPx(font) });
  if (style.textTransform != null) font.textTransform = style.textTransform;
  if (style.whiteSpace != null) font.whiteSpace = style.whiteSpace;
  return { style, font, classes };
}

function boxModel(style, font, vars, parentContent) {
  const ctx = { fontSize: font.size, ch: chPx(font), percentBase: parentContent, vars };
  const len = (v) => (v == null ? 0 : evalLength(v, ctx));
  const borderNone = style.borderStyle === 'none' || style.borderStyle === 'hidden';
  return {
    ctx,
    padL: len(style.paddingLeft),
    padR: len(style.paddingRight),
    borderL: borderNone ? 0 : len(style.borderLeftWidth),
    borderR: borderNone ? 0 : len(style.borderRightWidth),
    marginL: len(style.marginLeft),
    marginR: len(style.marginRight),
    width: style.width == null || style.width === 'auto' ? null : len(style.width),
    minWidth: style.minWidth == null || style.minWidth === 'auto' ? null : len(style.minWidth),
    maxWidth: style.maxWidth == null || style.maxWidth === 'none' ? null : len(style.maxWidth),
  };
}

/** A block-level box (or a stretched item of a column flex container) inside a parent content box. */
function blockBox(node, env, parentContent, parentStyle) {
  const { style, font } = computeStyle(node, { ...env, parentFont: env.font });
  if (style.display === 'none') throw new Error(`watchlist-layout: the ${node.role} (line ${node.line}) is display: none`);
  if (parentStyle && (parentStyle.display === 'flex' || parentStyle.display === 'inline-flex')) {
    if (parentStyle.flexDirection !== 'column') throw new Error(`watchlist-layout: the ${node.role} sits in a row flex container, which only the symbol cell model covers`);
    const align = style.alignSelf && style.alignSelf !== 'auto' ? style.alignSelf : parentStyle.alignItems;
    if (align && align !== 'stretch' && align !== 'normal') {
      throw new Error(`watchlist-layout: the ${node.role} (line ${node.line}) is not stretched across its column flex parent (align ${align})`);
    }
  }
  const b = boxModel(style, font, env.vars, parentContent);
  let borderBox = b.width ?? parentContent - b.marginL - b.marginR;
  if (b.maxWidth != null) borderBox = Math.min(borderBox, b.maxWidth);
  if (b.minWidth != null) borderBox = Math.max(borderBox, b.minWidth);
  borderBox = Math.max(borderBox, b.padL + b.padR + b.borderL + b.borderR);
  const content = borderBox - b.padL - b.padR - b.borderL - b.borderR;
  return { node, style, font, ...b, borderBox, content, x: b.marginL, contentX: b.marginL + b.borderL + b.padL };
}

function pushContainer(env, box) {
  if (box.style.containerName == null) return env;
  return { ...env, containers: [...env.containers, { name: box.style.containerName, width: box.content }] };
}

// ------------------------------------------------------------------------------------- grid

function splitTracks(template) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const c of template.trim()) {
    if (c === '(') depth += 1;
    if (c === ')') depth -= 1;
    if (/\s/.test(c) && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur) out.push(cur);
  const expanded = [];
  for (const t of out) {
    const rep = /^repeat\(\s*(\d+)\s*,(.+)\)$/.exec(t);
    if (rep) for (let i = 0; i < Number(rep[1]); i++) expanded.push(...splitTracks(rep[2]));
    else expanded.push(t);
  }
  return expanded;
}

/**
 * Sizes grid columns. ctx = {fontSize, ch, vars, percentBase}, where percentBase is the grid's
 * content-box width. Returns {tracks: [px], gap, minContent}.
 */
export function sizeGridColumns(template, gapCss, ctx) {
  if (!template || template === 'none') throw new Error('watchlist-layout: grid without grid-template-columns is not modelled');
  const content = ctx.percentBase;
  const gap = gapCss == null ? 0 : evalLength(gapCss, ctx);
  const tracks = splitTracks(template).map((t) => {
    const intrinsic = /^(auto|min-content|max-content|fit-content\(.*\))$/;
    const mm = /^minmax\((.+)\)$/.exec(t);
    if (mm) {
      const args = splitTopLevel(mm[1], ',');
      if (args.length !== 2) throw new Error(`watchlist-layout: bad track ${t}`);
      const [minArg, maxArg] = args;
      if (intrinsic.test(minArg)) throw new Error(`watchlist-layout: intrinsic track minimum in ${t} is not modelled`);
      const fr = /^(\d*\.?\d+)fr$/.exec(maxArg);
      const min = evalLength(minArg, ctx);
      if (fr) return { flex: Number(fr[1]), base: min };
      if (intrinsic.test(maxArg)) throw new Error(`watchlist-layout: intrinsic track maximum in ${t} is not modelled`);
      return { flex: 0, base: Math.max(min, evalLength(maxArg, ctx)) };
    }
    if (/^(\d*\.?\d+)fr$/.test(t)) throw new Error(`watchlist-layout: track ${t} has an auto minimum (intrinsic), which is not modelled; use minmax(0,${t})`);
    if (intrinsic.test(t)) throw new Error(`watchlist-layout: intrinsic track ${t} is not modelled`);
    return { flex: 0, base: evalLength(t, ctx) };
  });
  const gaps = gap * Math.max(0, tracks.length - 1);
  const sizes = tracks.map((t) => t.base);
  const flexible = tracks.map((t) => t.flex > 0);
  const free = content - gaps - sizes.reduce((s, v) => s + v, 0);
  if (free > 0 && flexible.some(Boolean)) {
    // CSS Grid 1 section 12.7.1 "find the size of an fr".
    const inflexible = flexible.map((f) => !f);
    for (;;) {
      const leftover = content - gaps - tracks.reduce((s, t, i) => s + (inflexible[i] ? sizes[i] : 0), 0);
      const flexSum = Math.max(1, tracks.reduce((s, t, i) => s + (inflexible[i] ? 0 : t.flex), 0));
      const fr = leftover / flexSum;
      let changed = false;
      tracks.forEach((t, i) => {
        if (!inflexible[i] && t.base > fr * t.flex) {
          inflexible[i] = true;
          changed = true;
        }
      });
      if (!changed) {
        tracks.forEach((t, i) => {
          if (!inflexible[i]) sizes[i] = Math.max(t.base, fr * t.flex);
        });
        break;
      }
    }
  }
  return { tracks: sizes, gap, minContent: tracks.reduce((s, t) => s + t.base, 0) + gaps };
}

function gridBox(box) {
  if (box.style.display !== 'grid' && box.style.display !== 'inline-grid') {
    throw new Error(`watchlist-layout: the ${box.node.role} (line ${box.node.line}) is not a grid container`);
  }
  const g = sizeGridColumns(box.style.gridTemplateColumns, box.style.columnGap, { ...box.ctx, percentBase: box.content });
  const columns = [];
  let x = box.contentX;
  for (const w of g.tracks) {
    columns.push({ x, width: w });
    x += w + g.gap;
  }
  return { ...g, columns };
}

function checkGridItem(item, role) {
  const s = item.style;
  if (s.display === 'none') throw new Error(`watchlist-layout: grid item ${role} is display: none, which shifts auto-placement`);
  if (s.width != null && s.width !== 'auto') throw new Error(`watchlist-layout: grid item ${role} has a width, which the model does not cover (grid items stretch)`);
  if (s.marginLeft != null || s.marginRight != null) throw new Error(`watchlist-layout: grid item ${role} has horizontal margins, which the model does not cover`);
}

// ------------------------------------------------------------------------------------- flex

const clamp = (v, lo, hi) => Math.min(hi ?? Infinity, Math.max(lo ?? 0, v));

/**
 * CSS Flexbox 1 section 9.7 on one line. items: [{base, extra, min, max, grow, shrink}] with
 * content-box sizes; extra = padding + border + margins. Returns {sizes, overflow}.
 */
export function resolveFlexLine(available, gap, items) {
  const n = items.length;
  if (!n) return { sizes: [], overflow: 0 };
  const gaps = gap * (n - 1);
  const hyp = items.map((it) => clamp(it.base, it.min, it.max));
  const used = items.reduce((s, it, i) => s + hyp[i] + it.extra, 0) + gaps;
  const growing = used < available;
  const factor = (it) => (growing ? it.grow : it.shrink);
  const target = hyp.slice();
  const frozen = items.map((it, i) => factor(it) === 0 || (growing && it.base > hyp[i]) || (!growing && it.base < hyp[i]));
  const outer = () => items.reduce((s, it, i) => s + it.extra + (frozen[i] ? target[i] : it.base), 0) + gaps;
  const initialFree = available - outer();
  for (let guard = 0; guard < 64 && !frozen.every(Boolean); guard++) {
    let free = available - outer();
    const factorSum = items.reduce((s, it, i) => s + (frozen[i] ? 0 : factor(it)), 0);
    if (factorSum < 1) {
      const alt = initialFree * factorSum;
      if (Math.abs(alt) < Math.abs(free)) free = alt;
    }
    if ((growing && free > 0) || (!growing && free < 0)) {
      if (growing) {
        items.forEach((it, i) => {
          if (!frozen[i]) target[i] = it.base + (free * it.grow) / factorSum;
        });
      } else {
        const scaledSum = items.reduce((s, it, i) => s + (frozen[i] ? 0 : it.shrink * it.base), 0);
        items.forEach((it, i) => {
          if (!frozen[i]) target[i] = scaledSum > 0 ? it.base - (Math.abs(free) * it.shrink * it.base) / scaledSum : it.base;
        });
      }
    } else {
      items.forEach((it, i) => {
        if (!frozen[i]) target[i] = it.base;
      });
    }
    let total = 0;
    const violation = items.map((it, i) => {
      if (frozen[i]) return 0;
      const c = clamp(target[i], it.min, it.max);
      const d = c - target[i];
      target[i] = c;
      total += d;
      return d;
    });
    if (Math.abs(total) < 1e-9) items.forEach((_, i) => (frozen[i] = true));
    else items.forEach((_, i) => {
      if (!frozen[i] && (total > 0 ? violation[i] > 0 : violation[i] < 0)) frozen[i] = true;
    });
  }
  const total = items.reduce((s, it, i) => s + it.extra + target[i], 0) + gaps;
  return { sizes: target, overflow: Math.max(0, total - available) };
}

/**
 * Line breaking of a multi-line flex container (CSS Flexbox 1 section 9.3 step 5): items are
 * collected into a line until the next item's outer hypothetical main size (flex base size clamped
 * by min/max, plus padding, border and margins) no longer fits; the first item of a line always
 * goes on it. items: [{base, extra, min, max}]. Returns the line index of each item.
 */
export function breakFlexLines(available, gap, items) {
  const lineOf = [];
  let line = 0;
  let used = 0;
  let count = 0;
  for (const it of items) {
    const outer = clamp(it.base, it.min, it.max) + it.extra;
    if (count > 0 && used + gap + outer > available + LAYOUT_EPSILON) {
      line += 1;
      used = 0;
      count = 0;
    }
    used += (count > 0 ? gap : 0) + outer;
    count += 1;
    lineOf.push(line);
  }
  return lineOf;
}

/**
 * The wrap box of task 16.3 (design section 13): a row flex container with flex-wrap: wrap, a fixed
 * height, overflow hidden, align-content: start and a row gap at least as tall as the box. Lines
 * after the first then start at or below the box's bottom edge and are clipped, so an item is
 * visible exactly when it is on the first line. The first line is sized with the flexbox shrink
 * loop, so a first item wider than the box shrinks to it (and truncates when it has `truncate`).
 * Any other wrap-box shape throws, because the model does not lay out more than one visible line.
 */
function layoutWrapBox(box, wrapNodes, env, textOf, vars) {
  const s = box.style;
  const where = `wrap box (line ${box.node.line})`;
  if (s.flexDirection === 'column') throw new Error(`watchlist-layout: the ${where} is a column flex container, which is not modelled`);
  if (s.flexWrap !== 'wrap') throw new Error(`watchlist-layout: the ${where} needs flex-wrap: wrap`);
  if (s.overflowX !== 'hidden' && s.overflowX !== 'clip') throw new Error(`watchlist-layout: the ${where} needs overflow hidden, or wrapped items would paint`);
  if (s.height == null || /%/.test(String(s.height))) throw new Error(`watchlist-layout: the ${where} needs a fixed height`);
  if (s.alignContent !== 'start' && s.alignContent !== 'flex-start') throw new Error(`watchlist-layout: the ${where} needs content-start, so the first line sits at the top`);
  const lenCtx = { fontSize: box.font.size, ch: chPx(box.font), vars };
  const height = evalLength(s.height, lenCtx);
  const rowGap = s.rowGap == null ? 0 : evalLength(s.rowGap, lenCtx);
  if (!(rowGap + LAYOUT_EPSILON >= height)) {
    throw new Error(`watchlist-layout: the ${where} has a row gap of ${rowGap} px below its ${height} px height, so a second line could show`);
  }
  if (box.boxExtra > 0) throw new Error(`watchlist-layout: padding or border on the ${where} is not modelled`);
  const width = box.size;
  const items = wrapNodes.map((it) => flexItem(it, env, width, textOf(it), null));
  const shown = items.filter((it) => it.visible);
  const gap = s.columnGap == null ? 0 : evalLength(s.columnGap, lenCtx);
  const lines = breakFlexLines(width, gap, shown);
  const first = shown.filter((_, i) => lines[i] === 0);
  const flex = resolveFlexLine(width, gap, first);
  const byRole = {};
  first.forEach((it, i) => (byRole[it.node.role] = { ...it, size: flex.sizes[i] }));
  const lineOf = {};
  shown.forEach((it, i) => (lineOf[it.node.role] = lines[i]));
  items.forEach((it) => {
    if (!it.visible) lineOf[it.node.role] = -1;
  });
  return { width, height, rowGap, items, byRole, lineOf, overflow: flex.overflow };
}

/** Visible text of a clipped single line (CSS Overflow 3 text-overflow). */
export function visibleText(text, width, font, ellipsis) {
  const full = measureText(text, font);
  if (full <= width + LAYOUT_EPSILON) return { text, state: 'full' };
  const chars = [...text];
  const first = measureText(chars[0] ?? '', font);
  if (!ellipsis) {
    let k = 0;
    while (k < chars.length && measureText(chars.slice(0, k + 1).join(''), font) <= width + LAYOUT_EPSILON) k += 1;
    return k === 0 ? { text: chars[0] ?? '', state: 'first-glyph-clipped' } : { text: chars.slice(0, k).join(''), state: 'clipped' };
  }
  if (first > width + LAYOUT_EPSILON) return { text: chars[0], state: 'first-glyph-clipped' };
  const ell = measureText('…', font);
  let k = 1;
  while (k < chars.length && measureText(chars.slice(0, k + 1).join(''), font) + ell <= width + LAYOUT_EPSILON) k += 1;
  const shown = chars.slice(0, k).join('');
  return { text: `${shown}…`, state: measureText(shown, font) + ell <= width + LAYOUT_EPSILON ? 'ellipsis' : 'ellipsis-clipped' };
}

function textMinContent(text, font) {
  if (font.whiteSpace === 'nowrap' || font.whiteSpace === 'pre') return measureText(text, font);
  return Math.max(0, ...String(text).split(/\s+/).map((w) => measureText(w, font)));
}

function flexItem(node, env, containerContent, text, fixedWidth) {
  const { style, font } = node.parts.length || node.className != null ? computeStyle(node, { ...env, parentFont: env.font }) : { style: {}, font: env.font };
  if (fixedWidth != null) {
    style.width = `${fixedWidth}px`;
    style.flexShrink = 0;
  }
  const visible = style.display !== 'none';
  const b = boxModel(style, font, env.vars, containerContent);
  const extra = b.padL + b.padR + b.borderL + b.borderR + b.marginL + b.marginR;
  const boxExtra = b.padL + b.padR + b.borderL + b.borderR;
  const textWidth = text == null ? null : measureText(text, font);
  let base;
  if (style.flexBasis != null && style.flexBasis !== 'auto') base = Math.max(0, evalLength(style.flexBasis, b.ctx) - boxExtra);
  else if (b.width != null) base = Math.max(0, b.width - boxExtra);
  else if (textWidth != null) base = textWidth;
  else throw new Error(`watchlist-layout: the ${node.role} has neither a width nor text, so its flex base size is unknown`);
  const shrink = style.flexShrink ?? 1;
  const grow = style.flexGrow ?? 0;
  const scroll = style.overflowX != null && style.overflowX !== 'visible';
  let min;
  if (b.minWidth != null) min = Math.max(0, b.minWidth - boxExtra);
  else if (scroll) min = 0;
  else if (textWidth != null) {
    const contentMin = textMinContent(text, font);
    min = b.width != null ? Math.min(Math.max(0, b.width - boxExtra), contentMin) : contentMin;
  } else if (shrink === 0) min = 0;
  else throw new Error(`watchlist-layout: the content-based minimum width of the ${node.role} is not modelled (add min-w-0 or shrink-0)`);
  const max = b.maxWidth != null ? Math.max(0, b.maxWidth - boxExtra) : null;
  const blockified = { inline: 'block', 'inline-block': 'block', 'inline-flex': 'flex', 'inline-grid': 'grid' }[style.display] ?? style.display ?? 'block';
  const ellipsis = style.textOverflow === 'ellipsis' && scroll && blockified === 'block';
  return { node, style, font, visible, base, extra, boxExtra, min, max, grow, shrink, textWidth, ellipsis };
}

// ---------------------------------------------------------------------------------- the model

/**
 * Lays the watchlist out for one panel width.
 * opts:
 *   panelWidth   Vela panel width in px (250-420, default 304).
 *   panelBorder  horizontal border of the Vela panel in px (default 2); rootWidth = panelWidth - panelBorder.
 *   vars         CSS custom properties visible to the root, e.g. {'--wl-price-w': 'calc(8ch + 2px)'}.
 *   rows         [{ticker, tag, price?, chg?, active?}] (price and chg are display strings).
 *   conditions   className conditions by source text (row `active` sets 'isActive').
 *   baseFont     inherited font {size, weight} (default PANEL_FONT, Vela's 13px).
 *   classes      a readWatchlistClasses() result (default: read the live TSX).
 */
export function layoutWatchlist(opts = {}) {
  const {
    panelWidth = PANEL_WIDTHS.default,
    panelBorder = PANEL_BORDER_PX,
    vars = {},
    rows = [],
    conditions = {},
    baseFont = PANEL_FONT,
    classes = readWatchlistClasses(),
  } = opts;
  const rootWidth = panelWidth - panelBorder;
  const env = { conditions, containers: [], font: { letterSpacing: 0, textTransform: 'none', whiteSpace: 'normal', ...baseFont }, vars };

  const root = blockBox(classes.root, env, rootWidth, null);
  const rootEnv = pushContainer({ ...env, font: root.font }, root);

  const header = blockBox(classes.header, rootEnv, root.content, root.style);
  const headerGrid = gridBox(header);
  const headerEnv = pushContainer({ ...rootEnv, font: header.font }, header);
  if (classes.headerItems.length !== headerGrid.tracks.length) {
    throw new Error(`watchlist-layout: the header has ${classes.headerItems.length} items for ${headerGrid.tracks.length} columns`);
  }
  classes.headerItems.forEach((it, i) => checkGridItem(computeStyle(it, { ...headerEnv, parentFont: headerEnv.font }), `header item ${i + 1}`));

  const scroll = blockBox(classes.scroll, rootEnv, root.content, root.style);
  const scrollEnv = pushContainer({ ...rootEnv, font: scroll.font }, scroll);
  // x positions are measured from the root's left border edge.
  const rootInset = root.borderL + root.padL;
  const rowsOrigin = rootInset + scroll.contentX;

  // Radix ScrollArea: viewport (100% of the ScrollArea) > `display: table; min-width: 100%`
  // wrapper > ScrollArea content. The table is as wide as the viewport unless the rows'
  // min-content is wider (fr tracks count 0 there), in which case it grows to that width.
  let tableWidth = scroll.content;
  let pass = layoutRowsAt(classes, scrollEnv, rows, conditions, vars, tableWidth, rowsOrigin);
  const rowsMin = Math.max(0, ...pass.rows.map((r) => r.minContent)) + (tableWidth - pass.rowsBox.content);
  if (rowsMin > tableWidth + LAYOUT_EPSILON) {
    tableWidth = rowsMin;
    pass = layoutRowsAt(classes, scrollEnv, rows, conditions, vars, tableWidth, rowsOrigin);
  }

  return {
    panelWidth,
    rootWidth,
    containers: Object.fromEntries(rootEnv.containers.map((c) => [c.name, c.width])),
    header: {
      width: header.borderBox,
      contentWidth: header.content,
      ch: header.ctx.ch,
      tracks: headerGrid.tracks,
      columns: headerGrid.columns.map((c) => ({ x: rootInset + c.x, width: c.width })),
    },
    scrollTableWidth: tableWidth,
    rowsBoxWidth: pass.rowsBox.borderBox,
    rows: pass.rows,
  };
}

function layoutRowsAt(classes, scrollEnv, rows, conditions, vars, tableWidth, origin) {
  const content = blockBox(classes.scrollContent, scrollEnv, tableWidth, null);
  let e = pushContainer({ ...scrollEnv, font: content.font }, content);
  const section = blockBox(classes.section, e, content.content, content.style);
  e = pushContainer({ ...e, font: section.font }, section);
  const rowsBox = blockBox(classes.rowsBox, e, section.content, section.style);
  e = pushContainer({ ...e, font: rowsBox.font }, rowsBox);
  const chain = { rowsBox, env: e, offset: origin + content.contentX + section.contentX + rowsBox.contentX };

  const rowOut = rows.map((r) => {
    const rowEnv = { ...chain.env, conditions: { isActive: !!r.active, ...conditions } };
    const row = blockBox(classes.row, rowEnv, chain.rowsBox.content, chain.rowsBox.style);
    const grid = gridBox(row);
    const cellEnv = pushContainer({ ...rowEnv, font: row.font }, row);
    const symbolStyle = computeStyle(classes.cells.symbol, { ...cellEnv, parentFont: cellEnv.font });
    const priceStyle = computeStyle(classes.cells.price, { ...cellEnv, parentFont: cellEnv.font });
    const chgStyle = computeStyle(classes.cells.chg, { ...cellEnv, parentFont: cellEnv.font });
    checkGridItem(symbolStyle, 'symbol cell');
    checkGridItem(priceStyle, 'price cell');
    checkGridItem(chgStyle, 'chg cell');
    const [symbolCol, priceCol, chgCol] = grid.tracks;
    if (grid.tracks.length !== 3) throw new Error(`watchlist-layout: the row grid has ${grid.tracks.length} columns, expected 3`);

    // Symbol cell: a row flex container that fills column 1.
    const sc = symbolStyle.style;
    if (sc.display !== 'flex' && sc.display !== 'inline-flex') throw new Error('watchlist-layout: the symbol cell is not a flex container');
    if (sc.flexDirection === 'column' || (sc.flexWrap && sc.flexWrap !== 'nowrap')) throw new Error('watchlist-layout: only a single-line row flex symbol cell is modelled');
    const scBox = boxModel(sc, symbolStyle.font, vars, symbolCol);
    const cellContent = symbolCol - scBox.padL - scBox.padR - scBox.borderL - scBox.borderR;
    const flexEnv = pushContainer({ ...cellEnv, font: symbolStyle.font }, { style: sc, content: cellContent });
    const textOf = (it) => (it.role === 'ticker' ? r.ticker : it.role === 'tag' ? r.tag : null);
    // Direct flex items of the symbol cell: flag, logo and either the ticker and tag (unfixed) or
    // the wrap box (task 16.3), which has a flex basis and no text of its own.
    const cellNodes = classes.wrap
      ? [...classes.symbolItems.filter((it) => !it.inWrap && it.role !== 'ticker' && it.role !== 'tag'), classes.wrap]
      : classes.symbolItems;
    const cellOrder = classes.wrap ? [...cellNodes].sort((a, b) => a.line - b.line) : cellNodes;
    const items = cellOrder.map((it) => {
      if (it.role === 'logo') return flexItem(it, flexEnv, cellContent, null, it.size);
      return flexItem(it, flexEnv, cellContent, textOf(it), null);
    });
    const shown = items.filter((it) => it.visible);
    const gap = sc.columnGap == null ? 0 : evalLength(sc.columnGap, scBox.ctx);
    const flex = resolveFlexLine(cellContent, gap, shown);
    const byRole = {};
    shown.forEach((it, i) => (byRole[it.node.role] = { ...it, size: flex.sizes[i] }));
    let wrapOut = null;
    let tagItem = items.find((it) => it.node.role === 'tag');
    if (classes.wrap) {
      const box = byRole['wrap box'];
      if (!box) throw new Error('watchlist-layout: the wrap box is display: none');
      wrapOut = layoutWrapBox(box, classes.symbolItems.filter((it) => it.inWrap), { ...flexEnv, font: box.font }, textOf, vars);
      Object.assign(byRole, wrapOut.byRole);
      tagItem = wrapOut.items.find((it) => it.node.role === 'tag');
    }
    const ticker = byRole.ticker;
    const tag = byRole.tag;
    if (!ticker) throw new Error('watchlist-layout: the ticker is display: none or wrapped out of sight');
    const tickerClipped = ticker.textWidth > ticker.size + LAYOUT_EPSILON;
    const tickerVis = visibleText(r.ticker, ticker.size, ticker.font, ticker.ellipsis);
    const tagFull = tagItem.textWidth + tagItem.boxExtra;
    const tagWidth = tag ? tag.size + tag.boxExtra : 0;
    const tagClipped = tag ? tag.textWidth > tag.size + LAYOUT_EPSILON : false;

    const measure = (text, font) => (text == null ? null : measureText(text, font));
    const priceContent = measure(r.price ?? null, priceStyle.font);
    const chgContent = measure(r.chg ?? null, chgStyle.font);
    const x0 = chain.offset;
    return {
      ticker: r.ticker,
      tag: r.tag,
      active: !!r.active,
      rowWidth: row.borderBox,
      rowContent: row.content,
      ch: row.ctx.ch,
      tracks: grid.tracks,
      columns: grid.columns.map((c) => ({ x: x0 + c.x, width: c.width })),
      symbolCol,
      symbolGap: gap,
      flagWidth: byRole.flag ? byRole.flag.size + byRole.flag.boxExtra : 0,
      logoWidth: byRole.logo ? byRole.logo.size + byRole.logo.boxExtra : 0,
      tickerWidth: ticker.size,
      tickerContent: ticker.textWidth,
      tickerClipped,
      tickerEllipsis: ticker.ellipsis,
      tickerVisible: tickerVis.text,
      tickerVisibleState: tickerVis.state,
      tagVisible: !!tag,
      tagTextWidth: tagItem.textWidth,
      tagFullWidth: tagFull,
      tagWidth,
      tagClipped,
      // Wrap box (task 16.3): its width, and whether the tag sits on a clipped later line.
      wrapBoxWidth: wrapOut ? wrapOut.width : null,
      tagWrapped: wrapOut ? wrapOut.lineOf.tag > 0 : false,
      symbolOverflow: flex.overflow + (wrapOut ? wrapOut.overflow : 0),
      priceCol,
      priceContent,
      priceOverflow: priceContent == null ? null : priceContent > priceCol + LAYOUT_EPSILON,
      chgCol,
      chgContent,
      chgOverflow: chgContent == null ? null : chgContent > chgCol + LAYOUT_EPSILON,
      minContent: grid.minContent + row.padL + row.padR + row.borderL + row.borderR,
    };
  });
  return { rowsBox, rows: rowOut };
}
