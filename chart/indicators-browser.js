import { cloudSync } from './supabase-sync.js';
import { scopedStorage as localStorage } from '../workspace-cloud.mjs';

const FAV_IND_KEY = 'noobchart_fav_indicators_v1';

function loadFavIndicators() {
  try {
    const arr = JSON.parse(localStorage.getItem(FAV_IND_KEY) || 'null');
    if (Array.isArray(arr)) return new Set(arr);
  } catch {}
  return new Set();
}

function saveFavIndicators(set) {
  try {
    localStorage.setItem(FAV_IND_KEY, JSON.stringify([...set]));
    cloudSync.scheduleSync('prefs', () => cloudSync.pushWorkspacePrefs(), 350);
  } catch {}
}

export class IndicatorsModalController {
  constructor({ getWorkspace, onOpenPineEditor }) {
    this.getWorkspace = getWorkspace;
    this.onOpenPineEditor = onOpenPineEditor;
    this.favs = loadFavIndicators();

    window.__ncIndicatorsBridge = {
      getActiveCell: () => this.getWorkspace()?.active || null,
      loadFavs: () => [...loadFavIndicators()],
      toggleFav: (key) => {
        if (!key) return [...this.favs];
        if (this.favs.has(key)) this.favs.delete(key);
        else this.favs.add(key);
        saveFavIndicators(this.favs);
        return [...this.favs];
      },
      openPineEditor: (scriptId = null) => this.onOpenPineEditor?.(scriptId),
    };
  }

  open(cat = null) {
    window.dispatchEvent(new CustomEvent('noobchart:open-indicators', { detail: { cat } }));
  }

  close() {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  render() {
    window.dispatchEvent(new CustomEvent('noobchart:indicators-sync'));
  }
}
