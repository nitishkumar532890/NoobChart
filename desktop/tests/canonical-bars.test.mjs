import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeBars,
  healStaleLiveTail,
  isLiveTailStale,
  resolveFeedEndpoint,
  describeFeedHost,
} from '../fxcm/canonical-bars.mjs';

test('canonicalizeBars strips exact live USOIL 30m poisoned Sat spike AND flat Monday 81.85 echo stub', () => {
  const now = Date.UTC(2026, 11, 22, 10, 26, 0);
  const raw = [
    { time: Date.UTC(2026, 11, 18, 21, 0), open: 81.524, high: 81.631, low: 81.49, close: 81.609, volume: 0 },
    { time: Date.UTC(2026, 11, 18, 21, 30), open: 81.609, high: 81.701, low: 81.495, close: 81.675, volume: 0 },
    { time: Date.UTC(2026, 11, 19, 22, 0), open: 45.98, high: 81.85, low: 45.98, close: 81.85, volume: 0 },
    { time: Date.UTC(2026, 11, 21, 23, 0), open: 81.85, high: 81.85, low: 81.85, close: 81.85, volume: 0 },
  ];
  const clean = canonicalizeBars(raw, '30', 'USOIL', { now });
  assert.equal(clean.length, 2);
  assert.equal(clean.at(-1).close, 81.675);
});

test('healStaleLiveTail seamlessly synthesizes live USOIL 30m candles from 15m regardless of upstream host', async () => {
  const now = Date.UTC(2026, 11, 22, 10, 26, 0);
  const stale30 = canonicalizeBars([
    { time: Date.UTC(2026, 11, 18, 21, 30), open: 81.609, high: 81.701, low: 81.495, close: 81.675, volume: 0 },
    { time: Date.UTC(2026, 11, 19, 22, 0), open: 45.98, high: 81.85, low: 45.98, close: 81.85, volume: 0 },
    { time: Date.UTC(2026, 11, 21, 23, 0), open: 81.85, high: 81.85, low: 81.85, close: 81.85, volume: 0 },
  ], '30', 'USOIL', { now });
  assert.equal(isLiveTailStale(stale30, '30', now, 'USOIL'), true);

  const live15 = [
    { time: Date.UTC(2026, 11, 22, 10, 0), open: 82.476, high: 82.816, low: 82.439, close: 82.73, volume: 0 },
    { time: Date.UTC(2026, 11, 22, 10, 15), open: 82.73, high: 82.781, low: 82.645, close: 82.651, volume: 0 },
  ];
  const healed = await healStaleLiveTail(stale30, '30', 'USOIL', async (tf) => {
    assert.equal(tf, '15');
    return live15;
  }, { now });
  assert.equal(healed.at(-1).time, Date.UTC(2026, 11, 22, 10, 0));
  assert.equal(healed.at(-1).open, 82.476);
  assert.equal(healed.at(-1).high, 82.816);
  assert.equal(healed.at(-1).low, 82.439);
  assert.equal(healed.at(-1).close, 82.651);
});

test('resolveFeedEndpoint supports any HTTPS host or localhost and rejects insecure remote HTTP', () => {
  assert.equal(resolveFeedEndpoint('https://fxcm.my-new-vps.com/api/fxcm/market'), 'https://fxcm.my-new-vps.com/api/fxcm/market');
  assert.equal(resolveFeedEndpoint('http://127.0.0.1:8080/api/fxcm/market'), 'http://127.0.0.1:8080/api/fxcm/market');
  assert.equal(
    resolveFeedEndpoint('http://evil.example/api'),
    'https://noobchart-fxcm.go.altare.global/api/fxcm/market'
  );
  // Equities are not treated as stale overnight and keep flat closing bars intact.
  const eqRow = [{ time: Date.UTC(2026, 11, 18, 20, 57), open: 148, high: 149, low: 148, close: 148.57, volume: 0 },
    { time: Date.UTC(2026, 11, 18, 21, 0), open: 148.57, high: 148.57, low: 148.57, close: 148.57, volume: 0 }];
  assert.equal(canonicalizeBars(eqRow, '3', 'CM.CA', { now: Date.UTC(2026, 11, 22, 10, 26) }).length, 2);
  assert.equal(
    isLiveTailStale(eqRow, '3', Date.UTC(2026, 11, 22, 10, 26), 'CM.CA'),
    false
  );
});

test('healStaleLiveTail cascades 60m -> stale 15m -> live 5m with dynamic gap limit and describes host', async () => {
  const now = Date.UTC(2026, 11, 22, 10, 30, 0);
  const stale60 = [
    { time: Date.UTC(2026, 11, 18, 21, 0), open: 81.524, high: 81.701, low: 81.49, close: 81.675, volume: 0 },
  ];
  const calls = [];
  const healed = await healStaleLiveTail(stale60, '60', 'USOIL', async (tf, lim) => {
    calls.push({ tf, lim });
    if (tf === '15') {
      // Simulate 15m also transiently stale at Fri Dec 18
      return [{ time: Date.UTC(2026, 11, 18, 21, 30), open: 81.6, high: 81.7, low: 81.5, close: 81.675, volume: 0 }];
    }
    if (tf === '5') {
      return [
        { time: Date.UTC(2026, 11, 22, 10, 0), open: 82.48, high: 82.75, low: 82.45, close: 82.65, volume: 0 },
        { time: Date.UTC(2026, 11, 22, 10, 25), open: 82.65, high: 82.74, low: 82.63, close: 82.74, volume: 0 },
      ];
    }
    return [];
  }, { now });
  assert.deepEqual(calls.map((c) => c.tf), ['15', '5']);
  assert.equal(calls[0].lim, 300);
  assert.equal(calls[1].lim, 300);
  assert.equal(healed.at(-1).time, Date.UTC(2026, 11, 22, 10, 0));
  assert.equal(healed.at(-1).open, 82.48);
  assert.equal(healed.at(-1).close, 82.74);
  assert.equal(describeFeedHost('https://noobchart-fxcm.go.altare.global/api/fxcm/market'), 'Altare Amsterdam');
  assert.equal(describeFeedHost('http://127.0.0.1:8080/api/fxcm/market'), 'Localhost');
  assert.equal(describeFeedHost('https://fxcm-eu.my-vps.net/api/fxcm/market'), 'fxcm-eu.my-vps.net');
});

test('stale 1m tail is flagged for cache/preview rejection without fabricating fake 1m candles', async () => {
  const now = Date.UTC(2026, 11, 22, 10, 35, 0);
  const stale1m = [{ time: Date.UTC(2026, 11, 18, 21, 44), open: 81.69, high: 81.7, low: 81.65, close: 81.675, volume: 0 }];
  assert.equal(isLiveTailStale(stale1m, '1', now, 'USOIL'), true);
  let called = false;
  const out = await healStaleLiveTail(stale1m, '1', 'USOIL', async () => { called = true; return []; }, { now });
  assert.equal(called, false);
  assert.equal(out, stale1m);
});
