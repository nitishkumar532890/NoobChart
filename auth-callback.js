import { supabase } from './chart/supabase-sync.js';
import { getRequestedNext } from './auth-ui.js';
import { completeDesktopHandoff } from './google-popup.mjs';

const spinEl = document.querySelector('[data-cb-spin]');
const errBoxEl = document.querySelector('[data-cb-err]');
const msgEl = document.querySelector('[data-cb-msg]');
const btnEl = document.querySelector('[data-cb-fallback]');

function showFallbackError(errText, safeNext) {
  if (spinEl) spinEl.hidden = true;
  if (errBoxEl) errBoxEl.hidden = false;
  if (msgEl) msgEl.textContent = errText;
  if (btnEl) {
    btnEl.setAttribute('href', `/login?next=${encodeURIComponent(safeNext)}`);
  }
}

async function waitForSettledSession(timeoutMs = 3000) {
  const { data: initial } = await supabase.auth.getSession();
  if (initial?.session) return initial.session;

  return new Promise((resolve) => {
    let done = false;
    let poll = 0;
    let timer = 0;
    const finish = (session) => {
      if (done) return;
      done = true;
      if (poll) window.clearInterval(poll);
      if (timer) window.clearTimeout(timer);
      sub?.subscription?.unsubscribe?.();
      resolve(session || null);
    };
    const { data: sub } = supabase.auth.onAuthStateChange((_ev, session) => {
      if (session) finish(session);
    });
    poll = window.setInterval(() => {
      void supabase.auth.getSession().then(({ data }) => {
        if (data?.session) finish(data.session);
      }).catch(() => {});
    }, 120);
    timer = window.setTimeout(() => finish(null), timeoutMs);
  });
}

async function completeCallback() {
  const safeNext = getRequestedNext();
  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const code = params.get('code');
  const errDesc =
    params.get('error_description') ||
    params.get('error') ||
    hashParams.get('error_description') ||
    hashParams.get('error');

  if (errDesc) {
    showFallbackError(errDesc, safeNext);
    return;
  }

  let exchangeErr = null;
  try {
    // Let supabase-js's built-in detectSessionInUrl finish first so we never double-exchange a PKCE code
    let session = await waitForSettledSession(800);
    if (!session) {
      if (code) {
        await supabase.auth.exchangeCodeForSession(code).catch((e) => { exchangeErr = e; });
      } else if (hashParams.get('access_token') && hashParams.get('refresh_token')) {
        await supabase.auth.setSession({
          access_token: hashParams.get('access_token'),
          refresh_token: hashParams.get('refresh_token'),
        }).catch((e) => { exchangeErr = e; });
      }
      session = await waitForSettledSession(2500);
    }
    if (session) {
      if (await completeDesktopHandoff(session, document.querySelector('.nc-auth-boot'))) {
        return;
      }
      try {
        if (window.opener && !window.opener.closed && window.opener.location.origin === window.location.origin) {
          window.opener.location.assign(safeNext);
          window.close();
          window.setTimeout(() => window.location.replace(safeNext), 250);
          return;
        }
      } catch {}
      window.location.replace(safeNext);
      return;
    }
  } catch (err) {
    exchangeErr = err;
  }

  showFallbackError(
    exchangeErr?.message || 'Sign-in session expired or did not complete. Please try again.',
    safeNext
  );
}

completeCallback();
