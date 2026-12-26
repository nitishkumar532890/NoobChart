// Drawings sync patch for node_modules/@luxalgo/vela/dist/chunk-4RHDE7YW.js.
// applySyncSetting was moved from the build.mjs onLoad chain (task 1.2). Task 18.1 tags every
// noobchart:drawings-sync-changed event with a `source` (design.md section 14, D7):
//   "boot"    the constructor applying the boot/opts sync,
//   "restore" applyState applying a saved or cloud-hydrated layout,
//   "api"     this.sync.set (the default, used by market-chart.js and other host code),
//   "user"    the layout dropdown switches and the drawing toolbar's drawings-sync toggle.
// The "user" sites call applySyncSetting directly with the same arguments this.sync.set would
// pass (false -> void 0, align = true), so only the event's source changes.
// Each pair is [from, to, expectedCount]. expectedCount is the number of matches of
// `from` at the pair's chain position; apply() throws when the count differs.
import { applyPairs } from './apply-pairs.mjs';

const MODULE = 'sync-source.mjs';

/** applySyncSetting: sync all cells and dispatch noobchart:drawings-sync-changed with its source. */
export const applySyncSetting = Object.freeze([
  `  applySyncSetting(kind, setting, align = false) {\n    if (setting == null || setting === false) delete this.syncOpts[kind];\n    else this.syncOpts[kind] = setting;\n    if (kind === "drawings") {\n      for (const cell of this.cellsById.values()) cell.chart.drawings.setExternalGhost(null);\n      if (!this.syncOpts.drawings) this.drawingRemovalsOwed.clear();\n      this.relinkIdenticalDrawings();\n      this.drawToolbar?.setDrawingsSyncMode(!!setting);\n      this.markStateDirty();\n      return;\n    }\n    if (kind === "crosshair") {\n      for (const cell of this.cellsById.values()) cell.chart.renderer.setExternalCrosshair(null);\n      if (setting && ![...this.cellsById.values()].some((c) => c.chart.renderer.supportsExternalCrosshair)) {\n        console.warn("[vela] crosshair sync: no cell renderer supports an external crosshair — nothing will show.");\n      }\n      if (this.topbar && this.def) this.topbar.setLayout(this.def.id);\n      this.markStateDirty();\n      return;\n    }`,
  `  applySyncSetting(kind, setting, align = false, source = "api") {\n    if (setting == null || setting === false) delete this.syncOpts[kind];\n    else this.syncOpts[kind] = setting;\n    if (kind === "drawings") {\n      for (const cell of this.cellsById.values()) cell.chart.drawings.setExternalGhost(null);\n      if (!this.syncOpts.drawings) this.drawingRemovalsOwed.clear();\n      else for (const cell of this.cellsById.values()) {\n        if (cell?.chart?.drawings?.supported) this.drawingsSettled.set(cell.id, this.chartSymbolOf(cell));\n      }\n      this.relinkIdenticalDrawings();\n      if (this.syncOpts.drawings && (align || this.cellsById.size > 1)) this.syncAllCellsFromMainLayout();\n      this.drawToolbar?.setDrawingsSyncMode(!!this.syncOpts.drawings);\n      if (this.topbar && this.def) this.topbar.setLayout(this.def.id);\n      globalThis.dispatchEvent(new CustomEvent("noobchart:drawings-sync-changed", { detail: { active: !!this.syncOpts.drawings, align: !!align, source } }));\n      this.markStateDirty();\n      return;\n    }\n    if (kind === "crosshair") {\n      for (const cell of this.cellsById.values()) cell.chart.renderer.setExternalCrosshair(null);\n      if (setting && ![...this.cellsById.values()].some((c) => c.chart.renderer.supportsExternalCrosshair)) {\n        console.warn("[vela] crosshair sync: no cell renderer supports an external crosshair — nothing will show.");\n      }\n      if (this.topbar && this.def) this.topbar.setLayout(this.def.id);\n      this.markStateDirty();\n      return;\n    }`,
  1,
]);

/** Constructor: the boot/opts sync is applied with source "boot". */
export const bootSyncSource = Object.freeze([
  `    for (const kind of SYNC_KINDS) this.applySyncSetting(kind, sync?.[kind]);\n`,
  `    for (const kind of SYNC_KINDS) this.applySyncSetting(kind, sync?.[kind], false, "boot");\n`,
  1,
]);

/** applyState: a saved or cloud-hydrated layout's sync is applied with source "restore". */
export const restoreSyncSource = Object.freeze([
  `    for (const kind of SYNC_KINDS) this.applySyncSetting(kind, st.sync?.[kind]);\n`,
  `    for (const kind of SYNC_KINDS) this.applySyncSetting(kind, st.sync?.[kind], false, "restore");\n`,
  1,
]);

/** Layout dropdown switches (topbar and the mobile drawer, identical text): source "user". */
export const layoutToggleUserSource = Object.freeze([
  `        onToggleSync: (id) => {\n          const kind = id;\n          this.sync.set(kind, this.syncOpts[kind] ? false : true);\n        },`,
  `        onToggleSync: (id) => {\n          const kind = id;\n          this.applySyncSetting(kind, this.syncOpts[kind] ? void 0 : true, true, "user");\n        },`,
  2,
]);

/** Drawing toolbar drawings-sync toggle: source "user". */
export const toolbarDrawingsSyncUserSource = Object.freeze([
  `        onDrawingsSync: (on) => {\n          this.sync.set("drawings", on);\n          this.refocusActive();\n        }`,
  `        onDrawingsSync: (on) => {\n          this.applySyncSetting("drawings", on === false ? void 0 : on, true, "user");\n          this.refocusActive();\n        }`,
  1,
]);

/** The "user" call sites the build guard expects after apply (layout dropdown x2, toolbar x1). */
export const USER_CALL_SITES = Object.freeze([
  Object.freeze([`this.applySyncSetting(kind, this.syncOpts[kind] ? void 0 : true, true, "user");`, 2]),
  Object.freeze([`this.applySyncSetting("drawings", on === false ? void 0 : on, true, "user");`, 1]),
]);

export const PAIRS = Object.freeze({
  applySyncSetting,
  bootSyncSource,
  restoreSyncSource,
  layoutToggleUserSource,
  toolbarDrawingsSyncUserSource,
});
export const ORDER = Object.freeze([
  'applySyncSetting',
  'bootSyncSource',
  'restoreSyncSource',
  'layoutToggleUserSource',
  'toolbarDrawingsSyncUserSource',
]);

export function apply(src, names = ORDER) {
  return applyPairs(MODULE, PAIRS, names, src);
}
