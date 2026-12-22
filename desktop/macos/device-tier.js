// Automatic pre-paint device capability tiering (lite / normal / ultra).
// Runs silently at document_start with ZERO user picker UI.
// Keeps every chart feature available on every device while scaling heavy
// background work, cache budgets, polling cadence, and DPR caps smoothly.
(() => {
  'use strict';
  if (typeof window === 'undefined' || window.__ncDeviceTier) return;

  const TIER_ORDER = ['lite', 'normal', 'ultra'];
  const TIER_CONFIGS = Object.freeze({
    lite: Object.freeze({
      tier: 'lite',
      maxDpr: 1.5,
      tickPollMs: 500,
      tickPollHiddenMs: 3000,
      adjacentPrefetchMax: 2,
      maxBarMemo: 16,
      maxRetainBars: 4000,
      indicatorFlushMs: 180,
      maxBackfillTarget: 600,
      warmDelayMs: 1200,
      maxMemEntries: 48,
      smoothMotion: false,
    }),
    normal: Object.freeze({
      tier: 'normal',
      maxDpr: 2.0,
      tickPollMs: 250,
      tickPollHiddenMs: 1800,
      adjacentPrefetchMax: 6,
      maxBarMemo: 32,
      maxRetainBars: 12000,
      indicatorFlushMs: 0,
      maxBackfillTarget: 1200,
      warmDelayMs: 400,
      maxMemEntries: 128,
      smoothMotion: true,
    }),
    ultra: Object.freeze({
      tier: 'ultra',
      maxDpr: 2.0,
      tickPollMs: 120,
      tickPollHiddenMs: 1000,
      adjacentPrefetchMax: 12,
      maxBarMemo: 64,
      maxRetainBars: 24000,
      indicatorFlushMs: 0,
      maxBackfillTarget: 1800,
      warmDelayMs: 150,
      maxMemEntries: 256,
      smoothMotion: true,
    }),
  });

  function runCanvasProbe() {
    try {
      if (typeof document === 'undefined' || !document.createElement) return null;
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const ctx = canvas.getContext && canvas.getContext('2d');
      if (!ctx) return null;
      const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      for (let i = 0; i < 600; i++) {
        ctx.fillStyle = (i & 1) ? '#111827' : '#e5e7eb';
        ctx.fillRect((i * 7) & 127, (i * 5) & 127, 12, 12);
        if ((i & 7) === 0) {
          ctx.beginPath();
          ctx.arc(64, 64, (i & 31) + 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      return Math.max(0, t1 - t0);
    } catch {
      return null;
    }
  }

  function classify(profile, benchMs = null) {
    const p = profile && typeof profile === 'object' ? profile : {};
    const ramGB = Number.isFinite(p.ramGB) ? p.ramGB : 0;
    const cores = Number.isFinite(p.cores) ? p.cores : 0;
    const arch = String(p.arch || '').toLowerCase();
    const lowPower = Boolean(p.lowPower);
    const thermal = String(p.thermal || 'nominal').toLowerCase();
    const isAppleSilicon = arch === 'arm64' || arch === 'aarch64';

    // Thermal throttling or Low Power Mode always steps down silently to protect responsiveness.
    if (lowPower || thermal === 'serious' || thermal === 'critical') {
      return 'lite';
    }
    if ((ramGB > 0 && ramGB <= 6) || (cores > 0 && cores <= 4)) {
      return 'lite';
    }
    if (benchMs !== null && Number.isFinite(benchMs) && benchMs > 28) {
      return 'lite';
    }
    if (thermal === 'fair') {
      return 'normal';
    }
    const ultraCpu = cores >= 10 || (isAppleSilicon && cores >= 8);
    if (ramGB >= 16 && ultraCpu && (benchMs === null || benchMs < 12)) {
      return 'ultra';
    }
    return 'normal';
  }

  function gatherInitialProfile() {
    const native = window.__NC_DEVICE_PROFILE__;
    if (native && typeof native === 'object' && native.source === 'native') {
      return {
        source: 'native',
        ramGB: Number(native.ramGB) || 0,
        cores: Number(native.cores) || 0,
        arch: String(native.arch || ''),
        lowPower: Boolean(native.lowPower),
        thermal: String(native.thermal || 'nominal'),
        backingScale: Number(native.backingScale) || Number(window.devicePixelRatio) || 1,
        benchMs: null,
      };
    }
    const nav = typeof navigator !== 'undefined' ? navigator : {};
    const benchMs = runCanvasProbe();
    return {
      source: 'browser',
      ramGB: Number(nav.deviceMemory) || 0,
      cores: Number(nav.hardwareConcurrency) || 4,
      arch: '',
      lowPower: false,
      thermal: 'nominal',
      backingScale: Number(window.devicePixelRatio) || 1,
      benchMs,
    };
  }

  const listeners = new Set();
  let profile = gatherInitialProfile();
  let tier = classify(profile, profile.benchMs);
  let lastChangeAt = 0;

  // Lightweight rolling active-frame P95 watchdog (zero idle CPU cost).
  const frameSamples = [];
  let slowWindows = 0;

  function applyDomAttr(nextTier) {
    try {
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.dataset.ncTier = nextTier;
      }
    } catch {}
  }

  function setTier(nextTier, reason) {
    if (!TIER_CONFIGS[nextTier] || nextTier === tier) return false;
    tier = nextTier;
    lastChangeAt = Date.now();
    applyDomAttr(nextTier);
    const snap = getSnapshot();
    for (const fn of listeners) {
      try { fn(snap, reason); } catch {}
    }
    try {
      window.dispatchEvent(new CustomEvent('noobchart:device-tier', { detail: { ...snap, reason } }));
    } catch {}
    return true;
  }

  function applyNativeProfile(next) {
    if (!next || typeof next !== 'object') return tier;
    profile = {
      source: 'native',
      ramGB: Number(next.ramGB) || profile.ramGB || 0,
      cores: Number(next.cores) || profile.cores || 0,
      arch: String(next.arch || profile.arch || ''),
      lowPower: Boolean(next.lowPower),
      thermal: String(next.thermal || 'nominal'),
      backingScale: Number(next.backingScale) || profile.backingScale || 1,
      benchMs: profile.benchMs,
    };
    const nextTier = classify(profile, profile.benchMs);
    const curIdx = TIER_ORDER.indexOf(tier);
    const nextIdx = TIER_ORDER.indexOf(nextTier);
    // Step down immediately on thermal/battery pressure; wait 30s cooldown before stepping back up.
    if (nextIdx < curIdx || Date.now() - lastChangeAt > 30_000) {
      setTier(nextTier, 'native-profile');
    }
    return tier;
  }

  function recordFrameMs(dt) {
    if (!Number.isFinite(dt) || dt <= 0 || dt > 500) return;
    frameSamples.push(dt);
    if (frameSamples.length < 30) return;
    const sorted = frameSamples.slice().sort((a, b) => a - b);
    frameSamples.length = 0;
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    if (p95 > 45) {
      slowWindows += 1;
      if (slowWindows >= 2) {
        slowWindows = 0;
        const curIdx = TIER_ORDER.indexOf(tier);
        if (curIdx > 0 && Date.now() - lastChangeAt > 15_000) {
          setTier(TIER_ORDER[curIdx - 1], 'frame-budget');
        }
      }
    } else {
      slowWindows = 0;
    }
  }

  function getSnapshot() {
    return { tier, profile: { ...profile }, config: TIER_CONFIGS[tier] };
  }

  applyDomAttr(tier);
  if (typeof document !== 'undefined' && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => applyDomAttr(tier), { once: true });
  }

  window.__ncDeviceTier = {
    get tier() { return tier; },
    get profile() { return { ...profile }; },
    get config() { return TIER_CONFIGS[tier]; },
    classify,
    configs: TIER_CONFIGS,
    applyNativeProfile,
    recordFrameMs,
    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
})();
