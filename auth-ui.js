/* ==========================================================================
   NoobChart TradingView-Inspired Split Authentication Controller
   ========================================================================== */

import { supabase } from './chart/supabase-sync.js';
import {
  appendDesktopHandoff,
  completeDesktopHandoff,
  isDesktopApp,
  mountGooglePopup,
  openDesktopBrowserLogin,
} from './google-popup.mjs';
import { showSignupVerification } from './signup-otp.mjs';

export function sanitizeNextPath(raw, fallback = '/chart') {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (/^\/(?!\/)/.test(trimmed)) return trimmed;
  return fallback;
}

export function getRequestedNext() {
  const params = new URLSearchParams(window.location.search);
  return sanitizeNextPath(params.get('next') || '/chart', '/chart');
}

const LOGO_SVG = `<svg viewBox="0 0 32 32" width="28" height="28" fill="none" aria-hidden="true"><rect x="2" y="2" width="28" height="28" rx="7.5" fill="rgba(248,250,252,0.92)" stroke="#0B1220" stroke-width="2.2"/><path d="M8.5 5.2v3.1M8.5 23.7v3.1M23.5 5.2v3.1M23.5 23.7v3.1" stroke="#0B1220" stroke-width="2" stroke-linecap="round"/><rect x="6.5" y="8" width="4" height="16" rx="1.2" fill="#0B1220" stroke="#FFFFFF" stroke-width="1.45" style="paint-order:stroke fill"/><rect x="21.5" y="8" width="4" height="16" rx="1.2" fill="#0B1220" stroke="#FFFFFF" stroke-width="1.45" style="paint-order:stroke fill"/><path d="M9.6 8h4.1l8.7 16h-4.1L9.6 8Z" fill="#FF2E43" stroke="#FFFFFF" stroke-width="1.6" stroke-linejoin="round" style="paint-order:stroke fill"/></svg>`;

function authCardTemplate(initialMode = 'signin', { standalone = false } = {}) {
  const isSignup = initialMode === 'signup';
  return `
    <div class="${standalone ? 'nc-tv-panel' : 'nc-auth-panel nc-panel-animate'}" data-auth-panel>
      <div class="nc-tv-header">
        <button type="button" class="nc-tv-back" data-tv-back hidden aria-label="Go back">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
        </button>
        <a href="/" class="nc-tv-brand-lockup" aria-label="NoobChart Home">
          ${LOGO_SVG}
          <strong>NoobChart</strong>
        </a>
        ${standalone ? '' : '<button type="button" class="nc-auth-close" data-auth-close aria-label="Close">✕</button>'}
      </div>

      <div class="nc-tv-center">
        <h1 class="nc-tv-heading" data-auth-title>${isSignup ? 'Create account' : 'Sign in'}</h1>
        <p class="nc-tv-sub" data-auth-sub hidden></p>
        <div class="nc-auth-banner" data-auth-banner hidden></div>

        <!-- Step 1: TradingView-style Providers (Google + Email button) -->
        <div data-tv-landing>
          <button type="button" class="nc-tv-provider-btn" data-auth-google>
            <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
              <path fill="#4285F4" d="M17.6 9.2c0-.6-.1-1.3-.2-1.9H9v3.6h4.8c-.2 1.1-.9 2-1.8 2.6v2.2h2.9c1.7-1.6 2.7-3.9 2.7-6.5z"/>
              <path fill="#34A853" d="M9 18c2.4 0 4.5-.8 6-2.2l-2.9-2.2c-.8.5-1.9.9-3.1.9-2.4 0-4.4-1.6-5.1-3.8H.9v2.3C2.4 16 5.5 18 9 18z"/>
              <path fill="#FBBC05" d="M3.9 10.7c-.2-.6-.3-1.1-.3-1.7s.1-1.2.3-1.7V5H.9C.3 6.2 0 7.6 0 9s.3 2.8.9 4l3-2.3z"/>
              <path fill="#EA4335" d="M9 3.6c1.3 0 2.5.5 3.4 1.3l2.6-2.6C13.5.9 11.4 0 9 0 5.5 0 2.4 2 .9 5l3 2.3c.7-2.2 2.7-3.7 5.1-3.7z"/>
            </svg>
            <span>Continue with Google</span>
          </button>

          <div class="nc-tv-or"><span>or</span></div>

          <button type="button" class="nc-tv-provider-btn" data-tv-open-email>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>
            </svg>
            <span>Email</span>
          </button>
        </div>

        <!-- Step 2: Email / Password Form -->
        <form class="nc-tv-form" data-auth-form hidden novalidate>
          <label class="nc-field" data-auth-name-wrap ${isSignup ? '' : 'hidden'}>
            <span>Display name <small>(optional)</small></span>
            <input type="text" class="nc-input" name="fullName" autocomplete="name" placeholder="Trader name" maxlength="48">
          </label>

          <label class="nc-field">
            <span>Email</span>
            <input type="email" class="nc-input" name="email" autocomplete="email" placeholder="you@domain.com" required>
          </label>

          <label class="nc-field" data-auth-pw-wrap>
            <div class="nc-field-row">
              <span>Password</span>
              <button type="button" class="nc-auth-link" data-auth-forgot ${isSignup ? 'hidden' : ''}>Forgot password?</button>
            </div>
            <div class="nc-pw-wrap">
              <input type="password" class="nc-input" name="password" autocomplete="${isSignup ? 'new-password' : 'current-password'}" placeholder="${isSignup ? 'Minimum 8 characters' : 'Enter your password'}" minlength="6" required>
              <button type="button" class="nc-pw-toggle" data-pw-toggle aria-label="Show password" aria-pressed="false">Show</button>
            </div>
          </label>

          <button type="submit" class="nc-tv-submit" data-auth-submit>
            ${isSignup ? 'Send verification code' : 'Sign in'}
          </button>
        </form>
      </div>

      <div class="nc-tv-footer" data-tv-footer>
        <span data-tv-footer-q>${isSignup ? 'Already have an account?' : 'Don’t have an account?'}</span>
        <button type="button" data-tv-toggle-mode>${isSignup ? 'Sign in' : 'Sign up'}</button>
      </div>
    </div>
  `;
}

function wireAuthPanel(container, { initialMode = 'signin', nextPath = '/chart', onClose = null } = {}) {
  let mode = initialMode; // 'signin' | 'signup' | 'forgot'
  let step = 'landing'; // 'landing' | 'email' | 'otp'
  let otpCtrl = null;

  const banner = container.querySelector('[data-auth-banner]');
  const titleEl = container.querySelector('[data-auth-title]');
  const subEl = container.querySelector('[data-auth-sub]');
  const landingEl = container.querySelector('[data-tv-landing]');
  const openEmailBtn = container.querySelector('[data-tv-open-email]');
  const backBtn = container.querySelector('[data-tv-back]');
  const form = container.querySelector('[data-auth-form]');
  const nameWrap = container.querySelector('[data-auth-name-wrap]');
  const pwWrap = container.querySelector('[data-auth-pw-wrap]');
  const forgotBtn = container.querySelector('[data-auth-forgot]');
  const submitBtn = container.querySelector('[data-auth-submit]');
  const googleBtn = container.querySelector('[data-auth-google]');
  const closeBtn = container.querySelector('[data-auth-close]');
  const pwInput = form?.querySelector('input[name="password"]');
  const pwToggle = container.querySelector('[data-pw-toggle]');
  const footerQ = container.querySelector('[data-tv-footer-q]');
  const footerBtn = container.querySelector('[data-tv-toggle-mode]');

  const showBanner = (msg, type = 'error') => {
    if (!banner) return;
    banner.textContent = msg;
    banner.dataset.state = type;
    banner.hidden = false;
  };
  const clearBanner = () => {
    if (banner) banner.hidden = true;
  };

  const renderView = () => {
    clearBanner();
    container.querySelector('[data-signup-verification]')?.remove();
    if (subEl) subEl.hidden = true;

    const isEmail = step === 'email';
    if (landingEl) landingEl.hidden = isEmail;
    if (form) form.hidden = !isEmail;
    if (backBtn) backBtn.hidden = !isEmail;

    if (mode === 'forgot') {
      titleEl.textContent = 'Reset password';
      if (nameWrap) nameWrap.hidden = true;
      if (pwWrap) pwWrap.hidden = true;
      if (forgotBtn) forgotBtn.hidden = true;
      if (pwInput) pwInput.required = false;
      if (submitBtn) submitBtn.textContent = 'Send reset link';
    } else if (mode === 'signup') {
      titleEl.textContent = isEmail ? 'Create account with email' : 'Create account';
      if (nameWrap) nameWrap.hidden = false;
      if (pwWrap) pwWrap.hidden = false;
      if (forgotBtn) forgotBtn.hidden = true;
      if (pwInput) pwInput.required = true;
      if (submitBtn) submitBtn.textContent = 'Send verification code';
      if (footerQ) footerQ.textContent = 'Already have an account?';
      if (footerBtn) footerBtn.textContent = 'Sign in';
    } else {
      titleEl.textContent = isEmail ? 'Sign in with email' : 'Sign in';
      if (nameWrap) nameWrap.hidden = true;
      if (pwWrap) pwWrap.hidden = false;
      if (forgotBtn) forgotBtn.hidden = false;
      if (pwInput) pwInput.required = true;
      if (submitBtn) submitBtn.textContent = 'Sign in';
      if (footerQ) footerQ.textContent = 'Don’t have an account?';
      if (footerBtn) footerBtn.textContent = 'Sign up';
    }
  };

  const setMode = (nextMode) => {
    mode = nextMode;
    renderView();
  };

  openEmailBtn?.addEventListener('click', () => {
    step = 'email';
    renderView();
    form?.elements?.email?.focus();
  });

  backBtn?.addEventListener('click', () => {
    if (mode === 'forgot') {
      mode = 'signin';
      step = 'email';
    } else if (step === 'otp') {
      otpCtrl?.close?.();
      step = 'email';
    } else {
      step = 'landing';
    }
    renderView();
  });

  footerBtn?.addEventListener('click', () => {
    mode = mode === 'signup' ? 'signin' : 'signup';
    if (step === 'otp') step = 'landing';
    renderView();
  });

  forgotBtn?.addEventListener('click', () => {
    mode = 'forgot';
    step = 'email';
    renderView();
  });

  pwToggle?.addEventListener('click', () => {
    if (!pwInput) return;
    const show = pwInput.type === 'password';
    pwInput.type = show ? 'text' : 'password';
    pwToggle.textContent = show ? 'Hide' : 'Show';
    pwToggle.setAttribute('aria-pressed', String(show));
  });

  closeBtn?.addEventListener('click', () => onClose?.());

  mountGooglePopup(googleBtn, { auth: supabase.auth, next: nextPath, message: showBanner, clearMessage: clearBanner });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearBanner();

    const email = form.email.value.trim();
    const password = form.password?.value || '';
    const fullName = form.fullName?.value?.trim() || '';

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showBanner('Enter a valid email address.');
      return;
    }

    const safeNext = sanitizeNextPath(nextPath, '/chart');

    // Instant transition to OTP entry on signup without blocking "Processing..." wait
    if (mode === 'signup') {
      if (password.length < 8) {
        showBanner('Password must be at least 8 characters.');
        return;
      }
      step = 'otp';
      otpCtrl = showSignupVerification({
        form,
        auth: supabase.auth,
        email,
        next: safeNext,
        message: showBanner,
        headingEl: titleEl,
        subEl,
        onBack: () => {
          step = 'email';
          renderView();
        },
      });
      showBanner(`Sending 6-digit verification code to ${email}…`, 'success');
      try {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: appendDesktopHandoff(`${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext)}`),
            data: fullName ? { full_name: fullName } : undefined,
          },
        });
        if (error) {
          showBanner(error.message);
        } else if (data?.session) {
          showBanner('Account created. Opening terminal…', 'success');
          if (await completeDesktopHandoff(data.session)) return;
          window.location.assign(safeNext);
        } else {
          showBanner(`Verification code sent to ${email}. Enter it below.`, 'success');
        }
      } catch (err) {
        showBanner(err?.message || 'Unable to send verification code.');
      }
      return;
    }

    submitBtn.disabled = true;
    const origLabel = submitBtn.textContent;
    submitBtn.textContent = mode === 'forgot' ? 'Sending…' : 'Signing in…';

    try {
      if (mode === 'forgot') {
        const { error } = await supabase.auth.resetPasswordForEmail(email, {
          redirectTo: appendDesktopHandoff(`${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext)}`),
        });
        if (error) showBanner(error.message);
        else showBanner('Recovery email sent. Check your inbox.', 'success');
      } else {
        if (!password) {
          showBanner('Enter your password.');
          return;
        }
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) showBanner(error.message);
        else {
          if (data?.session && (await completeDesktopHandoff(data.session))) return;
          window.location.assign(safeNext);
        }
      }
    } catch (err) {
      showBanner(err?.message || 'Authentication request failed.');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = origLabel;
    }
  });

  renderView();
  return { setMode };
}

export function mountAuthModal() {
  const backdrop = document.createElement('div');
  backdrop.className = 'nc-modal-backdrop';
  backdrop.hidden = true;
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', 'NoobChart Authentication');
  backdrop.innerHTML = authCardTemplate('signin', { standalone: false });
  document.body.appendChild(backdrop);

  const close = () => {
    backdrop.hidden = true;
    document.body.style.overflow = '';
    if (isDesktopApp()) window.__ncDesktopCancelLogin?.();
  };

  const nextPath = getRequestedNext();
  const controller = wireAuthPanel(backdrop, {
    initialMode: 'signin',
    nextPath,
    onClose: close,
  });

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !backdrop.hidden) close();
  });

  const open = (mode = 'signin') => {
    if (isDesktopApp()) {
      openDesktopBrowserLogin(nextPath);
      const title = backdrop.querySelector('[data-auth-title]');
      const sub = backdrop.querySelector('[data-auth-sub]');
      const banner = backdrop.querySelector('[data-auth-banner]');
      const googleBtnEl = backdrop.querySelector('[data-auth-google]');
      const formEl = backdrop.querySelector('[data-auth-form]');
      const landingEl = backdrop.querySelector('[data-tv-landing]');
      const footerEl = backdrop.querySelector('[data-tv-footer]');
      if (title) title.textContent = 'Continue in browser';
      if (sub) {
        sub.textContent = 'Sign in via Chrome/Safari to return automatically to NoobChart.app.';
        sub.hidden = false;
      }
      if (banner) {
        banner.textContent = 'Waiting for browser sign-in…';
        banner.dataset.state = 'success';
        banner.hidden = false;
      }
      if (landingEl) {
        landingEl.hidden = false;
        const orEl = landingEl.querySelector('.nc-tv-or');
        const emailBtnEl = landingEl.querySelector('[data-tv-open-email]');
        if (orEl) orEl.hidden = true;
        if (emailBtnEl) emailBtnEl.hidden = true;
      }
      if (formEl) formEl.hidden = true;
      if (footerEl) footerEl.hidden = true;
      if (googleBtnEl) {
        const span = googleBtnEl.querySelector('span');
        if (span) span.textContent = 'Open Browser Again';
      }
      backdrop.hidden = false;
      document.body.style.overflow = 'hidden';
      return;
    }
    controller.setMode(mode);
    backdrop.hidden = false;
    document.body.style.overflow = 'hidden';
  };

  return { open, close };
}

export function mountStandaloneAuth(targetEl, initialMode = 'signin') {
  if (!targetEl) return;
  targetEl.innerHTML = authCardTemplate(initialMode, { standalone: true });
  wireAuthPanel(targetEl, {
    initialMode,
    nextPath: getRequestedNext(),
  });
}

export async function syncNavAuthState(navRoot = document) {
  try {
    const { data } = await supabase.auth.getSession();
    const user = data?.session?.user || null;
    const guestGroup = navRoot.querySelector('[data-nav-guest]');
    const userGroup = navRoot.querySelector('[data-nav-user]');
    const userEmailEl = navRoot.querySelector('[data-nav-email]');
    const signOutBtn = navRoot.querySelector('[data-nav-signout]');

    if (user && guestGroup && userGroup) {
      guestGroup.hidden = true;
      userGroup.hidden = false;
      if (userEmailEl) userEmailEl.textContent = user.email || 'Signed In';
      signOutBtn?.addEventListener('click', async () => {
        await supabase.auth.signOut({ scope: 'local' });
        guestGroup.hidden = false;
        userGroup.hidden = true;
      }, { once: true });
    }
  } catch {
    // Graceful guest fallback
  }
}
