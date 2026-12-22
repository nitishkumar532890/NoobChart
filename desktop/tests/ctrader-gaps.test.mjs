import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeBrokerBars,
  repairCtraderMonthlyGaps,
  shouldBlockIntradaySseGap,
  canSnapCtraderOpen,
} from '../../chart/ctrader-canonical.js';

test('normalizeBrokerBars dedupes, sorts, clamps wicks, and preserves original open/close', () => {
  const raw = [
    { time: 2000, open: 100.5, high: 100.2, low: 100.1, close: 101.0, volume: 12 },
    { time: 1000, open: 99.0, high: 100.0, low: 98.5, close: 99.5, volume: 8 },
    { time: 2000, open: 100.5, high: 101.5, low: 100.0, close: 101.2, volume: 15 },
  ];
  const out = normalizeBrokerBars(raw);
  assert.equal(out.length, 2);
  assert.equal(out[0].time, 1000);
  assert.equal(out[1].time, 2000);
  assert.equal(out[1].open, 100.5);
  assert.equal(out[1].close, 101.2);
  assert.equal(out[1].high, 101.5);
  assert.equal(out[1].low, 100.0);
});

test('repairCtraderMonthlyGaps restores missing 2022-08 from D1 and 2026-02 from H4 with exact original OHLCV', async () => {
  const orig = [
    { time: Date.UTC(2022, 6, 31, 21, 0), open: 1807.0, high: 1810.0, low: 1680.0, close: 1765.0, volume: 1000 },
    { time: Date.UTC(2022, 8, 30, 21, 0), open: 1660.0, high: 1720.0, low: 1614.0, close: 1660.5, volume: 1200 },
  ];
  // 2022-07-31T21:00Z opens Aug 2022; 2022-09-30T21:00Z opens Oct 2022 -> Sep 2022 is missing!
  const d1Sep2022 = Array.from({ length: 22 }, (_, i) => ({
    time: Date.UTC(2022, 7, 31, 21, 0) + i * 86_400_000,
    open: i === 0 ? 1711.5 : 1690,
    high: i === 5 ? 1735.25 : 1710,
    low: i === 18 ? 1614.5 : 1650,
    close: i === 21 ? 1660.4 : 1680,
    volume: 100,
  }));
  const repaired = await repairCtraderMonthlyGaps('pepperstone', 'XAUUSD', orig, async (tf) => {
    if (tf === 'D') return d1Sep2022;
    return [];
  });
  assert.equal(repaired.length, 3);
  assert.equal(repaired[1].open, 1711.5);
  assert.equal(repaired[1].high, 1735.25);
  assert.equal(repaired[1].low, 1614.5);
  assert.equal(repaired[1].close, 1660.4);
  assert.equal(repaired[1].volume, 2200);
  // Exact cTrader NY-17:00 month-open timestamp for Sep 2022 (2022-08-31T21:00Z)
  assert.equal(repaired[1].time, Date.UTC(2022, 7, 31, 21, 0));

  // 2026-01-31T22:00Z opens Feb 2026; 2026-03-31T21:00Z opens Apr 2026 -> Mar 2026 is missing!
  const bbOrig = [
    { time: Date.UTC(2026, 0, 31, 22, 0), open: 60.0, high: 65.0, low: 59.0, close: 64.135, volume: 500 },
    { time: Date.UTC(2026, 2, 31, 21, 0), open: 90.065, high: 95.0, low: 88.0, close: 92.0, volume: 600 },
  ];
  const h4Mar2026 = Array.from({ length: 24 }, (_, i) => ({
    time: Date.UTC(2026, 2, 2, 2, 0) + i * 4 * 3_600_000,
    open: i === 0 ? 64.135 : 65.0,
    high: i === 10 ? 68.5 : 66.0,
    low: i === 3 ? 62.25 : 64.0,
    close: i === 23 ? 67.075 : 65.5,
    volume: 50,
  }));
  const bbRepaired = await repairCtraderMonthlyGaps('blackbull', 'USOIL', bbOrig, async (tf) => {
    if (tf === 'D') return [];
    if (tf === '240') return h4Mar2026;
    return [];
  });
  assert.equal(bbRepaired.length, 3);
  assert.equal(bbRepaired[1].open, 64.135);
  assert.equal(bbRepaired[1].high, 68.5);
  assert.equal(bbRepaired[1].low, 62.25);
  assert.equal(bbRepaired[1].close, 67.075);
  assert.equal(bbRepaired[1].volume, 1200);
});

test('shouldBlockIntradaySseGap blocks missing weekday holes and allows weekend/rollover/contiguous bars', () => {
  const stale = { time: Date.UTC(2026, 11, 22, 10, 0), close: 3590.5 };
  assert.equal(shouldBlockIntradaySseGap(stale, Date.UTC(2026, 11, 22, 10, 20), 60_000, 'XAUUSD', 'commodity'), true);
  assert.equal(shouldBlockIntradaySseGap(stale, Date.UTC(2026, 11, 22, 10, 1), 60_000, 'XAUUSD', 'commodity'), false);
  assert.equal(
    shouldBlockIntradaySseGap({ time: Date.UTC(2026, 11, 18, 21, 44) }, Date.UTC(2026, 11, 20, 23, 1), 60_000, 'XAUUSD', 'commodity'),
    false
  );
  // cTrader 240m 22:00 UTC -> 02:00 UTC snaps cleanly using fx_1700 bucketType!
  assert.equal(
    canSnapCtraderOpen({ time: Date.UTC(2026, 11, 21, 22, 0), close: 3613.06 }, Date.UTC(2026, 11, 22, 2, 0), 14_400_000, 'XAUUSD', 'fx_1700'),
    true
  );
});
