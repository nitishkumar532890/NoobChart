import { lowerTimeframeTicks } from '@luxalgo/vela';
import { syntheticBarTicks } from './providers.js';
import { timeframeToMs } from './custom-tf-providers.js';
import { getNativeRenderer, frameReadableView } from './perf-optimizer.js';
import { showToast, triggerShake } from './toast.js';
import { scopedStorage as localStorage } from '../workspace-cloud.mjs';

const SAVED_REPLAY_KEY = 'noobchart_saved_replay_v1';

const SPEEDS = [
  { label: '0.2x', ms: 3000 },
  { label: '0.5x', ms: 1600 },
  { label: '1x', ms: 900 },
  { label: '2x', ms: 450 },
  { label: '3x', ms: 300 },
  { label: '5x', ms: 180 },
  { label: '10x', ms: 85 },
];

function loadSavedReplay() {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_REPLAY_KEY) || 'null');
    if (raw && typeof raw === 'object' && Number.isFinite(raw.cursorTime)) return raw;
  } catch {}
  return null;
}

function saveReplayState(payload) {
  try {
    localStorage.setItem(SAVED_REPLAY_KEY, JSON.stringify(payload));
  } catch {}
}

function clearSavedReplay() {
  try {
    localStorage.removeItem(SAVED_REPLAY_KEY);
  } catch {}
}

function getChartBars(chart) {
  const r = getNativeRenderer(chart);
  if (Array.isArray(r?.bars)) return r.bars;
  const legacy = chart?.inspect?.()?.bars;
  return Array.isArray(legacy) ? legacy : [];
}

function formatTvDate(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  const day = String(d.getUTCDate()).padStart(2, '0');
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const yr = String(d.getUTCFullYear()).slice(-2);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${weekday} ${day} ${mon} '${yr} ${hh}:${mm}`;
}

export class ReplayController {
  constructor(barEl, { getWorkspace, onBarReveal, onOpen, onClose }) {
    this.barEl = barEl;
    this.getWorkspace = getWorkspace;
    this.onBarReveal = onBarReveal;
    this.onOpen = onOpen;
    this.onClose = onClose;
    this.picking = false;
    this.tickMode = false;
    this.speedMs = 900;
    this.unsubPick = [];
    this.boundChartListeners = [];
    this.menuOpen = false;
    this.replayAnchor = null;
    this.switchingTimeframe = false;
    this.restoringReplay = false;
    this.restoreGen = 0;
    this.overlayEl = null;
    this.continueModal = null;
    this.exitModal = null;
    this.render();
    this.mountModals();
  }

  render() {
    this.barEl.innerHTML = `
      <div class="rp-inner tv-rp-bar">
        <div class="rp-split">
          <button type="button" class="rp-tv-btn rp-select-btn" data-rp-pick title="Select starting bar on chart">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/>
            </svg>
            <span data-rp-pick-label>Select bar</span>
          </button>
          <button type="button" class="rp-tv-caret" data-rp-menu-btn aria-label="Replay jump options" aria-expanded="false">
            <svg viewBox="0 0 10 6" width="9" height="6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 1.5L5 4.5l3.5-3"/></svg>
          </button>
          <div class="rp-popover" data-rp-menu hidden role="menu">
            <div class="rp-pop-head" style="padding:4px 10px 6px;font-size:10.5px;font-weight:700;letter-spacing:.05em;opacity:.65;text-transform:uppercase;">Select starting point</div>
            <button type="button" class="rp-pop-item" data-rp-act="pick">Bar</button>
            <button type="button" class="rp-pop-item" data-rp-act="first">First available date</button>
            <button type="button" class="rp-pop-item" data-rp-act="random">Random bar</button>
            <div class="rp-pop-sep"></div>
            <label class="rp-pop-date">
              <span>Date… (UTC)</span>
              <input type="datetime-local" class="tp-input" data-rp-date>
            </label>
            <label class="rp-pop-check">
              <input type="checkbox" data-rp-ticks>
              <span>Tick-by-tick formation</span>
            </label>
          </div>
        </div>

        <button type="button" class="rp-tv-icon rp-tv-play" data-rp-play disabled title="Play" aria-label="Play replay">
          <svg data-rp-play-ico viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>
        </button>

        <button type="button" class="rp-tv-icon" data-rp-step disabled title="Forward 1 bar" aria-label="Step Forward">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>
          </svg>
        </button>

        <select class="rp-tv-speed" data-rp-speed aria-label="Replay speed">
          ${SPEEDS.map((s) => `<option value="${s.ms}" ${s.ms === this.speedMs ? 'selected' : ''}>${s.label}</option>`).join('')}
        </select>

        <span class="rp-tv-tf" data-rp-tf style="font-size:12px;font-weight:600;padding:0 6px;color:var(--c-text);opacity:.85;">1m</span>

        <button type="button" class="rp-tv-icon" data-rp-end disabled title="Jump to Real-Time" aria-label="Jump to Real-Time">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="5 4 12 12 5 20 5 4"/><polygon points="12 4 19 12 12 20 12 4"/>
          </svg>
        </button>

        <span class="rp-tv-time" data-rp-cursor hidden></span>

        <button type="button" class="rp-tv-icon rp-tv-close" data-rp-close title="Turn Off Bar Replay" aria-label="Turn Off Bar Replay">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M18 6 6 18M6 6l12 12"/>
          </svg>
        </button>
      </div>
    `;

    this.pickBtn = this.barEl.querySelector('[data-rp-pick]');
    this.pickLabelEl = this.barEl.querySelector('[data-rp-pick-label]');
    this.menuBtn = this.barEl.querySelector('[data-rp-menu-btn]');
    this.menuEl = this.barEl.querySelector('[data-rp-menu]');
    this.playBtn = this.barEl.querySelector('[data-rp-play]');
    this.lastPlayState = null;
    this.playIco = this.barEl.querySelector('[data-rp-play-ico]');
    this.pauseIco = this.barEl.querySelector('[data-rp-pause-ico]');
    this.stepBtn = this.barEl.querySelector('[data-rp-step]');
    this.endBtn = this.barEl.querySelector('[data-rp-end]');
    this.ticksCb = this.barEl.querySelector('[data-rp-ticks]');
    this.speedEl = this.barEl.querySelector('[data-rp-speed]');
    this.dateInput = this.barEl.querySelector('[data-rp-date]');
    this.cursorEl = this.barEl.querySelector('[data-rp-cursor]');
    this.tfEl = this.barEl.querySelector('[data-rp-tf]');

    this.pickBtn.addEventListener('click', () => this.togglePickMode());
    this.menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setMenuOpen(!this.menuOpen);
    });
    this.barEl.querySelector('[data-rp-act="pick"]')?.addEventListener('click', () => {
      this.setMenuOpen(false);
      this.togglePickMode(true);
    });
    this.barEl.querySelector('[data-rp-act="first"]')?.addEventListener('click', () => {
      this.setMenuOpen(false);
      void this.selectFirstAvailable();
    });
    this.barEl.querySelector('[data-rp-act="random"]')?.addEventListener('click', () => {
      this.setMenuOpen(false);
      void this.selectRandomBar();
    });
    this.dateInput?.addEventListener('change', async () => {
      if (!this.dateInput.value) return;
      const ms = Date.parse(this.dateInput.value + 'Z');
      this.setMenuOpen(false);
      if (Number.isFinite(ms)) await this.selectDateUtc(ms);
    });
    this.ticksCb?.addEventListener('change', () => {
      this.tickMode = Boolean(this.ticksCb.checked);
      this.applyTickSource();
      showToast(this.tickMode ? 'Tick-by-tick replay enabled' : 'Whole-bar replay enabled', 'info', 1800);
    });
    this.playBtn.addEventListener('click', () => this.togglePlay());
    this.stepBtn.addEventListener('click', () => this.stepOnce());
    this.endBtn.addEventListener('click', () => this.goToRealtime());
    this.speedEl.addEventListener('change', () => {
      this.speedMs = Number(this.speedEl.value) || 900;
      const ws = this.getWorkspace();
      if (ws?.replay?.state?.playing) {
        ws.replay.play(this.speedMs);
      }
      this.persistIfActive();
    });
    this.barEl.querySelector('[data-rp-close]').addEventListener('click', () => this.requestExit());

    document.addEventListener('pointerdown', (e) => {
      if (this.menuOpen && !e.target.closest('.rp-split')) {
        this.setMenuOpen(false);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.picking) {
        this.stopPickMode();
        return;
      }
      if (!this.barEl.classList.contains('is-open')) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
      const ws = this.getWorkspace();
      if (!ws?.replay?.state?.active) return;
      if (e.shiftKey && e.key === 'ArrowDown') {
        e.preventDefault();
        this.togglePlay();
      } else if (e.shiftKey && e.key === 'ArrowRight') {
        e.preventDefault();
        this.stepOnce();
      }
    });
  }

  mountModals() {
    // 1. "Continue your last replay?" dialog (TradingView SS 2)
    const contBackdrop = document.createElement('div');
    contBackdrop.className = 'nc-modal-backdrop tv-rp-modal-backdrop';
    contBackdrop.hidden = true;
    contBackdrop.innerHTML = `
      <div class="tv-rp-modal" role="dialog" aria-modal="true" aria-labelledby="tv-rp-cont-title">
        <button type="button" class="tp-icon-btn tv-rp-x" data-cont-close aria-label="Close">✕</button>
        <h3 id="tv-rp-cont-title">Continue your last replay?</h3>
        <p data-cont-desc>We saved your last replay on the chart, so your progress is safe. Pick up where you left off or start a new one.</p>
        <div class="tv-rp-modal-actions">
          <button type="button" class="tv-rp-mbtn tv-rp-mbtn-sec" data-cont-new>Start new</button>
          <button type="button" class="tv-rp-mbtn tv-rp-mbtn-pri" data-cont-yes>Continue</button>
        </div>
      </div>
    `;
    document.body.appendChild(contBackdrop);
    this.continueModal = contBackdrop;

    contBackdrop.addEventListener('click', (e) => {
      if (e.target === contBackdrop) contBackdrop.hidden = true;
    });
    contBackdrop.querySelector('[data-cont-close]').addEventListener('click', () => {
      contBackdrop.hidden = true;
    });
    contBackdrop.querySelector('[data-cont-new]').addEventListener('click', () => {
      clearSavedReplay();
      contBackdrop.hidden = true;
      this.setOpen(true);
      this.onOpen?.();
      this.togglePickMode(true);
    });
    contBackdrop.querySelector('[data-cont-yes]').addEventListener('click', async () => {
      const saved = loadSavedReplay();
      contBackdrop.hidden = true;
      this.setOpen(true);
      this.onOpen?.();
      if (saved) {
        this.tickMode = Boolean(saved.tickMode);
        if (this.ticksCb) this.ticksCb.checked = this.tickMode;
        if (Number.isFinite(saved.speedMs)) {
          this.speedMs = saved.speedMs;
          this.speedEl.value = String(saved.speedMs);
        }
        await this.startAt(saved.cursorTime);
      }
    });

    // 2. "Exit this replay?" confirmation dialog (TradingView SS 4)
    const exitBackdrop = document.createElement('div');
    exitBackdrop.className = 'nc-modal-backdrop tv-rp-modal-backdrop';
    exitBackdrop.hidden = true;
    exitBackdrop.innerHTML = `
      <div class="tv-rp-modal" role="dialog" aria-modal="true" aria-labelledby="tv-rp-exit-title">
        <button type="button" class="tp-icon-btn tv-rp-x" data-exit-cancel aria-label="Close">✕</button>
        <h3 id="tv-rp-exit-title">Exit this replay?</h3>
        <p>Save the replay to continue it later. Otherwise, your progress will be lost.</p>
        <label class="tv-rp-save-check">
          <input type="checkbox" checked data-exit-save>
          <span>Save this replay</span>
        </label>
        <div class="tv-rp-modal-actions">
          <button type="button" class="tv-rp-mbtn tv-rp-mbtn-sec" data-exit-cancel-btn>Cancel</button>
          <button type="button" class="tv-rp-mbtn tv-rp-mbtn-pri" data-exit-confirm>Exit replay</button>
        </div>
      </div>
    `;
    document.body.appendChild(exitBackdrop);
    this.exitModal = exitBackdrop;

    exitBackdrop.addEventListener('click', (e) => {
      if (e.target === exitBackdrop) exitBackdrop.hidden = true;
    });
    exitBackdrop.querySelector('[data-exit-cancel]').addEventListener('click', () => {
      exitBackdrop.hidden = true;
    });
    exitBackdrop.querySelector('[data-exit-cancel-btn]').addEventListener('click', () => {
      exitBackdrop.hidden = true;
    });
    exitBackdrop.querySelector('[data-exit-confirm]').addEventListener('click', () => {
      const keep = Boolean(exitBackdrop.querySelector('[data-exit-save]')?.checked);
      if (keep) this.persistIfActive();
      else clearSavedReplay();
      exitBackdrop.hidden = true;
      this.stop();
      this.setOpen(false);
      this.onClose?.();
    });
  }

  openFromToolbar(forceOnOnly = false) {
    if (this.barEl.classList.contains('is-open')) {
      if (forceOnOnly) {
        this.togglePickMode(true);
        return true;
      }
      this.requestExit();
      return true;
    }
    const ws = this.getWorkspace();
    const sym = ws?.active?.chart?.market?.symbol || '';
    const saved = loadSavedReplay();
    if (saved && saved.symbol === sym && !ws?.replay?.state?.active) {
      const desc = this.continueModal?.querySelector('[data-cont-desc]');
      if (desc) {
        desc.textContent = `We saved your last ${sym.split(':').pop()} replay at ${formatTvDate(saved.cursorTime)} UTC. Pick up where you left off or start a new one.`;
      }
      this.continueModal.hidden = false;
      return true;
    }
    this.setOpen(true);
    this.togglePickMode(true);
    return true;
  }

  requestExit() {
    const ws = this.getWorkspace();
    if (ws?.replay?.state?.active) {
      this.exitModal.hidden = false;
      return;
    }
    this.stopPickMode();
    this.setOpen(false);
    this.onClose?.();
  }

  setMenuOpen(open) {
    this.menuOpen = Boolean(open);
    if (this.menuEl) this.menuEl.hidden = !this.menuOpen;
    this.menuBtn?.setAttribute('aria-expanded', String(this.menuOpen));
  }

  setOpen(open) {
    this.barEl.classList.toggle('is-open', Boolean(open));
    if (!open) {
      this.setMenuOpen(false);
      this.stopPickMode();
    }
    this.syncUi();
  }

  attachWorkspace(ws) {
    for (const u of this.boundChartListeners) u();
    this.boundChartListeners = [];
    if (!ws) return;

    const handleStep = () => {
      this.syncUi();
      this.persistIfActive();
      const chart = ws.active?.chart;
      if (!chart) return;
      const bars = getChartBars(chart);
      let bar = bars.length ? bars[bars.length - 1] : null;
      if (!bar) {
        const ro = chart.renderer?.dataWindowReadout?.();
        const parseN = (v) => {
          const n = Number(String(v ?? '').replace(/,/g, '').trim());
          return Number.isFinite(n) ? n : null;
        };
        const c = ro?.ohlc ? parseN(ro.ohlc.c ?? ro.ohlc.close) : null;
        if (c != null) {
          bar = {
            open: parseN(ro.ohlc.o ?? ro.ohlc.open) ?? c,
            high: parseN(ro.ohlc.h ?? ro.ohlc.high) ?? c,
            low: parseN(ro.ohlc.l ?? ro.ohlc.low) ?? c,
            close: c,
          };
        }
      }
      if (bar) {
        this.onBarReveal?.({ symbol: chart.market?.symbol, bar });
      }
    };

    const captureReplayAnchor = () => {
      const st = ws?.replay?.state;
      const ch = ws?.active?.chart;
      const cTime = st?.cursorTime ?? ch?.replay?.state?.cursorTime;
      const tvState = ch?.__ncTvReplayState;
      const tfMs = Math.max(1000, timeframeToMs(ch?.market?.timeframe));
      if ((st?.active || ch?.replay?.state?.active) && Number.isFinite(cTime) && ch?.market?.symbol) {
        this.replayAnchor = {
          symbol: ch.market.symbol,
          cursorTime: cTime,
          anchorEnd: Number.isFinite(tvState?.anchorEnd) ? tvState.anchorEnd : cTime + tfMs,
          playing: Boolean(st?.playing || ch?.replay?.state?.playing),
        };
      }
    };

    // TradingView rule: capture the exact cut cursor BEFORE Vela resets replay on timeframe change.
    if (typeof ws.setActiveTimeframe === 'function' && !ws.__ncReplayTfWrapped) {
      ws.__ncReplayTfWrapped = true;
      const origSetActiveTf = ws.setActiveTimeframe.bind(ws);
      ws.setActiveTimeframe = (tf) => {
        captureReplayAnchor();
        if (this.replayAnchor) this.switchingTimeframe = true;
        return origSetActiveTf(tf);
      };
    }

    const bindMarketListener = (cell) => {
      const ch = cell?.chart;
      if (!ch?.on) return;
      if (typeof cell.setTimeframe === 'function' && !cell.__ncReplayTfWrapped) {
        cell.__ncReplayTfWrapped = true;
        const origCellTf = cell.setTimeframe.bind(cell);
        cell.setTimeframe = (tf) => {
          if (ws.active?.chart === ch) {
            captureReplayAnchor();
            if (this.replayAnchor) this.switchingTimeframe = true;
          }
          return origCellTf(tf);
        };
      }
      this.boundChartListeners.push(
        ch.on('replay:tf-unavailable', ({ timeframe: uTf } = {}) => {
          this.switchingTimeframe = false;
          this.restoringReplay = false;
          captureReplayAnchor();
          this.syncUi();
          triggerShake(this.barEl);
          const uTfLabel = uTf
            ? (/^\d+$/.test(String(uTf))
                ? (Number(uTf) % 60 === 0 ? `${Number(uTf) / 60}h` : `${uTf}m`)
                : String(uTf))
            : 'this resolution';
          showToast(
            `Data point unavailable: Historical data for ${uTfLabel} is unavailable for this time point.`,
            'warning',
            3800,
            { force: true }
          );
        }),
        ch.on('replay:moved-to-genesis', () => {
          if (this._suppressMovedToast) return;
          triggerShake(this.barEl);
          showToast(
            'Data point unavailable: Moved to the first point available for playback.',
            'warning',
            3800,
            { force: true }
          );
        }),
        ch.on('replay:unavailable', () => {
          this.switchingTimeframe = false;
          this.restoringReplay = false;
          this.syncUi();
          triggerShake(this.barEl);
          showToast(
            'Data point unavailable: Historical data is unavailable for this time point.',
            'warning',
            3800,
            { force: true }
          );
        }),
        // Forward loading stalled: Vela already paused playback; only refresh the bar so it
        // shows the paused state. The in-chart notice (chart-runtime) is the only message.
        ch.on('replay:forward-stalled', () => {
          this.syncUi();
        }),
        ch.on('load:start', () => {
          if (ws.active?.chart === ch) captureReplayAnchor();
        }),
        ch.on('load:end', async ({ bars }) => {
          if (ws.active?.chart !== ch) return;
          const anchor = this.replayAnchor;
          if (!anchor) {
            this.switchingTimeframe = false;
            return;
          }
          const symbol = ch.market?.symbol;
          if (!symbol || anchor.symbol !== symbol) {
            this.replayAnchor = null;
            this.switchingTimeframe = false;
            if (ws.replay.state.active) this.stop();
            return;
          }
          if (!bars) {
            this.switchingTimeframe = false;
            return;
          }

          const myGen = ++this.restoreGen;
          this.restoringReplay = true;
          ch.__ncReplayHoldView = true;
          try {
            this.setOpen(true);
            this.onOpen?.();
            const tfMs = Math.max(1000, timeframeToMs(ch.market?.timeframe));
            const prePadBars = 360;
            const prevVp = getNativeRenderer(ch)?.coords?.getViewport?.() ?? null;
            const prevPp = getNativeRenderer(ch)?.scene?.panes?.get?.('price');
            const prevManual = prevPp?.manualScale && Number.isFinite(prevPp.manualScale.min) && Number.isFinite(prevPp.manualScale.max) && prevPp.manualScale.max > prevPp.manualScale.min
              ? { min: prevPp.manualScale.min, max: prevPp.manualScale.max } : null;
            const prevSpacing = prevVp?.barSpacing ?? null;
            const prevRightOffset = prevVp?.rightOffset ?? null;

            // Wait for Vela's own replayCarry / replayStart to finish deep history load
            if (ws.replay.state.active && ch.replay?.state?.cursorTime == null) {
              const hintTimer = window.setTimeout(() => {
                if (myGen === this.restoreGen && this.restoringReplay && ch.replay?.state?.cursorTime == null) {
                  showToast('Loading historical bars for replay timeframe...', 'info', 2500);
                }
              }, 700);
              await new Promise((resolve) => {
                let done = false;
                const finish = () => {
                  if (done) return;
                  done = true;
                  clearTimeout(timer);
                  clearTimeout(hintTimer);
                  clearInterval(genWatch);
                  try { offStart?.(); } catch {}
                  try { offEnd?.(); } catch {}
                  resolve();
                };
                const offStart = ch.on?.('replay:start', finish);
                const offEnd = ch.on?.('replay:end', finish);
                const genWatch = window.setInterval(() => {
                  if (myGen !== this.restoreGen || ch.replay?.state?.cursorTime != null) finish();
                }, 30);
                const timer = window.setTimeout(finish, 18000);
                if (myGen !== this.restoreGen || ch.replay?.state?.cursorTime != null || !ws.replay.state.active) finish();
              });
            }
            if (myGen !== this.restoreGen || ws.active?.chart !== ch) return;

            if (ws.replay.state.active && ch.replay?.state?.cursorTime != null) {
              const visibleCount = getChartBars(ch).length;
              if (visibleCount < 240 && typeof ch.replay?.loadMore === 'function') {
                await ch.replay.loadMore(Math.max(400, prePadBars - visibleCount));
              }
            } else {
              const targetFrom = Number.isFinite(anchor.anchorEnd) ? anchor.anchorEnd - tfMs : anchor.cursorTime;
              await ws.replay.start({ from: Math.max(0, targetFrom) });
            }

            if (myGen !== this.restoreGen || ws.active?.chart !== ch) return;
            if (ws.replay.state.active) {
              this.alignViewportAfterCut(ch, {
                preserveZoom: Boolean(prevSpacing),
                prevSpacing,
                prevRightOffset,
                hadManualScale: Boolean(prevManual),
                manualScale: prevManual,
              });
              this.applyTickSource();
              if (anchor.playing && !ws.replay.state.playing) {
                ws.replay.play(this.speedMs);
              }
              this.replayAnchor = {
                symbol,
                cursorTime: ws.replay.state.cursorTime ?? anchor.cursorTime,
                playing: Boolean(anchor.playing),
              };
              this.persistIfActive();
              this.syncUi();
            }
          } catch {} finally {
            ch.__ncReplayHoldView = false;
            if (myGen === this.restoreGen) {
              this.restoringReplay = false;
              this.switchingTimeframe = false;
            }
          }
        })
      );
    };

    for (const cell of ws.cells()) bindMarketListener(cell);

    this.boundChartListeners.push(
      ws.on('cell:created', ({ id }) => bindMarketListener(ws.cell(id))),
      ws.replay.on('replay:start', () => {
        captureReplayAnchor();
        this.applyTickSource();
        handleStep();
      }),
      ws.replay.on('replay:step', () => {
        captureReplayAnchor();
        handleStep();
      }),
      ws.replay.on('replay:tick', handleStep),
      ws.replay.on('replay:play', () => {
        captureReplayAnchor();
        this.syncUi();
      }),
      ws.replay.on('replay:pause', () => {
        captureReplayAnchor();
        this.persistIfActive();
        this.syncUi();
      }),
      ws.replay.on('replay:end', ({ reason } = {}) => {
        if (reason !== 'market' && !this.restoringReplay && !this.switchingTimeframe) {
          this.replayAnchor = null;
          if (reason === 'finished') {
            clearSavedReplay();
            showToast('Reached real-time data — Replay finished', 'info', 2200);
          }
        }
        this.syncUi();
      }),
      ws.on('cell:active', () => this.syncUi()),
    );
    this.syncUi();
  }

  persistIfActive() {
    const ws = this.getWorkspace();
    const st = ws?.replay?.state;
    const chart = ws?.active?.chart;
    if (!st?.active || !Number.isFinite(st.cursorTime) || !chart?.market?.symbol) return;
    saveReplayState({
      symbol: chart.market.symbol,
      timeframe: chart.market.timeframe,
      cursorTime: st.cursorTime,
      tickMode: this.tickMode,
      speedMs: this.speedMs,
    });
  }

  applyTickSource() {
    const ws = this.getWorkspace();
    const chart = ws?.active?.chart;
    if (!chart?.replay) return;
    if (!this.tickMode) {
      chart.replay.setTicks(null);
      return;
    }
    const tf = String(chart.market?.timeframe || '60');
    if (tf !== '1' && tf !== '2') {
      const ltf = lowerTimeframeTicks(chart, '1');
      chart.replay.setTicks(async (bar, ctx) => {
        try {
          const rows = await ltf(bar, ctx);
          if (rows?.length) return rows;
        } catch {}
        return syntheticBarTicks(bar, 12);
      });
    } else {
      chart.replay.setTicks((bar) => syntheticBarTicks(bar, 10));
    }
  }

  ensureCutOverlay(cell) {
    this.removeCutOverlay();
    const hostEl = cell?.host;
    if (!hostEl) return null;
    const ov = document.createElement('div');
    ov.className = 'tv-cut-overlay';
    ov.innerHTML = `
      <div class="tv-cut-curtain" data-cut-curtain></div>
      <div class="tv-cut-line" data-cut-line>
        <span class="tv-cut-scissors" title="Click to cut here">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="6" cy="6" r="3"/><path d="M8.12 8.12 12 12"/><path d="M20 4 8.12 15.88"/><circle cx="6" cy="18" r="3"/><path d="M14.8 14.8 20 20"/>
          </svg>
        </span>
      </div>
      <div class="tv-cut-pill" data-cut-pill>Select bar</div>
    `;
    hostEl.appendChild(ov);
    this.overlayEl = ov;
    return ov;
  }

  removeCutOverlay() {
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
    }
  }

  togglePickMode(forceOn = null) {
    const next = forceOn !== null ? Boolean(forceOn) : !this.picking;
    if (!next) {
      this.stopPickMode();
      return;
    }
    if (this.picking) return;

    const ws = this.getWorkspace();
    const cell = ws?.active;
    const chart = cell?.chart;
    if (!chart) {
      triggerShake(this.pickBtn);
      return;
    }
    this.picking = true;
    this.pickBtn.classList.add('is-picking');
    if (this.pickLabelEl) this.pickLabelEl.textContent = 'Click bar…';

    const ov = this.ensureCutOverlay(cell);
    const curtainEl = ov?.querySelector('[data-cut-curtain]');
    const lineEl = ov?.querySelector('[data-cut-line]');
    const pillEl = ov?.querySelector('[data-cut-pill]');

    const updatePositionPx = (clientX) => {
      if (!ov || !cell.host) return;
      const hostRect = cell.host.getBoundingClientRect();
      const px = Math.round(Math.max(44, Math.min(hostRect.width - 62, clientX - hostRect.left)));
      if (lineEl) lineEl.style.left = `${px}px`;
      if (curtainEl) curtainEl.style.left = `${px}px`;
      if (pillEl) pillEl.style.left = `${px}px`;
      ov.classList.add('has-pos');
    };

    let lastHoverTime = null;
    let lastClientX = null;
    const onHostMove = (e) => {
      lastClientX = e.clientX;
      updatePositionPx(e.clientX);
    };
    cell.host?.addEventListener('pointermove', onHostMove, { passive: true });
    cell.host?.addEventListener('mousemove', onHostMove, { passive: true });

    chart.renderer.set('drawingsInteractive', false);
    const unMove = chart.renderer.onCrosshairMove(({ time }) => {
      if (time != null) {
        lastHoverTime = time;
        chart.renderer.setExternalCrosshair(time);
        if (pillEl) pillEl.textContent = `Re: ${formatTvDate(time)}`;
        ov?.classList.add('has-pos');
      }
    });
    const unClick = chart.renderer.onClick(async ({ time }) => {
      const r = getNativeRenderer(chart);
      let pickedTime = time ?? lastHoverTime;
      if (pickedTime == null && r?.coords && r.coords.barCount > 0 && lastClientX != null) {
        const plotRect = (r.dataCanvas || r.plot || cell.host)?.getBoundingClientRect?.();
        if (plotRect) {
          const lx = lastClientX - plotRect.left;
          const idx = Math.max(0, Math.min(r.coords.barCount - 1, Math.round(r.coords.xToLogical(lx))));
          pickedTime = r.coords.logicalToTime(idx);
        }
      }
      const anchorX = pickedTime != null && r?.coords ? r.coords.timeToX(pickedTime) : null;
      this.stopPickMode();
      if (pickedTime == null) return;
      await this.startAt(pickedTime, { preserveZoom: true, anchorX });
    });
    this.unsubPick.push(
      () => chart.renderer.set('drawingsInteractive', true),
      () => chart.renderer.setExternalCrosshair(null),
      () => cell.host?.removeEventListener('pointermove', onHostMove),
      () => cell.host?.removeEventListener('mousemove', onHostMove),
      () => this.removeCutOverlay(),
      unMove,
      unClick,
    );
  }

  stopPickMode() {
    if (!this.picking) return;
    this.picking = false;
    this.pickBtn.classList.remove('is-picking');
    if (this.pickLabelEl) this.pickLabelEl.textContent = 'Select bar';
    for (const u of this.unsubPick) {
      try { u(); } catch {}
    }
    this.unsubPick = [];
    this.removeCutOverlay();
    this.syncUi();
  }

  alignViewportAfterCut(chart, { preserveZoom = false, prevSpacing = null, prevRightOffset = null, hadManualScale = false, manualScale = null } = {}) {
    const r = getNativeRenderer(chart);
    if (!r?.coords) return;
    const n = r.coords.barCount;
    const w = r.coords.width;
    if (!(n > 0) || !(w > 0)) return;
    const pp = r.scene?.panes?.get?.('price');
    const keepRight = preserveZoom && Number.isFinite(prevRightOffset);
    const rightOffset = keepRight ? prevRightOffset : Math.max(8, r.scene?.style?.margins?.right ?? 12);
    let rawSpacing;
    if (preserveZoom && Number.isFinite(prevSpacing) && prevSpacing > 0) {
      rawSpacing = prevSpacing;
    } else if (n < 40) {
      const targetVisible = Math.max(45, Math.min(90, n + 35));
      rawSpacing = w / ((targetVisible + rightOffset) * (r.coords.spacingScale || 1));
    } else {
      frameReadableView(chart);
      return;
    }
    if (typeof r.applyViewport === 'function') {
      r.applyViewport({ barSpacing: rawSpacing, rightOffset });
    } else {
      const clamped = r.clampViewport(rawSpacing, rightOffset);
      r.coords.setViewport(clamped);
      r.targetBarSpacing = clamped.barSpacing;
    }
    if (hadManualScale && pp) {
      if (manualScale && Number.isFinite(manualScale.min) && Number.isFinite(manualScale.max) && manualScale.max > manualScale.min) {
        pp.manualScale = { ...manualScale };
        pp.scale = { ...manualScale };
        pp.scaleTarget = { ...manualScale };
        pp.initialized = true;
      } else {
        r.computeScales?.();
        r.easeScales?.(10000);
        if (pp.scaleTarget && pp.scaleTarget.max > pp.scaleTarget.min) {
          pp.scale = { ...pp.scaleTarget };
          pp.manualScale = { ...pp.scaleTarget };
          pp.initialized = true;
        }
      }
      r.axisScaleButtons?.reposition?.();
    } else if (!hadManualScale) {
      chart.renderer?.set?.('autoScale', true);
      for (const pane of r.scene?.panes?.values?.() || []) pane.manualScale = null;
      for (const sl of r.scene?.indicatorScales?.values?.() || []) sl.manualScale = null;
    }
    r.scheduler?.invalidate?.(4);
    r.emitViewportChange?.();
  }

  async ensureDeepHistory(targetBars = 4000) {
    const ws = this.getWorkspace();
    const chart = ws?.active?.chart;
    if (!chart) return null;
    const isReplayActive = Boolean(ws?.replay?.state?.active);
    if (isReplayActive && typeof chart.replay?.loadMore === 'function') {
      for (let i = 0; i < 80; i++) {
        const curLen = getChartBars(chart).length;
        if (curLen >= targetBars) break;
        const res = await chart.replay.loadMore(Math.min(3500, targetBars - curLen));
        if (!res || res.genesis || !(res.added > 0)) break;
      }
      return chart.replay.bounds;
    }
    const curLen = getChartBars(chart).length;
    if (curLen < targetBars) {
      await chart.setMarket?.({ bars: targetBars });
      await chart.ready?.();
      if (typeof chart.historyComplete === 'function') await chart.historyComplete();
    }
    return chart.replay.bounds;
  }

  async selectFirstAvailable() {
    const ws = this.getWorkspace();
    const chart = ws?.active?.chart;
    if (!ws || !chart) return;
    const tfMs = Math.max(1000, timeframeToMs(chart.market?.timeframe || '15'));
    this._suppressMovedToast = true;
    try {
      const targetAnchor = tfMs >= 14_400_000 ? Date.UTC(1990, 0, 1) : Date.UTC(2005, 0, 1);
      await this.startAt(targetAnchor, { preserveZoom: false });
      const cTime = ws?.replay?.state?.cursorTime;
      if (ws?.replay?.state?.active && Number.isFinite(cTime)) {
        return;
      }
    } catch {}
    finally {
      this._suppressMovedToast = false;
    }
    const target = tfMs >= 14_400_000 ? 150_000 : 80_000;
    const bounds = await this.ensureDeepHistory(target);
    if (!bounds || !Number.isFinite(bounds.first)) {
      triggerShake(this.barEl);
      showToast('Wait for candles to load first.', 'warn');
      return;
    }
    await this.startAt(bounds.first, { preserveZoom: false });
  }

  async selectRandomBar() {
    const ws = this.getWorkspace();
    const chart = ws?.active?.chart;
    if (!ws || !chart) return;
    const isReplayActive = Boolean(ws?.replay?.state?.active);
    const curLen = getChartBars(chart).length;
    if (curLen < 1600) {
      showToast('Loading historical bars for random selection...', 'info', 1800);
      await this.ensureDeepHistory(3600);
    }
    let target = null;
    if (!isReplayActive) {
      const bars = getChartBars(chart);
      if (bars.length > 20) {
        const minIdx = Math.min(10, Math.floor(bars.length * 0.05));
        const maxIdx = Math.max(minIdx + 1, bars.length - 12);
        const picked = minIdx + Math.floor(Math.random() * (maxIdx - minIdx));
        target = bars[picked]?.time ?? null;
      }
    } else {
      const bounds = chart.replay.bounds;
      const tfMs = timeframeToMs(chart.market?.timeframe || '60');
      if (bounds && bounds.last - bounds.first > tfMs * 24) {
        const minT = bounds.first + tfMs * 10;
        const maxT = bounds.last - tfMs * 12;
        if (maxT > minT) target = minT + Math.random() * (maxT - minT);
      }
    }
    if (target == null) {
      await this.rewindBars(Math.floor(40 + Math.random() * 180));
      return;
    }
    await this.startAt(target, { preserveZoom: false });
  }

  async selectDateUtc(ms) {
    const ws = this.getWorkspace();
    const chart = ws?.active?.chart;
    if (!ws || !chart || !Number.isFinite(ms)) return;
    const bounds = chart.replay.bounds;
    const tfMs = Math.max(1000, timeframeToMs(chart.market?.timeframe || '15'));
    const liveCutoff = ws.replay.state.active && chart.replay.state.forwardExhausted === false
      ? Date.now() - tfMs
      : bounds?.last;
    if (bounds && liveCutoff != null && ms >= liveCutoff) {
      triggerShake(this.barEl);
      showToast('Selected date is at or after the latest candle.', 'warn', 2400);
      return;
    }
    if (!bounds || ms < bounds.first || ms >= bounds.last) {
      showToast(`Loading bars at ${formatTvDate(ms)} UTC...`, 'info', 2500);
    }
    await this.startAt(ms, { preserveZoom: false });
    const actualCursor = ws?.replay?.state?.cursorTime;
    if (Number.isFinite(actualCursor) && ms < actualCursor - tfMs * 2) {
      showToast(`Earliest available bar reached — started at ${formatTvDate(actualCursor)} UTC`, 'info', 2600);
    }
  }

  goToRealtime() {
    const ws = this.getWorkspace();
    this.stopPickMode();
    if (ws?.replay?.state?.active) {
      ws.replay.stop();
    }
    clearSavedReplay();
    this.setOpen(false);
    this.onClose?.();
  }

  async rewindBars(count) {
    const ws = this.getWorkspace();
    const chart = ws?.active?.chart;
    if (!ws || !chart) return;
    const bounds = chart.replay.bounds;
    if (!bounds) {
      triggerShake(this.barEl);
      showToast('Wait for candles to load first.', 'warn');
      return;
    }
    const tf = String(chart.market?.timeframe || '60');
    const stepMs = timeframeToMs(tf);
    const target = Math.max(bounds.first, bounds.last - count * stepMs);
    await this.startAt(target, { preserveZoom: false });
  }

  async startAt(fromMs, { preserveZoom = false, anchorX = null } = {}) {
    const ws = this.getWorkspace();
    const chart = ws?.active?.chart;
    if (!ws) return;
    const prevSpacing = preserveZoom ? getNativeRenderer(chart)?.coords?.getViewport?.()?.barSpacing : null;
    this.stopPickMode();
    if (chart) chart.__ncReplayHoldView = true;
    try {
      await ws.replay.start({ from: fromMs, preserveView: preserveZoom, anchorX });
      this.applyTickSource();
      if (chart && !(preserveZoom && Number.isFinite(anchorX))) {
        requestAnimationFrame(() => this.alignViewportAfterCut(chart, { preserveZoom, prevSpacing }));
      }
      this.persistIfActive();
      this.syncUi();
    } catch {
      triggerShake(this.barEl);
      showToast('Could not start replay at that bar.', 'error');
    } finally {
      if (chart) chart.__ncReplayHoldView = false;
    }
  }

  togglePlay() {
    const ws = this.getWorkspace();
    if (!ws?.replay?.state?.active) return;
    if (ws.replay.state.playing) {
      ws.replay.pause();
    } else {
      this.applyTickSource();
      ws.replay.play(this.speedMs);
    }
    this.syncUi();
  }

  stepOnce() {
    const ws = this.getWorkspace();
    if (!ws?.replay?.state?.active) return;
    if (this.tickMode) {
      ws.replay.stepUpdate();
    } else {
      ws.replay.step();
    }
    this.syncUi();
  }

  stop() {
    const ws = this.getWorkspace();
    this.stopPickMode();
    ws?.replay?.stop?.();
    this.syncUi();
  }

  syncUi() {
    const ws = this.getWorkspace();
    const st = ws?.replay?.state;
    const chartSt = ws?.active?.chart?.replay?.state;
    const active = Boolean(st?.active || chartSt?.active);
    const playing = Boolean(st?.playing || chartSt?.playing);
    const cursorTime = st?.cursorTime ?? chartSt?.cursorTime ?? (active ? this.replayAnchor?.cursorTime : null);

    this.playBtn.disabled = !active;
    this.stepBtn.disabled = !active;
    this.endBtn.disabled = !active;
    if (this.lastPlayState !== playing) {
      this.lastPlayState = playing;
      if (playing) {
        this.playBtn.title = 'Pause';
        this.playBtn.setAttribute('aria-label', 'Pause replay');
        this.playBtn.innerHTML = `<svg data-rp-pause-ico viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/></svg>`;
      } else {
        this.playBtn.title = 'Play';
        this.playBtn.setAttribute('aria-label', 'Play replay');
        this.playBtn.innerHTML = `<svg data-rp-play-ico viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>`;
      }
      this.playIco = this.playBtn.querySelector('[data-rp-play-ico]');
      this.pauseIco = this.playBtn.querySelector('[data-rp-pause-ico]');
    }
    if (this.tfEl) {
      const tfRaw = String(ws?.active?.chart?.market?.timeframe || '15');
      this.tfEl.textContent = /^\d+$/.test(tfRaw) ? (Number(tfRaw) >= 60 && Number(tfRaw) % 60 === 0 ? `${Number(tfRaw) / 60}h` : `${tfRaw}m`) : tfRaw;
    }

    if (this.cursorEl) {
      if (active && Number.isFinite(cursorTime)) {
        this.cursorEl.hidden = false;
        this.cursorEl.textContent = formatTvDate(cursorTime);
        if (this.dateInput) this.dateInput.value = new Date(cursorTime).toISOString().slice(0, 16);
      } else {
        this.cursorEl.hidden = true;
      }
    }
  }
}
