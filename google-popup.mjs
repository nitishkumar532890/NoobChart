// Direct Google Identity Services (noobchart.com origin -> Supabase signInWithIdToken)
// with seamless same-tab Supabase OAuth fallback so sign-in shows noobchart.com,
// completes in the background, and lands directly on the chart on the first try.

const GOOGLE_CLIENT_ID = '401497736177-8s52q4ci7j5d7rv0bj217ftl8cloenac.apps.googleusercontent.com';
let gsiLoadPromise = null;

function localDestination(path) {
  try {
    const target = new URL(path, window.location.origin);
    if (target.origin === window.location.origin) return target.pathname + target.search + target.hash;
  } catch {}
  return '/chart';
}

const DESKTOP_HANDOFF_KEY = 'nc_desktop_handoff';
const DESKTOP_HANDOFF_LS_KEY = 'noobchart_desktop_handoff_v1';
const DESKTOP_HANDOFF_TTL_MS = 10 * 60 * 1000;

export function isDesktopApp() {
  return Boolean(
    typeof window !== 'undefined' &&
      window.__NC_DESKTOP__ &&
      typeof window.__ncDesktopOpenExternalLogin === 'function'
  );
}

export function clearDesktopHandoffNonce() {
  try { window.sessionStorage.removeItem(DESKTOP_HANDOFF_KEY); } catch {}
  try { window.localStorage.removeItem(DESKTOP_HANDOFF_LS_KEY); } catch {}
}

function clearExternalBrowserSessionOnly() {
  // Remove only the local browser copy so Supabase refresh-token rotation
  // belongs exclusively to the desktop app (never hits /logout on the server).
  try {
    window.localStorage.removeItem('noobchart_sb_auth_v1');
    for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
      const k = window.localStorage.key(i);
      if (k && /^sb-.*-auth-token$/i.test(k)) {
        window.localStorage.removeItem(k);
      }
    }
  } catch {}
}

export function getDesktopHandoffNonce() {
  if (isDesktopApp()) return '';
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('desktop_handoff') || '';
    if (/^[A-Za-z0-9_-]{8,128}$/.test(fromQuery)) {
      window.sessionStorage.setItem(DESKTOP_HANDOFF_KEY, fromQuery);
      window.localStorage.setItem(DESKTOP_HANDOFF_LS_KEY, JSON.stringify({ nonce: fromQuery, at: Date.now() }));
      return fromQuery;
    }
    const stored = window.sessionStorage.getItem(DESKTOP_HANDOFF_KEY) || '';
    if (/^[A-Za-z0-9_-]{8,128}$/.test(stored)) return stored;
    const rawLs = window.localStorage.getItem(DESKTOP_HANDOFF_LS_KEY);
    if (rawLs) {
      const parsed = JSON.parse(rawLs);
      if (
        parsed &&
        /^[A-Za-z0-9_-]{8,128}$/.test(String(parsed.nonce || '')) &&
        Date.now() - Number(parsed.at || 0) <= DESKTOP_HANDOFF_TTL_MS
      ) {
        return String(parsed.nonce);
      }
      window.localStorage.removeItem(DESKTOP_HANDOFF_LS_KEY);
    }
    return '';
  } catch {
    return '';
  }
}

export function appendDesktopHandoff(urlString) {
  const nonce = getDesktopHandoffNonce();
  if (!nonce) return urlString;
  try {
    const u = new URL(urlString, window.location.origin);
    u.searchParams.set('desktop_handoff', nonce);
    return u.toString();
  } catch {
    return urlString;
  }
}

export function openDesktopBrowserLogin(nextPath = '/chart') {
  let nonce;
  try {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    nonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  }
  const dest = localDestination(nextPath);
  const url = `${window.location.origin}/login?desktop_handoff=${encodeURIComponent(nonce)}&next=${encodeURIComponent(dest)}`;
  window.__ncDesktopOpenExternalLogin?.(nonce, url);
  return { nonce, url };
}

export async function completeDesktopHandoff(session, containerEl = null) {
  const nonce = getDesktopHandoffNonce();
  if (!nonce || !session?.access_token || !session?.refresh_token) return false;

  const qs = new URLSearchParams({
    nonce,
    access_token: session.access_token,
    refresh_token: session.refresh_token,
  });
  const deepLink = `noobchart://auth?${qs.toString()}`;

  // 1. Try instant local HTTP engine handoff (works seamlessly in Chrome/Edge)
  try {
    await fetch('http://127.0.0.1:45110/auth-handoff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nonce,
        access_token: session.access_token,
        refresh_token: session.refresh_token,
      }),
      signal: AbortSignal.timeout(1200),
    });
  } catch {}

  // 2. Always launch the native noobchart:// URL scheme (Antigravity-style OS handoff —
  // works in Safari even when https -> http://127.0.0.1 fetch is blocked)
  try {
    const frame = document.createElement('iframe');
    frame.style.display = 'none';
    frame.src = deepLink;
    document.body?.appendChild(frame);
    window.setTimeout(() => { try { frame.remove(); } catch {} }, 1500);
  } catch {}
  try {
    window.setTimeout(() => {
      try { window.location.href = deepLink; } catch {}
    }, 60);
  } catch {}

  // 3. Hand off exclusive ownership of the refresh token to the desktop app
  clearDesktopHandoffNonce();
  clearExternalBrowserSessionOnly();

  const host =
    containerEl ||
    document.querySelector('[data-auth-panel] .nc-tv-center') ||
    document.querySelector('[data-auth-panel]') ||
    document.querySelector('.nc-auth-boot');
  if (host) {
    host.innerHTML = '';
    const box = document.createElement('div');
    box.style.cssText = 'text-align:center;padding:24px 12px;max-width:340px;margin:0 auto;';
    const title = document.createElement('div');
    title.style.cssText = 'font-size:19px;font-weight:700;margin-bottom:8px;letter-spacing:-0.015em;';
    title.textContent = "You're signed in to NoobChart";
    const sub = document.createElement('p');
    sub.style.cssText = 'font-size:13.5px;opacity:0.78;line-height:1.5;margin:0 0 18px;';
    sub.textContent = 'Returning you to the NoobChart desktop app automatically. If it did not open, click below.';
    const openBtn = document.createElement('a');
    openBtn.href = deepLink;
    openBtn.textContent = 'Open NoobChart';
    openBtn.style.cssText =
      'display:inline-flex;align-items:center;justify-content:center;height:40px;padding:0 22px;border-radius:10px;background:#2962ff;color:#ffffff;font-weight:600;font-size:14px;text-decoration:none;cursor:pointer;';
    const closeHint = document.createElement('div');
    closeHint.style.cssText = 'margin-top:14px;font-size:12px;opacity:0.6;';
    closeHint.textContent = 'You can safely close this browser tab once the app opens.';
    box.append(title, sub, openBtn, closeHint);
    host.appendChild(box);
    const footer = document.querySelector('[data-tv-footer]');
    if (footer) footer.hidden = true;
  }
  return true;
}

function loadGsiScript() {
  if (window.google?.accounts?.id) return Promise.resolve(window.google);
  if (gsiLoadPromise) return gsiLoadPromise;
  gsiLoadPromise = new Promise((resolve) => {
    const existing = document.querySelector('script[data-nc-gsi]');
    if (existing) {
      existing.addEventListener('load', () => resolve(window.google || null), { once: true });
      existing.addEventListener('error', () => resolve(null), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.setAttribute('data-nc-gsi', '1');
    const timeout = window.setTimeout(() => resolve(window.google || null), 4000);
    script.addEventListener('load', () => {
      window.clearTimeout(timeout);
      resolve(window.google || null);
    }, { once: true });
    script.addEventListener('error', () => {
      window.clearTimeout(timeout);
      resolve(null);
    }, { once: true });
    document.head.appendChild(script);
  });
  return gsiLoadPromise;
}

async function makeNoncePair() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const raw = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  const hashed = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return { raw, hashed };
}

export function mountGooglePopup(button, { auth, next, message, clearMessage }) {
  if (!button) return;
  let busy = false;
  const labelEl = button.querySelector('span');
  const origLabel = labelEl?.textContent || button.textContent || 'Continue with Google';

  const resetBtn = () => {
    busy = false;
    button.disabled = false;
    if (labelEl) labelEl.textContent = origLabel;
  };

  window.addEventListener('pageshow', resetBtn);

  const fallbackOAuth = async () => {
    if (busy) return;
    clearMessage?.();
    busy = true;
    button.disabled = true;

    try {
      const dest = localDestination(next);
      const redirectTo = appendDesktopHandoff(`${window.location.origin}/auth/callback?next=${encodeURIComponent(dest)}`);
      const { data, error } = await auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          skipBrowserRedirect: true,
          queryParams: { access_type: 'offline', prompt: 'select_account' },
        },
      });
      if (error) throw error;
      if (!data?.url) throw new Error('Google sign-in URL was not returned.');
      window.location.assign(data.url);
    } catch (err) {
      resetBtn();
      message?.(err?.message || 'Google sign-in failed. Please try again.');
    }
  };

  if (isDesktopApp()) {
    button.addEventListener('click', () => {
      clearMessage?.();
      openDesktopBrowserLogin(next);
      message?.('Browser opened for sign-in. Complete login in Chrome/Safari to return automatically.', 'success');
    });
    return;
  }

  button.addEventListener('click', fallbackOAuth);

  // Upgrade seamlessly to Google Identity Services so Google shows noobchart.com instead of supabase.co
  void (async () => {
    try {
      const [google, noncePair] = await Promise.all([loadGsiScript(), makeNoncePair()]);
      if (!google?.accounts?.id || !button.isConnected || !button.parentNode) return;

      const gsiSlot = document.createElement('div');
      gsiSlot.className = 'nc-gsi-slot';
      gsiSlot.hidden = true;
      button.parentNode.insertBefore(gsiSlot, button);

      let unregisteredOrigin = false;
      const revealFallback = () => {
        gsiSlot.hidden = true;
        button.hidden = false;
      };

      google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        nonce: noncePair.hashed,
        use_fedcm_for_prompt: true,
        itp_support: true,
        callback: async (response) => {
          if (!response?.credential || busy) return;
          clearMessage?.();
          busy = true;
          try {
            const { data, error } = await auth.signInWithIdToken({
              provider: 'google',
              token: response.credential,
              nonce: noncePair.raw,
            });
            if (error) throw error;
            if (!data?.session) throw new Error('Session did not complete. Please try again.');
            if (await completeDesktopHandoff(data.session)) return;
            window.location.assign(localDestination(next));
          } catch (err) {
            busy = false;
            revealFallback();
            message?.(err?.message || 'Google sign-in could not finish. Please try again.');
          }
        },
      });

      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      const slotWidth = Math.min(348, Math.max(240, Math.round(button.parentElement?.clientWidth || 348)));
      google.accounts.id.renderButton(gsiSlot, {
        type: 'standard',
        theme: isLight ? 'outline' : 'filled_black',
        size: 'large',
        text: 'continue_with',
        shape: 'rectangular',
        width: slotWidth,
        logo_alignment: 'center',
      });

      window.setTimeout(() => {
        if (!unregisteredOrigin && gsiSlot.querySelector('iframe, [role="button"]')) {
          gsiSlot.hidden = false;
          button.hidden = true;
        }
      }, 180);

      google.accounts.id.prompt((notification) => {
        if (notification?.isNotDisplayed?.() && notification.getNotDisplayedReason?.() === 'unregistered_origin') {
          unregisteredOrigin = true;
          revealFallback();
        }
      });
    } catch {
      // Fallback button remains active
    }
  })();
}
