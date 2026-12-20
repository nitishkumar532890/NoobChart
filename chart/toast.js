let toastRoot = null;
let loadbarEl = null;
let loadbarTimer = 0;

function ensureToastRoot() {
  if (toastRoot && document.body.contains(toastRoot)) return toastRoot;
  toastRoot = document.createElement('div');
  toastRoot.className = 'tp-toast-stack';
  toastRoot.setAttribute('aria-live', 'polite');
  document.body.appendChild(toastRoot);
  return toastRoot;
}

/**
 * Route notifications through the single global Sonner Toaster when mounted,
 * with a lightweight DOM fallback for early boot before React hydration.
 */
export function showToast(message, kind = 'info', durationMs = 3400, opts = null) {
  const isError = kind === 'error';
  const isAlertHit = Boolean(opts && (opts.alertHit || opts.force));
  if (!isError && !isAlertHit) return;
  if (typeof window !== 'undefined' && typeof window.__ncSonnerToast === 'function') {
    window.__ncSonnerToast(message, kind, durationMs, opts);
    return;
  }
  const root = ensureToastRoot();
  const item = document.createElement('div');
  item.className = `tp-toast tp-toast-${kind}`;
  const dot = document.createElement('span');
  dot.className = 'tp-toast-dot';
  const text = document.createElement('span');
  text.className = 'tp-toast-text';
  text.textContent = message;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'tp-toast-close';
  close.setAttribute('aria-label', 'Dismiss');
  close.textContent = '×';

  let timer = 0;
  const dismiss = () => {
    window.clearTimeout(timer);
    if (item.dataset.closing) return;
    item.dataset.closing = '1';
    item.classList.add('is-leaving');
    window.setTimeout(() => item.remove(), 220);
  };
  close.addEventListener('click', dismiss);
  item.append(dot, text, close);
  root.appendChild(item);
  while (root.children.length > 4) {
    root.firstElementChild?.remove();
  }
  timer = window.setTimeout(dismiss, durationMs);
}

/**
 * Control the top shimmer Loadbar (adapted from TakeProfit Loadbar motion).
 */
export function setLoadbar(active) {
  if (!loadbarEl) loadbarEl = document.querySelector('.tp-loadbar');
  if (!loadbarEl) return;
  window.clearTimeout(loadbarTimer);
  if (active) {
    loadbarEl.classList.remove('is-done');
    loadbarEl.classList.add('is-active');
  } else {
    loadbarEl.classList.add('is-done');
    loadbarTimer = window.setTimeout(() => {
      loadbarEl.classList.remove('is-active', 'is-done');
    }, 320);
  }
}

/**
 * Briefly shake a control or container on validation error.
 */
export function triggerShake(element) {
  if (!element) return;
  element.classList.remove('tp-shake');
  void element.offsetWidth;
  element.classList.add('tp-shake');
  window.setTimeout(() => element.classList.remove('tp-shake'), 380);
}
