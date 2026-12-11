// Shared helpers: escaping, money formatting, storage, API access, journal hook.

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ESC[c]);

export const ITEM_URL = id => `https://umbralmarket.com/forever/item/${encodeURIComponent(id)}`;
export const ICON_URL = icon => icon ? `https://wow.zamimg.com/images/wow/icons/small/${encodeURIComponent(icon)}.jpg` : '';
export const QUALITY = ['#9d9d9d', '#e6e6e6', '#1eff00', '#3b8eea', '#b048f8', '#ff8000', '#e6cc80', '#00ccff'];

/** Copper -> "12g 34s 56c" (compact: drops copper above 100g, silver above 10k g). */
export function money(c, { compact = true, sign = false } = {}) {
  if (c == null || !isFinite(c)) return '—';
  const neg = c < 0; c = Math.round(Math.abs(c));
  const g = Math.floor(c / 10000), s = Math.floor(c / 100) % 100, cu = c % 100;
  const parts = [];
  if (g) parts.push(`<span class="g">${g.toLocaleString('en-US')}g</span>`);
  if (s && !(compact && g >= 10000)) parts.push(`<span class="s">${s}s</span>`);
  if ((cu && !(compact && g >= 100)) || !parts.length) parts.push(`<span class="c">${cu}c</span>`);
  return (neg ? '−' : sign ? '+' : '') + parts.join(' ');
}
/** Plain-text money for canvas/axis labels. */
export function moneyTxt(c) {
  if (c == null || !isFinite(c)) return '—';
  const a = Math.abs(c), neg = c < 0 ? '-' : '';
  if (a >= 1e7) return neg + (a / 1e4).toFixed(0) + 'g';
  if (a >= 1e5) return neg + (a / 1e4).toFixed(2) + 'g';
  if (a >= 1e4) return neg + Math.floor(a / 1e4) + 'g ' + String(Math.floor(a / 100) % 100).padStart(2, '0') + 's';
  if (a >= 100) return neg + Math.floor(a / 100) + 's ' + String(Math.round(a % 100)).padStart(2, '0') + 'c';
  return neg + Math.round(a) + 'c';
}
/** "12g 5s 3c", "12.5g", "1250" (copper) -> copper. Returns null if unparseable. */
export function parseMoney(str) {
  str = String(str ?? '').trim().toLowerCase().replace(/,/g, '');
  if (!str) return null;
  if (/^\d+(\.\d+)?$/.test(str)) return Math.round(parseFloat(str) * 10000); // bare number = gold
  let total = 0, ok = false;
  for (const m of str.matchAll(/(\d+(?:\.\d+)?)\s*([gsc])/g)) {
    total += parseFloat(m[1]) * ({ g: 10000, s: 100, c: 1 })[m[2]]; ok = true;
  }
  return ok ? Math.round(total) : null;
}

export const pct = (v, d = 1) => v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : '') + (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : v.toFixed(Math.abs(v) >= 100 ? 0 : d)) + '%';
export const num = (v, d = 0) => v == null || !isFinite(v) ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
export const updn = v => v == null || !isFinite(v) || v === 0 ? '' : v > 0 ? 'up' : 'dn';

export function timeStr(ts, withDate = false) {
  const d = new Date(ts * 1000);
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return withDate ? d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + t : t;
}

// ---- persistent workspace (MT5 "profile") ----
const KEY = 'forever-terminal.v1';
export const store = {
  load() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } },
  save(obj) { try { localStorage.setItem(KEY, JSON.stringify(obj)); } catch { /* quota / private mode */ } },
};

// ---- journal (MT5 Toolbox > Journal) ----
export const journal = { entries: [], listeners: new Set() };
export function log(msg, level = 'info') {
  journal.entries.unshift({ t: Date.now(), level, msg });
  if (journal.entries.length > 400) journal.entries.length = 400;
  journal.listeners.forEach(f => f());
}

// ---- API (through the local caching proxy) ----
const memo = new Map();
// After Refresh, every request for a short while asks the local server to skip its cache too.
let freshUntil = 0;
export const forceFresh = (ms = 60e3) => { memo.clear(); freshUntil = Date.now() + ms; };
export async function api(path, { cache = true } = {}) {
  if (cache && memo.has(path)) return memo.get(path);
  const p = (async () => {
    const t0 = performance.now();
    const r = await fetch('/api/' + path, Date.now() < freshUntil ? { headers: { 'X-Fresh': '1' } } : undefined);
    const ms = Math.round(performance.now() - t0);
    const xc = r.headers.get('X-Cache') || '';
    if (r.status === 429) {
      const ra = r.headers.get('Retry-After');
      log(`Rate limited on ${path.split('?')[0]}; retry after ${ra || '?'} s`, 'warn');
      throw new Error('Rate limited, try again in ' + (ra || 'a few') + ' s');
    }
    if (!r.ok) {
      log(`GET ${path} → HTTP ${r.status} (${ms} ms)`, 'err');
      throw new Error(`HTTP ${r.status}`);
    }
    const j = await r.json();
    log(`GET ${path} → 200 ${xc} (${ms} ms)`);
    return j;
  })();
  if (cache) { memo.set(path, p); p.catch(() => memo.delete(path)); setTimeout(() => memo.delete(path), 5 * 60e3); }
  return p;
}
export const clearApiMemo = () => memo.clear();

export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// ---- toast ----
export function toast(html, kind = '') {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + kind; el.innerHTML = html;
  box.appendChild(el);
  setTimeout(() => el.classList.add('out'), 5200);
  setTimeout(() => el.remove(), 5800);
}

export function beep() {
  try {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = 880; o.connect(g); g.connect(ac.destination);
    g.gain.setValueAtTime(0.15, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.4);
    o.start(); o.stop(ac.currentTime + 0.4);
  } catch { /* audio unavailable */ }
}
