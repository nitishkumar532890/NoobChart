// Tests for azure-fxcm/gap-report.mjs (task 7.8 of .kiro/specs/p0-history-gaps-replay-sync; design
// section 4). The report runs on a copy of the Azure candle store before the server deploy (task
// 22.4), so these tests check that it reports the right counts and serve answers, never writes to
// the database, and prints no environment value.
//
// The report is staged with stageServer() (flat layout, as on the VPS), next to a temporary
// database file built with the staged createCandleDB + putBars from the era fixtures in
// helpers/p0-fixtures.mjs. The store is closed before the report runs, so SQLite checkpoints and
// removes its -wal file, the state a `sqlite3 ".backup"` copy is in.
//
// Expected values come from the fixture bars and the independent oracles in p0-fixtures.mjs
// (refMissingUnits, expectedGapClass), never from canonical-bars.mjs. The CLI runs as a child
// process with a minimal environment that holds only a sentinel variable. No key file, real
// snapshot or network is used, and no environment value is printed (assertion messages never
// include output text).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stageServer } from './helpers/stage-server.mjs';
import {
  dayOf,
  eraFixture,
  expectedGapClass,
  isoDate,
  refMissingUnits,
  tradingDayOf,
} from './helpers/p0-fixtures.mjs';

const NEED = 300;
const SENTINEL_NAME = 'NC_GAP_REPORT_TEST_SENTINEL';
const SENTINEL_VALUE = `nc-sentinel-${randomUUID()}`;
const CHILD_ENV = Object.freeze({ [SENTINEL_NAME]: SENTINEL_VALUE });

// USOIL 15m newer era with three trading days removed (Tue 2026-08-11 .. Thu 2026-08-13): one
// suspect gap (3 missing trading days, below the 10-day hole threshold) inside the newer era.
const USOIL_DROPPED_DAYS = new Set(['2026-08-11', '2026-08-12', '2026-08-13'].map(dayOf));

function seriesFixtures() {
  const xau15 = eraFixture('xauusd-15m');
  const xau120 = eraFixture('xauusd-2h-back-11');
  const oil = eraFixture('usoil-15m');
  const oilBars = oil.bars.filter(b => !USOIL_DROPPED_DAYS.has(tradingDayOf(b.time)));
  return [
    { symbol: 'USOIL', tf: '15', bars: oilBars, gapFrom: oil.gapFrom, gapBefore: oil.gapBefore },
    { symbol: 'XAUUSD', tf: '15', bars: xau15.bars, gapFrom: xau15.gapFrom, gapBefore: xau15.gapBefore },
    { symbol: 'XAUUSD', tf: '120', bars: xau120.bars, gapFrom: xau120.gapFrom, gapBefore: xau120.gapBefore },
  ];
}

// Expected report values for one series, from the fixture bars and the p0-fixtures oracles.
function expectedOf(s) {
  const holes = [];
  let suspects = 0;
  for (let i = 1; i < s.bars.length; i++) {
    const prevTime = s.bars[i - 1].time;
    const nextTime = s.bars[i].time;
    const units = refMissingUnits(prevTime, nextTime, s.tf, s.symbol);
    const cls = expectedGapClass(s.tf, units);
    if (cls === 'suspect') suspects += 1;
    if (cls === 'hole') holes.push({ prevTime, nextTime, units });
  }
  // The live read takes the newest 300 rows and cuts them at the hole. A newer era shorter than
  // 300 bars (XAUUSD 2H: 36 bars) is served alone, with the hole as the gap.
  const window = s.bars.slice(-NEED);
  const newest = window.filter(b => b.time >= s.gapBefore);
  const crossesHole = newest.length < window.length;
  const cursor = s.gapBefore - 1;
  return {
    rows: s.bars.length,
    first: s.bars[0].time,
    last: s.bars.at(-1).time,
    holes,
    suspects,
    newest: {
      count: newest.length,
      first: newest[0].time,
      last: newest.at(-1).time,
      gap: crossesHole ? { prevTime: s.gapFrom, nextTime: s.gapBefore, cls: 'hole' } : null,
    },
    cursor,
    legacyLast: s.gapFrom,
  };
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function fileState(file) {
  const st = statSync(file);
  return { size: st.size, mtimeMs: st.mtimeMs, sha256: sha256(file) };
}

function runCli(scriptPath, args) {
  return spawnSync(process.execPath, [scriptPath, ...args], { env: { ...CHILD_ENV }, encoding: 'utf8', timeout: 60_000 });
}

function assertNoSentinel(text, where) {
  // The message never includes the text, so a leak is reported without printing the value.
  assert.ok(!String(text).includes(SENTINEL_VALUE), `${where} contains the sentinel environment value`);
}

describe('gap-report.mjs on a staged copy of the candle store', () => {
  let staged;
  let dbPath;
  let series;
  let expected;
  let totalRows;
  let initialState;
  let initialListing;
  const extraDirs = [];

  before(async () => {
    staged = await stageServer();
    assert.ok(staged.gapReport && staged.gapReportPath, 'gap-report.mjs is staged');
    dbPath = path.join(staged.dir, 'candles-copy.db');
    series = seriesFixtures();
    const store = staged.candleDb.createCandleDB(dbPath);
    try {
      for (const s of series) {
        const kept = store.putBars(s.symbol, s.tf, s.bars, { touchMeta: false });
        assert.equal(kept, s.bars.length, `${s.symbol} ${s.tf}: putBars keeps every fixture bar`);
      }
      totalRows = series.reduce((n, s) => n + s.bars.length, 0);
      assert.equal(store.stats().bars, totalRows, 'the store holds every fixture row');
    } finally {
      store.close();
    }
    expected = new Map(series.map(s => [`${s.symbol}|${s.tf}`, expectedOf(s)]));
    // Precondition: closing the last connection checkpointed and removed the -wal file.
    const names = readdirSync(staged.dir);
    assert.ok(!names.includes('candles-copy.db-wal'), 'no -wal file after close');
    assert.ok(!names.includes('candles-copy.db-shm'), 'no -shm file after close');
    initialState = fileState(dbPath);
    initialListing = names.sort();
  });

  after(async () => {
    for (const dir of extraDirs) rmSync(dir, { recursive: true, force: true });
    await staged?.cleanup();
  });

  test('fixture sanity: two eras per series, one suspect gap only in USOIL', () => {
    for (const s of series) {
      const e = expected.get(`${s.symbol}|${s.tf}`);
      assert.equal(e.holes.length, 1, `${s.symbol} ${s.tf}: one hole`);
      assert.equal(e.holes[0].prevTime, s.gapFrom);
      assert.equal(e.holes[0].nextTime, s.gapBefore);
      assert.equal(e.suspects, s.symbol === 'USOIL' ? 1 : 0, `${s.symbol} ${s.tf}: suspect gaps`);
      // Only the XAUUSD 2H newer era is shorter than one read, so its live read stops at the hole.
      assert.equal(e.newest.gap !== null, s.tf === '120', `${s.symbol} ${s.tf}: live read crosses the hole`);
    }
  });

  test('buildReport gives the expected counts, largest hole and serve answers', () => {
    const { gapReport } = staged;
    const handle = gapReport.openReadOnly(dbPath);
    let report;
    try {
      report = gapReport.buildReport(gapReport.createReadOnlyReader(handle.db));
    } finally {
      handle.db.close();
    }
    assert.equal(report.totalRows, totalRows);
    assert.equal(report.truncated, false);
    assert.deepEqual(report.series.map(r => `${r.symbol} ${r.tf}`), ['USOIL 15', 'XAUUSD 15', 'XAUUSD 120']);

    for (const r of report.series) {
      const s = series.find(x => x.symbol === r.symbol && x.tf === r.tf);
      const e = expected.get(`${r.symbol}|${r.tf}`);
      const label = `${r.symbol} ${r.tf}`;
      assert.equal(r.rows, e.rows, `${label}: rows`);
      assert.equal(r.first, e.first, `${label}: first`);
      assert.equal(r.last, e.last, `${label}: last`);
      assert.equal(r.eras, 2, `${label}: eras`);
      assert.equal(r.holeCount, 1, `${label}: holes`);
      assert.equal(r.suspectCount, e.suspects, `${label}: suspect gaps`);
      assert.deepEqual(r.largestHole, e.holes[0], `${label}: largest hole`);
      assert.deepEqual(r.holes, e.holes, `${label}: listed holes`);

      // Newest cursor (live read, cut 'hole'): only newer-era bars, never a row from the old era.
      assert.deepEqual(r.newest, e.newest, `${label}: newest read`);
      assert.ok(r.newest.first >= s.gapBefore, `${label}: newest read stays in the newer era`);

      // One cursor inside the hole: the fixed read serves nothing from the older era and reports
      // the hole; today's read returns 300 old-era rows; the plan asks FXCM at the gap cursor.
      assert.equal(r.inHoles.length, 1, `${label}: one hole cursor`);
      const h = r.inHoles[0];
      assert.equal(h.cursor, e.cursor, `${label}: hole cursor`);
      assert.equal(h.count, 0, `${label}: served bars in the hole`);
      assert.deepEqual(h.gap, { prevTime: s.gapFrom, nextTime: s.gapBefore, cls: 'hole' }, `${label}: hole gap`);
      assert.equal(h.legacyCount, NEED, `${label}: unfixed rows`);
      assert.equal(h.legacyLast, e.legacyLast, `${label}: unfixed last row`);
      assert.deepEqual(h.plan, { plan: 'fill', cursor: e.cursor }, `${label}: serve plan`);
    }
  });

  test('the CLI prints the counts and serve answers and leaves the database untouched', () => {
    const out = execFileSync(process.execPath, [staged.gapReportPath, '--db', dbPath], { env: { ...CHILD_ENV }, encoding: 'utf8', timeout: 60_000 });
    assertNoSentinel(out, 'stdout');

    assert.ok(out.startsWith(`gap-report: database ${dbPath} (read-only)\n`), 'header names the database');
    assert.ok(out.includes(`gap-report: bars rows ${totalRows}, series reported 3, need ${NEED} bars per read`), 'header counts');

    for (const s of series) {
      const e = expected.get(`${s.symbol}|${s.tf}`);
      const hole = e.holes[0];
      const holeDates = `${isoDate(hole.prevTime)} .. ${isoDate(hole.nextTime)}`;
      const block = [
        `${s.symbol} ${s.tf}`,
        `  rows ${e.rows}, eras 2, holes 1, suspect gaps ${e.suspects}`,
        `  range ${isoDate(e.first)} .. ${isoDate(e.last)}`,
        `  largest hole ${holeDates} (${hole.units} trading days missing)`,
        `  hole 1: ${holeDates} (${hole.units} trading days missing)`,
        `  serves at newest cursor (live, cut hole): ${e.newest.count} bars ${isoDate(e.newest.first)} .. ${isoDate(e.newest.last)}, ${e.newest.gap ? `hole ${holeDates}` : 'no gap'}`,
        `  serves in hole 1, cursor ${isoDate(e.cursor)} (historical, cut suspect): 0 bars, hole ${holeDates}`,
        `    unfixed read there: ${NEED} rows ending ${isoDate(s.gapFrom)}; plan fill from FXCM at ${isoDate(e.cursor)}; if FXCM has no bars there: noData, gapBefore ${isoDate(s.gapBefore)}, gapFrom ${isoDate(s.gapFrom)}`,
      ].join('\n');
      assert.ok(out.includes(`${block}\n`) || out.endsWith(block), `${s.symbol} ${s.tf}: report block`);
    }
    // Spot-check the era dates against the fixture definitions.
    assert.ok(out.includes('XAUUSD 15\n') && out.includes('largest hole 2024-10-02 .. 2026-10-19'), 'XAUUSD 15m hole dates');
    assert.ok(out.includes('largest hole 2020-03-17 .. 2026-08-03'), 'USOIL 15m hole dates');
    assert.ok(out.includes('largest hole 2009-09-09 .. 2026-03-16'), 'XAUUSD 2H hole dates');

    assert.deepEqual(fileState(dbPath), initialState, 'size, mtime and SHA-256 unchanged');
    assert.deepEqual(readdirSync(staged.dir).sort(), initialListing, 'no -wal, -shm or other file created');
  });

  test('--symbols and --tfs select the series', () => {
    const res = runCli(staged.gapReportPath, ['--db', dbPath, '--symbols', 'xauusd,USOIL', '--tfs', '15']);
    assert.equal(res.status, 0);
    assert.equal(res.stderr, '');
    assertNoSentinel(res.stdout, 'stdout');
    assert.ok(res.stdout.includes('series reported 2,'), 'two series reported');
    const heads = res.stdout.split('\n').filter(l => /^[A-Z]/.test(l));
    assert.deepEqual(heads, ['USOIL 15', 'XAUUSD 15']);
    assert.deepEqual(fileState(dbPath), initialState, 'database unchanged');
    assert.deepEqual(readdirSync(staged.dir).sort(), initialListing, 'no file created');
  });

  test('bad arguments exit 2 with the usage text', () => {
    const cases = [
      [],
      ['--bogus'],
      ['--db'],
      ['--db', dbPath, 'extra'],
      ['--db', dbPath, '--tfs', '7'],
      ['--db', dbPath, '--symbols', 'bad ticker!'],
      ['--db', dbPath, '--symbols', ','],
    ];
    for (const args of cases) {
      const res = runCli(staged.gapReportPath, args);
      assert.equal(res.status, 2, `exit 2 for ${JSON.stringify(args.filter(a => a !== dbPath))}`);
      assert.equal(res.stdout, '');
      assert.ok(res.stderr.includes('usage: node gap-report.mjs --db <copy.db>'), 'usage printed');
      assertNoSentinel(res.stderr, 'stderr');
    }
    const help = runCli(staged.gapReportPath, ['-h']);
    assert.equal(help.status, 0);
    assert.ok(help.stdout.startsWith('usage: node gap-report.mjs'), 'help printed');
  });

  test('a missing database exits 1 and creates nothing', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-gap-report-missing-'));
    extraDirs.push(dir);
    const missing = path.join(dir, 'nope.db');
    const res = runCli(staged.gapReportPath, ['--db', missing]);
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    assert.ok(res.stderr.includes(`gap-report: database not found: ${missing}`), 'not-found message');
    assertNoSentinel(res.stderr, 'stderr');
    assert.deepEqual(readdirSync(dir), [], 'no file created');
  });

  test('a database whose -wal file holds data is refused with exit 1', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nc-gap-report-wal-'));
    extraDirs.push(dir);
    const live = path.join(dir, 'live.db');
    const store = staged.candleDb.createCandleDB(live);
    try {
      const { symbol, tf, bars } = series[0];
      store.putBars(symbol, tf, bars.slice(-50), { touchMeta: false });
      // The connection stays open, so the committed rows are still in the -wal file.
      assert.ok(statSync(`${live}-wal`).size > 0, 'precondition: -wal holds data');
      const before = { db: fileState(live), wal: fileState(`${live}-wal`) };
      const res = runCli(staged.gapReportPath, ['--db', live]);
      assert.equal(res.status, 1);
      assert.equal(res.stdout, '');
      assert.ok(res.stderr.includes(`${live}-wal holds data`), 'refusal names the -wal file');
      assertNoSentinel(res.stderr, 'stderr');
      assert.deepEqual({ db: fileState(live), wal: fileState(`${live}-wal`) }, before, 'live files unchanged');
    } finally {
      store.close();
    }
  });

  test('importing the module does not run main()', () => {
    assert.equal(typeof staged.gapReport.main, 'function');
    assert.equal(process.exitCode, undefined, 'the in-process import set no exit code');
    const url = pathToFileURL(staged.gapReportPath).href;
    const code = `const m = await import(${JSON.stringify(url)}); console.log(typeof m.main, process.exitCode ?? 'unset');`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...CHILD_ENV }, encoding: 'utf8', timeout: 60_000 });
    assert.equal(res.status, 0);
    assert.equal(res.stdout, 'function unset\n');
    assert.equal(res.stderr, '');
  });
});
