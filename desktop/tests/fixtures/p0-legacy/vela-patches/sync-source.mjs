// Drawings sync patch for node_modules/@luxalgo/vela/dist/chunk-4RHDE7YW.js.
// Moved verbatim from the build.mjs onLoad chain.
// Each pair is [from, to, expectedCount]. expectedCount is the number of matches of
// `from` at the pair's chain position; apply() throws when the count differs.
import { applyPairs } from './apply-pairs.mjs';

const MODULE = 'sync-source.mjs';

/** applySyncSetting: sync all cells and dispatch noobchart:drawings-sync-changed. */
export const applySyncSetting = Object.freeze([
  `  applySyncSetting(kind, setting, align = false) {\n    if (setting == null || setting === false) delete this.syncOpts[kind];\n    else this.syncOpts[kind] = setting;\n    if (kind === "drawings") {\n      for (const cell of this.cellsById.values()) cell.chart.drawings.setExternalGhost(null);\n      if (!this.syncOpts.drawings) this.drawingRemovalsOwed.clear();\n      this.relinkIdenticalDrawings();\n      this.drawToolbar?.setDrawingsSyncMode(!!setting);\n      this.markStateDirty();\n      return;\n    }\n    if (kind === "crosshair") {\n      for (const cell of this.cellsById.values()) cell.chart.renderer.setExternalCrosshair(null);\n      if (setting && ![...this.cellsById.values()].some((c) => c.chart.renderer.supportsExternalCrosshair)) {\n        console.warn("[vela] crosshair sync: no cell renderer supports an external crosshair — nothing will show.");\n      }\n      if (this.topbar && this.def) this.topbar.setLayout(this.def.id);\n      this.markStateDirty();\n      return;\n    }`,
  `  applySyncSetting(kind, setting, align = false) {\n    if (setting == null || setting === false) delete this.syncOpts[kind];\n    else this.syncOpts[kind] = setting;\n    if (kind === "drawings") {\n      for (const cell of this.cellsById.values()) cell.chart.drawings.setExternalGhost(null);\n      if (!this.syncOpts.drawings) this.drawingRemovalsOwed.clear();\n      else for (const cell of this.cellsById.values()) {\n        if (cell?.chart?.drawings?.supported) this.drawingsSettled.set(cell.id, this.chartSymbolOf(cell));\n      }\n      this.relinkIdenticalDrawings();\n      if (this.syncOpts.drawings && (align || this.cellsById.size > 1)) this.syncAllCellsFromMainLayout();\n      this.drawToolbar?.setDrawingsSyncMode(!!this.syncOpts.drawings);\n      if (this.topbar && this.def) this.topbar.setLayout(this.def.id);\n      globalThis.dispatchEvent(new CustomEvent("noobchart:drawings-sync-changed", { detail: { active: !!this.syncOpts.drawings, align: !!align } }));\n      this.markStateDirty();\n      return;\n    }\n    if (kind === "crosshair") {\n      for (const cell of this.cellsById.values()) cell.chart.renderer.setExternalCrosshair(null);\n      if (setting && ![...this.cellsById.values()].some((c) => c.chart.renderer.supportsExternalCrosshair)) {\n        console.warn("[vela] crosshair sync: no cell renderer supports an external crosshair — nothing will show.");\n      }\n      if (this.topbar && this.def) this.topbar.setLayout(this.def.id);\n      this.markStateDirty();\n      return;\n    }`,
  1,
]);

export const PAIRS = Object.freeze({ applySyncSetting });
export const ORDER = Object.freeze(['applySyncSetting']);

export function apply(src, names = ORDER) {
  return applyPairs(MODULE, PAIRS, names, src);
}
