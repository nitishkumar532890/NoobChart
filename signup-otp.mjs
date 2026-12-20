import { appendDesktopHandoff, completeDesktopHandoff } from './google-popup.mjs';

export function showSignupVerification({ form, auth, email, next, message, headingEl, subEl, onBack }) {
  const container = form.closest('[data-auth-panel]');
  container.querySelector('[data-signup-verification]')?.remove();

  if (headingEl) headingEl.textContent = 'Enter verification code';
  if (subEl) {
    subEl.textContent = `Code sent to ${email}`;
    subEl.hidden = false;
  }

  const verification = document.createElement('form');
  verification.className = 'nc-tv-form';
  verification.dataset.signupVerification = '';
  verification.innerHTML = `
    <label class="nc-field">
      <span>6-digit verification code</span>
      <input class="nc-input tabular" style="letter-spacing:0.28em;text-align:center;font-size:18px;font-weight:600;"
        name="token" inputmode="numeric" autocomplete="one-time-code"
        maxlength="6" placeholder="000000" pattern="[0-9]{6}" required>
    </label>
    <button type="submit" class="nc-tv-submit">Verify &amp; Open Terminal</button>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;font-size:13px;">
      <button type="button" class="nc-auth-link" data-resend>Resend code</button>
      <button type="button" class="nc-auth-link" data-edit-email>Change email</button>
    </div>
  `;

  form.hidden = true;
  form.after(verification);

  const tokenInput = verification.elements.token;
  tokenInput.addEventListener('input', () => {
    tokenInput.value = tokenInput.value.replace(/\D/g, '').slice(0, 6);
  });
  requestAnimationFrame(() => tokenInput.focus());

  const resend = verification.querySelector('[data-resend]');
  const submit = verification.querySelector('[type="submit"]');

  function close() {
    verification.remove();
    form.hidden = false;
    onBack?.();
  }

  verification.querySelector('[data-edit-email]').addEventListener('click', () => {
    close();
    form.elements.email.focus();
  });

  verification.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    submit.textContent = 'Verifying…';
    try {
      const { data, error } = await auth.verifyOtp({ email, token: tokenInput.value, type: 'email' });
      if (error) throw error;
      if (!data?.session) throw new Error('No session created. Please sign in.');
      if (await completeDesktopHandoff(data.session)) return;
      window.location.assign(next);
    } catch (error) {
      message(error.message || 'Unable to verify this code.');
    } finally {
      submit.disabled = false;
      submit.textContent = 'Verify & Open Terminal';
    }
  });

  resend.addEventListener('click', async () => {
    resend.disabled = true;
    resend.textContent = 'Sending…';
    try {
      const callback = new URL('/auth/callback', location.origin);
      callback.searchParams.set('next', next);
      const { error } = await auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo: appendDesktopHandoff(callback.href) },
      });
      if (error) throw error;
      message(`Fresh verification code sent to ${email}.`, 'success');
    } catch (error) {
      message(error.message || 'Unable to resend the verification code.');
    } finally {
      resend.disabled = false;
      resend.textContent = 'Resend code';
    }
  });

  return { close };
}
