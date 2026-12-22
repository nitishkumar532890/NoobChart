import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

function loadDeviceTier({ nativeProfile = null, deviceMemory, hardwareConcurrency = 4, dpr = 2, benchMs = 4 } = {}) {
  let nowVal = 1000;
  const dataset = {};
  const window = Object.assign(new EventTarget(), {
    devicePixelRatio: dpr,
    __NC_DEVICE_PROFILE__: nativeProfile,
    CustomEvent: class CustomEvent extends Event {
      constructor(type, init = {}) { super(type); this.detail = init.detail; }
    },
  });
  const ctx = {
    fillStyle: '',
    fillRect() { nowVal += benchMs / 600; },
    beginPath() {},
    arc() {},
    fill() {},
  };
  const document = Object.assign(new EventTarget(), {
    readyState: 'complete',
    documentElement: { dataset },
    createElement: () => ({ width: 0, height: 0, getContext: () => ctx }),
  });
  const navigator = { hardwareConcurrency };
  if (deviceMemory !== undefined) navigator.deviceMemory = deviceMemory;
  vm.runInNewContext(readFileSync(new URL('../macos/device-tier.js', import.meta.url), 'utf8'), {
    window,
    document,
    navigator,
    performance: { now: () => nowVal },
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    CustomEvent: window.CustomEvent,
  });
  return { api: window.__ncDeviceTier, dataset, window };
}

test('auto device tier classifies native Mac profiles into lite, normal, and ultra silently', () => {
  const ultra = loadDeviceTier({
    nativeProfile: { source: 'native', ramGB: 16, cores: 12, arch: 'x86_64', lowPower: false, thermal: 'nominal', backingScale: 2 },
  });
  assert.equal(ultra.api.tier, 'ultra');
  assert.equal(ultra.dataset.ncTier, 'ultra');
  assert.equal(ultra.api.config.maxDpr, 2.0);
  assert.equal(ultra.api.config.tickPollMs, 120);

  const normal = loadDeviceTier({
    nativeProfile: { source: 'native', ramGB: 8, cores: 8, arch: 'x86_64', lowPower: false, thermal: 'nominal', backingScale: 2 },
  });
  assert.equal(normal.api.tier, 'normal');
  assert.equal(normal.api.config.tickPollMs, 250);

  const liteRam = loadDeviceTier({
    nativeProfile: { source: 'native', ramGB: 4, cores: 4, arch: 'x86_64', lowPower: false, thermal: 'nominal', backingScale: 2 },
  });
  assert.equal(liteRam.api.tier, 'lite');
  assert.equal(liteRam.api.config.maxDpr, 1.5);
  assert.equal(liteRam.api.config.indicatorFlushMs, 180);
  assert.equal(liteRam.api.config.smoothMotion, false);

  const liteBattery = loadDeviceTier({
    nativeProfile: { source: 'native', ramGB: 16, cores: 12, arch: 'x86_64', lowPower: true, thermal: 'nominal', backingScale: 2 },
  });
  assert.equal(liteBattery.api.tier, 'lite');

  const normalWarm = loadDeviceTier({
    nativeProfile: { source: 'native', ramGB: 16, cores: 12, arch: 'x86_64', lowPower: false, thermal: 'fair', backingScale: 2 },
  });
  assert.equal(normalWarm.api.tier, 'normal');
});

test('browser fallback handles WebKit missing deviceMemory and slow Canvas2D probe', () => {
  const slowGpu = loadDeviceTier({ hardwareConcurrency: 8, benchMs: 45 });
  assert.equal(slowGpu.api.tier, 'lite');
  const fastWebkit = loadDeviceTier({ hardwareConcurrency: 8, benchMs: 5 });
  assert.equal(fastWebkit.api.tier, 'normal'); // no deviceMemory => never falsely promotes to ultra
});

test('live thermal notification steps down immediately and frame watchdog protects smoothness', () => {
  const { api, dataset } = loadDeviceTier({
    nativeProfile: { source: 'native', ramGB: 16, cores: 12, arch: 'x86_64', lowPower: false, thermal: 'nominal', backingScale: 2 },
  });
  const changes = [];
  api.subscribe((snap, reason) => changes.push([snap.tier, reason]));
  assert.equal(api.tier, 'ultra');

  api.applyNativeProfile({ ramGB: 16, cores: 12, arch: 'x86_64', lowPower: false, thermal: 'serious', backingScale: 2 });
  assert.equal(api.tier, 'lite');
  assert.equal(dataset.ncTier, 'lite');
  assert.deepEqual(changes[0], ['lite', 'native-profile']);

  // Frame-budget watchdog steps ultra -> normal after 2 slow windows (60 slow active frames).
  const w = loadDeviceTier({
    nativeProfile: { source: 'native', ramGB: 16, cores: 12, arch: 'x86_64', lowPower: false, thermal: 'nominal', backingScale: 2 },
  });
  for (let i = 0; i < 60; i++) w.api.recordFrameMs(60);
  assert.equal(w.api.tier, 'normal');
});

test('security hardening: SVG icon sanitizer and badge escaping present in runtime modules', () => {
  const fx = readFileSync(new URL('../macos/fxcm-provider.js', import.meta.url), 'utf8');
  const tools = readFileSync(new URL('../macos/tv-tools.js', import.meta.url), 'utf8');
  const swift = readFileSync(new URL('../macos/NoobChartApp.swift', import.meta.url), 'utf8');
  assert.match(fx, /const escapeXml=s=>/);
  assert.match(fx, /const short=escapeXml\(/);
  assert.match(fx, /inflightBars=new Map\(\)/);
  assert.match(fx, /jitter\(base\)/);
  assert.match(tools, /<script\|<foreignObject\|javascript:\|\\son\[a-z\]\+\\s\*=/);
  assert.match(swift, /func isAllowedWebViewUrl/);
  assert.match(swift, /device-tier/);
  assert.match(swift, /thermalStateDidChangeNotification/);
});
