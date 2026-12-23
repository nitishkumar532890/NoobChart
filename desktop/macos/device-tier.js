// Automatic pre-paint device capability tiering (lite / normal / ultra).
// Runs silently at document_start with ZERO user picker UI.
// Keeps every chart feature available on every device while scaling heavy
// background work, cache budgets, polling cadence, and DPR caps smoothly.
// Hardware tier (RAM, cores, canvas probe) sets foreground quality: maxDpr,
// tickPollMs, smoothMotion, indicatorFlushMs. Pressure tier (also Low Power
// Mode, thermal state, slow-frame watchdog) sets only the background budgets.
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

    // Pressure classification. Low Power Mode and thermal throttling step the pressure tier down,
    // which lowers background budgets only (see effectiveConfig); foreground quality follows the
    // hardware tier.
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

  // Hardware tier: RAM, cores and the canvas probe only. Low Power Mode and thermal state are
  // pressure inputs and never change it.
  function classifyHardware(profile, benchMs = null) {
    const p = profile && typeof profile === 'object' ? profile : {};
    return classify({ ...p, lowPower: false, thermal: 'nominal' }, benchMs);
  }

  const tierIdx = t => TIER_ORDER.indexOf(t);
  const minTier = (a, b) => (tierIdx(a) <= tierIdx(b) ? a : b);

  // Foreground keys follow the hardware tier; every other key follows the pressure tier.
  const FOREGROUND_KEYS = Object.freeze(['maxDpr', 'tickPollMs', 'smoothMotion', 'indicatorFlushMs']);
  const configCache = new Map();
  function effectiveConfig(hwTier, pressureTier) {
    const key = `${hwTier}:${pressureTier}`;
    let cfg = configCache.get(key);
    if (!cfg) {
      if (hwTier === pressureTier) {
        cfg = TIER_CONFIGS[hwTier];
      } else {
        const fg = {};
        for (const k of FOREGROUND_KEYS) fg[k] = TIER_CONFIGS[hwTier][k];
        cfg = Object.freeze({ ...TIER_CONFIGS[pressureTier], ...fg });
      }
      configCache.set(key, cfg);
    }
    return cfg;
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
  // hwTier: hardware only. tier: pressure tier (also Low Power Mode, thermal state and the
  // frame watchdog), never above hwTier. `tier` and dataset.ncTier report the pressure tier.
  let hwTier = classifyHardware(profile, profile.benchMs);
  let tier = minTier(classify(profile, profile.benchMs), hwTier);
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

  function setTiers(nextHwTier, nextTier, reason) {
    if (!TIER_CONFIGS[nextHwTier] || !TIER_CONFIGS[nextTier]) return false;
    const nextPressure = minTier(nextTier, nextHwTier);
    if (nextHwTier === hwTier && nextPressure === tier) return false;
    hwTier = nextHwTier;
    tier = nextPressure;
    lastChangeAt = Date.now();
    applyDomAttr(tier);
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
    const nextHwTier = classifyHardware(profile, profile.benchMs);
    const nextTier = minTier(classify(profile, profile.benchMs), nextHwTier);
    // Step the pressure tier down immediately on thermal/battery pressure; wait 30s cooldown
    // before stepping back up. A reading after the cooldown also clears a watchdog step-down.
    if (tierIdx(nextTier) < tierIdx(tier) || Date.now() - lastChangeAt > 30_000) {
      setTiers(nextHwTier, nextTier, 'native-profile');
    } else {
      setTiers(nextHwTier, tier, 'native-profile');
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
        // Slow frames lower the pressure tier only; the hardware tier keeps foreground quality.
        const curIdx = tierIdx(tier);
        if (curIdx > 0 && Date.now() - lastChangeAt > 15_000) {
          setTiers(hwTier, TIER_ORDER[curIdx - 1], 'frame-budget');
        }
      }
    } else {
      slowWindows = 0;
    }
  }

  function getSnapshot() {
    return { tier, hardwareTier: hwTier, profile: { ...profile }, config: effectiveConfig(hwTier, tier) };
  }

  applyDomAttr(tier);
  if (typeof document !== 'undefined' && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => applyDomAttr(tier), { once: true });
  }

  window.__ncDeviceTier = {
    get tier() { return tier; },
    get hardwareTier() { return hwTier; },
    get profile() { return { ...profile }; },
    get config() { return effectiveConfig(hwTier, tier); },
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
