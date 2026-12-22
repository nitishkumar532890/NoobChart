import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeBars,
  healStaleLiveTail,
  hasMissingTradingGap,
  isLiveTailStale,
  resolveFeedEndpoint,
  describeFeedHost,
} from '../fxcm/canonical-bars.mjs';
import { loadHistory } from '../fxcm-feed.mjs';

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

  // Build a continuous 15m window spanning from Dec 18 21:30 across the weekend into Dec 22 10:15 (zero weekday cliff).
  const live15 = [
    { time: Date.UTC(2026, 11, 18, 21, 30), open: 81.609, high: 81.701, low: 81.495, close: 81.675, volume: 0 },
    ...Array.from({ length: 140 }, (_, i) => ({
      time: Date.UTC(2026, 11, 20, 23, 0) + i * 15 * 60_000,
      open: 81.8, high: 82.2, low: 81.7, close: 82.0, volume: 0,
    })),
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
    'https://20.219.188.206.nip.io/api/fxcm/market'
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
        { time: Date.UTC(2026, 11, 18, 21, 40), open: 81.6, high: 81.7, low: 81.55, close: 81.675, volume: 0 },
        ...Array.from({ length: 280 }, (_, i) => ({
          time: Date.UTC(2026, 11, 21, 10, 0) + i * 5 * 60_000,
          open: 82.0, high: 82.4, low: 81.9, close: 82.3, volume: 0,
        })),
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
  assert.equal(describeFeedHost('https://20.219.188.206.nip.io/api/fxcm/market'), 'Azure Central India');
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

test('hasMissingTradingGap permits weekend/rollover breaks and blocks Dec 18 -> Dec 22 floating cliffs', () => {
  // Normal weekend close (Fri 21:44 -> Sun 23:01 UTC)
  assert.equal(hasMissingTradingGap(Date.UTC(2026, 11, 18, 21, 44), Date.UTC(2026, 11, 20, 23, 1), '1', 'USOIL'), false);
  // Normal daily rollover break (Mon 21:45 -> Mon 23:01 UTC)
  assert.equal(hasMissingTradingGap(Date.UTC(2026, 11, 21, 21, 45), Date.UTC(2026, 11, 21, 23, 1), '1', 'USOIL'), false);
  // Exact screenshot bug (Fri Dec 18 21:44 -> Tue Dec 22 11:01 UTC)
  assert.equal(hasMissingTradingGap(Date.UTC(2026, 11, 18, 21, 44), Date.UTC(2026, 11, 22, 11, 1), '1', 'USOIL'), true);
});

test('loadHistory rescues stale Dec-18 USOIL 1m response via alternate end-cursor wave', async () => {
  const now = Date.UTC(2026, 11, 22, 11, 4, 0);
  const staleBars = [
    ...Array.from({ length: 298 }, (_, i) => ({
      time: Date.UTC(2026, 11, 18, 16, 47) + i * 60_000,
      open: 81.6, high: 81.7, low: 81.55, close: 81.675, volume: 0,
    })),
    { time: Date.UTC(2026, 11, 19, 22, 0), open: 45.98, high: 81.85, low: 45.98, close: 81.85, volume: 0 },
    { time: Date.UTC(2026, 11, 21, 23, 1), open: 81.85, high: 81.85, low: 81.85, close: 81.85, volume: 0 },
  ];
  const liveBars = Array.from({ length: 300 }, (_, i) => ({
    time: now - (300 - i) * 60_000,
    open: 82.5, high: 82.6, low: 82.45, close: 82.52, volume: 0,
  }));
  const seen = [];
  const res = await loadHistory(async (p) => {
    seen.push(p.to);
    if (p.to === 0) return { phase: 'ready', bars: staleBars };
    if (now - p.to >= 60_000 && now - p.to <= 70_000) return { phase: 'ready', bars: liveBars };
    return { phase: 'ready', bars: staleBars.slice(-2) };
  }, { op: 'bars', symbol: 'USOIL', tf: '1', to: 0, want: 300 }, { limit: 300, now: () => now });
  assert.ok(seen.length >= 2);
  assert.equal(res.bars.length, 300);
  assert.equal(res.bars.at(-1).close, 82.52);
  assert.equal(hasMissingTradingGap(res.bars.at(-1).time, now, '1', 'USOIL'), false);
});

test('healStaleLiveTail returns clean contiguous live window instead of stitching a Dec 18 -> Dec 21 cliff gap', async () => {
  const now = Date.UTC(2026, 11, 22, 11, 0, 0);
  const stale30 = [{ time: Date.UTC(2026, 11, 18, 21, 30), open: 81.6, high: 81.7, low: 81.5, close: 81.675, volume: 0 }];
  // Simulate 5m returning 24h of live bars starting Mon Dec 21 11:00 (leaves Mon 00:00-11:00 missing vs Dec 18)
  const live5 = Array.from({ length: 288 }, (_, i) => ({
    time: Date.UTC(2026, 11, 21, 11, 0) + i * 5 * 60_000,
    open: 82.4, high: 82.6, low: 82.35, close: 82.55, volume: 0,
  }));
  const healed = await healStaleLiveTail(stale30, '30', 'USOIL', async (tf) => (tf === '5' ? live5 : []), { now });
  assert.ok(healed.length >= 40);
  assert.ok(healed[0].time >= Date.UTC(2026, 11, 21, 11, 0));
  assert.equal(hasMissingTradingGap(healed.at(-1).time, now, '30', 'USOIL'), false);
});
