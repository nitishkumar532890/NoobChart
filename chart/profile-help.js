import { showToast } from './toast.js';
import { cloudSync } from './supabase-sync.js';
import { scopedStorage as localStorage } from '../workspace-cloud.mjs';

const PROFILE_KEY = 'noobchart_profile_v1';

const DEFAULT_PROFILE = {
  displayName: 'Trader',
  handle: 'noobchart_user',
  marketFocus: 'XAUUSD · Crypto · Forex',
  bio: 'Pure price-action chart analysis workspace.',
  avatarColor: '#2bb693',
};

export function loadProfile() {
  try {
    const raw = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
    if (raw && typeof raw === 'object') return { ...DEFAULT_PROFILE, ...raw };
  } catch {}
  return { ...DEFAULT_PROFILE };
}

function safeAvatarImgUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(trimmed) && trimmed.length <= 80_000) return trimmed;
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:') return u.href;
  } catch {}
  return '';
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function saveProfile(p) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch {}
}

export function getProfileInitials(profile) {
  const name = String(profile?.displayName || 'NC').trim();
  if (!name) return 'NC';
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

export class ProfileModalController {
  constructor({ onProfileUpdated }) {
    this.onProfileUpdated = onProfileUpdated;
    this.el = null;
    this.mount();
  }

  mount() {
    const backdrop = document.createElement('div');
    backdrop.className = 'nc-modal-backdrop';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <div class="nc-profile-modal" role="dialog" aria-modal="true" aria-labelledby="nc-profile-title">
        <div class="nc-modal-head">
          <div>
            <h2 id="nc-profile-title">My Profile · NoobChart</h2>
            <p>Stored locally in your browser now — ready to sync once backend DB is connected.</p>
          </div>
          <button type="button" class="tp-icon-btn" data-prof-close aria-label="Close">✕</button>
        </div>

        <div class="nc-profile-body">
          <div class="nc-prof-hero">
            <div class="nc-prof-avatar" data-prof-avatar>TR</div>
            <div class="nc-prof-meta">
              <strong data-prof-name-head>Trader</strong>
              <span data-prof-handle-head>@noobchart_user</span>
              <span class="nc-prof-badge" data-prof-cloud-badge>Local Workspace</span>
            </div>
          </div>

          <div class="nc-cloud-card" data-prof-cloud-card>
            <div class="nc-cloud-info">
              <strong data-cloud-title>Workspace Storage &amp; Cloud Sync</strong>
              <span data-cloud-sub>Layouts, drawings, indicators, and settings are stored locally. Manage cloud sync on the NoobChart portal.</span>
            </div>
            <div class="nc-cloud-actions">
              <a class="tp-btn tp-btn-ghost" href="/login?next=/chart" data-prof-cloud-link>Cloud Sync Settings</a>
              <button type="button" class="tp-btn tp-btn-ghost" data-prof-sync-now hidden>Sync Now</button>
              <button type="button" class="tp-btn tp-btn-ghost" data-prof-signout hidden>Disconnect</button>
            </div>
          </div>

          <div class="nc-prof-stats" data-prof-stats></div>

          <div class="nc-prof-form">
            <label class="nc-prof-field">
              <span>Display Name</span>
              <input type="text" class="tp-input" data-prof-name maxlength="40">
            </label>
            <label class="nc-prof-field">
              <span>Username / Handle</span>
              <input type="text" class="tp-input" data-prof-handle maxlength="32">
            </label>
            <label class="nc-prof-field">
              <span>Primary Markets</span>
              <input type="text" class="tp-input" data-prof-focus maxlength="64">
            </label>
            <label class="nc-prof-field">
              <span>Analysis Notes / Bio</span>
              <textarea class="tp-input nc-prof-bio" data-prof-bio rows="2" maxlength="160"></textarea>
            </label>
          </div>

          <div class="nc-prof-backup">
            <button type="button" class="tp-btn tp-btn-ghost" data-prof-export>Export Local Backup (.json)</button>
            <label class="tp-btn tp-btn-ghost" style="cursor:pointer;">
              Import Backup (.json)
              <input type="file" accept=".json" hidden data-prof-import>
            </label>
          </div>
        </div>

        <div class="nc-modal-foot">
          <button type="button" class="tp-btn tp-btn-ghost" data-prof-reset>Reset Profile</button>
          <div class="nc-modal-foot-right">
            <button type="button" class="tp-btn tp-btn-ghost" data-prof-cancel>Close</button>
            <button type="button" class="tp-btn tp-btn-primary" data-prof-save>Save Profile</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
    this.el = backdrop;

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.close();
    });
    backdrop.querySelector('[data-prof-close]').addEventListener('click', () => this.close());
    backdrop.querySelector('[data-prof-cancel]').addEventListener('click', () => this.close());

    backdrop.querySelector('[data-prof-sync-now]')?.addEventListener('click', async () => {
      await cloudSync.pushAllNow();
      showToast('Workspace synced to cloud', 'success', 2000);
    });
    backdrop.querySelector('[data-prof-signout]')?.addEventListener('click', () => {
      cloudSync.signOut();
    });
    cloudSync.onChange(() => {
      this.syncCloudUi();
      this.onProfileUpdated?.(loadProfile());
    });

    backdrop.querySelector('[data-prof-save]').addEventListener('click', () => {
      const next = {
        ...loadProfile(),
        displayName: backdrop.querySelector('[data-prof-name]').value.trim() || 'Trader',
        handle: backdrop.querySelector('[data-prof-handle]').value.trim().replace(/^@/, '') || 'noobchart_user',
        marketFocus: backdrop.querySelector('[data-prof-focus]').value.trim(),
        bio: backdrop.querySelector('[data-prof-bio]').value.trim(),
      };
      saveProfile(next);
      cloudSync.scheduleSync('profile', () => cloudSync.pushProfile(), 200);
      this.onProfileUpdated?.(next);
      showToast(cloudSync.user ? 'Profile saved & synced across devices' : 'Profile saved locally', 'success', 1800);
      this.close();
    });

    backdrop.querySelector('[data-prof-reset]').addEventListener('click', () => {
      saveProfile(DEFAULT_PROFILE);
      this.onProfileUpdated?.(DEFAULT_PROFILE);
      this.populate();
      showToast('Profile reset to defaults', 'info', 1600);
    });

    backdrop.querySelector('[data-prof-export]').addEventListener('click', () => {
      const dump = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('noobchart_') || k.startsWith('chart_'))) {
          dump[k] = localStorage.getItem(k);
        }
      }
      const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), data: dump }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `noobchart-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      showToast('Workspace backup downloaded', 'success', 1800);
    });

    backdrop.querySelector('[data-prof-import]').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const json = JSON.parse(await file.text());
        if (json?.data && typeof json.data === 'object') {
          for (const [k, v] of Object.entries(json.data)) {
            if (typeof v === 'string') localStorage.setItem(k, v);
          }
          this.populate();
          this.onProfileUpdated?.(loadProfile());
          showToast('Backup imported — reload page for full workspace restore', 'success', 3200);
        }
      } catch {
        showToast('Invalid backup JSON file', 'error');
      }
      e.target.value = '';
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.el && !this.el.hidden) this.close();
    });
  }

  syncCloudUi() {
    if (!this.el) return;
    const badge = this.el.querySelector('[data-prof-cloud-badge]');
    const title = this.el.querySelector('[data-cloud-title]');
    const sub = this.el.querySelector('[data-cloud-sub]');
    const cloudLink = this.el.querySelector('[data-prof-cloud-link]');
    const syncBtn = this.el.querySelector('[data-prof-sync-now]');
    const outBtn = this.el.querySelector('[data-prof-signout]');
    const av = this.el.querySelector('[data-prof-avatar]');
    const u = cloudSync.user;
    if (u) {
      const email = u.email || u.user_metadata?.email || 'Cloud Account';
      const avatarUrl = safeAvatarImgUrl(u.user_metadata?.avatar_url);
      if (av && avatarUrl) {
        const img = document.createElement('img');
        img.src = avatarUrl;
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:12px;';
        av.replaceChildren(img);
      }
      if (badge) {
        badge.textContent = cloudSync.schemaMissing
          ? 'Connected · Initializing'
          : cloudSync.status === 'syncing'
          ? 'Syncing Telegram Cloud…'
          : 'Telegram Cloud Sync ON ✓';
      }
      if (title) title.textContent = `Connected: ${email}`;
      if (sub) {
        sub.textContent = cloudSync.schemaMissing
          ? 'Telegram cloud backup storage is initializing. Local changes stay saved on this device.'
          : 'Drawings, templates, scripts, watchlist, alerts, replay, candle colors, and settings sync automatically to Telegram Cloud.';
      }
      if (cloudLink) cloudLink.hidden = true;
      if (syncBtn) syncBtn.hidden = false;
      if (outBtn) outBtn.hidden = false;
    } else {
      if (badge) badge.textContent = 'Local Workspace';
      if (title) title.textContent = 'Workspace Storage & Cloud Sync';
      if (sub) sub.textContent = 'Layouts, drawings, indicators, and settings are saved locally. Enable cloud sync from the NoobChart portal.';
      if (cloudLink) cloudLink.hidden = false;
      if (syncBtn) syncBtn.hidden = true;
      if (outBtn) outBtn.hidden = true;
    }
  }

  populate() {
    const p = loadProfile();
    this.el.querySelector('[data-prof-avatar]').textContent = getProfileInitials(p);
    this.el.querySelector('[data-prof-name-head]').textContent = p.displayName;
    this.el.querySelector('[data-prof-handle-head]').textContent = `@${p.handle}`;
    this.el.querySelector('[data-prof-name]').value = p.displayName;
    this.el.querySelector('[data-prof-handle]').value = p.handle;
    this.el.querySelector('[data-prof-focus]').value = p.marketFocus;
    this.el.querySelector('[data-prof-bio]').value = p.bio;
    this.syncCloudUi();

    const countArr = (key) => {
      try {
        const val = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(val) ? val.length : 0;
      } catch { return 0; }
    };
    const templatesCount = countArr('noobchart_drawing_templates_v1');
    const scriptsCount = countArr('noobchart_pine_scripts_v1');
    const favIndCount = countArr('noobchart_fav_indicators_v1');
    const customColorsCount = countArr('noobchart_custom_colors_v1');

    this.el.querySelector('[data-prof-stats]').innerHTML = `
      <div><strong>${templatesCount}</strong><span>Drawing Templates</span></div>
      <div><strong>${scriptsCount}</strong><span>Pine Scripts</span></div>
      <div><strong>${favIndCount}</strong><span>Favorite Studies</span></div>
      <div><strong>${customColorsCount}</strong><span>Custom Colors</span></div>
    `;
  }

  open() {
    this.populate();
    this.el.hidden = false;
  }

  close() {
    if (this.el) this.el.hidden = true;
  }
}

export class HelpModalController {
  constructor() {
    this.activeTab = 'shortcuts';
    this.el = null;
    this.mount();
  }

  mount() {
    const backdrop = document.createElement('div');
    backdrop.className = 'nc-modal-backdrop';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <div class="nc-help-modal" role="dialog" aria-modal="true" aria-labelledby="nc-help-title">
        <div class="nc-modal-head">
          <div>
            <h2 id="nc-help-title">Help Center · NoobChart</h2>
            <p>Keyboard shortcuts, Bar Replay tips, Pine Script v5 syntax, and live broker feeds.</p>
          </div>
          <button type="button" class="tp-icon-btn" data-help-close aria-label="Close">✕</button>
        </div>

        <div class="nc-settings-shell">
          <div class="nc-settings-tabs" role="tablist" aria-label="Help sections">
            <button type="button" class="nc-st-tab is-active" data-help-tab="shortcuts" role="tab" aria-selected="true">Keyboard Shortcuts</button>
            <button type="button" class="nc-st-tab" data-help-tab="replay" role="tab" aria-selected="false">Bar Replay</button>
            <button type="button" class="nc-st-tab" data-help-tab="pine" role="tab" aria-selected="false">Pine Script v5</button>
            <button type="button" class="nc-st-tab" data-help-tab="feeds" role="tab" aria-selected="false">Live Feeds</button>
            <button type="button" class="nc-st-tab" data-help-tab="about" role="tab" aria-selected="false">About NoobChart</button>
          </div>
          <div class="nc-settings-body" data-help-body></div>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
    this.el = backdrop;
    this.bodyEl = backdrop.querySelector('[data-help-body]');

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.close();
    });
    backdrop.querySelector('[data-help-close]').addEventListener('click', () => this.close());

    for (const btn of backdrop.querySelectorAll('[data-help-tab]')) {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.helpTab;
        for (const b of backdrop.querySelectorAll('[data-help-tab]')) {
          const on = b === btn;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-selected', String(on));
        }
        this.renderBody();
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.el && !this.el.hidden) this.close();
    });
  }

  open(tab = null) {
    if (tab) this.activeTab = tab;
    for (const b of this.el.querySelectorAll('[data-help-tab]')) {
      const on = b.dataset.helpTab === this.activeTab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', String(on));
    }
    this.renderBody();
    this.el.hidden = false;
  }

  close() {
    if (this.el) this.el.hidden = true;
  }

  renderBody() {
    if (this.activeTab === 'shortcuts') {
      const keys = [
        ['Open Indicators', '/'],
        ['Reset Chart View', 'Alt + R'],
        ['Undo Drawing / Action', 'Ctrl / ⌘ + Z'],
        ['Redo Drawing / Action', 'Ctrl / ⌘ + Y'],
        ['Delete Selected Drawing', 'Delete / Backspace'],
        ['Pan Chart Horizontally', 'Shift + Wheel / Trackpad Swipe'],
        ['Zoom at Cursor', 'Vertical Wheel / Pinch'],
        ['Toggle Magnet Snap', 'Hold Ctrl / ⌘ while drawing'],
      ];
      this.bodyEl.innerHTML = `
        <div class="nc-st-sec">Chart Keyboard &amp; Mouse Controls</div>
        ${keys.map(([label, kbd]) => `
          <div class="nc-st-row"><span>${label}</span><kbd class="nc-kbd">${kbd}</kbd></div>
        `).join('')}
      `;
    } else if (this.activeTab === 'replay') {
      this.bodyEl.innerHTML = `
        <div class="nc-st-sec">Interactive Bar Replay</div>
        <p class="nc-help-p">Click <strong>Replay</strong> in the top toolbar to open the floating Replay dock.</p>
        <p class="nc-help-p">1. Click <strong>Select bar</strong> and hover anywhere over candles to preview the blue cut line, then click to start replaying from that candle.</p>
        <p class="nc-help-p">2. Use the <strong>▾</strong> menu next to Select bar to jump back 50/120/200 bars, pick a UTC date/time, or toggle intrabar <strong>Tick-by-tick formation</strong>.</p>
        <p class="nc-help-p">3. When closing an active replay, check <strong>Save this replay</strong> to resume cleanly next time.</p>
      `;
    } else if (this.activeTab === 'pine') {
      this.bodyEl.innerHTML = `
        <div class="nc-st-sec">Supported Pine Script v5 Subset</div>
        <p class="nc-help-p">Open <strong>Pine Editor</strong> (<code>{}</code> on right rail or NC menu) to write and plot custom indicators locally.</p>
        <p class="nc-help-p"><strong>Functions:</strong> <code>ta.sma</code>, <code>ta.ema</code>, <code>ta.rma</code>, <code>ta.wma</code>, <code>ta.rsi</code>, <code>ta.macd</code>, <code>ta.bb</code>, <code>ta.atr</code>, <code>ta.highest</code>, <code>ta.lowest</code>, <code>ta.stdev</code>, <code>ta.crossover</code>, <code>ta.crossunder</code>, <code>math.abs</code>, <code>math.max</code>, <code>math.min</code>.</p>
        <p class="nc-help-p"><strong>Outputs:</strong> <code>indicator("Title", overlay=true)</code>, <code>plot(series, title="...", color=color.teal, linewidth=2)</code>, <code>hline(70, "OB", color=color.red)</code>.</p>
      `;
    } else if (this.activeTab === 'feeds') {
      this.bodyEl.innerHTML = `
        <div class="nc-st-sec">Live Global &amp; Local Market Feeds</div>
        <p class="nc-help-p">Stream real-time Foreign Exchange, Precious Metals, Global Indices &amp; Energy instruments alongside Indian Indices &amp; Equities.</p>
        <p class="nc-help-p">Switch smoothly between <code>INDIA:BANKNIFTY</code>, <code>INDIA:NIFTY50</code>, currencies, and 24/7 digital asset pairs on a unified canvas.</p>
      `;
    } else {
      this.bodyEl.innerHTML = `
        <div class="nc-st-sec">NoobChart · noobchart.com</div>
        <p class="nc-help-p">Fast, local-first Superchart workspace built purely for technical analysis — calibrated Auto 1:1 scroll &amp; zoom, Bar Replay, Custom Colors, Drawing Templates, and Pine Script v5.</p>
        <p class="nc-help-p">All settings, favorites, scripts, and profile data persist locally inside your browser storage.</p>
      `;
    }
  }
}

export class SymbolInfoModalController {
  constructor({ getWorkspace }) {
    this.getWorkspace = getWorkspace;
    this.el = null;
    this.mount();
  }

  mount() {
    const backdrop = document.createElement('div');
    backdrop.className = 'nc-modal-backdrop';
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <div class="nc-syminfo-modal" role="dialog" aria-modal="true" aria-labelledby="nc-si-title">
        <div class="nc-modal-head">
          <div>
            <h2 id="nc-si-title">Symbol Info</h2>
            <p data-si-sub>Market specification &amp; latest session metrics</p>
          </div>
          <button type="button" class="tp-icon-btn" data-si-close aria-label="Close">✕</button>
        </div>
        <div class="nc-settings-body" data-si-body></div>
      </div>
    `;
    document.body.appendChild(backdrop);
    this.el = backdrop;
    this.bodyEl = backdrop.querySelector('[data-si-body]');
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) this.close(); });
    backdrop.querySelector('[data-si-close]').addEventListener('click', () => this.close());
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.el && !this.el.hidden) this.close();
    });
  }

  open() {
    const cell = this.getWorkspace()?.active;
    const chart = cell?.chart;
    if (!chart) return;
    const sym = chart.market?.symbol || '—';
    const [exchange, ...rest] = sym.split(':');
    const ticker = rest.join(':') || sym;
    const tf = chart.market?.timeframe || '—';
    const nr = chart.renderer?.renderer || chart.renderer;
    const bars = Array.isArray(nr?.bars) ? nr.bars : [];
    const last = bars[bars.length - 1];
    const ro = chart.renderer?.dataWindowReadout?.()?.ohlc;
    const fmt = (n) => (Number.isFinite(n) ? (n >= 100 ? n.toFixed(2) : n.toFixed(5)) : '—');
    const rows = [
      ['Ticker', ticker],
      ['Exchange / Feed', exchange || 'Local'],
      ['Timeframe', tf],
      ['Loaded Candles', String(bars.length || nr?.coords?.barCount || 0)],
      ['Last Open', last ? fmt(last.open) : (ro?.o ?? ro?.open ?? '—')],
      ['Last High', last ? fmt(last.high) : (ro?.h ?? ro?.high ?? '—')],
      ['Last Low', last ? fmt(last.low) : (ro?.l ?? ro?.low ?? '—')],
      ['Last Close', last ? fmt(last.close) : (ro?.c ?? ro?.close ?? '—')],
      ['Volume', last?.volume != null ? String(Math.round(last.volume)) : '—'],
    ];
    this.bodyEl.innerHTML = rows.map(([k, v]) => `
      <div class="nc-st-row"><span class="nc-muted">${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>
    `).join('');
    this.el.hidden = false;
  }

  close() {
    if (this.el) this.el.hidden = true;
  }
}
