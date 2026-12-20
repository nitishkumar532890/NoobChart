import { getRequestedNext, mountStandaloneAuth } from './auth-ui.js';
import { completeDesktopHandoff, getDesktopHandoffNonce } from './google-popup.mjs';
import { supabase } from './chart/supabase-sync.js';

export { supabase };
export const accountAuth = supabase.auth;

const THEME_KEY = 'noobchart_theme_v1';
document.querySelector('[data-theme-toggle]')?.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  const next = cur === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem(THEME_KEY, next); } catch {}
});

const mount = document.querySelector('[data-auth-mount]');
const initial = document.body.getAttribute('data-auth-initial') === 'signup' ? 'signup' : 'signin';
mountStandaloneAuth(mount, initial);

void supabase.auth.getSession().then(async ({ data }) => {
  if (data?.session) {
    if (getDesktopHandoffNonce() && (await completeDesktopHandoff(data.session, mount))) {
      return;
    }
    window.location.replace(getRequestedNext());
  }
}).catch(() => {});
