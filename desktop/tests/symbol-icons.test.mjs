import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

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
