import { scopedStorage as localStorage } from './workspace-cloud.mjs';

function safeAvatarUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);(base64|utf8|charset=utf-8),/i.test(trimmed) && trimmed.length <= 80_000) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return parsed.href;
  } catch {}
  return '';
}

function buildDefaultProfileAvatar(label, seed = '') {
  const initial = (Array.from(String(label || 'N').trim())[0] || 'N').toUpperCase();
  const palette = [
    ['#E11D48', '#881337'],
    ['#2563EB', '#1E3A8A'],
    ['#0D9488', '#115E59'],
    ['#7C3AED', '#4C1D95'],
    ['#EA580C', '#9A3412'],
  ];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  const [c1, c2] = palette[hash % palette.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs><rect width="64" height="64" rx="32" fill="url(#g)"/><circle cx="32" cy="32" r="28" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1.5"/><text x="32" y="40.5" text-anchor="middle" font-family="Inter,-apple-system,BlinkMacSystemFont,sans-serif" font-weight="700" font-size="26" fill="#ffffff">${initial.replace(/[<>&"]/g, '')}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function resolveUserAvatar(user, label) {
  if (!user) return '';
  const metadata = user.user_metadata ?? {};
  let storedAvatar = '';
  try {
    const prof = JSON.parse(localStorage.getItem('noobchart_profile_v1') || 'null');
    storedAvatar = prof?.avatarUrl || '';
  } catch {}
  return (
    safeAvatarUrl(metadata.avatar_url) ||
    safeAvatarUrl(metadata.picture) ||
    safeAvatarUrl(storedAvatar) ||
    buildDefaultProfileAvatar(label, user.id || user.email || label)
  );
}

function renderAvatarImg(container, src, fallbackInitial) {
  container.textContent = fallbackInitial;
  if (!src) return;
  const image = document.createElement('img');
  image.alt = '';
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('error', () => {
    image.remove();
    container.textContent = fallbackInitial;
  }, { once: true });
  image.src = src;
  container.replaceChildren(image);
}

export function mountAccountMenu(menu, auth, { close, notify, onOpenAuth = null }) {
  const name = menu.querySelector('[data-account-name]');
  const email = menu.querySelector('[data-account-email]');
  const avatar = menu.querySelector('[data-account-avatar]');
  const signIn = menu.querySelector('[data-account-sign-in]');
  const signOut = menu.querySelector('[data-account-sign-out]');
  const manage = menu.querySelector('[data-account-manage]');
  const identity = name.closest('.account-identity');
  let currentUser = null;

  function showUser(user) {
    currentUser = user || null;
    const metadata = user?.user_metadata ?? {};
    const label = metadata.full_name || metadata.name || user?.email || 'NoobChart account';
    const initial = (Array.from(label.trim())[0] || 'N').toUpperCase();
    const avatarSrc = resolveUserAvatar(user, label);

    name.textContent = label;
    email.textContent = user?.email ?? '';
    renderAvatarImg(avatar, avatarSrc, initial);

    if (identity) identity.hidden = !user;
    if (manage) manage.hidden = !user;
    if (signOut) signOut.hidden = !user;
    if (signIn) signIn.hidden = Boolean(user);
    const importBtn = menu.querySelector('[data-import-local-workspace]');
    if (importBtn) importBtn.hidden = !user;

    for (const navAv of document.querySelectorAll('[data-nav-avatar]')) {
      if (user) {
        navAv.classList.add('is-authenticated');
        navAv.style.background = 'transparent';
        navAv.style.color = '#ffffff';
        navAv.style.borderColor = 'var(--c-accent, #E11D48)';
        renderAvatarImg(navAv, avatarSrc, initial);
      } else {
        navAv.classList.remove('is-authenticated');
        navAv.style.background = '';
        navAv.style.color = '';
        navAv.style.borderColor = '';
        navAv.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>`;
      }
    }
  }

  if (signIn && typeof onOpenAuth === 'function') {
    signIn.addEventListener('click', (event) => {
      event.preventDefault();
      close();
      onOpenAuth();
    });
  }

  void auth.getSession().then(({ data }) => showUser(data?.session?.user)).catch(() => {});
  auth.onAuthStateChange((_event, session) => showUser(session?.user));
  window.addEventListener('noobchart:nav-avatar-mounted', () => showUser(currentUser));
  window.addEventListener('noobchart:cloud-hydrated', () => showUser(currentUser));

  signOut.addEventListener('click', async () => {
    signOut.disabled = true;
    try {
      const { error } = await auth.signOut({ scope: 'local' });
      if (error) throw error;
      close();
    } catch (error) {
      notify(error?.message || 'Unable to sign out. Try again.', 'error');
    } finally {
      signOut.disabled = false;
    }
  });
}
