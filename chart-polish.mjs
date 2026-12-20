import { flushWorkspaceCloudNow, scopedStorage as localStorage } from './workspace-cloud.mjs';
const favoritesKey = 'noobchart_fav_styles_v1';
const themeKey = 'noobchart_theme_v1';
const legacyIds = { candle: 'candles', bar: 'bars', heikinAshi: 'heikinashi' };
const groups = [
  ['bars', 'candles', 'hollow', 'volumecandles'],
  ['line', 'linemarkers', 'stepline'],
  ['area', 'hlcarea', 'baseline'],
  ['columns', 'highlow'],
  ['heikinashi', 'renko', 'linebreak', 'kagi', 'pointfigure', 'range'],
];

function read(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function save(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

function favorites() {
  try {
    const values = JSON.parse(read(favoritesKey));
    return Array.isArray(values) ? [...new Set(values.map(id => legacyIds[id] ?? id))] : [];
  } catch { return []; }
}

export function groupChartStyles(items) {
  const byId = new Map(items.map(item => [item.id, item]));
  const active = new Set(favorites());
  const known = groups.map(group => group.filter(id => byId.has(id)));
  const other = items.filter(item => !known.some(group => group.includes(item.id))).map(item => item.id);
  const ordered = [...known, other].filter(group => group.length);
  return ordered.flatMap((group, groupIndex) => group.map((id, index) => ({
    ...byId.get(id),
    separatorBefore: index === 0 && groupIndex > 0,
    favorite: active.has(id),
  })));
}

const styleControlTargets = new Map();
let styleHydrationBound = false;

export function setChartStyleFavorite(id, enabled) {
  const normalized = legacyIds[id] ?? id;
  const values = favorites().filter(value => value !== normalized);
  if (enabled) values.push(normalized);
  save(favoritesKey, JSON.stringify(values));
  try { void flushWorkspaceCloudNow(); } catch {}
}

export function renderStyleControls(topbar, iconFor) {
  if (topbar && iconFor) {
    styleControlTargets.set(topbar, iconFor);
    if (!styleHydrationBound && typeof window !== 'undefined') {
      styleHydrationBound = true;
      window.addEventListener('noobchart:cloud-hydrated', () => {
        for (const [tb, ic] of [...styleControlTargets]) {
          if (!tb?.styleButton?.isConnected) {
            styleControlTargets.delete(tb);
            continue;
          }
          try {
            tb.renderStyleButton?.(tb.styleButton.ownerDocument);
            tb.styleMenu?.setItems?.(tb.styleItems());
            renderStyleControls(tb, ic);
          } catch {}
        }
      });
    }
  }
  const button = topbar.styleButton;
  const doc = button.ownerDocument;
  const parent = button.parentElement;
  if (!parent) return;

  const items = topbar.styleItems();
  const byId = new Map(items.map(item => [item.id, item]));
  const favIds = favorites().filter(id => byId.has(id));
  const currentItem = items.find(item => item.checked) || byId.get(legacyIds[topbar.priceStyle] ?? topbar.priceStyle);

  let strip = parent.querySelector('.nc-fav-styles-group');
  if (!strip) {
    strip = doc.createElement('span');
    strip.className = 'nc-fav-styles-group';
    strip.setAttribute('aria-label', 'Favorite chart styles');
    parent.insertBefore(strip, button);
  }

  const shownIds = favIds.length > 0
    ? (currentItem && !favIds.includes(currentItem.id) ? [...favIds, currentItem.id] : favIds)
    : [];

  const focus = document.activeElement;
  const focusId = strip.contains(focus) ? focus.dataset.favStyle : undefined;
  const chips = shownIds.flatMap(id => {
    const item = byId.get(id);
    if (!item) return [];
    const chip = doc.createElement('button');
    chip.type = 'button';
    chip.className = 'nc-fav-style-chip';
    chip.title = item.label;
    chip.dataset.favStyle = id;
    chip.dataset.current = String(item.checked ? 1 : 0);
    chip.disabled = Boolean(item.disabled);
    chip.setAttribute('aria-label', item.label);
    chip.setAttribute('aria-pressed', String(Boolean(item.checked)));
    const icon = iconFor(item.icon, doc);
    chip.append(icon || item.label);
    chip.addEventListener('click', () => topbar.opts.onPriceStyle(id));
    return [chip];
  });
  strip.replaceChildren(...chips);
  strip.hidden = chips.length === 0;
  if (focusId) chips.find(chip => chip.dataset.favStyle === focusId)?.focus();

  // Mirror TradingView: compact ^/v chevron button when favorite chips are shown; full style+chevron when none.
  if (favIds.length > 0) {
    button.dataset.solo = '0';
    button.replaceChildren();
    button.setAttribute('aria-label', 'Chart styles');
  } else {
    button.dataset.solo = '1';
  }
  let caret = button.querySelector('.nc-style-chevron');
  if (!caret) {
    caret = doc.createElement('span');
    caret.className = 'nc-style-chevron';
    caret.setAttribute('aria-hidden', 'true');
    button.append(caret);
  }
}

export function switchChartTheme(current, requested, presetFor) {
  const theme = requested === 'dark' || requested === 'light' ? requested : read(themeKey);
  if (!['dark', 'light'].includes(theme) || current.base === theme) return current;
  save(`noobchart_chart_palette_${current.base}`, JSON.stringify(current));
  let saved;
  try { saved = JSON.parse(read(`noobchart_chart_palette_${theme}`)); } catch {}
  const target = saved?.base === theme ? saved : presetFor(theme);
  const palette = {};
  for (const [key, value] of Object.entries(target)) {
    if (['base', 'presetId', 'accent', 'bgMode', 'background', 'backgroundBottom'].includes(key) || /color$/i.test(key)) {
      palette[key] = value;
    }
  }
  return { ...current, ...palette };
}

export function rememberChartTheme(theme) {
  if (theme === 'dark' || theme === 'light') save(themeKey, theme);
  document.querySelector('[data-chart-theme-toggle]')?.setAttribute('aria-checked', String(theme === 'dark'));
}

export function mountChartThemeToggle(changeTheme) {
  const toggle = document.querySelector('[data-chart-theme-toggle]');
  toggle?.addEventListener('click', () => changeTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
  window.addEventListener('storage', event => {
    if (event.key === themeKey && (event.newValue === 'dark' || event.newValue === 'light')) changeTheme(event.newValue);
  });
}
