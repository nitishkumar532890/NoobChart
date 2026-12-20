import { scopedStorage as localStorage, flushWorkspaceCloudNow } from '../workspace-cloud.mjs';

const KEYS = {
  customColors: 'noobchart_custom_colors_v1',
  appearance: 'noobchart_appearance_v1',
};

const LEGACY_KEYS = {
  tool: 'noobchart_tool_templates_v1',
  chart: 'noobchart_chart_templates_v1',
  ind: 'noobchart_ind_templates_v1',
  appearance: 'noobchart_appearance_templates_v1',
  alerts: 'noobchart_alerts_v1',
};

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    void flushWorkspaceCloudNow();
  } catch {}
}

function readLegacyJson(legacyKey, fallback) {
  try {
    const raw = localStorage.getItem(legacyKey) ?? window.localStorage.getItem(legacyKey);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function readSyncBag() {
  const obj = readJson(KEYS.appearance, null);
  const bag = obj && typeof obj === 'object' && obj._ncSyncBag && typeof obj._ncSyncBag === 'object'
    ? obj._ncSyncBag
    : {};
  const fromKey = (slot, fallback) => {
    const legacy = LEGACY_KEYS[slot];
    if (legacy) {
      try {
        const direct = localStorage.getItem(legacy);
        if (direct) return JSON.parse(direct);
      } catch {}
    }
    if (bag[slot] !== undefined) return bag[slot];
    return legacy ? readLegacyJson(legacy, fallback) : fallback;
  };
  const sbDirect = (() => {
    try { return localStorage.getItem('noobchart_session_breaks_v1'); } catch { return null; }
  })();
  return {
    tool: (() => { const v = fromKey('tool', {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; })(),
    chart: (() => { const v = fromKey('chart', []); return Array.isArray(v) ? v : []; })(),
    ind: (() => { const v = fromKey('ind', {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; })(),
    appearance: (() => { const v = fromKey('appearance', []); return Array.isArray(v) ? v : []; })(),
    alerts: (() => { const v = fromKey('alerts', []); return Array.isArray(v) ? v : []; })(),
    sessionBreaks: sbDirect !== null
      ? sbDirect === '1'
      : typeof bag.sessionBreaks === 'boolean'
        ? bag.sessionBreaks
        : readLegacyJson('noobchart_session_breaks_v1', false),
  };
}

function updateSyncBag(slot, nextVal) {
  const curObj = readJson(KEYS.appearance, {});
  const safeObj = curObj && typeof curObj === 'object' && !Array.isArray(curObj) ? { ...curObj } : {};
  const bag = readSyncBag();
  bag[slot] = nextVal;
  safeObj._ncSyncBag = bag;
  try {
    const legacyKey = slot === 'sessionBreaks' ? 'noobchart_session_breaks_v1' : LEGACY_KEYS[slot];
    if (legacyKey) {
      localStorage.setItem(legacyKey, slot === 'sessionBreaks' ? (nextVal ? '1' : '0') : JSON.stringify(nextVal));
    }
  } catch {}
  writeJson(KEYS.appearance, safeObj);
}

function normalizeHexList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const h = item.trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(h) || seen.has(h)) continue;
    seen.add(h);
    out.push(h);
    if (out.length >= 24) break;
  }
  return out;
}

let activeMenuCleanup = null;
export function closeActiveTemplateMenu() {
  activeMenuCleanup?.();
  activeMenuCleanup = null;
}

const CHEV_UP = '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7.5L6 4.5l3 3"/></svg>';
const CHEV_DOWN = '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5L6 7.5l3-3"/></svg>';
const CLOSE_SVG = '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 3l6 6M9 3l-6 6"/></svg>';
const MODAL_CLOSE_SVG = '<svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3 3l8 8M11 3l-8 8"/></svg>';

/**
 * TradingView-style confirmation dialog before deleting a saved template.
 */
export function confirmDeleteTemplate(name, kindLabel = 'drawing template', onConfirm) {
  return new Promise((resolve) => {
    const existing = document.querySelector('.nc-tv-confirm-backdrop');
    if (existing) existing.remove();

    const isLight = document.documentElement.matches('[data-theme="light"]');
    const backdrop = document.createElement('div');
    backdrop.className = 'nc-tv-confirm-backdrop';
    backdrop.dataset.themeMode = isLight ? 'light' : 'dark';

    const modal = document.createElement('div');
    modal.className = 'nc-tv-confirm-modal';
    modal.setAttribute('role', 'alertdialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'nc-tv-confirm-title');

    const head = document.createElement('div');
    head.className = 'nc-tv-confirm-head';
    const title = document.createElement('h3');
    title.id = 'nc-tv-confirm-title';
    title.className = 'nc-tv-confirm-title';
    title.textContent = 'Delete this template?';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'nc-tv-confirm-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.innerHTML = MODAL_CLOSE_SVG;
    head.append(title, closeBtn);

    const body = document.createElement('p');
    body.className = 'nc-tv-confirm-body';
    body.textContent = `Doing this will permanently delete your "${String(name || '')}" ${kindLabel}.`;

    const actions = document.createElement('div');
    actions.className = 'nc-tv-confirm-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'nc-tv-confirm-cancel';
    cancelBtn.textContent = 'Cancel';
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'nc-tv-confirm-delete';
    deleteBtn.textContent = 'Delete';
    actions.append(cancelBtn, deleteBtn);

    modal.append(head, body, actions);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    let done = false;
    const finish = (confirmed) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      if (confirmed) {
        try { onConfirm?.(); } catch {}
      }
      resolve(confirmed);
    };
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        finish(false);
      } else if (ev.key === 'Enter' && document.activeElement !== cancelBtn && document.activeElement !== closeBtn) {
        ev.preventDefault();
        ev.stopPropagation();
        finish(true);
      }
    };

    backdrop.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      if (ev.target === backdrop) finish(false);
    });
    modal.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    closeBtn.addEventListener('click', (ev) => { ev.stopPropagation(); finish(false); });
    cancelBtn.addEventListener('click', (ev) => { ev.stopPropagation(); finish(false); });
    deleteBtn.addEventListener('click', (ev) => { ev.stopPropagation(); finish(true); });
    document.addEventListener('keydown', onKeyDown, true);
    deleteBtn.focus();
  });
}

/**
 * Create a TradingView-style `Template ^` dropdown button + fixed popover menu
 * (`Apply defaults`, inline `Save as…`, and saved templates with apply & delete).
 */
export function createTemplateControl({
  buttonClass = '',
  isDark = () => !document.documentElement.matches('[data-theme="light"]'),
  getTemplates,
  onSaveTemplate,
  onApplyTemplate,
  onApplyDefaults,
  onDeleteTemplate,
} = {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = `nc-tv-tpl-btn ${buttonClass}`.trim();
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-expanded', 'false');

  const lbl = document.createElement('span');
  lbl.textContent = 'Template';
  const chev = document.createElement('span');
  chev.className = 'nc-tv-tpl-chev';
  chev.innerHTML = CHEV_UP;
  btn.append(lbl, chev);

  let menuEl = null;

  const closeMenu = () => {
    if (!menuEl) return;
    menuEl.remove();
    menuEl = null;
    btn.classList.remove('is-open');
    btn.setAttribute('aria-expanded', 'false');
    chev.innerHTML = CHEV_UP;
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    if (activeMenuCleanup === closeMenu) activeMenuCleanup = null;
  };

  const onOutside = (e) => {
    if (menuEl?.contains(e.target) || btn.contains(e.target)) return;
    closeMenu();
  };

  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeMenu();
    }
  };

  const positionMenu = () => {
    if (!menuEl) return;
    const rect = btn.getBoundingClientRect();
    const mw = Math.max(196, menuEl.offsetWidth || 196);
    const mh = menuEl.offsetHeight || 120;
    const left = Math.max(8, Math.min(window.innerWidth - mw - 8, rect.left));
    const spaceAbove = rect.top - 8;
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const openUp = spaceAbove >= mh || spaceAbove >= spaceBelow;
    const top = openUp
      ? Math.max(8, rect.top - mh - 6)
      : Math.min(window.innerHeight - mh - 8, rect.bottom + 6);
    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
  };

  const renderMenu = () => {
    if (!menuEl) return;
    menuEl.replaceChildren();
    menuEl.dataset.themeMode = isDark() ? 'dark' : 'light';

    const saveWrap = document.createElement('div');
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'nc-tv-tpl-item';
    saveBtn.setAttribute('role', 'menuitem');
    saveBtn.textContent = 'Save Template As...';
    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const form = document.createElement('div');
      form.className = 'nc-tv-tpl-form';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'nc-tv-tpl-input';
      input.placeholder = 'Template name';
      input.maxLength = 60;
      const commit = document.createElement('button');
      commit.type = 'button';
      commit.className = 'nc-tv-tpl-commit';
      commit.textContent = 'Save';

      const submit = () => {
        const name = input.value.trim();
        if (!name) {
          input.focus();
          return;
        }
        onSaveTemplate?.(name);
        renderMenu();
        positionMenu();
      };
      commit.addEventListener('click', (ev) => {
        ev.stopPropagation();
        submit();
      });
      input.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          ev.preventDefault();
          submit();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          renderMenu();
          positionMenu();
        }
      });
      form.append(input, commit);
      saveWrap.replaceChildren(form);
      positionMenu();
      input.focus();
    });
    saveWrap.appendChild(saveBtn);
    menuEl.appendChild(saveWrap);

    const defBtn = document.createElement('button');
    defBtn.type = 'button';
    defBtn.className = 'nc-tv-tpl-item';
    defBtn.setAttribute('role', 'menuitem');
    defBtn.textContent = 'Apply Default Template';
    defBtn.addEventListener('click', () => {
      onApplyDefaults?.();
      closeMenu();
    });
    menuEl.appendChild(defBtn);

    const saved = Array.isArray(getTemplates?.()) ? getTemplates() : [];
    if (saved.length > 0) {
      const sep = document.createElement('div');
      sep.className = 'nc-tv-tpl-sep';
      menuEl.appendChild(sep);

      const list = document.createElement('div');
      list.className = 'nc-tv-tpl-saved';
      for (const tpl of saved) {
        const row = document.createElement('div');
        row.className = 'nc-tv-tpl-row';
        row.setAttribute('role', 'menuitem');
        row.tabIndex = 0;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'nc-tv-tpl-name';
        nameSpan.textContent = tpl.name;
        row.appendChild(nameSpan);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'nc-tv-tpl-del';
        delBtn.title = `Delete ${tpl.name}`;
        delBtn.setAttribute('aria-label', `Delete ${tpl.name}`);
        delBtn.innerHTML = CLOSE_SVG;
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void confirmDeleteTemplate(tpl.name, 'template', () => {
            onDeleteTemplate?.(tpl.name);
            renderMenu();
            positionMenu();
          });
        });
        row.appendChild(delBtn);

        row.addEventListener('click', () => {
          onApplyTemplate?.(tpl);
          closeMenu();
        });
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onApplyTemplate?.(tpl);
            closeMenu();
          }
        });
        list.appendChild(row);
      }
      menuEl.appendChild(list);
    }
  };

  btn.addEventListener('pointerdown', (e) => e.stopPropagation());
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (menuEl) {
      closeMenu();
      return;
    }
    closeActiveTemplateMenu();
    menuEl = document.createElement('div');
    menuEl.className = 'nc-tv-tpl-menu';
    menuEl.setAttribute('role', 'menu');
    menuEl.setAttribute('data-dismissable-branch', '');
    menuEl.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    renderMenu();
    document.body.appendChild(menuEl);
    btn.classList.add('is-open');
    btn.setAttribute('aria-expanded', 'true');
    chev.innerHTML = CHEV_DOWN;
    positionMenu();
    activeMenuCleanup = closeMenu;
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
  });

  return btn;
}

export function installVelaCloudBridge() {
  const api = {
    customColors: {
      load() {
        return normalizeHexList(readJson(KEYS.customColors, []));
      },
      save(list) {
        const clean = normalizeHexList(list);
        writeJson(KEYS.customColors, clean);
        return clean;
      },
    },
    toolTemplates: {
      load() {
        const map = readSyncBag().tool;
        return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
      },
      save(map) {
        const safe = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
        updateSyncBag('tool', safe);
        return safe;
      },
    },
    chartTemplates: {
      load() {
        const list = readSyncBag().chart;
        return Array.isArray(list) ? list : [];
      },
      save(name, config) {
        const clean = String(name || '').trim();
        if (!clean || !config) return [];
        const list = api.chartTemplates.load().filter((t) => t.name.toLowerCase() !== clean.toLowerCase());
        list.push({ name: clean, config: structuredClone(config) });
        updateSyncBag('chart', list);
        return list;
      },
      remove(name) {
        const list = api.chartTemplates.load().filter((t) => t.name !== name);
        updateSyncBag('chart', list);
        return list;
      },
    },
    sessionBreaks: {
      load() {
        return Boolean(readSyncBag().sessionBreaks);
      },
      save(enabled) {
        const val = Boolean(enabled);
        updateSyncBag('sessionBreaks', val);
        return val;
      },
    },
    indTemplates: {
      loadAll() {
        const map = readSyncBag().ind;
        return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
      },
      load(indKey) {
        const all = api.indTemplates.loadAll();
        const k = String(indKey || 'indicator').trim();
        return Array.isArray(all[k]) ? all[k] : [];
      },
      save(indKey, name, values, propValues) {
        const k = String(indKey || 'indicator').trim();
        const clean = String(name || '').trim();
        if (!clean) return [];
        const all = { ...api.indTemplates.loadAll() };
        const prev = Array.isArray(all[k]) ? all[k] : [];
        all[k] = [
          ...prev.filter((t) => t.name.toLowerCase() !== clean.toLowerCase()),
          {
            name: clean,
            values: structuredClone(values || {}),
            propValues: structuredClone(propValues || {}),
          },
        ];
        updateSyncBag('ind', all);
        return all[k];
      },
      remove(indKey, name) {
        const k = String(indKey || 'indicator').trim();
        const all = { ...api.indTemplates.loadAll() };
        const prev = Array.isArray(all[k]) ? all[k] : [];
        all[k] = prev.filter((t) => t.name !== name);
        if (all[k].length === 0) delete all[k];
        updateSyncBag('ind', all);
        return all[k] || [];
      },
    },
    appearanceTemplates: {
      load() {
        const list = readSyncBag().appearance;
        return Array.isArray(list) ? list : [];
      },
      save(name, appearance) {
        const clean = String(name || '').trim();
        if (!clean || !appearance) return [];
        const list = api.appearanceTemplates.load().filter((t) => t.name.toLowerCase() !== clean.toLowerCase());
        const { _ncSyncBag, ...cleanApp } = appearance;
        list.push({ name: clean, appearance: structuredClone(cleanApp) });
        updateSyncBag('appearance', list);
        return list;
      },
      remove(name) {
        const list = api.appearanceTemplates.load().filter((t) => t.name !== name);
        updateSyncBag('appearance', list);
        return list;
      },
    },
    alerts: {
      load() {
        const list = readSyncBag().alerts;
        return Array.isArray(list) ? list : [];
      },
      save(list) {
        const safe = Array.isArray(list) ? list.slice(0, 80) : [];
        updateSyncBag('alerts', safe);
        return safe;
      },
    },
    createTemplateControl,
    closeActiveTemplateMenu,
    confirmDeleteTemplate,
  };

  window.__ncCloudState = api;
  return api;
}
