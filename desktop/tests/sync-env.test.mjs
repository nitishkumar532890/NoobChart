// Self-test of the sync test environment (desktop/tests/helpers/sync-env.mjs, task 1.8 of
// .kiro/specs/p0-history-gaps-replay-sync). The round-trip checks use behavior that the fix keeps
// (preservation 3.10): an explicit Global Sync toggle mirrors to other windows through the master
// key, and drawings travel through the localStorage pulse when BroadcastChannel is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as legacy from './helpers/p0-legacy.mjs';
import {
  createSyncEnv,
  importGlobalSync,
  importLegacyGlobalSync,
  installer,
  scanGlobals,
  uncoveredGlobals,
  hooksActive,
  StorageEvent,
  SyncEnvStorage,
  DEFAULT_NOW,
  DEFAULT_ORIGIN,
  GLOBAL_SYNC_URL,
} from './helpers/sync-env.mjs';

const MASTER = 'nc_w2_global_drawings_v1';
const MIGRATION = 'nc_w2_enable_all_sync_v1';
const PULSE = 'noobchart_global_sync_pulse_v1';

function envFor(t, opts) {
  const env = createSyncEnv(opts);
  t.after(() => env.dispose());
  return env;
}

test('sync-env: windows of one origin share a store, and storage events reach only the other windows', (t) => {
  const env = envFor(t, { windows: [{}, { search: '?nc_win=w2' }, { url: 'https://other.example/chart' }] });
  const [a, b, c] = env.windows;
  assert.deepEqual(env.windows.map((w) => env.label(w)), ['main', 'w2', 'main#2']);
  assert.equal(a.location.href, `${DEFAULT_ORIGIN}/chart`);
  assert.equal(b.location.search, '?nc_win=w2');
  assert.equal(c.location.origin, 'https://other.example');
  assert.ok(a.localStorage instanceof SyncEnvStorage);
  assert.notEqual(a.localStorage, b.localStorage, 'each window has its own Storage object');
  const got = { a: env.recordEvents(a, 'storage'), b: env.recordEvents(b, 'storage'), c: env.recordEvents(c, 'storage') };

  assert.equal(a.localStorage.getItem('k'), null);
  a.localStorage.setItem('k', 1);
  assert.equal(b.localStorage.getItem('k'), '1', 'same origin: one backing store, String() values');
  assert.equal(c.localStorage.getItem('k'), null, 'another origin: its own store');
  assert.equal(got.b.length, 0, 'events are queued as tasks');
  assert.equal(env.flush(), 1);
  assert.equal(got.a.length, 0, 'the writer gets no event');
  assert.equal(got.c.length, 0);
  const [ev] = got.b;
  assert.ok(ev instanceof StorageEvent);
  assert.equal(ev.type, 'storage');
  assert.equal(ev.target, b);
  assert.deepEqual([ev.key, ev.oldValue, ev.newValue, ev.url], ['k', null, '1', a.location.href]);
  assert.equal(ev.storageArea, b.localStorage, 'storageArea is the receiver Storage');

  b.localStorage.setItem('k', '2');
  b.localStorage.removeItem('k');
  b.localStorage.removeItem('k');
  env.flush();
  assert.deepEqual(got.a.map((e) => [e.key, e.oldValue, e.newValue, e.url, e.storageArea === a.localStorage]), [
    ['k', '1', '2', b.location.href, true],
    ['k', '2', null, b.location.href, true],
  ], 'removeItem of a missing key fires nothing');
  assert.equal(got.b.length, 1);

  a.localStorage.setItem('x', 'one');
  a.localStorage.setItem('y', { toString: () => 'obj' });
  assert.equal(a.localStorage.length, 2);
  assert.deepEqual([0, 1, 2, -1].map((i) => a.localStorage.key(i)), ['x', 'y', null, null]);
  a.localStorage.clear();
  a.localStorage.clear();
  env.flush();
  assert.deepEqual(got.b.slice(1).map((e) => [e.key, e.oldValue, e.newValue]), [
    ['x', null, 'one'],
    ['y', null, 'obj'],
    [null, null, null],
  ], 'clear() of an empty store fires nothing');
  assert.equal(b.localStorage.length, 0);

  c.localStorage.setItem('k', 'other');
  env.flush();
  assert.equal(got.a.length + got.b.length, 2 + 4, 'other-origin writes never reach this origin');
  assert.equal(String(a.localStorage), '[object Storage]');
  assert.throws(() => a.localStorage.getItem(), TypeError);
  assert.throws(() => a.localStorage.setItem('k'), TypeError);
  assert.throws(() => a.localStorage.setItem(Symbol('k'), 'v'), TypeError);
});

test('sync-env: no storage event when setItem stores the value already there', (t) => {
  const env = envFor(t, { storage: { k: 'v' }, windows: [{}, { search: '?nc_win=w2' }] });
  const [a, b] = env.windows;
  const got = env.recordEvents(b, 'storage');
  assert.deepEqual(env.pending(), { microtasks: 0, tasks: 0, timers: 0 }, 'seeding fires nothing');
  a.localStorage.setItem('k', 'v');
  assert.equal(env.flush(), 0);
  a.localStorage.setItem('k', 'w');
  a.localStorage.setItem('k', 'w');
  assert.equal(env.flush(), 1);
  assert.deepEqual(got.map((e) => [e.oldValue, e.newValue]), [['v', 'w']]);
});

test('sync-env: separate envs share no store, events or clock', (t) => {
  const one = envFor(t, { windows: [{}, { search: '?nc_win=w2' }] });
  const two = envFor(t, { windows: [{}, { search: '?nc_win=w2' }], now: DEFAULT_NOW + 1000 });
  const got = two.recordEvents(two.windows[1], 'storage');
  one.windows[0].localStorage.setItem('k', '1');
  assert.equal(two.windows[0].localStorage.getItem('k'), null);
  assert.equal(two.flush(), 0);
  assert.equal(one.flush(), 1);
  assert.equal(got.length, 0);
  one.advance(50);
  assert.equal(one.now(), DEFAULT_NOW + 50);
  assert.equal(two.now(), DEFAULT_NOW + 1000);
  assert.deepEqual(one.snapshot(), { k: '1' });
  one.seed({ k: null, m: 0 });
  assert.deepEqual(one.snapshot(), { m: '0' }, 'seed: null removes, values are strings');
  assert.deepEqual(two.snapshot(), {});
});

test('sync-env: CustomEvent dispatch on one window reaches only its own listeners', (t) => {
  const env = envFor(t, { windows: [{}, { search: '?nc_win=w2' }] });
  const [a, b] = env.windows;
  const gotA = env.recordEvents(a, 'noobchart:probe');
  const gotB = env.recordEvents(b, 'noobchart:probe');
  let calls = 0;
  const listener = () => { calls += 1; };
  a.addEventListener('noobchart:probe', listener);
  a.dispatchEvent(new a.CustomEvent('noobchart:probe', { detail: { n: 1 } }));
  assert.equal(gotA.length, 1, 'dispatch is synchronous');
  assert.deepEqual(gotA[0].detail, { n: 1 });
  assert.equal(gotA[0].target, a);
  assert.equal(gotB.length, 0);
  a.removeEventListener('noobchart:probe', listener);
  a.dispatchEvent(new a.CustomEvent('noobchart:probe'));
  assert.equal(calls, 1);
  assert.equal(gotA.length, 2);
});

test('sync-env: BroadcastChannel is undefined, __ncSyncGuardInstalled is per window, network APIs are blocked', async (t) => {
  class FakeChannel {}
  const env = envFor(t, {
    windows: [{}, { search: '?nc_win=web', syncGuard: false }, { search: '?nc_win=bc', props: { BroadcastChannel: FakeChannel } }],
  });
  const [a, b, c] = env.windows;
  assert.ok(Object.hasOwn(a, 'BroadcastChannel'));
  assert.equal(a.BroadcastChannel, undefined);
  assert.equal(c.BroadcastChannel, FakeChannel, '`props` can supply a channel');
  assert.equal(a.__ncSyncGuardInstalled, true);
  assert.equal('__ncSyncGuardInstalled' in b, false, 'web build: the flag is absent');
  const web = envFor(t, { syncGuard: false });
  assert.equal('__ncSyncGuardInstalled' in web.windows[0], false);

  await assert.rejects(a.fetch('https://example.invalid/'), /network access is blocked \(fetch\)/);
  assert.throws(() => new b.WebSocket('wss://example.invalid/'), /network access is blocked \(WebSocket\)/);
  assert.deepEqual(env.blocked(), [{ window: 'main', api: 'fetch' }, { window: 'web', api: 'WebSocket' }]);
});

test('sync-env: timers, microtasks and the fake clock run only when the env advances', (t) => {
  const env = envFor(t, { windows: [{}, { search: '?nc_win=w2' }] });
  const [a, b] = env.windows;
  const log = [];
  assert.equal(a.Date.now(), DEFAULT_NOW);
  assert.equal(new a.Date().getTime(), DEFAULT_NOW);
  assert.equal(new a.Date(0).getTime(), 0);

  a.setTimeout((x) => log.push([x, a.Date.now()]), 24, 'debounced');
  const cancelled = a.setTimeout(() => log.push('cancelled'), 10);
  b.clearTimeout(cancelled);
  a.clearTimeout(cancelled);
  a.queueMicrotask(() => log.push('micro'));
  assert.deepEqual(log, []);
  assert.deepEqual(env.pending(), { microtasks: 1, tasks: 0, timers: 1 });
  assert.equal(env.flush(), 1);
  assert.deepEqual(log, ['micro']);
  env.advance(23);
  assert.equal(env.now(), DEFAULT_NOW + 23);
  assert.deepEqual(log, ['micro']);
  env.advance(1);
  assert.deepEqual(log, ['micro', ['debounced', DEFAULT_NOW + 24]]);

  b.setTimeout(() => b.setTimeout(() => log.push(['nested', b.Date.now()]), 100), 50);
  env.settle();
  assert.deepEqual(log.at(-1), ['nested', DEFAULT_NOW + 174]);

  b.setTimeout(() => { throw new Error('boom'); }, 0);
  assert.throws(() => env.advance(0), /boom/);

  const got = env.recordEvents(a, 'storage');
  a.setTimeout(() => log.push('closed'), 5);
  b.localStorage.setItem('k', '1');
  env.closeWindow(a);
  env.advance(10);
  assert.equal(log.includes('closed'), false, 'a closed window loses its timers');
  assert.equal(got.length, 0, 'and the events still queued for it');
  assert.equal(env.isClosed(a), true);
  assert.throws(() => installer(env, { window: a }), /is closed/);
});

test('sync-env: each importGlobalSync call gives a fresh instance bound to its own window', async (t) => {
  const env = envFor(t, { windows: [{}, { search: '?nc_win=web', syncGuard: false }] });
  const [a, b] = env.windows;
  const gsA = await importGlobalSync(env, { window: a });
  const gsB = await importGlobalSync(env, { window: b });
  assert.notEqual(gsA, gsB);
  assert.equal(a.__ncRunAsGlobalSyncApply, gsA.runAsGlobalSyncApply, "the module's handle lands on its window");
  assert.equal(b.__ncRunAsGlobalSyncApply, gsB.runAsGlobalSyncApply);
  assert.notEqual(gsA.runAsGlobalSyncApply, gsB.runAsGlobalSyncApply);
  assert.equal(Object.hasOwn(globalThis, '__ncRunAsGlobalSyncApply'), false, 'the real globalThis is not written');
  const urls = env.bindings().map((x) => new URL(x.url));
  for (const u of urls) {
    assert.equal(u.pathname, GLOBAL_SYNC_URL.pathname);
    assert.match(u.search, /^\?case=\d+$/);
  }
  assert.notEqual(urls[0].search, urls[1].search);
  assert.deepEqual(env.bindings().map((x) => [x.window, x.legacy, x.module]), [[a, false, gsA], [b, false, gsB]]);

  // `window` is read lazily on every call; each instance keeps reading its own.
  assert.equal(gsB.getWindowKey(), 'web');
  assert.equal(gsA.getWindowKey(), 'main');
  assert.equal(gsB.isMainWindow(), false);

  // The guard flag is read per window at import: desktop mode in `a`, web build in `b`.
  const changedB = env.recordEvents(b, 'noobchart:global-sync-changed');
  assert.equal(gsA.isGlobalSyncEnabled(), true);
  assert.equal(a.localStorage.getItem(MASTER), '1', 'a desktop boot runs the enable-all migration');
  assert.equal(gsB.isGlobalSyncEnabled(), false, 'web build: a secondary window boots with Global Sync off');
  gsA.setGlobalSyncEnabled(false);
  env.flush();
  assert.equal(b.localStorage.getItem(MASTER), '0');
  assert.equal(changedB.length, 0, 'the web-build instance ignores the master key');
  assert.deepEqual(env.missingReads(), []);

  await assert.rejects(importGlobalSync(env, { window: a, query: urls[0].searchParams.get('case') }), /already imported/);
});

test('sync-env: live global-sync round trip between two Mac windows, using only provided globals', async (t) => {
  const env = envFor(t, { windows: [{}, { search: '?nc_win=w2' }] });
  const [a, b] = env.windows;
  const gsA = await importGlobalSync(env, { window: a });
  const gsB = await importGlobalSync(env, { window: b });
  const storageA = env.recordEvents(a, 'storage');
  const storageB = env.recordEvents(b, 'storage');
  const changedB = env.recordEvents(b, 'noobchart:global-sync-changed');

  assert.equal(gsA.isGlobalSyncEnabled(), true, 'a fresh Mac install boots with Global Sync on');
  env.flush();
  assert.equal(gsB.isGlobalSyncEnabled(), true);

  // Drawings: debounced 24 ms, then the localStorage pulse (no BroadcastChannel) reaches window b.
  const seenA = [];
  const seenB = [];
  gsA.subscribeGlobalDrawingsSync((msg) => seenA.push(msg));
  gsB.subscribeGlobalDrawingsSync((msg) => seenB.push({ msg, applying: gsB.isApplyingGlobalSync() }));
  const drawings = [{ id: 'd1', type: 'trend', points: [{ time: 1, price: 2650.5 }] }];
  gsA.broadcastGlobalDrawingsUpdate('fxcm:xauusd', { version: 1, drawings });
  env.advance(23);
  assert.equal(seenB.length, 0);
  env.advance(1);
  assert.equal(seenB.length, 1);
  const { msg, applying } = seenB[0];
  assert.equal(applying, true, 'subscribers run inside runAsGlobalSyncApply');
  assert.deepEqual([msg.type, msg.symbolKey, msg.senderWinKey, msg.senderTabId], ['drawings:update', 'FXCM:XAUUSD', 'main', 'tab-1']);
  assert.deepEqual(msg.doc.drawings, drawings);
  assert.equal(msg.doc.updatedAt, DEFAULT_NOW + 24, 'timestamps come from the fake clock');
  assert.equal(seenA.length, 0, 'the sender does not hear its own pulse');
  assert.ok(storageB.some((e) => e.key === PULSE));
  assert.equal(storageA.some((e) => e.key === PULSE), false);

  // Global Sync: an explicit toggle in `a` mirrors to `b` through the master key's storage event.
  gsA.setGlobalSyncEnabled(false);
  assert.equal(a.localStorage.getItem(MASTER), '0');
  assert.equal(gsB.isGlobalSyncEnabled(), true, 'not before the event is delivered');
  env.flush();
  assert.equal(gsB.isGlobalSyncEnabled(), false);
  assert.equal(changedB.at(-1).detail.active, false);
  const lastMaster = storageB.filter((e) => e.key === MASTER).at(-1);
  assert.deepEqual([lastMaster.oldValue, lastMaster.newValue, lastMaster.url], ['1', '0', a.location.href]);
  assert.equal(storageA.some((e) => e.key === MASTER), false, 'the writer gets no event');
  gsB.setGlobalSyncEnabled(true);
  env.flush();
  assert.equal(gsA.isGlobalSyncEnabled(), true);

  assert.deepEqual(env.missingReads(), []);
  assert.deepEqual(env.blocked(), []);
  assert.deepEqual(env.opened(), []);
  for (const label of ['main', 'w2']) {
    assert.ok(env.writes().some((w) => w.window === label && w.prop === '__ncRunAsGlobalSyncApply'), label);
  }
});

test('sync-env: the legacy copy loads through loadLegacyGlobalSync({ install }) and talks to the live module', async (t) => {
  const env = envFor(t, {
    storage: { [MIGRATION]: '1', [MASTER]: '1' },
    windows: [{}, { search: '?nc_win=w2' }, { search: '?nc_win=w3' }],
  });
  const [a, b, c] = env.windows;
  const gsOld = await legacy.loadLegacyGlobalSync({ install: installer(env, { window: a }) });
  assert.equal(a.__ncRunAsGlobalSyncApply, gsOld.runAsGlobalSyncApply, 'bound to window a');
  const gsNew = await importGlobalSync(env, { window: b });
  const gsOld2 = await importLegacyGlobalSync(env, { window: c });
  assert.notEqual(gsOld2, gsOld);
  assert.equal(c.__ncRunAsGlobalSyncApply, gsOld2.runAsGlobalSyncApply);
  assert.deepEqual(env.bindings().map((x) => [env.label(x.window), x.legacy]), [['main', true], ['w2', false], ['w3', true]]);
  assert.match(env.bindings()[0].url, /\/fixtures\/p0-legacy\/chart\/global-sync\.js\?legacy=/);

  for (const gs of [gsOld, gsNew, gsOld2]) assert.equal(gs.isGlobalSyncEnabled(), true);
  gsOld.setGlobalSyncEnabled(false);
  env.flush();
  assert.equal(gsNew.isGlobalSyncEnabled(), false);
  assert.equal(gsOld2.isGlobalSyncEnabled(), false);
  gsNew.setGlobalSyncEnabled(true);
  env.flush();
  assert.equal(gsOld.isGlobalSyncEnabled(), true);
  assert.deepEqual(env.missingReads(), []);

  const install = installer(env, { window: a });
  install();
  assert.throws(() => install(), /install\(\) ran twice/, 'one install per import');
});

test('sync-env: global-sync.js reaches only for globals the env provides (static scan)', (t) => {
  const env = envFor(t, { windows: [{}, { search: '?nc_win=web', syncGuard: false }] });
  const legacySrc = readFileSync(legacy.legacyUrl('chart/global-sync.js'), 'utf8');
  assert.deepEqual(scanGlobals(legacySrc), {
    reads: ['__ncDesktopNewWindow', '__ncSyncGuardInstalled', 'addEventListener', 'clearTimeout', 'dispatchEvent', 'localStorage', 'location', 'open', 'setTimeout', 'webkit'],
    writes: ['__ncRunAsGlobalSyncApply'],
    bare: ['BroadcastChannel', 'CustomEvent', 'Date', 'queueMicrotask'],
  });
  for (const src of [readFileSync(GLOBAL_SYNC_URL, 'utf8'), legacySrc]) {
    for (const window of env.windows) assert.deepEqual(uncoveredGlobals(src, env, { window }), { reads: [], bare: [] });
  }

  const probe = [
    '// window.inComment and fetch()',
    "const s = 'window.inString', d = \"document\";",
    'const t = `${window.inTemplate} window.notCode ${`${navigator}`}`;',
    'const r = /window.inRegex/g, half = 4 / 2;',
    'window.read1; globalThis?.read2; window.wrote = 1; if (window.eq == 1) {}',
    'typeof document; fetch(); x.localStorage; ({ sessionStorage: 1 }); const open = 1;',
  ].join('\n');
  assert.deepEqual(scanGlobals(probe), {
    reads: ['eq', 'inTemplate', 'read1', 'read2'],
    writes: ['wrote'],
    bare: ['document', 'fetch', 'navigator'],
  });
  assert.deepEqual(uncoveredGlobals(probe, env), { reads: ['eq', 'inTemplate', 'read1', 'read2'], bare: ['document', 'navigator'] });
});

test('sync-env: dispose leaves globalThis as it was and removes the load hook', async () => {
  const names = [
    'window', 'self', 'document', 'location', 'localStorage', 'sessionStorage', 'navigator', 'CustomEvent', 'StorageEvent',
    'BroadcastChannel', 'Date', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'fetch', 'WebSocket',
    '__ncSyncGuardInstalled', '__ncRunAsGlobalSyncApply',
  ];
  const snapshot = () => ({
    keys: Reflect.ownKeys(globalThis).map(String).sort(),
    props: names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
  });
  assert.equal(hooksActive(), false, 'earlier tests disposed their envs');
  // The first descriptor read of Node's lazy WebSocket global loads undici, which adds
  // Symbol(undici.globalDispatcher.*) keys. Take one throwaway snapshot so that is not counted.
  snapshot();
  const before = snapshot();
  const env = createSyncEnv({ windows: [{}, { search: '?nc_win=w2' }] });
  assert.equal(hooksActive(), true);
  const gsA = await importGlobalSync(env, { window: 0 });
  const gsB = await importLegacyGlobalSync(env, { window: 1 });
  assert.equal(gsB.isGlobalSyncEnabled(), true);
  gsA.setGlobalSyncEnabled(false);
  gsA.broadcastGlobalDrawingsUpdate('EURUSD', { drawings: [] }, { immediate: true });
  env.settle();
  assert.equal(gsB.isGlobalSyncEnabled(), false);
  env.dispose();
  env.dispose();
  assert.equal(hooksActive(), false);
  assert.deepEqual(snapshot(), before);
  assert.throws(() => env.flush(), /disposed/);
});
