const DEFAULT_PROD_FEED_ORIGIN = 'https://feed.noobchart.com';

function resolveFeedOrigin() {
  if (typeof window === 'undefined' || !window.location) {
    return DEFAULT_PROD_FEED_ORIGIN;
  }
  const host = String(window.location.hostname || '').toLowerCase();
  if (!host || host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]') {
    return '';
  }
  if (host === 'feed.noobchart.com') {
    return '';
  }
  try {
    const qs = new URLSearchParams(window.location.search || '');
    if (qs.get('localApi') === '1') return '';
  } catch {}
  return DEFAULT_PROD_FEED_ORIGIN;
}

export const FEED_ORIGIN = resolveFeedOrigin();

/**
 * Resolves a broker/market `/api/...` path against the dedicated feed origin in production
 * while staying same-origin on local dev servers (`127.0.0.1` / `localhost` / `?localApi=1`).
 */
export function apiUrl(path) {
  const p = String(path || '');
  if (!p) return FEED_ORIGIN || '/';
  if (/^https?:\/\//i.test(p)) return p;
  const norm = p.startsWith('/') ? p : `/${p}`;
  return FEED_ORIGIN ? `${FEED_ORIGIN}${norm}` : norm;
}
