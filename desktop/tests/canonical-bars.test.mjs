import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateBarsIntoTf,
  canonicalizeBars,
  healStaleLiveTail,
  hasMissingTradingGap,
  isLiveTailStale,
  resolveFeedEndpoint,
  describeFeedHost,
  fxcmBucketTime,
  isProvisionalBar,
  isContiguousBar,
  settledPrefix,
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

test('fxcmBucketTime puts 2H and 4H on the New York 17:00 grid and keeps 1m–1h on the UTC grid', () => {
  const iso = ms => new Date(ms).toISOString();
  // Winter (EST): the tick at 16:30 UTC belongs to the official 14:00 4H bar, never a 16:00 bar.
  assert.equal(iso(fxcmBucketTime(Date.UTC(2026, 11, 22, 16, 30), '240')), '2026-12-22T14:00:00.000Z');
  assert.equal(iso(fxcmBucketTime(Date.UTC(2026, 11, 22, 22, 10), '240')), '2026-12-22T22:00:00.000Z');
  assert.equal(iso(fxcmBucketTime(Date.UTC(2026, 11, 22, 16, 30), '120')), '2026-12-22T16:00:00.000Z');
  // Summer (EDT): the grid moves one hour earlier.
  assert.equal(iso(fxcmBucketTime(Date.UTC(2026, 6, 22, 16, 30), '240')), '2026-07-22T13:00:00.000Z');
  assert.equal(iso(fxcmBucketTime(Date.UTC(2026, 6, 22, 16, 30), '120')), '2026-07-22T15:00:00.000Z');
  // Numeric timeframes are accepted; 1m–1h stay on the UTC grid.
  assert.equal(iso(fxcmBucketTime(Date.UTC(2026, 11, 22, 16, 30), 240)), '2026-12-22T14:00:00.000Z');
  assert.equal(iso(fxcmBucketTime(Date.UTC(2026, 6, 22, 16, 37, 5), '15')), '2026-07-22T16:30:00.000Z');
  assert.equal(iso(fxcmBucketTime(Date.UTC(2026, 6, 22, 16, 37, 5), '60')), '2026-07-22T16:00:00.000Z');
  // D starts at 17:00 New York on the previous evening.
  assert.equal(iso(fxcmBucketTime(Date.UTC(2026, 11, 22, 16, 30), 'D')), '2026-12-21T22:00:00.000Z');
  // Unknown timeframes return the input, as candle-db bucketTimeForTf did.
  assert.equal(fxcmBucketTime(1_234_567, ''), 1_234_567);
  // A bucket start maps to itself on 2H/4H, also on the weekend of a DST change.
  for (const ms of [Date.UTC(2026, 2, 8, 7, 30), Date.UTC(2026, 10, 1, 6, 30), Date.UTC(2026, 11, 22, 16, 30)]) {
    for (const tf of ['120', '240']) {
      const b = fxcmBucketTime(ms, tf);
      assert.ok(b <= ms && ms < b + Number(tf) * 60_000, `${tf} ${iso(ms)} inside its bucket`);
      assert.equal(fxcmBucketTime(b, tf), b, `${tf} ${iso(b)} maps to itself`);
    }
  }
});

test('isProvisionalBar and isContiguousBar follow the volume and onTick rules', () => {
  assert.equal(isProvisionalBar({ time: 1, volume: 0 }, 'XAUUSD'), true);
  assert.equal(isProvisionalBar({ time: 1 }, 'USOIL'), true);
  assert.equal(isProvisionalBar({ time: 1, volume: 12 }, 'XAUUSD'), false);
  // Equity CFDs are never provisional.
  assert.equal(isProvisionalBar({ time: 1, volume: 0 }, 'AAPL.US'), false);

  const H = 3_600_000;
  const at = ms => ({ time: ms });
  const t = Date.UTC(2026, 11, 22, 14);
  assert.equal(isContiguousBar(at(t), at(t + 4 * H), '240'), true);
  assert.equal(isContiguousBar(at(t), at(t + 8 * H), '240'), true);
  assert.equal(isContiguousBar(at(t), at(t + 8 * H + 1), '240'), false);
  assert.equal(isContiguousBar(at(t), at(t), '1'), false);
  assert.equal(isContiguousBar(at(t + H), at(t), '60'), false);
  assert.equal(isContiguousBar(at(t), at(t + 10 * 86_400_000), 'D'), true);
  assert.equal(isContiguousBar(at(Date.UTC(2026, 10, 30, 22)), at(Date.UTC(2026, 11, 31, 22)), 'M'), true);
  assert.equal(isContiguousBar(at(Date.UTC(2026, 9, 30, 21)), at(Date.UTC(2026, 11, 31, 22)), 'M'), false);
  assert.equal(isContiguousBar(null, at(t), '1'), false);
});

test('settledPrefix stops before the first provisional row and never keeps the forming row', () => {
  const M = 60_000;
  const t = Date.UTC(2026, 11, 22, 18, 0);
  const bar = (i, volume) => ({ time: t + i * M, open: 82, high: 82.1, low: 81.9, close: 82.05, volume });
  // USOIL 1m: 18:00–18:20 official, 18:21 provisional (volume 0), 18:22 forming.
  const rows = [...Array.from({ length: 21 }, (_, i) => bar(i, 20 + i)), bar(21, 0), bar(22, 0)];
  const live = settledPrefix(rows, '1', 'USOIL');
  assert.deepEqual(live.rows, rows.slice(0, 21));
  assert.equal(live.end, t + 21 * M - 1);
  // All closed rows official: everything but the forming row.
  const allOfficial = settledPrefix(rows.map((b, i) => (i < 22 ? { ...b, volume: 5 } : b)), '1', 'USOIL');
  assert.equal(allOfficial.rows.length, 22);
  assert.equal(allOfficial.end, t + 22 * M - 1);
  // Equity CFDs keep rows.slice(0, -1).
  const eq = settledPrefix(rows, '1', 'AAPL.US');
  assert.deepEqual(eq.rows, rows.slice(0, -1));
  assert.equal(eq.end, rows.at(-1).time - 1);
  assert.deepEqual(settledPrefix([], '1', 'USOIL'), { rows: [], end: 0 });
  assert.deepEqual(settledPrefix([bar(0, 0)], '1', 'USOIL'), { rows: [], end: t - 1 });
});

// Hourly official bars from `start`, `n` long, with a small deterministic walk.
function hourlyBars(start, n, base) {
  const H = 3_600_000;
  let close = base;
  return Array.from({ length: n }, (_, i) => {
    const open = close;
    close = Math.round((open + ((i % 5) - 2) * 0.4) * 100) / 100;
    return {
      time: start + i * H,
      open,
      high: Math.round((Math.max(open, close) + 0.3) * 100) / 100,
      low: Math.round((Math.min(open, close) - 0.2) * 100) / 100,
      close,
      volume: 50 + i,
    };
  });
}
// First open, max high, min low, last close, summed volume of the lower bars in [time, time + span).
function foldBucket(lower, time, span) {
  const rows = lower.filter((b) => b.time >= time && b.time < time + span);
  return {
    time,
    open: rows[0].open,
    high: Math.max(...rows.map((b) => b.high)),
    low: Math.min(...rows.map((b) => b.low)),
    close: rows.at(-1).close,
    volume: rows.reduce((s, b) => s + b.volume, 0),
  };
}

test('aggregateBarsIntoTf uses the FXCM grid for 2H/4H/D, keeps 1m–1h on UTC and drops a partial leading bucket', () => {
  const H = 3_600_000;
  const hours = (list) => list.map((b) => new Date(b.time).getUTCHours());
  // Summer (EDT): the session starts at 21:00 UTC, so 4H buckets start at 21, 01, 05, 09, 13, 17 UTC
  // and 2H buckets on odd hours. The window starts at 22:00, one hour into the 21:00 period.
  const summer = hourlyBars(Date.UTC(2026, 6, 21, 22), 23, 2400);
  const h4 = aggregateBarsIntoTf(summer, '240');
  assert.deepEqual(hours(h4), [1, 5, 9, 13, 17]);
  assert.deepEqual(h4, [1, 5, 9, 13, 17].map((h) => foldBucket(summer, Date.UTC(2026, 6, 22, h), 4 * H)));
  const h2 = aggregateBarsIntoTf(summer, '120');
  assert.deepEqual(hours(h2), [23, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);
  // A window that starts exactly on a bucket start keeps that bucket.
  assert.equal(aggregateBarsIntoTf(summer.slice(3), '240')[0].time, Date.UTC(2026, 6, 22, 1));

  // 30m from 15m stays on the UTC grid; only the 10:00 bucket that starts before 10:15 is dropped.
  const M15 = 15 * 60_000;
  const m15 = Array.from({ length: 6 }, (_, i) => ({
    time: Date.UTC(2026, 11, 22, 10, 15) + i * M15, open: 82 + i / 10, high: 82.5 + i / 10, low: 81.8, close: 82.1 + i / 10, volume: 3,
  }));
  assert.deepEqual(aggregateBarsIntoTf(m15, '30').map((b) => b.time), [
    Date.UTC(2026, 11, 22, 10, 30), Date.UTC(2026, 11, 22, 11, 0), Date.UTC(2026, 11, 22, 11, 30),
  ]);

  // D buckets follow the New York 17:00 session (22:00 UTC in winter), never UTC midnight.
  const winter = hourlyBars(Date.UTC(2026, 11, 20, 22), 48, 2640);
  const days = aggregateBarsIntoTf(winter, 'D');
  assert.deepEqual(days, [Date.UTC(2026, 11, 20, 22), Date.UTC(2026, 11, 21, 22)].map((t) => foldBucket(winter, t, 24 * H)));
});

test('healStaleLiveTail merge path appends 4H candles on the NY grid', async () => {
  const H = 3_600_000;
  const now = Date.UTC(2026, 11, 22, 19, 30);
  // Stale 4H XAUUSD: official bars up to Tue 22 Dec 10:00 UTC (winter grid 22, 02, 06, 10, 14, 18).
  const stale4h = [22, 2, 6, 10].map((h, i) => ({
    time: Date.UTC(2026, 11, h === 22 ? 21 : 22, h), open: 2640 + i, high: 2643 + i, low: 2638 + i, close: 2641 + i, volume: 900 + i,
  }));
  assert.equal(isLiveTailStale(stale4h, '240', now, 'XAUUSD'), true);
  // Fresh 1h window from 07:00, one hour into the 06:00 period, to 19:00.
  const lower = hourlyBars(Date.UTC(2026, 11, 22, 7), 13, 2644);
  const healed = await healStaleLiveTail(stale4h, '240', 'XAUUSD', async (tf) => (tf === '60' ? lower : []), { now });
  assert.deepEqual(healed, [
    ...stale4h,
    foldBucket(lower, Date.UTC(2026, 11, 22, 14), 4 * H),
    foldBucket(lower, Date.UTC(2026, 11, 22, 18), 4 * H),
  ]);
});

test('healStaleLiveTail cliff path returns a 4H window that starts at a full NY-grid period', async () => {
  const H = 3_600_000;
  const now = Date.UTC(2026, 11, 18, 19, 30);
  const stale4h = [{ time: Date.UTC(2026, 11, 10, 14), open: 2600, high: 2604, low: 2598, close: 2602, volume: 700 }];
  // Fresh 1h window from Mon 14 Dec 03:00 UTC (one hour into the 02:00 period) to Fri 18 Dec 19:00.
  const lower = hourlyBars(Date.UTC(2026, 11, 14, 3), 113, 2630);
  const healed = await healStaleLiveTail(stale4h, '240', 'XAUUSD', async (tf) => (tf === '60' ? lower : []), { now });
  assert.equal(healed[0].time, Date.UTC(2026, 11, 14, 6));
  assert.deepEqual(healed[0], foldBucket(lower, Date.UTC(2026, 11, 14, 6), 4 * H));
  assert.equal(healed.at(-1).time, Date.UTC(2026, 11, 18, 18));
  assert.ok(healed.every((b) => [22, 2, 6, 10, 14, 18].includes(new Date(b.time).getUTCHours())));
  assert.ok(healed.length >= 20);
});

test('canonicalizeBars drops volume-0 2H/4H rows off the NY grid and keeps official and equity rows', () => {
  const now = Date.UTC(2026, 11, 22, 19, 0);
  const bar = (time, volume, open = 2650) => ({ time, open, high: open + 2, low: open - 1, close: open + 1, volume });
  // Evidence: the server's extra 4H XAUUSD 16:00 UTC row (volume 0) between official 14:00 and 18:00.
  const fake = bar(Date.UTC(2026, 11, 22, 16), 0, 2651.23);
  const official = [bar(Date.UTC(2026, 11, 22, 10), 800), bar(Date.UTC(2026, 11, 22, 14), 820), bar(Date.UTC(2026, 11, 22, 18), 0)];
  assert.deepEqual(canonicalizeBars([official[0], official[1], fake, official[2]], '240', 'XAUUSD', { now }), official);
  assert.deepEqual(canonicalizeBars([official[0], official[1], fake, official[2]], 240, 'XAUUSD', { now }), official);
  // An official (volume > 0) row is kept even off the grid.
  const offGridOfficial = bar(Date.UTC(2026, 11, 22, 16), 15);
  assert.equal(canonicalizeBars([official[1], offGridOfficial], '240', 'XAUUSD', { now }).length, 2);
  // Equity CFDs keep their volume-0 rows.
  assert.equal(canonicalizeBars([official[1], fake], '240', 'AAPL.US', { now }).length, 2);
  // Summer 2H grid is on odd UTC hours: a volume-0 16:00 row is dropped, 17:00 is kept.
  const s2h = [bar(Date.UTC(2026, 6, 22, 15), 40), bar(Date.UTC(2026, 6, 22, 16), 0), bar(Date.UTC(2026, 6, 22, 17), 0)];
  assert.deepEqual(canonicalizeBars(s2h, '120', 'EURUSD', { now: Date.UTC(2026, 6, 22, 17, 30) }), [s2h[0], s2h[2]]);
  // Other timeframes have no grid check.
  assert.equal(canonicalizeBars([official[1], fake], '60', 'XAUUSD', { now }).length, 2);
});
