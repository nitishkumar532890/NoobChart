import assert from 'node:assert/strict';
import test from 'node:test';

// chart/broker-feeds.js pulls in workspace-cloud.mjs (reads window.localStorage at load) and
// supabase-sync.js (binds document listeners unless window.__ncAutoRefreshWakeBound is set).
// Stub only those browser globals here; the module itself stays unchanged.
const mem = new Map();
const storage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: (k) => { mem.delete(k); },
  clear: () => { mem.clear(); },
  key: (i) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
};
const network = [];
globalThis.fetch = async () => { network.push('fetch'); throw new Error('network blocked in tests'); };
globalThis.WebSocket = class { constructor() { network.push('WebSocket'); throw new Error('network blocked in tests'); } };
globalThis.EventSource = class { constructor() { network.push('EventSource'); throw new Error('network blocked in tests'); } };
globalThis.window = { localStorage: storage, __ncAutoRefreshWakeBound: true };

const { createBarSubscription } = await import('../../chart/broker-feeds.js');

function fakeHub() {
  const subs = new Map();
  return {
    subs,
    subscribe(symbol, cb) {
      subs.set(symbol, cb);
      return () => subs.delete(symbol);
    },
    emit(symbol, tick) { subs.get(symbol)?.(tick); },
  };
}

test('createBarSubscription is exported and folds fake hub ticks into one forming bar', () => {
  assert.equal(typeof createBarSubscription, 'function');
  const hub = fakeHub();
  const bars = [];
  const bucket = Date.UTC(2024, 0, 10, 12, 0); // Wednesday, open forex session
  const unsubscribe = createBarSubscription(hub, () => null, 'EURUSD', '1', (bar) => bars.push(bar), 'forex');
  assert.equal(typeof unsubscribe, 'function');

  hub.emit('EURUSD', { time: bucket + 5_000, price: 1.1 });
  hub.emit('EURUSD', { time: bucket + 20_000, price: 1.101 });
  hub.emit('EURUSD', { time: bucket + 40_000, price: 1.099 });

  assert.equal(bars.length, 3);
  const { volume, ...ohlc } = bars.at(-1);
  assert.deepEqual(ohlc, { time: bucket, open: 1.1, high: 1.101, low: 1.099, close: 1.099 });
  assert.ok(bars.every((bar, i) => i === 0 || bar.volume > bars[i - 1].volume), 'volume rises with each tick');
  assert.ok(volume >= 3);
  unsubscribe();
  assert.equal(hub.subs.size, 0);
  assert.deepEqual(network, []);
});
