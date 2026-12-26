import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {fakeElement, fakePrevSibling, fakeQuerySelector, jsxReadTag} from './helpers/jsx-fake-dom.mjs';
import {layoutWatchlist} from './helpers/watchlist-layout.mjs';

function loadIcons(extraWindow = {}) {
  const styles = [];
  const doc = Object.assign(new EventTarget(), {
    readyState: 'complete',
    head: { appendChild(el) { styles.push(el); } },
    documentElement: { appendChild(el) { styles.push(el); } },
    body: null,
    getElementById: id => styles.find(s => s.id === id) || null,
    createElement: tag => ({ tag, id: '', textContent: '' }),
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const window = Object.assign(new EventTarget(), extraWindow);
  const src = readFileSync(new URL('../macos/symbol-icons.js', import.meta.url), 'utf8');
  vm.runInNewContext(src, {
    window,
    document: doc,
    requestAnimationFrame: cb => { cb(); return 1; },
    setInterval: () => 1,
    MutationObserver: class { observe() {} },
    encodeURIComponent,
  });
  return { icons: window.__ncSymbolIcons, styles };
}

test('symbol-icons builds self-contained SVG data URIs with baked-in backgrounds across all asset classes', () => {
  const { icons } = loadIcons();
  const cases = [
    ['FXCM:XAUUSD', 'F59E0B'],
    ['FXCM:XAGUSD', '94A3B8'],
    ['FXCM:EURUSD', '003399'],
    ['FXCM:GBPUSD', 'C8102E'],
    ['FXCM:USDJPY', 'BC002D'],
    ['FXCM:USDCNH', 'DE2910'],
    ['FXCM:USDINR', 'FF9933'],
    ['FXCM:ZINCSPOT', '38BDF8'],
    ['FXCM:USOIL', 'F59E0B'],
    ['FXCM:UKOIL', '38BDF8'],
    ['FXCM:NGAS', '38BDF8'],
    ['FXCM:BTCUSD', 'F7931A'],
    ['FXCM:ETHUSD', '627EEA'],
    ['FXCM:SOLUSD', '00FFA3'],
    ['FXCM:XRPUSD', '111827'],
    ['FXCM:NAS100', '1D4ED8'],
    ['FXCM:SPX500', 'DC2626'],
    ['FXCM:GER30', 'DD0000'],
    ['FXCM:USDOLLAR', '047857'],
    ['FXCM:VOLX', 'F97316'],
    ['FXCM:AAPL.US', '111827'],
    ['FXCM:NVDA.US', '76B900'],
    ['INDIA:RELIANCE', '1D4ED8'],
    ['INDIA:BANKNIFTY', 'FF9933'],
    ['BINANCE:HYPEUSDT', '97FCE4'],
    ['FXCM:UNKNOWN.UK', 'C8102E'],
  ];
  for (const [sym, expectedColor] of cases) {
    const uri = icons.getDataUri(sym);
    assert.ok(uri.startsWith('data:image/svg+xml;charset=utf-8,'), `bad uri for ${sym}`);
    const svg = decodeURIComponent(uri.slice('data:image/svg+xml;charset=utf-8,'.length));
    assert.ok(svg.includes('<svg') && svg.includes('</svg>'), `invalid svg for ${sym}`);
    assert.ok(svg.toUpperCase().includes(expectedColor), `missing ${expectedColor} in ${sym}`);
    assert.equal(svg.includes('__ID__'), false, `unreplaced id placeholder in ${sym}`);
  }
  assert.equal(icons.getIconEntry('FXCM:EURUSD').square, true);
  assert.equal(icons.getIconEntry('FXCM:XAUUSD').square, false);
});

test('applyAvatar injects bulletproof CSS variable background-image without mutating children', () => {
  const { icons, styles } = loadIcons();
  const classes = new Set();
  const props = new Map();
  const avatar = {
    dataset: {},
    classList: { add: c => classes.add(c), contains: c => classes.has(c) },
    style: {
      width: '',
      setProperty: (k, v, p) => props.set(k, [v, p]),
      getPropertyValue: k => props.get(k)?.[0] || '',
    },
    innerHTML: '<span>legacy</span>',
  };
  assert.equal(icons.applyAvatar(avatar, 'FXCM:XAUUSD'), true);
  assert.ok(classes.has('nc-sym-logo'));
  assert.equal(avatar.dataset.ncSymIcon, 'XAUUSD');
  assert.equal(avatar.dataset.ncSymShape, 'rd');
  assert.equal(props.get('width')[0], '18px');
  assert.equal(props.get('width')[1], 'important');
  assert.ok(props.get('--nc-sym-url')[0].startsWith('url("data:image/svg+xml;charset=utf-8,'));
  // Original React child node is untouched (hidden by CSS only).
  assert.equal(avatar.innerHTML, '<span>legacy</span>');
  assert.ok(styles.some(s => s.id === 'nc-symbol-icons-style'));
});

test('scanSurface reads the real ticker span in Symbol Search rows, not the hidden badge fallback span', () => {
  const applied = [];
  const badge = {
    dataset: {},
    classList: { add() {}, contains: () => false },
    style: { width: '32px', setProperty() {}, getPropertyValue: () => '' },
  };
  const realTicker = { textContent: 'XRPUSDT' };
  const btn = {
    querySelector: sel => sel === ':scope > div span.font-mono' ? realTicker
      : sel === 'span.font-mono' ? { textContent: 'XR' }
      : sel === ':scope > span[aria-hidden="true"]' ? badge
      : null,
  };
  const dlg = { querySelectorAll: () => [btn] };
  const input = { closest: () => dlg };
  const styles = [];
  const doc = Object.assign(new EventTarget(), {
    readyState: 'complete',
    head: { appendChild: el => styles.push(el) },
    documentElement: { appendChild: el => styles.push(el) },
    body: null,
    getElementById: id => styles.find(s => s.id === id) || null,
    createElement: tag => ({ tag, id: '', textContent: '' }),
    querySelector: sel => sel.startsWith('input[') ? input : null,
    querySelectorAll: () => [],
  });
  const window = Object.assign(new EventTarget(), {});
  vm.runInNewContext(readFileSync(new URL('../macos/symbol-icons.js', import.meta.url), 'utf8'), {
    window,
    document: doc,
    requestAnimationFrame: cb => { cb(); return 1; },
    setInterval: () => 1,
    MutationObserver: class { observe() {} },
    encodeURIComponent,
  });
  window.__ncSymbolIcons.scanSurface();
  assert.equal(badge.dataset.ncSymIcon, 'XRPUSDT');
  applied.push(badge.dataset.ncSymIcon);
  assert.deepEqual(applied, ['XRPUSDT']);
});

// Task 16.5 (Requirements 2.12, 3.9). The watchlist symbol cell is now flag button -> SymbolLogoBadge
// (<span> root) -> wrap box <div> holding the ticker span and the tag span. Whether the tag shows on
// the first line or wraps to the clipped second line is pure CSS (flex-wrap + h-[18px] +
// overflow-hidden), so the DOM is the same in both states and the tag span is always present. The row
// is rebuilt from the JSX with helpers/jsx-fake-dom.mjs (the same reader Property 16 uses), and the
// real scanSurface() from symbol-icons.js runs over it in vm.
function fakeDomNode(el) {
  const attrs = new Map();
  const classes = new Set();
  Object.assign(el, {
    dataset: {},
    classList: { add: c => classes.add(c), contains: c => classes.has(c) },
    style: { width: '', setProperty: (k, v) => attrs.set(k, v), getPropertyValue: k => attrs.get(k) || '' },
    querySelector: sel => fakeQuerySelector(el, sel),
  });
  el.children.forEach(fakeDomNode);
  return el;
}
const classOf = el => String(el.attrs.get('className') ?? '');

test('watchlist rows from the current markup answer `button[data-flag] + span` with the logo span, tag shown or wrapped', () => {
  const tsx = readFileSync(new URL('../../src/components/WatchlistPanel.tsx', import.meta.url), 'utf8');
  const iconsSrc = readFileSync(new URL('../macos/symbol-icons.js', import.meta.url), 'utf8');
  const SELECTOR = 'button[data-flag] + span';
  assert.ok(iconsSrc.includes(`row.querySelector('${SELECTOR}')`), `symbol-icons.js still finds the watchlist badge with ${SELECTOR}`);

  // SymbolLogoBadge renders a <span> root in every branch.
  const lib = readFileSync(new URL('../../src/lib/symbol-icons.tsx', import.meta.url), 'utf8');
  const fnAt = lib.indexOf('export function SymbolLogoBadge(');
  assert.ok(fnAt >= 0, 'SymbolLogoBadge is present');
  const nextFn = lib.indexOf('\nexport ', fnAt + 1);
  const roots = [...lib.slice(fnAt, nextFn < 0 ? undefined : nextFn).matchAll(/return\s*\(?\s*(<\w+|[^\s(;]+)/g)].map(m => m[1]);
  assert.deepEqual([...new Set(roots)], ['<span'], `SymbolLogoBadge roots: ${roots.join(', ')}`);

  const buildRow = () => {
    const rowTag = jsxReadTag(tsx, tsx.lastIndexOf('<div', tsx.indexOf('data-symbol={it.symbol}')));
    assert.ok(rowTag.attrs.has('data-symbol'), 'the row element carries data-symbol');
    const row = fakeDomNode(fakeElement(tsx, rowTag, { SymbolLogoBadge: 'span' }));
    const flat = [];
    (function walk(el) { flat.push(el); el.children.forEach(walk); })(row);
    const flag = flat.find(el => el.tagName === 'button' && el.attrs.has('data-flag'));
    const logo = flat.find(el => el.component === 'SymbolLogoBadge');
    const wrap = flat.find(el => el.tagName === 'div' && /\bflex-wrap\b/.test(classOf(el)));
    assert.ok(flag && logo && wrap, 'the row holds the flag button, SymbolLogoBadge and the wrap box');
    assert.equal(fakePrevSibling(logo), flag, 'the logo span directly follows the flag button');
    assert.equal(fakePrevSibling(wrap), logo, 'the wrap box follows the logo span');
    const [ticker, tag] = wrap.children;
    assert.equal(wrap.children.length, 2, 'the wrap box holds the ticker and the tag');
    assert.ok(ticker.tagName === 'span' && /\btruncate\b/.test(classOf(ticker)), 'the ticker span is first');
    assert.ok(tag.tagName === 'span' && /\bshrink-0\b/.test(classOf(tag)), 'the tag span is second');
    assert.doesNotMatch(classOf(tag), /(^|[\s:])hidden\b/, 'the tag is never removed by a hidden class; wrapping is CSS only');
    return { row, logo, ticker, tag };
  };

  // Pick one row state where the tag is visible and one where it wraps, from the layout model.
  const vars = { '--wl-price-w': 'calc(8ch + 2px)', '--wl-chg-w': 'calc(7ch + 2px)' };
  const candidates = ['XAUUSD', 'USOIL', 'USDOLLAR', 'AAPL.US', 'ZINCSPOT', 'BANKNIFTY'];
  const states = new Map();
  for (const panelWidth of [250, 304, 420]) {
    const out = layoutWatchlist({
      panelWidth, vars,
      rows: candidates.map(ticker => ({ ticker, tag: ticker === 'BANKNIFTY' ? 'INDIA' : 'FXCM', price: '2650.12', chg: '+0.12%' })),
    });
    out.rows.forEach((r, i) => {
      const state = r.tagVisible && !r.tagWrapped ? 'shown' : r.tagWrapped ? 'wrapped' : null;
      if (state && !states.has(state)) states.set(state, { symbol: `FXCM:${candidates[i]}`, ticker: candidates[i], panelWidth });
    });
  }
  assert.deepEqual([...states.keys()].sort(), ['shown', 'wrapped'], 'the layout model gives a shown and a wrapped tag case');

  for (const [state, c] of states) {
    const { row, logo, ticker, tag } = buildRow();
    const hit = row.querySelector(SELECTOR);
    assert.equal(hit, logo, `${state} (${c.ticker} at ${c.panelWidth}px): ${SELECTOR} answers the SymbolLogoBadge span`);
    assert.notEqual(hit, ticker);
    assert.notEqual(hit, tag);

    // The real scanSurface() over the fake row: only the logo span gets the icon.
    row.getAttribute = name => (name === 'data-symbol' ? c.symbol : null);
    const styles = [];
    const doc = Object.assign(new EventTarget(), {
      readyState: 'complete',
      head: { appendChild: el => styles.push(el) },
      documentElement: { appendChild: el => styles.push(el) },
      body: null,
      getElementById: id => styles.find(s => s.id === id) || null,
      createElement: t => ({ tag: t, id: '', textContent: '' }),
      querySelector: () => null,
      querySelectorAll: sel => (sel === '[data-symbol]' ? [row] : []),
    });
    const window = Object.assign(new EventTarget(), {});
    vm.runInNewContext(iconsSrc, {
      window,
      document: doc,
      requestAnimationFrame: cb => { cb(); return 1; },
      setInterval: () => 1,
      MutationObserver: class { observe() {} },
      encodeURIComponent,
    });
    window.__ncSymbolIcons.scanSurface();
    assert.equal(logo.dataset.ncSymIcon, c.ticker, `${state}: scanSurface() put the ${c.ticker} icon on the logo span`);
    assert.equal(logo.classList.contains('nc-sym-logo'), true);
    assert.equal(logo.style.getPropertyValue('--nc-sym-url').startsWith('url("data:image/svg+xml'), true);
    assert.equal(ticker.dataset.ncSymIcon, undefined, `${state}: the ticker span is untouched`);
    assert.equal(tag.dataset.ncSymIcon, undefined, `${state}: the tag span is untouched`);
  }
});
