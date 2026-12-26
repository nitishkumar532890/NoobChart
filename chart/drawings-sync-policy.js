// Layout drawings-sync policy (P0 bugfix, design.md section 14).
//
// Pure helpers that decide the initial layout drawings sync, whether the desktop "sync all"
// step may force it on, and how a drawings-sync event is persisted. They never read or write
// Global Sync (`nc_w2_global_drawings_v1`): only an explicit user Global Sync toggle changes it.
//
// No DOM or storage access here. Callers inject every input and writer, so Node tests can import
// the module directly.

const CHOICE_ON = 'on';
const CHOICE_OFF = 'off';

const isChoice = (v) => v === CHOICE_ON || v === CHOICE_OFF;

/**
 * Initial `sync.drawings` value for a new workspace.
 *
 * | layoutChoice | result                                         |
 * |--------------|------------------------------------------------|
 * | 'on'         | true                                           |
 * | 'off'        | false                                          |
 * | other/absent | (desktop && globalSync) || legacyOff !== '1'   |
 *
 * The fallback is today's rule (`syncAll || legacyOff !== '1'`, where
 * `syncAll = __ncSyncGuardInstalled && isGlobalSyncEnabled()`).
 *
 * @param {{desktop?: boolean, globalSync?: boolean, layoutChoice?: unknown, legacyOff?: unknown}} [input]
 * @returns {boolean}
 */
export function initialLayoutSync({ desktop = false, globalSync = false, layoutChoice, legacyOff } = {}) {
  if (isChoice(layoutChoice)) return layoutChoice === CHOICE_ON;
  return Boolean(desktop && globalSync) || legacyOff !== '1';
}

/**
 * Whether the desktop sync-all step may force layout drawings sync on.
 * True only on the desktop app, with Global Sync on, for a layout without a recorded 'off'.
 *
 * @param {{desktop?: boolean, globalSync?: boolean, layoutChoice?: unknown}} [input]
 * @returns {boolean}
 */
export function shouldForceLayoutSync({ desktop = false, globalSync = false, layoutChoice } = {}) {
  return Boolean(desktop && globalSync && layoutChoice !== CHOICE_OFF);
}

/**
 * Listener for `noobchart:drawings-sync-changed`. It acts only on explicit user toggles
 * (`detail.source === 'user'` with a boolean `detail.active`): it records the layout choice
 * ('on' | 'off') and writes the legacy layout key value ('0' = on, '1' = off). Events from
 * boot, restore or the API are ignored, and Global Sync is never touched.
 *
 * @param {{recordLayoutChoice?: (choice: 'on' | 'off') => void, writeLegacyOff?: (value: '0' | '1') => void}} [deps]
 * @returns {(ev: {detail?: {active?: unknown, source?: unknown}} | null | undefined) => void}
 */
export function createDrawingsSyncPersistListener({ recordLayoutChoice, writeLegacyOff } = {}) {
  return (ev) => {
    const detail = ev?.detail;
    if (!detail || detail.source !== 'user' || typeof detail.active !== 'boolean') return;
    const active = detail.active;
    if (typeof recordLayoutChoice === 'function') {
      try { recordLayoutChoice(active ? CHOICE_ON : CHOICE_OFF); } catch {}
    }
    if (typeof writeLegacyOff === 'function') {
      try { writeLegacyOff(active ? '0' : '1'); } catch {}
    }
  };
}
