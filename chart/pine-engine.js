import { showToast } from './toast.js';
import { cloudSync } from './supabase-sync.js';
import { scopedStorage as localStorage } from '../workspace-cloud.mjs';

const PINE_SCRIPTS_KEY = 'noobchart_pine_scripts_v1';

export const STARTER_SCRIPTS = [
  {
    id: 'pine_ema_cross',
    title: 'EMA Fast & Slow Cross',
    code: `//@version=5
indicator("EMA Fast & Slow Cross", overlay=true)
fastLen = input.int(9, "Fast EMA", minval=1)
slowLen = input.int(21, "Slow EMA", minval=1)
fast = ta.ema(close, fastLen)
slow = ta.ema(close, slowLen)
plot(fast, title="Fast EMA", color=#2962ff, linewidth=2)
plot(slow, title="Slow EMA", color=#ff9800, linewidth=2)
plotshape(ta.crossover(fast, slow), style=shape.triangleup, location=location.belowbar, color=#26a69a, size=size.tiny, title="Bull Cross")
plotshape(ta.crossunder(fast, slow), style=shape.triangledown, location=location.abovebar, color=#ef5350, size=size.tiny, title="Bear Cross")`,
  },
  {
    id: 'pine_rsi_zones',
    title: 'RSI Custom Zones',
    code: `//@version=5
indicator("RSI Custom Zones", overlay=false)
len = input.int(14, "RSI Length", minval=2)
r = ta.rsi(close, len)
plot(r, title="RSI", color=#2bb693, linewidth=2)
hline(70, "Overbought", color=#ef5350)
hline(50, "Midline", color=#787b86)
hline(30, "Oversold", color=#26a69a)`,
  },
  {
    id: 'pine_channel',
    title: 'Highest / Lowest Channel (20)',
    code: `//@version=5
indicator("Highest / Lowest Channel (20)", overlay=true)
len = input.int(20, "Lookback", minval=2)
hi = ta.highest(high, len)
lo = ta.lowest(low, len)
mid = (hi + lo) / 2
p1 = plot(hi, title="Upper", color=#2bb693, linewidth=1)
p2 = plot(lo, title="Lower", color=#ef5350, linewidth=1)
plot(mid, title="Mid", color=#8b949e, linewidth=1)
fill(p1, p2, color=color.new(#2bb693, 92))`,
  },
  {
    id: 'pine_boxes_levels',
    title: 'Swing Zones & Labels (Pine v5)',
    code: `//@version=5
indicator("Swing Zones & Labels", overlay=true, max_boxes_count=40, max_labels_count=40)
len = input.int(12, "Swing Length", minval=3)
hi = ta.highest(high, len)
lo = ta.lowest(low, len)
var box[] zones = array.new_box()
if barstate.islast
    if array.size(zones) > 0
        for i = 0 to array.size(zones) - 1
            box.delete(array.get(zones, i))
        array.clear(zones)
    bHi = box.new(math.max(0, bar_index - len), hi, bar_index + 6, hi * 0.9992, border_color=#2962ff, bgcolor=color.new(#2962ff, 86))
    bLo = box.new(math.max(0, bar_index - len), lo * 1.0008, bar_index + 6, lo, border_color=#26a69a, bgcolor=color.new(#26a69a, 86))
    array.push(zones, bHi)
    array.push(zones, bLo)`,
  },
];

export function loadPineScripts() {
  try {
    const list = JSON.parse(localStorage.getItem(PINE_SCRIPTS_KEY) || 'null');
    if (Array.isArray(list) && list.length) return list;
  } catch {}
  return [
    {
      id: 'pine_custom_default',
      title: 'My Custom Indicator',
      code: `//@version=5
indicator("My Custom Indicator", overlay=true)
len = input.int(20, "Length", minval=1)
plot(ta.ema(close, len), title="EMA", color=#2962ff, linewidth=2)`,
    },
  ];
}

export function savePineScripts(list) {
  try {
    localStorage.setItem(PINE_SCRIPTS_KEY, JSON.stringify(list));
    cloudSync.scheduleSync('pine', () => cloudSync.pushPineScripts(), 300);
  } catch {}
}

export function registerSavedPineScripts() {
  return loadPineScripts();
}

export function extractPineTitle(source, fallback = 'Custom Indicator') {
  const m = String(source || '').match(/(?:indicator|strategy|library)\s*\(\s*["']([^"']+)["']/);
  return m?.[1]?.trim() || fallback;
}

export class PineEditorController {
  constructor(legacyHostEl, { getWorkspace, onScriptsChanged }) {
    this.legacyHostEl = legacyHostEl || null;
    this.getWorkspace = getWorkspace;
    this.onScriptsChanged = onScriptsChanged;
    this.scripts = loadPineScripts();
    this.activeScript = this.scripts[0];
    this.hostEl = null;
    this.header = null;
    this.logs = [
      { kind: 'info', time: this.nowTag(), text: 'Ready · Pine Script v5/v6 Worker Engine (@luxalgo/vela-pinets)' },
    ];
    this.activeHandles = new Map();
    this.open = false;
  }

  nowTag() {
    const d = new Date();
    return d.toTimeString().slice(0, 8);
  }

  logConsole(text, kind = 'info') {
    this.logs.push({ kind, time: this.nowTag(), text: String(text || '') });
    if (this.logs.length > 60) this.logs.shift();
    this.renderConsole();
  }

  renderConsole() {
    if (!this.consoleEl) return;
    this.consoleEl.innerHTML = this.logs
      .map(
        (l) =>
          `<div class="nc-pine-log is-${l.kind}"><span class="nc-pine-log-t">${l.time}</span><span class="nc-pine-log-msg"></span></div>`
      )
      .join('');
    const rows = this.consoleEl.querySelectorAll('.nc-pine-log-msg');
    this.logs.forEach((l, i) => {
      if (rows[i]) rows[i].textContent = l.text;
    });
    this.consoleEl.scrollTop = this.consoleEl.scrollHeight;
  }

  mount(bodyEl, header) {
    this.hostEl = bodyEl;
    this.header = header || null;
    this.open = true;
    this.render();
  }

  unmount() {
    this.open = false;
    this.hostEl = null;
    this.header = null;
  }

  focusEditor() {
    window.setTimeout(() => this.codeEl?.focus(), 20);
  }

  render() {
    if (!this.hostEl) return;
    this.hostEl.className = 'nc-pine-panel-root';
    this.hostEl.innerHTML = `
      <div class="nc-pine-head">
        <div class="nc-pine-left">
          <input type="text" class="tp-input nc-pine-title-input" data-pine-title-input maxlength="64" value="${(this.activeScript?.title || 'My Custom Indicator').replace(/"/g, '&quot;')}" placeholder="My Custom Indicator" aria-label="Indicator name">
          <button type="button" class="nc-pine-tool-btn" data-pine-new title="New script">+ New</button>
          <label class="nc-pine-tool-btn" style="cursor:pointer;" title="Open .pine or .txt file">
            Open
            <input type="file" accept=".pine,.txt" hidden data-pine-open-file>
          </label>
          <button type="button" class="nc-pine-tool-btn" data-pine-save title="Save script">Save</button>
        </div>
        <div class="nc-pine-actions">
          <button type="button" class="nc-pine-add-btn" data-pine-add>
            <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M4 2.8l9 5.2-9 5.2V2.8z"/></svg>
            <span>Add to chart</span>
          </button>
          <button type="button" class="tp-icon-btn" data-pine-max title="Maximize / Restore" aria-label="Maximize Pine Editor">⛶</button>
          <button type="button" class="tp-icon-btn" data-pine-close title="Close Pine Editor" aria-label="Close Pine Editor">✕</button>
        </div>
      </div>

      <div class="nc-pine-editor-wrap">
        <div class="nc-pine-gutter" data-pine-gutter aria-hidden="true">1</div>
        <textarea class="nc-pine-code" data-pine-code spellcheck="false" aria-label="Pine Script v5/v6 source editor"></textarea>
      </div>

      <div class="nc-pine-console-box">
        <div class="nc-pine-console-head">
          <span>Console</span>
          <button type="button" class="nc-pine-clear-btn" data-pine-clear-log>Clear</button>
        </div>
        <div class="nc-pine-console" data-pine-console></div>
      </div>

      <div class="nc-pine-foot">
        <span data-pine-cursor-pos>Line 1, Col 1</span>
        <span data-pine-engine-tag>Pine v5/v6 · Worker Engine</span>
      </div>
    `;

    this.titleInputEl = this.hostEl.querySelector('[data-pine-title-input]');
    this.gutterEl = this.hostEl.querySelector('[data-pine-gutter]');
    this.codeEl = this.hostEl.querySelector('[data-pine-code]');
    this.consoleEl = this.hostEl.querySelector('[data-pine-console]');
    this.cursorPosEl = this.hostEl.querySelector('[data-pine-cursor-pos]');
    this.addBtnEl = this.hostEl.querySelector('[data-pine-add]');

    if (this.activeScript) this.codeEl.value = this.activeScript.code;

    const updateGutterAndCursor = () => {
      if (!this.codeEl) return;
      const val = this.codeEl.value || '';
      if (this.gutterEl) {
        const lines = Math.max(1, val.split('\n').length);
        let out = '';
        for (let i = 1; i <= lines; i++) out += (i === 1 ? '' : '\n') + i;
        this.gutterEl.textContent = out;
        this.gutterEl.scrollTop = this.codeEl.scrollTop;
      }
      if (this.cursorPosEl) {
        const pos = this.codeEl.selectionStart || 0;
        const head = val.slice(0, pos);
        const line = head.split('\n').length;
        const col = pos - head.lastIndexOf('\n');
        this.cursorPosEl.textContent = `Line ${line}, Col ${col}`;
      }
    };
    this.updateGutter = updateGutterAndCursor;
    updateGutterAndCursor();
    this.renderConsole();

    this.codeEl.addEventListener('input', updateGutterAndCursor);
    this.codeEl.addEventListener('click', updateGutterAndCursor);
    this.codeEl.addEventListener('keyup', updateGutterAndCursor);
    this.codeEl.addEventListener('scroll', () => {
      if (this.gutterEl) this.gutterEl.scrollTop = this.codeEl.scrollTop;
    });
    this.codeEl.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = this.codeEl.selectionStart;
        const end = this.codeEl.selectionEnd;
        const v = this.codeEl.value;
        this.codeEl.value = v.slice(0, start) + '  ' + v.slice(end);
        this.codeEl.selectionStart = this.codeEl.selectionEnd = start + 2;
        updateGutterAndCursor();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void this.runOnChart();
      } else if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        this.saveCurrent();
      }
    });

    const syncTitleToCode = (commitLog = false) => {
      if (!this.titleInputEl || !this.activeScript) return;
      const rawName = this.titleInputEl.value.trim() || 'My Custom Indicator';
      this.titleInputEl.value = rawName;
      this.activeScript.title = rawName;
      if (this.codeEl) {
        const curCode = this.codeEl.value || '';
        const declRe = /((?:indicator|strategy|library)\s*\(\s*)(["'])([^"']*)(\2)/;
        if (declRe.test(curCode)) {
          this.codeEl.value = curCode.replace(declRe, `$1$2${rawName.replace(/"/g, '\\"')}$2`);
          this.activeScript.code = this.codeEl.value;
          updateGutterAndCursor();
        }
      }
      savePineScripts(this.scripts);
      this.onScriptsChanged?.();
      if (commitLog) this.logConsole(`Indicator name set to "${rawName}"`, 'ok');
    };

    this.titleInputEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        syncTitleToCode(true);
        this.titleInputEl.blur();
      }
    });
    this.titleInputEl?.addEventListener('blur', () => syncTitleToCode(false));

    this.hostEl.querySelector('[data-pine-new]').addEventListener('click', () => {
      const id = `pine_custom_${Date.now()}`;
      const fresh = {
        id,
        title: 'My Custom Indicator',
        code: `//@version=5\nindicator("My Custom Indicator", overlay=true)\nlen = input.int(20, "Length", minval=1)\nplot(ta.ema(close, len), title="EMA", color=#2962ff, linewidth=2)`,
      };
      this.scripts.unshift(fresh);
      savePineScripts(this.scripts);
      this.activeScript = fresh;
      this.refreshSelect();
      this.codeEl.value = fresh.code;
      updateGutterAndCursor();
      this.onScriptsChanged?.();
      this.logConsole(`Created new script "${fresh.title}"`, 'info');
    });

    this.hostEl.querySelector('[data-pine-open-file]')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const code = await file.text();
      const title = extractPineTitle(code, file.name.replace(/\.[^.]+$/, ''));
      const fresh = { id: `pine_file_${Date.now()}`, title, code };
      this.scripts.unshift(fresh);
      savePineScripts(this.scripts);
      this.activeScript = fresh;
      this.refreshSelect();
      this.codeEl.value = code;
      updateGutterAndCursor();
      this.onScriptsChanged?.();
      this.logConsole(`Opened "${title}" from ${file.name}`, 'info');
      e.target.value = '';
    });

    this.hostEl.querySelector('[data-pine-save]').addEventListener('click', () => this.saveCurrent());
    this.addBtnEl.addEventListener('click', () => void this.runOnChart());
    this.hostEl.querySelector('[data-pine-clear-log]')?.addEventListener('click', () => {
      this.logs = [];
      this.renderConsole();
    });
    this.hostEl.querySelector('[data-pine-max]')?.addEventListener('click', () => {
      this.header?.setMaximized?.(!this.header.maximized);
    });
    this.hostEl.querySelector('[data-pine-close]').addEventListener('click', () => {
      this.setOpen(false);
    });
  }

  refreshSelect() {
    if (this.titleInputEl && this.activeScript) {
      this.titleInputEl.value = this.activeScript.title || 'My Custom Indicator';
    }
  }

  saveCurrent() {
    const code = this.codeEl?.value ?? this.activeScript?.code ?? '';
    const typedTitle = this.titleInputEl?.value?.trim();
    const title = typedTitle || extractPineTitle(code, this.activeScript?.title || 'My Custom Indicator');
    if (this.activeScript) {
      this.activeScript.title = title;
      this.activeScript.code = code;
    }
    savePineScripts(this.scripts);
    this.refreshSelect();
    this.onScriptsChanged?.();
    this.logConsole(`Saved "${title}"`, 'ok');
    return { title, code, id: this.activeScript?.id };
  }

  async runOnChart() {
    const saved = this.saveCurrent();
    const cell = this.getWorkspace()?.active;
    const chart = cell?.chart;
    if (!chart) {
      this.logConsole('No active chart available.', 'err');
      return;
    }

    const t0 = performance.now();
    const scriptKey = `${cell.id}:${saved.id}`;
    const existingHandle = this.activeHandles.get(scriptKey);
    const liveIds = new Set((chart.indicators?.() || []).map((i) => i.id));

    if (this.addBtnEl) this.addBtnEl.disabled = true;
    this.logConsole(`Compiling & running "${saved.title}"…`, 'info');

    try {
      if (existingHandle && liveIds.has(existingHandle.id) && typeof existingHandle.updateCode === 'function') {
        const res = await existingHandle.updateCode(saved.code);
        const dt = Math.round(performance.now() - t0);
        if (res?.ok) {
          this.logConsole(`✓ Updated "${saved.title}" on chart (${dt}ms)`, 'ok');
          showToast(`Updated ${saved.title}`, 'success', 1600);
        } else {
          const msg = res?.error?.message || 'Pine compilation error';
          this.logConsole(`✕ ${msg}`, 'err');
          showToast(msg, 'error', 3600);
        }
      } else {
        const handle = chart.addIndicator(saved.code, { language: 'pine' });
        this.activeHandles.set(scriptKey, handle);
        let settled = false;
        handle.on?.('ready', () => {
          if (settled) return;
          settled = true;
          const dt = Math.round(performance.now() - t0);
          this.logConsole(`✓ Added "${handle.title || saved.title}" to chart (${dt}ms)`, 'ok');
          showToast(`Added ${handle.title || saved.title}`, 'success', 1700);
        });
        handle.on?.('error', (ev) => {
          settled = true;
          const errObj = ev?.error || ev;
          const msg = errObj?.message || String(errObj || 'Pine execution error');
          this.logConsole(`✕ ${msg}`, 'err');
          showToast(msg, 'error', 3800);
        });
        handle.on?.('alert', (ev) => {
          if (ev?.message) this.logConsole(`🔔 Alert: ${ev.message}`, 'warn');
        });
      }
    } catch (err) {
      const msg = err?.message || String(err || 'Execution failed');
      this.logConsole(`✕ ${msg}`, 'err');
      showToast(msg, 'error', 3600);
    } finally {
      if (this.addBtnEl) this.addBtnEl.disabled = false;
    }
  }

  openScript(scriptId = null) {
    this.scripts = loadPineScripts();
    if (scriptId) {
      const found = this.scripts.find((s) => s.id === scriptId);
      if (found) this.activeScript = found;
    }
    this.setOpen(true);
    window.setTimeout(() => {
      this.refreshSelect();
      if (this.activeScript && this.codeEl) this.codeEl.value = this.activeScript.code;
      this.updateGutter?.();
      this.focusEditor();
    }, 30);
  }

  setOpen(open) {
    const ws = this.getWorkspace();
    const isOpenNow = ws?.panels?.openId?.() === 'chart.pine_side';
    if (open && !isOpenNow) {
      document.querySelector('[data-panel-id="chart.pine_side"], button[aria-label="Pine Editor"]')?.click();
    } else if (!open) {
      if (this.header) {
        this.header.close();
      } else if (isOpenNow) {
        document.querySelector('[data-panel-id="chart.pine_side"], button[aria-label="Pine Editor"]')?.click();
      }
    }
  }
}
