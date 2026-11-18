// src/api.js — REST client plus the formatting helpers the console shares.

export const $ = (id) => document.getElementById(id);

// Page-level auth (WI-O2 deployments bind non-loopback and therefore require a token):
// the console is opened as `/?token=<token>`, the token is remembered for the tab session,
// taken out of the address bar, and re-forwarded as an Authorization header on every call —
// so only the first navigation carries it in the URL.
const TOKEN_KEY = 'kqs-token';

function authToken() {
  const fromUrl = new URLSearchParams(window.location.search).get('token');
  if (fromUrl) {
    sessionStorage.setItem(TOKEN_KEY, fromUrl);
    const page = new URL(window.location.href);
    page.searchParams.delete('token');
    window.history.replaceState(null, '', page);
    return fromUrl;
  }
  return sessionStorage.getItem(TOKEN_KEY) || '';
}

export async function jfetch(url, init) {
  const token = authToken();
  const r = await fetch(
    url,
    token
      ? { ...init, headers: { ...(init?.headers ?? {}), authorization: `Bearer ${token}` } }
      : init,
  );
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `${r.status}`);
  return body;
}

export const fmtInt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
export const fmtMs = (ms) =>
  ms == null ? '—' : ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
export const fmtAgo = (iso) => {
  if (!iso) return '—';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

// Initial letter of a document class, for the chip tint (A/B/C/D/E).
export const classTint = (c) => String(c || '?').toLowerCase();

// Keyboard activation for elements that carry an interactive role but are not native
// buttons, so dense console layouts keep Enter/Space support without markup changes.
export const activate = (action) => (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    action();
  }
};
