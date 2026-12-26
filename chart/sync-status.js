// Sync pill state for the top bar (src/components/TerminalQuickBar.tsx), design.md section 15.
// Pure and dependency-free so Node tests can import it directly.
//
// Inputs:
//   globalSync  Global Sync master switch (nc_w2_global_drawings_v1).
//   layoutSync  drawings sync of the active layout (workspace.sync.get('drawings')).
//   cloud       window.__ncDrawingCloudState() on desktop ('Local only', 'Connecting', 'Saving',
//               'Retry pending', 'Offline', 'Cloud synced'), or '' on the web build.
//
// | Inputs                                      | Label         | Dot                          |
// |---------------------------------------------|---------------|------------------------------|
// | cloud === '' (web)                          | 'Sync'        | today's rule (emerald / dim) |
// | Global Sync on                              | 'Global Sync' | amber while the cloud is busy |
// | Global Sync off, layout sync on             | 'Layout Sync' | same cloud rule              |
// | both off, signed in (cloud not Local only)  | 'Cloud Sync'  | same cloud rule              |
// | both off, 'Local only'                      | 'Sync off'    | dim                          |
//
// The cloud rule: amber while the cloud is 'Saving', 'Connecting', 'Retry pending' or 'Offline',
// else emerald.

/** @typedef {'amber' | 'emerald' | 'dim'} SyncPillDot */
/**
 * @typedef {object} SyncPillState
 * @property {'Sync' | 'Global Sync' | 'Layout Sync' | 'Cloud Sync' | 'Sync off'} label
 * @property {SyncPillDot} dot
 * @property {string[]} tooltip  lines, rendered one per line
 * @property {string} ariaLabel
 */

const LOCAL_ONLY = 'Local only';
const BUSY_CLOUD = new Set(['Saving', 'Connecting', 'Retry pending', 'Offline']);

/**
 * @param {{ globalSync?: boolean, layoutSync?: boolean, cloud?: string | null }} [input]
 * @returns {SyncPillState}
 */
export function syncPillState({ globalSync = false, layoutSync = false, cloud = '' } = {}) {
  const gs = globalSync === true;
  const layout = layoutSync === true;
  const cloudState = typeof cloud === 'string' ? cloud : '';
  const gsAria = `Global Sync (${gs ? 'ON' : 'OFF'})`;

  // Web build: no cloud state, so keep today's pill exactly.
  if (!cloudState) {
    return {
      label: 'Sync',
      dot: gs ? 'emerald' : 'dim',
      tooltip: [
        gs
          ? 'Global Sync ON — drawings sync across tabs & windows (click to isolate this chart)'
          : 'Global Sync OFF — independent chart (click to sync drawings globally)',
      ],
      ariaLabel: gsAria,
    };
  }

  const signedIn = cloudState !== LOCAL_ONLY;
  const cloudDot = BUSY_CLOUD.has(cloudState) ? 'amber' : 'emerald';
  /** @type {SyncPillState['label']} */
  let label;
  /** @type {SyncPillDot} */
  let dot;
  if (gs) {
    label = 'Global Sync';
    dot = cloudDot;
  } else if (layout) {
    label = 'Layout Sync';
    dot = cloudDot;
  } else if (signedIn) {
    label = 'Cloud Sync';
    dot = cloudDot;
  } else {
    label = 'Sync off';
    dot = 'dim';
  }

  const tooltip = [
    gs
      ? 'Global Sync on · Same symbol across all tabs, layouts and windows'
      : 'Global Sync off · Drawings stay in this tab',
    `This layout: drawings sync ${layout ? 'on' : 'off'}`,
    signedIn ? cloudState : 'Saved locally · Sign in for cloud sync',
  ];
  return { label, dot, tooltip, ariaLabel: `${gsAria} · ${tooltip[1]} · ${tooltip[2]}` };
}
