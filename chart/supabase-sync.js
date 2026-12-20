import { createClient } from '@supabase/supabase-js';
import { showToast } from './toast.js';
import { scopedStorage as localStorage, startWorkspaceCloud, syncAllWorkspaceToCloudNow, useLegacySync } from '../workspace-cloud.mjs';

export const SUPABASE_URL = 'https://wpoqajgxanexuqryeoxa.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_qiJGk8MUSpoMOs-aNatoXA_atynfmdp';
export const SUPABASE_CALLBACK_URL = `${SUPABASE_URL}/auth/v1/callback`;

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    storageKey: 'noobchart_sb_auth_v1',
  },
});

if (typeof globalThis !== 'undefined' && !globalThis.__ncDesktopCompleteLogin) {
  globalThis.__ncDesktopCompleteLogin = async (tokens) => {
    try {
      if (!tokens?.access_token || !tokens?.refresh_token) return false;
      if (tokens.nonce && globalThis.__ncLastHandoffNonce === tokens.nonce) return true;
      if (tokens.nonce) globalThis.__ncLastHandoffNonce = tokens.nonce;
      try {
        window.sessionStorage?.removeItem?.('nc_desktop_handoff');
        window.localStorage?.removeItem?.('noobchart_desktop_handoff_v1');
      } catch {}
      const { data: existing } = await supabase.auth.getSession().catch(() => ({ data: null }));
      if (existing?.session?.access_token === tokens.access_token) {
        document.querySelectorAll('.nc-modal-backdrop').forEach((el) => {
          el.hidden = true;
        });
        if (document.body) document.body.style.overflow = '';
        return true;
      }
      const { error } = await supabase.auth.setSession({
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
      });
      if (error) return false;
      document.querySelectorAll('.nc-modal-backdrop').forEach((el) => {
        el.hidden = true;
      });
      if (document.body) document.body.style.overflow = '';
      if (window.location && !window.location.pathname.startsWith('/chart')) {
        window.location.replace('/chart');
      }
      return true;
    } catch {
      return false;
    }
  };
}
if (typeof window !== 'undefined' && !window.__ncAutoRefreshWakeBound) {
  window.__ncAutoRefreshWakeBound = true;
  const wakeRefresh = () => {
    try { void supabase.auth.startAutoRefresh?.(); } catch {}
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) wakeRefresh();
  });
  window.addEventListener('focus', wakeRefresh);
}

function readJsonKey(key, fallback) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || 'null');
    return raw != null ? raw : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonKey(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

export class CloudSyncManager {
  constructor() {
    this.session = null;
    this.user = null;
    this.status = 'local'; // 'local' | 'syncing' | 'synced' | 'error'
    this.lastSyncAt = null;
    this.schemaMissing = false;
    this.listeners = new Set();
    this.pushTimers = new Map();
    this.initPromise = this.init();
  }

  onChange(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  emit() {
    const snapshot = {
      user: this.user,
      session: this.session,
      status: this.status,
      lastSyncAt: this.lastSyncAt,
      schemaMissing: this.schemaMissing,
    };
    for (const cb of this.listeners) {
      try { cb(snapshot); } catch {}
    }
  }

  async init() {
    try {
      await startWorkspaceCloud(supabase);
      const { data } = await supabase.auth.getSession();
      this.session = data?.session || null;
      this.user = this.session?.user || null;
      if (this.user) {
        await this.pullAndMerge();
      } else {
        this.emit();
      }
      supabase.auth.onAuthStateChange(async (_event, session) => {
        const prevUid = this.user?.id || null;
        this.session = session || null;
        this.user = session?.user || null;
        if (this.user && this.user.id !== prevUid) {
          await this.pullAndMerge();
        } else if (!this.user) {
          this.status = 'local';
          this.emit();
        }
      });
    } catch {
      this.emit();
    }
  }

  async signInWithGoogle(nextPath = '/chart') {
    const safeNext = typeof nextPath === 'string' && /^\/(?!\/)/.test(nextPath) ? nextPath : '/chart';
    const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext)}`;
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        queryParams: { access_type: 'offline', prompt: 'select_account' },
      },
    });
    if (error) {
      showToast(error.message || 'Google sign-in is temporarily unavailable.', 'error', 4200);
      return { ok: false, error };
    }
    return { ok: true };
  }

  async signOut() {
    await supabase.auth.signOut({ scope: 'local' });
    this.session = null;
    this.user = null;
    this.status = 'local';
    this.emit();
    showToast('Signed out from cloud sync', 'info', 2000);
  }

  scheduleSync(taskKey, fn, delayMs = 650) {
    if (!this.user) return;
    window.clearTimeout(this.pushTimers.get(taskKey));
    const t = window.setTimeout(() => {
      this.pushTimers.delete(taskKey);
      void fn();
    }, delayMs);
    this.pushTimers.set(taskKey, t);
  }

  async pullAndMerge() {
    if (this.user && !useLegacySync()) {
      this.status = 'synced';
      this.emit();
      return;
    }
    if (!this.user) return;
    this.status = 'syncing';
    this.emit();
    try {
      const uid = this.user.id;
      const [profRes, prefsRes, tplRes, pineRes] = await Promise.all([
        supabase.from('nc_profiles').select('*').eq('id', uid).maybeSingle(),
        supabase.from('nc_workspace_prefs').select('*').eq('user_id', uid).maybeSingle(),
        supabase.from('nc_drawing_templates').select('*').eq('user_id', uid),
        supabase.from('nc_pine_scripts').select('*').eq('user_id', uid),
      ]);

      const err = profRes.error || prefsRes.error || tplRes.error || pineRes.error;
      if (err) {
        if (/relation .* does not exist|schema cache/i.test(err.message || '')) {
          this.schemaMissing = true;
        }
        this.status = 'error';
        this.emit();
        return;
      }

      this.schemaMissing = false;

      if (profRes.data) {
        const localProf = readJsonKey('noobchart_profile_v1', {});
        writeJsonKey('noobchart_profile_v1', {
          ...localProf,
          displayName: profRes.data.display_name || localProf.displayName || 'Trader',
          handle: profRes.data.handle || localProf.handle || 'noobchart_user',
          marketFocus: profRes.data.market_focus || localProf.marketFocus || '',
          bio: profRes.data.bio ?? localProf.bio ?? '',
          avatarUrl: profRes.data.avatar_url || this.user.user_metadata?.avatar_url || '',
        });
      } else {
        await this.pushProfile();
      }

      if (prefsRes.data) {
        const p = prefsRes.data;
        if (p.appearance && Object.keys(p.appearance).length) writeJsonKey('noobchart_appearance_v1', p.appearance);
        if (Array.isArray(p.watchlist_symbols) && p.watchlist_symbols.length) writeJsonKey('chart_watchlist_custom_v1', p.watchlist_symbols);
        if (Array.isArray(p.fav_tools) && localStorage.getItem('noobchart_fav_tools_default_empty_v2') === '1') writeJsonKey('noobchart_fav_tools_v1', p.fav_tools);
        if (Array.isArray(p.fav_indicators)) writeJsonKey('noobchart_fav_indicators_v1', p.fav_indicators);
        if (Array.isArray(p.custom_timeframes) && p.custom_timeframes.length) writeJsonKey('noobchart_custom_tfs_v1', p.custom_timeframes);
        if (Array.isArray(p.fav_timeframes)) writeJsonKey('noobchart_fav_tfs_v1', p.fav_timeframes);
        if (Array.isArray(p.custom_colors)) writeJsonKey('noobchart_custom_colors_v1', p.custom_colors);
        if (p.replay_state) writeJsonKey('noobchart_saved_replay_v1', p.replay_state);
      } else {
        await this.pushWorkspacePrefs();
      }

      const existingTpls = readJsonKey('noobchart_drawing_templates_v1', []);
      if (!existingTpls.length && Array.isArray(tplRes.data) && tplRes.data.length) {
        const mapped = tplRes.data.map((r) => ({
          name: r.name,
          toolType: r.tool_type,
          lineColor: r.style?.lineColor || '#2962ff',
          lineWidth: r.style?.lineWidth || 2,
          lineStyle: r.style?.lineStyle || 'solid',
          style: r.style || {},
          ...(r.props && typeof r.props === 'object' ? { props: r.props } : {}),
        }));
        writeJsonKey('noobchart_drawing_templates_v1', mapped);
      } else {
        await this.pushTemplates();
      }

      if (Array.isArray(pineRes.data) && pineRes.data.length) {
        const mapped = pineRes.data.map((r) => ({ id: r.script_id, title: r.title, code: r.code }));
        writeJsonKey('noobchart_pine_scripts_v1', mapped);
      } else {
        await this.pushPineScripts();
      }

      this.status = 'synced';
      this.lastSyncAt = Date.now();
      this.emit();
    } catch {
      this.status = 'error';
      this.emit();
    }
  }

  async pushAllNow() {
    if (!this.user) return false;
    this.status = 'syncing';
    this.emit();
    await Promise.all([
      syncAllWorkspaceToCloudNow().catch(() => false),
      this.pushProfile().catch(() => {}),
      this.pushWorkspacePrefs().catch(() => {}),
      this.pushTemplates().catch(() => {}),
      this.pushPineScripts().catch(() => {}),
    ]);
    this.status = 'synced';
    this.lastSyncAt = Date.now();
    this.emit();
    return true;
  }

  async pushProfile() {
    if (!this.user) return;
    const p = readJsonKey('noobchart_profile_v1', {});
    const { error } = await supabase.from('nc_profiles').upsert({
      id: this.user.id,
      display_name: p.displayName || this.user.user_metadata?.full_name || 'Trader',
      handle: p.handle || 'noobchart_user',
      market_focus: p.marketFocus || 'XAUUSD · Crypto · Forex',
      bio: p.bio || '',
      avatar_url: p.avatarUrl || this.user.user_metadata?.avatar_url || null,
      updated_at: new Date().toISOString(),
    });
    if (!error) {
      this.lastSyncAt = Date.now();
      this.status = 'synced';
      this.emit();
    }
  }

  async pushWorkspacePrefs() {
    if (!this.user) return;
    const { error } = await supabase.from('nc_workspace_prefs').upsert({
      user_id: this.user.id,
      appearance: readJsonKey('noobchart_appearance_v1', {}),
      watchlist_symbols: readJsonKey('chart_watchlist_custom_v1', []),
      fav_tools: readJsonKey('noobchart_fav_tools_v1', []),
      fav_indicators: readJsonKey('noobchart_fav_indicators_v1', []),
      custom_timeframes: readJsonKey('noobchart_custom_tfs_v1', []),
      fav_timeframes: readJsonKey('noobchart_fav_tfs_v1', []),
      custom_colors: readJsonKey('noobchart_custom_colors_v1', []),
      replay_state: readJsonKey('noobchart_saved_replay_v1', null),
      updated_at: new Date().toISOString(),
    });
    if (!error) {
      this.lastSyncAt = Date.now();
      this.status = 'synced';
      this.emit();
    }
  }

  async pushTemplates() {
    if (!this.user) return;
    const list = readJsonKey('noobchart_drawing_templates_v1', []);
    if (!Array.isArray(list)) return;
    await supabase.from('nc_drawing_templates').delete().eq('user_id', this.user.id);
    if (list.length) {
      await supabase.from('nc_drawing_templates').insert(
        list.map((t) => ({
          user_id: this.user.id,
          name: String(t.name || 'Template'),
          tool_type: String(t.toolType || 'trendline'),
          style: t.style || {},
          updated_at: new Date().toISOString(),
        }))
      );
    }
  }

  async pushPineScripts() {
    if (!this.user) return;
    const list = readJsonKey('noobchart_pine_scripts_v1', []);
    if (!Array.isArray(list) || !list.length) return;
    await supabase.from('nc_pine_scripts').upsert(
      list.map((s) => ({
        user_id: this.user.id,
        script_id: String(s.id),
        title: String(s.title || 'Indicator'),
        code: String(s.code || ''),
        updated_at: new Date().toISOString(),
      })),
      { onConflict: 'user_id,script_id' }
    );
  }

  async pushDrawings(symbol, drawings) {
    if (!this.user || !symbol) return;
    await supabase.from('nc_chart_drawings').upsert(
      {
        user_id: this.user.id,
        symbol: String(symbol).toUpperCase(),
        drawings: Array.isArray(drawings) ? drawings : [],
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,symbol' }
    );
  }

  async pullDrawings(symbol) {
    if (!this.user || !symbol) return [];
    const { data, error } = await supabase
      .from('nc_chart_drawings')
      .select('drawings')
      .eq('user_id', this.user.id)
      .eq('symbol', String(symbol).toUpperCase())
      .maybeSingle();
    if (error || !data) return [];
    return Array.isArray(data.drawings) ? data.drawings : [];
  }
}

export const cloudSync = new CloudSyncManager();
