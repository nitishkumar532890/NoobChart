import { accountAuth as auth, supabase } from './auth-page.js';
import { flushWorkspaceCloudNow, scopedStorage as localStorage, startWorkspaceCloud } from './workspace-cloud.mjs';

void startWorkspaceCloud(supabase);

const form = document.querySelector('[data-account-form]');
const nameInput = form.elements.displayName;
const email = document.querySelector('[data-profile-email]');
const portrait = document.querySelector('[data-profile-photo]');
const avatarControls = document.querySelector('[data-avatar-controls]');
const avatarFileInput = document.querySelector('[data-avatar-file]');
const avatarUploadBtn = document.querySelector('[data-avatar-upload]');
const avatarResetBtn = document.querySelector('[data-avatar-reset]');
const alert = document.querySelector('[data-account-status]');
const save = form.querySelector('button[type="submit"]');
const signOut = document.querySelector('[data-profile-signout]');
const signInUrl = '/login?next=%2Faccount';
let displayName = '';

function status(message, state = 'error') {
  alert.textContent = message;
  alert.dataset.state = state;
  alert.hidden = !message;
}

function isValidAvatarSrc(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  if (/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);(base64|utf8|charset=utf-8),/i.test(url)) return true;
  return URL.canParse(url) && new URL(url).protocol === 'https:';
}

function syncProfileAvatarStorage(avatarUrl) {
  try {
    const raw = JSON.parse(localStorage.getItem('noobchart_profile_v1') || '{}');
    const next = { ...(raw && typeof raw === 'object' ? raw : {}) };
    if (avatarUrl) next.avatarUrl = avatarUrl;
    else delete next.avatarUrl;
    localStorage.setItem('noobchart_profile_v1', JSON.stringify(next));
    void flushWorkspaceCloudNow();
  } catch {}
}

function render(user) {
  const metadata = user.user_metadata ?? {};
  displayName = [metadata.full_name, metadata.name].find(value => typeof value === 'string') ?? '';
  nameInput.value = displayName;
  email.textContent = user.email ?? 'Email unavailable';
  const imageUrl = metadata.avatar_url || metadata.picture;
  portrait.hidden = true;
  if (isValidAvatarSrc(imageUrl)) {
    portrait.src = imageUrl;
    portrait.hidden = false;
  }
  if (avatarControls) avatarControls.hidden = false;
  if (avatarResetBtn) avatarResetBtn.hidden = !metadata.avatar_url;
  signOut.hidden = false;
  form.hidden = false;
}

async function compressAvatarFile(file) {
  const imgUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Invalid image file'));
      el.src = imgUrl;
    });
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const minSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const sx = ((img.naturalWidth || img.width) - minSide) / 2;
    const sy = ((img.naturalHeight || img.height) - minSide) / 2;
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
    const webp = canvas.toDataURL('image/webp', 0.84);
    if (webp.startsWith('data:image/webp') && webp.length <= 36_000) return webp;
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

portrait.addEventListener('error', () => { portrait.hidden = true; });
nameInput.addEventListener('input', () => { save.disabled = nameInput.value.trim() === displayName; });

avatarUploadBtn?.addEventListener('click', () => avatarFileInput?.click());
avatarFileInput?.addEventListener('change', async () => {
  const file = avatarFileInput.files?.[0];
  avatarFileInput.value = '';
  if (!file) return;
  avatarUploadBtn.disabled = true;
  try {
    const dataUrl = await compressAvatarFile(file);
    const { data, error } = await auth.updateUser({ data: { avatar_url: dataUrl } });
    if (error) throw error;
    syncProfileAvatarStorage(dataUrl);
    render(data.user);
    status('Profile photo updated.', 'success');
  } catch (err) {
    status(err?.message || 'Could not update profile photo.');
  } finally {
    avatarUploadBtn.disabled = false;
  }
});

avatarResetBtn?.addEventListener('click', async () => {
  avatarResetBtn.disabled = true;
  try {
    const { data, error } = await auth.updateUser({ data: { avatar_url: null } });
    if (error) throw error;
    syncProfileAvatarStorage('');
    render(data.user);
    status('Custom photo removed.', 'success');
  } catch {
    status('Could not remove photo.');
  } finally {
    avatarResetBtn.disabled = false;
  }
});

async function loadAccount() {
  try {
    const { data, error } = await auth.getUser();
    if (error?.name === 'AuthSessionMissingError' || (!error && !data?.user)) {
      window.location.replace(signInUrl);
      return;
    }
    if (error) throw error;
    render(data.user);
    status('');
  } catch {
    status('Could not load your account. Refresh the page to try again.');
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const fullName = nameInput.value.trim();
  if (!fullName || fullName === displayName) return;
  save.disabled = true;
  nameInput.disabled = true;
  try {
    const { data, error } = await auth.updateUser({ data: { full_name: fullName } });
    if (error) throw error;
    render(data.user);
    status('Display name saved.', 'success');
  } catch {
    status('Could not save your display name. Try again.');
  } finally {
    nameInput.disabled = false;
    save.disabled = nameInput.value.trim() === displayName;
  }
});

signOut.addEventListener('click', async () => {
  signOut.disabled = true;
  try {
    const { error } = await auth.signOut({ scope: 'local' });
    if (error) throw error;
    window.location.replace('/login');
  } catch {
    status('Could not sign out. Try again.');
    signOut.disabled = false;
  }
});

loadAccount();
