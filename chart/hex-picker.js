import { scopedStorage as localStorage } from '../workspace-cloud.mjs';

const CUSTOM_COLORS_KEY = 'noobchart_custom_colors_v1';

const PRESET_SWATCHES = [
  '#ffffff', '#d1d4dc', '#9598a1', '#5d606b', '#2a2e39', '#131722', '#0c1015', '#000000',
  '#f23645', '#ff9800', '#ffeb3b', '#4caf50', '#089981', '#00bcd4', '#2962ff', '#9c27b0',
  '#ef5350', '#ffb74d', '#fff176', '#81c784', '#2bb693', '#38c0fd', '#5b9bff', '#ce93d8',
];

function loadCustomColors() {
  try {
    const arr = JSON.parse(localStorage.getItem(CUSTOM_COLORS_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((c) => /^#[0-9a-f]{6}$/i.test(c)) : [];
  } catch {
    return [];
  }
}

function saveCustomColors(arr) {
  try {
    localStorage.setItem(CUSTOM_COLORS_KEY, JSON.stringify(arr.slice(0, 16)));
  } catch {}
}

function normalizeHex(val) {
  if (typeof val !== 'string') return '#2962ff';
  const clean = val.trim().replace(/^#?/, '#');
  if (/^#[0-9a-f]{6}$/i.test(clean)) return clean.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(clean)) {
    const [, r, g, b] = clean;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return '#2962ff';
}

function hexToHsv(hex) {
  const c = normalizeHex(hex);
  const r = parseInt(c.slice(1, 3), 16) / 255;
  const g = parseInt(c.slice(3, 5), 16) / 255;
  const b = parseInt(c.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  const v = max;
  return { h, s, v };
}

function hsvToHex(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r; let g; let b;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toByte = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

let activePopover = null;
let activeCustomDialog = null;

export function closeHexColorPicker() {
  if (activeCustomDialog) {
    activeCustomDialog.cleanup?.();
    activeCustomDialog.el.remove();
    activeCustomDialog = null;
  }
  if (activePopover) {
    activePopover.cleanup?.();
    activePopover.el.remove();
    activePopover = null;
  }
}

/**
 * Exact TradingView "+ Custom Color" Stage-2 popover shown in user's screenshot:
 * Top row: [color preview box] [#hex input] [Add button]
 * Bottom:  [2D Saturation/Value square] [Vertical rainbow Hue slider]
 */
function openCustomSpectrumPopover(anchorEl, {
  color = '#d7d3c8',
  onPreview,
  onAdd,
  onClose,
}) {
  if (activeCustomDialog) {
    activeCustomDialog.cleanup?.();
    activeCustomDialog.el.remove();
    activeCustomDialog = null;
  }

  let hsv = hexToHsv(color);

  const el = document.createElement('div');
  el.className = 'nc-custom-spectrum-pop';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Add custom hex color');
  el.innerHTML = `
    <div class="nc-cs-top">
      <span class="nc-cs-preview" data-cs-preview></span>
      <input type="text" class="nc-cs-hex" data-cs-hex maxlength="7" spellcheck="false" aria-label="Hex color code">
      <button type="button" class="nc-cs-add" data-cs-add>Add</button>
    </div>
    <div class="nc-cs-area">
      <div class="nc-hp-sv" data-cs-sv>
        <div class="nc-hp-sv-white"></div>
        <div class="nc-hp-sv-black"></div>
        <div class="nc-cs-sv-thumb" data-cs-sv-thumb></div>
      </div>
      <div class="nc-hp-hue" data-cs-hue>
        <div class="nc-cs-hue-thumb" data-cs-hue-thumb></div>
      </div>
    </div>
  `;

  el.setAttribute('data-dismissable-branch', '');
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  el.addEventListener('mousedown', (e) => e.stopPropagation());
  document.body.appendChild(el);
  const rect = anchorEl.getBoundingClientRect();
  const left = Math.min(window.innerWidth - 266, Math.max(8, rect.left));
  const top = Math.min(window.innerHeight - 252, Math.max(8, rect.bottom + 6));
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;

  const previewEl = el.querySelector('[data-cs-preview]');
  const hexInput = el.querySelector('[data-cs-hex]');
  const addBtn = el.querySelector('[data-cs-add]');
  const svEl = el.querySelector('[data-cs-sv]');
  const svThumb = el.querySelector('[data-cs-sv-thumb]');
  const hueEl = el.querySelector('[data-cs-hue]');
  const hueThumb = el.querySelector('[data-cs-hue-thumb]');

  const currentHex = () => hsvToHex(hsv.h, hsv.s, hsv.v);

  function syncUi(emitPreview = true) {
    const hex = currentHex();
    svEl.style.backgroundColor = hsvToHex(hsv.h, 1, 1);
    svThumb.style.left = `${Math.round(hsv.s * 100)}%`;
    svThumb.style.top = `${Math.round((1 - hsv.v) * 100)}%`;
    hueThumb.style.top = `${Math.round((hsv.h / 360) * 100)}%`;
    previewEl.style.backgroundColor = hex;
    if (document.activeElement !== hexInput) hexInput.value = hex;
    if (emitPreview) onPreview?.(hex);
  }

  function handleSvDrag(clientX, clientY) {
    const r = svEl.getBoundingClientRect();
    hsv.s = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    hsv.v = Math.max(0, Math.min(1, 1 - (clientY - r.top) / r.height));
    syncUi(true);
  }

  function handleHueDrag(clientY) {
    const r = hueEl.getBoundingClientRect();
    hsv.h = Math.max(0, Math.min(359.9, ((clientY - r.top) / r.height) * 360));
    syncUi(true);
  }

  svEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    handleSvDrag(e.clientX, e.clientY);
    const move = (ev) => handleSvDrag(ev.clientX, ev.clientY);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  hueEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    handleHueDrag(e.clientY);
    const move = (ev) => handleHueDrag(ev.clientY);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  hexInput.addEventListener('input', () => {
    const raw = hexInput.value.trim();
    if (/^#?[0-9a-f]{6}$/i.test(raw)) {
      hsv = hexToHsv(raw);
      syncUi(true);
    }
  });
  hexInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      addBtn.click();
    }
  });

  addBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const hex = normalizeHex(hexInput.value || currentHex());
    const customColors = loadCustomColors();
    if (!customColors.includes(hex)) {
      saveCustomColors([hex, ...customColors].slice(0, 16));
    }
    const cb = onAdd;
    closeCustom();
    cb?.(hex);
  });

  function closeCustom() {
    if (activeCustomDialog?.el === el) {
      activeCustomDialog.cleanup?.();
      el.remove();
      activeCustomDialog = null;
      onClose?.();
    }
  }

  const onDown = (e) => {
    if (!el.contains(e.target) && e.target !== anchorEl && !anchorEl.contains(e.target)) {
      closeCustom();
    }
  };
  const onKey = (e) => {
    if (e.key === 'Escape') closeCustom();
  };

  window.setTimeout(() => {
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
  }, 0);

  activeCustomDialog = {
    el,
    cleanup: () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    },
  };

  syncUi(false);
  window.setTimeout(() => hexInput.focus(), 10);
}

/**
 * Two-stage TradingView color popover:
 * Stage 1: Palette swatches + Custom Colors row with `+` button
 * Stage 2 (clicking `+`): Exact [preview] [#hex] [Add] + 2D SV + Hue bar
 */
export function openHexColorPicker(anchorEl, { color = '#2962ff', onChange }) {
  closeHexColorPicker();

  let currentColor = normalizeHex(color);
  let customColors = loadCustomColors();

  const el = document.createElement('div');
  el.className = 'nc-hex-popover';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Color picker');
  el.innerHTML = `
    <div class="nc-hp-swatches" data-hp-presets></div>
    <div class="nc-hp-sep"></div>
    <div class="nc-hp-custom-row" data-hp-custom-row></div>
  `;

  el.setAttribute('data-dismissable-branch', '');
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  el.addEventListener('mousedown', (e) => e.stopPropagation());
  document.body.appendChild(el);
  const rect = anchorEl.getBoundingClientRect();
  const left = Math.min(window.innerWidth - 248, Math.max(8, rect.left));
  const top = Math.min(window.innerHeight - 230, Math.max(8, rect.bottom + 6));
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;

  const presetsEl = el.querySelector('[data-hp-presets]');
  const customRowEl = el.querySelector('[data-hp-custom-row]');

  function renderSwatches() {
    presetsEl.innerHTML = PRESET_SWATCHES.map((c) => `
      <button type="button" class="nc-hp-dot ${c === currentColor ? 'is-selected' : ''}" style="background:${c}" data-pick="${c}" title="${c}" aria-label="${c}"></button>
    `).join('');

    customColors = loadCustomColors();
    customRowEl.innerHTML = customColors.map((c) => `
      <button type="button" class="nc-hp-dot ${c === currentColor ? 'is-selected' : ''}" style="background:${c}" data-pick="${c}" title="Custom ${c}" aria-label="Custom ${c}"></button>
    `).join('') + `
      <button type="button" class="nc-hp-plus-btn" data-hp-plus title="Add custom color" aria-label="Add custom color">+</button>
    `;

    for (const btn of el.querySelectorAll('[data-pick]')) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        currentColor = btn.dataset.pick;
        onChange?.(currentColor);
        renderSwatches();
      });
    }

    el.querySelector('[data-hp-plus]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openCustomSpectrumPopover(e.currentTarget, {
        color: currentColor,
        onPreview: (hex) => {
          currentColor = hex;
          onChange?.(hex);
        },
        onAdd: (hex) => {
          currentColor = hex;
          onChange?.(hex);
          renderSwatches();
        },
      });
    });
  }

  const onDown = (e) => {
    if (activeCustomDialog?.el?.contains(e.target)) return;
    if (!el.contains(e.target) && e.target !== anchorEl && !anchorEl.contains(e.target)) {
      closeHexColorPicker();
    }
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && !activeCustomDialog) closeHexColorPicker();
  };

  window.setTimeout(() => {
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
  }, 0);

  activePopover = {
    el,
    cleanup: () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    },
  };

  renderSwatches();
}

/**
 * Replace native OS `<input type="color">` dialog inside Vela-UI's `+` custom swatch button
 * (drawing toolbar colors, native settings dialog, etc.) with our TradingView `+` spectrum popover.
 */
export function installVelaColorPickerPlusHook() {
  if (window.__ncColorPlusInstalled) return;
  window.__ncColorPlusInstalled = true;

  const openForVelaInput = (anchorEl, input) => {
    openCustomSpectrumPopover(anchorEl, {
      color: input.value || '#d7d3c8',
      onPreview: (hex) => {
        input.value = hex;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      },
      onAdd: (hex) => {
        input.value = hex;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      },
    });
  };

  const upgradeVelaPlusLabels = () => {
    const inputs = document.querySelectorAll('label input[type="color"]');
    for (const input of inputs) {
      if (input.closest('.nc-hex-popover, .nc-custom-spectrum-pop')) continue;
      const label = input.closest('label');
      if (!label || label.dataset.ncPlusUpgraded === '1') continue;
      label.dataset.ncPlusUpgraded = '1';
      // Disable pointer capture on the hidden native color input so clicks hit <label> cleanly
      // without Chromium/macOS intercepting them for an OS color dialog.
      input.style.pointerEvents = 'none';
      input.tabIndex = -1;
      label.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });
      label.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openForVelaInput(label, input);
      });
    }
  };

  upgradeVelaPlusLabels();
  window.addEventListener('noobchart:workspace-mounted', upgradeVelaPlusLabels);

  const findColorInput = (el) => {
    if (!(el instanceof Element)) return null;
    if (el.closest('.nc-hex-popover, .nc-custom-spectrum-pop')) return null;
    if (el instanceof HTMLInputElement && el.type === 'color') return el;
    const lbl = el.closest('label');
    const inner = lbl?.querySelector?.('input[type="color"]');
    return inner instanceof HTMLInputElement ? inner : null;
  };

  document.addEventListener('pointerdown', (e) => {
    const input = findColorInput(e.target);
    if (input) {
      input.style.pointerEvents = 'none';
      input.tabIndex = -1;
      e.stopPropagation();
    } else if (e.target instanceof Element && e.target.closest?.('.vela-ui, .vela-ui-layer, [data-slot*="popover"], [data-slot*="dialog"]')) {
      upgradeVelaPlusLabels();
    }
  }, { capture: true });

  document.addEventListener('focusin', (e) => {
    const input = findColorInput(e.target);
    if (input) {
      input.style.pointerEvents = 'none';
      input.tabIndex = -1;
    }
  }, { capture: true });

  document.addEventListener('click', (e) => {
    const input = findColorInput(e.target);
    if (!input) return;

    e.preventDefault();
    e.stopPropagation();
    openForVelaInput(input.closest('label') || input.parentElement || input, input);
  }, { capture: true });
}
