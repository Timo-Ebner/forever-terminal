// Forever Terminal: core workspace (state, data, metrics, screener, Market Watch, chart, alerts).
import { $, $$, esc, money, moneyTxt, parseMoney, pct, num, updn, timeStr, store, journal, log, api, clearApiMemo, forceFresh, debounce, toast, beep, ITEM_URL, ICON_URL, QUALITY } from './util.js';
import { Chart, buildBars, ind, VPA } from './chart.js';
import { VGrid } from './grid.js';
import { evalPrice, validate, SOURCES } from './pricing.js';
import { initTSM } from './tsm.js';

addEventListener('error', e => log(`Script error: ${e.message} (${(e.filename || '').split('/').pop()}:${e.lineno})`, 'err'));
addEventListener('unhandledrejection', e => log('Unhandled: ' + (e.reason?.message || e.reason), 'err'));

// ---------------------------------------------------------------- catalogue
export const CLS = { 0: 'Consumable', 1: 'Container', 2: 'Weapon', 4: 'Armor', 5: 'Reagent', 6: 'Projectile', 7: 'Trade Goods', 9: 'Recipe', 11: 'Quiver', 12: 'Quest', 13: 'Key', 15: 'Miscellaneous' };
const SUB = {
  0: { 0: 'Consumable', 1: 'Potion', 2: 'Elixir', 3: 'Flask', 4: 'Scroll', 5: 'Food & Drink', 6: 'Item Enhancement', 7: 'Bandage', 8: 'Other' },
  6: { 2: 'Arrow', 3: 'Bullet' },
  7: { 0: 'Trade Goods', 1: 'Parts', 2: 'Explosives', 3: 'Devices', 4: 'Jewelcrafting', 5: 'Cloth', 6: 'Leather', 7: 'Metal & Stone', 8: 'Meat', 9: 'Herb', 10: 'Elemental', 11: 'Other', 12: 'Enchanting', 13: 'Materials' },
  9: { 0: 'Book', 1: 'Leatherworking', 2: 'Tailoring', 3: 'Engineering', 4: 'Blacksmithing', 5: 'Cooking', 6: 'Alchemy', 7: 'First Aid', 8: 'Enchanting', 9: 'Fishing' },
  15: { 0: 'Junk', 1: 'Reagent', 2: 'Companion Pets', 3: 'Holiday', 4: 'Other', 5: 'Mount' },
};
export const subName = (c, s) => SUB[c]?.[s] ?? `${CLS[c] || 'Class ' + c} ${s}`;
// Commodities: stackable goods traded by the unit (consumables, trade goods, reagents, ammunition).
const isCommodity = r => !r.bkey && (r.cls === 0 || r.cls === 5 || r.cls === 6 || r.cls === 7 || (r.cls === 15 && r.sub === 1));
const DEFAULT_WATCH = [14047, 12360, 13468, 10620, 12359, 13446, 7076, 12808, 4338, 4306, 2589, 8170, 13463, 14344, 7078, 12804];

// ---------------------------------------------------------------- state
const saved = store.load();
export const S = {
  cfg: Object.assign({
    region: 'eu', set: 'B', faction: 'alliance', tf: 'D1', ctype: 'candle',
    ind: { ma: true, ema: false, bb: false, rsi: true, vol: true, vpa: true, ask: true, med: false, sun: true, tue: true, dhl: true, dfill: true },
    watch: DEFAULT_WATCH.map(String), tab: 'screener', scope: 'commod', cat: null, preset: 'all', conds: [],
    minSold: 1, q: '', sort: { k: 'liq', d: -1 }, customPs: 'first(avgsale, market)',
    left: true, right: true, tb: true, tbH: 300, alerts: [], sel: '12360',
    groups: [], ledger: [], overrides: {},
    craft: { prof: '', reagentPs: 'first(custom, min(minbuyout, market))', valuePs: 'first(avgsale, market)', minSold: 1, priced: true, q: '' },
    deals: { ps: 'first(avgsale, ref14, market)', pct: 70, minSold: 3, minRate: 0.05, scope: 'commod' },
  }, saved),
  houses: null, houseId: null, updated: 0, scanned: 0,
  rows: [], byKey: new Map(), byId: new Map(), hist: null, prev: new Map(), sel: null, loading: false,
};
S.cfg.ind = { sun: true, tue: true, vpa: true, dhl: true, dfill: true, ...S.cfg.ind }; // workspaces saved before these toggles existed
export const save = debounce(() => store.save(S.cfg), 300);

// Price-string context: resolves sources for any item id.
const craftGuard = new Set();
export const priceCtx = {
  src(id, name) {
    id = String(id);
    if (name === 'custom') return S.cfg.overrides[id] ?? null;
    if (name === 'crafting') {
      if (craftGuard.has(id)) return null;
      craftGuard.add(id); try { return tsm.craftCost(id); } finally { craftGuard.delete(id); }
    }
    const r = S.byId.get(id); if (!r) return null;
    switch (name) {
      case 'minbuyout': return r.minp || null;
      case 'market': return r.mkt || null;
      case 'median': return r.med || null;
      case 'avgsale': return r.avg || null;
      case 'sma30': return r.sma30 ?? null;
      case 'ref14': return r.ref14 ?? null;
      case 'low30': return r.low30 ?? null;
      case 'high30': return r.high30 ?? null;
      case 'soldperday': return r.spd ?? null;
      case 'salerate': return r.sr ?? null;
      case 'qty': return r.qty ?? null;
    }
    return null;
  },
};
export const price = (ps, id) => evalPrice(ps, id, priceCtx);

// ---------------------------------------------------------------- data
const houseQs = () => `region=${S.cfg.region}&house=${S.houseId}`;

async function loadHouses(fresh = false) {
  S.houses = await api(`houses?region=${S.cfg.region}`, { cache: !fresh });
  const sets = S.houses.sets.filter(s => !s.empty);
  if (!sets.find(s => s.set === S.cfg.set)) S.cfg.set = S.houses.default_set || sets[0]?.set;
  $('#set').innerHTML = sets.map(s => `<option value="${esc(s.set)}">${esc(s.label)}</option>`).join('');
  $('#set').value = S.cfg.set;
  const set = sets.find(s => s.set === S.cfg.set);
  S.houseId = set.houses[S.cfg.faction];
  return set;
}

export async function reload({ fresh = false } = {}) {
  if (S.loading) return; S.loading = true;
  setConn('busy', 'Loading auction house…');
  try {
    if (fresh) forceFresh(); // pull new data past both caches: browser memo and local server
    const set = await loadHouses(fresh);
    const [items, hist] = await Promise.all([
      api(`items?region=${S.cfg.region}&set=${S.cfg.set}&faction=${S.cfg.faction}`),
      api(`history?${houseQs()}`),
    ]);
    ingest(items, hist);
    S.updated = set.updated; S.scanned = items.scanned;
    $('#stHouse').textContent = `${S.cfg.region.toUpperCase()} · ${items.label} · ${({ alliance: 'Alliance', horde: 'Horde', neutral: 'Blackwater' })[S.cfg.faction]} (house ${S.houseId})`;
    log(`Loaded ${S.rows.length.toLocaleString()} symbols, scan ${timeStr(items.ts, true)}`);
    setConn('ok', 'Connected');
    if (fresh) toast(`Refreshed: latest scan ${esc(timeStr(items.ts, true))}, history reloaded`);
    renderAll();
    syncArchive();
    checkAlerts();
    tsm.onData();
    if (!S.sel || !S.byKey.has(S.sel)) S.sel = S.byKey.has(S.cfg.sel) ? S.cfg.sel : '12360';
    select(S.sel, { force: true });
  } catch (e) {
    setConn('err', 'Error: ' + e.message); log('Load failed: ' + e.message, 'err');
    toast('Could not load market data: ' + esc(e.message), 'err');
  } finally { S.loading = false; }
}

function ingest(items, hist) {
  const F = items.fields, ix = Object.fromEntries(F.map((f, i) => [f, i]));
  S.prev = new Map(S.rows.map(r => [r.key, r.minp]));
  S.hist = hist; S.itemUrl = items.item_url;
  const days = hist.days, D = days.length;
  S.rows = items.rows.map(a => {
    const r = {
      id: String(a[ix.id]), bkey: a[ix.bkey] || '', sfx: a[ix.sfx] || '', name: a[ix.name] + (a[ix.sfx] ? ' ' + a[ix.sfx] : ''),
      q: a[ix.q], icon: a[ix.icon], cls: a[ix.cls], sub: a[ix.sub], ilvl: a[ix.ilvl], req: a[ix.req],
      minp: a[ix.minp], mkt: a[ix.mkt], med: a[ix.med], qty: a[ix.qty], n: a[ix.n], chg24: a[ix.chg24],
      spd: a[ix.sold_per_day], sr: a[ix.sale_rate], avg: a[ix.avg_sale],
    };
    r.key = r.bkey ? r.id + ':' + r.bkey : r.id;
    r.commod = isCommodity(r);
    r.cat = subName(r.cls, r.sub);
    r.spread = r.med && r.minp ? (r.med - r.minp) / r.med * 100 : null;
    r.liq = r.spd != null && r.mkt ? r.spd * r.mkt : null;
    r.dos = r.spd ? r.qty / r.spd : null;
    const s = !r.bkey && hist.items[r.id];
    if (s) metrics(r, s, D);
    r.sig = signal(r);
    return r;
  });
  S.byKey = new Map(S.rows.map(r => [r.key, r]));
  S.byId = new Map(S.rows.filter(r => !r.bkey).map(r => [r.id, r]));
  computeCustom();
}

function metrics(r, s, D) {
  const tail = s.slice(-30).filter(Boolean), mk = tail.map(d => d[1]).filter(v => v > 0);
  if (mk.length < 3) return;
  r.hasHist = mk.length;
  const closes = mk.slice(); closes[closes.length - 1] = r.mkt || closes.at(-1); // today: use the live scan
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
  r.sma30 = mean(closes);
  // Robust 14-day window: the first weeks after launch carried extreme prices that would distort 30-day stats.
  const w = closes.slice(-14), m14 = mean(w), sd14 = Math.sqrt(mean(w.map(v => (v - m14) ** 2)));
  const sorted = w.slice().sort((x, y) => x - y), ref = sorted[Math.floor(sorted.length / 2)];
  r.ref14 = ref; r.z = sd14 > 0 ? (r.mkt - m14) / sd14 : 0;
  r.rsi = ind.rsi(closes, 14).at(-1);
  const rets = []; for (let i = Math.max(1, closes.length - 14); i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  const rm = mean(rets); r.vola = rets.length ? Math.sqrt(mean(rets.map(x => (x - rm) ** 2))) * 100 : null;
  const at = k => { const d = s[D - 1 - k]; return d && d[1] ? d[1] : null; };
  const v7 = at(7), v30 = tail[0]?.[1];
  r.c7 = v7 ? (r.mkt - v7) / v7 * 100 : null;
  r.c30 = v30 && D >= 14 ? (r.mkt - v30) / v30 * 100 : null;
  const lows = tail.map(d => d[0]).filter(v => v > 0);
  r.low30 = lows.length ? Math.min(...lows) : null; r.high30 = Math.max(...mk);
  const q = tail.slice(-14).map(d => d[3]), qAvg = mean(q);
  r.supply = qAvg ? (r.qty / qAvg - 1) * 100 : null;
  r.flip = r.minp ? (ref * 0.95 - r.minp) / r.minp * 100 : null;
}
function signal(r) {
  if (!r.hasHist || r.hasHist < 7 || !(r.spd >= 1)) return null;
  let s = 0;
  if (r.z <= -1) s++; if (r.z <= -2) s++; if (r.rsi != null && r.rsi <= 30) s++;
  if (r.z >= 1) s--; if (r.z >= 2) s--; if (r.rsi != null && r.rsi >= 70) s--;
  return Math.max(-2, Math.min(2, s));
}
function computeCustom() { for (const r of S.rows) r.custom = r.bkey ? null : price(S.cfg.customPs, r.id); }

// ---------------------------------------------------------------- formatting helpers for grids
const SIG = { 2: ['Strong buy', 'sb'], 1: ['Buy', 'b'], 0: ['Neutral', 'n'], '-1': ['Sell', 's_'], '-2': ['Strong sell', 'ss'] };
export const fmt = {
  name: r => `<span class="nmcell">${r.icon ? `<img class="ic" loading="lazy" src="${ICON_URL(r.icon)}" alt="">` : ''}<span style="color:${QUALITY[r.q] || '#ccc'}">${esc(r.name)}</span><a class="ext" href="${ITEM_URL(r.id)}" target="_blank" rel="noopener" title="Open on Umbral Market">↗</a></span>`,
  money: k => r => money(r[k]),
  pct: k => r => `<span class="${updn(r[k])}">${pct(r[k])}</span>`,
  num: (k, d = 0) => r => num(r[k], d),
  sig: r => r.sig == null ? '<span class="muted">—</span>' : `<span class="tag ${SIG[r.sig][1]}">${SIG[r.sig][0]}</span>`,
};
export const nameCol = { k: 'name', label: 'Symbol', w: 250, f: fmt.name, v: r => r.name, tip: 'Item name, coloured by quality. Click to chart it; the link opens the item on Umbral Market' };

// All screener columns. `t` marks the unit for conditions: m = money (entered in gold), p = percent, n = number.
const COLS = [
  nameCol,
  { k: 'cat', label: 'Category', w: 110, tip: 'Item class and subclass (filter it in the Navigator tab)' },
  { k: 'minp', label: 'Ask', w: 92, r: 1, t: 'm', f: fmt.money('minp'), tip: 'Lowest buyout (the price you can buy at now)' },
  { k: 'mkt', label: 'Market', w: 92, r: 1, t: 'm', f: fmt.money('mkt'), tip: 'Market value: average of the cheapest 15% of units' },
  { k: 'med', label: 'Median', w: 92, r: 1, t: 'm', f: fmt.money('med'), tip: 'Median listed price: half of all units are listed below it' },
  { k: 'spread', label: 'Spread', w: 62, r: 1, t: 'p', f: r => num(r.spread, 1) + '%', tip: 'Depth spread: (median − ask) / median. High = thin order book above the ask' },
  { k: 'chg24', label: '24h', w: 70, r: 1, t: 'p', f: fmt.pct('chg24'), tip: 'Market value change against 24 h ago' },
  { k: 'c7', label: '7d', w: 78, r: 1, t: 'p', f: fmt.pct('c7'), tip: 'Change of the market value over 7 days' },
  { k: 'c30', label: '30d', w: 76, r: 1, t: 'p', f: fmt.pct('c30'), tip: 'Against the oldest day of history (up to 30 days)' },
  { k: 'rsi', label: 'RSI', w: 48, r: 1, t: 'n', f: r => `<span class="${r.rsi <= 30 ? 'up' : r.rsi >= 70 ? 'dn' : ''}">${num(r.rsi)}</span>`, tip: 'RSI(14) on the daily market value' },
  { k: 'z', label: 'Z', w: 52, r: 1, t: 'n', f: r => `<span class="${r.z <= -1.5 ? 'up' : r.z >= 1.5 ? 'dn' : ''}">${num(r.z, 2)}</span>`, tip: 'Z-score: standard deviations from the 14-day mean' },
  { k: 'vola', label: 'Vol', w: 60, r: 1, t: 'p', f: r => r.vola == null ? '—' : num(r.vola, r.vola >= 100 ? 0 : 1) + '%', tip: 'Daily volatility over 14 days (std. dev. of daily log returns)' },
  { k: 'qty', label: 'Supply', w: 74, r: 1, t: 'n', f: fmt.num('qty'), tip: 'Units listed' },
  { k: 'supply', label: 'Supply Δ', w: 76, r: 1, t: 'p', f: r => `<span class="${updn(-r.supply)}">${pct(r.supply, 0)}</span>`, tip: 'Units listed against the 14-day average' },
  { k: 'spd', label: 'Sold/day', w: 72, r: 1, t: 'n', f: fmt.num('spd', 1), tip: 'TSM: average units sold per day in one house' },
  { k: 'sr', label: 'Sale rate', w: 64, r: 1, t: 'n', f: fmt.num('sr', 3), tip: 'TSM: share of auctions that sell' },
  { k: 'liq', label: 'Turnover/day', w: 100, r: 1, t: 'm', f: fmt.money('liq'), tip: 'Sold per day × market value: gold changing hands daily' },
  { k: 'dos', label: 'Days supply', w: 78, r: 1, t: 'n', f: fmt.num('dos', 1), tip: 'Units listed ÷ sold per day' },
  { k: 'flip', label: 'Flip', w: 82, r: 1, t: 'p', f: fmt.pct('flip', 0), tip: 'Margin of buying at ask and selling at the 14-day median after the 5% house cut' },
  { k: 'custom', label: 'Custom', w: 92, r: 1, t: 'm', f: fmt.money('custom'), tip: 'Your custom price string (set above the table)' },
  { k: 'sig', label: 'Signal', w: 86, r: 1, t: 'n', f: fmt.sig, tip: 'Mean reversion: Z-score ±1/±2 and RSI 30/70 on daily data, liquid items only' },
];
const COND_COLS = COLS.filter(c => c.t);

const PRESETS = {
  all: { label: 'All', conds: [] },
  movers: { label: 'Top movers 24h', conds: [{ k: 'chg24', op: 'abs>=', v: 10 }], sort: { k: 'chg24', d: -1 } },
  oversold: { label: 'Oversold (RSI ≤ 30)', conds: [{ k: 'rsi', op: '<=', v: 30 }], sort: { k: 'rsi', d: 1 } },
  overbought: { label: 'Overbought (RSI ≥ 70)', conds: [{ k: 'rsi', op: '>=', v: 70 }], sort: { k: 'rsi', d: -1 } },
  below: { label: 'Below 14d mean (Z ≤ −1.5)', conds: [{ k: 'z', op: '<=', v: -1.5 }], sort: { k: 'z', d: 1 } },
  above: { label: 'Above 14d mean (Z ≥ 1.5)', conds: [{ k: 'z', op: '>=', v: 1.5 }], sort: { k: 'z', d: -1 } },
  flips: { label: 'Flips (margin ≥ 20%)', conds: [{ k: 'flip', op: '>=', v: 20 }, { k: 'sr', op: '>=', v: 0.1 }, { k: 'spd', op: '>=', v: 5 }, { k: 'vola', op: '<=', v: 40 }], sort: { k: 'flip', d: -1 } },
  shock: { label: 'Supply shock (≤ −40%)', conds: [{ k: 'supply', op: '<=', v: -40 }], sort: { k: 'supply', d: 1 } },
  liquid: { label: 'Most liquid', conds: [{ k: 'spd', op: '>=', v: 50 }], sort: { k: 'liq', d: -1 } },
  buys: { label: 'Buy signals', conds: [{ k: 'sig', op: '>=', v: 1 }], sort: { k: 'sig', d: -1 } },
  sells: { label: 'Sell signals', conds: [{ k: 'sig', op: '<=', v: -1 }], sort: { k: 'sig', d: 1 } },
};
const OPS = { '>=': (a, b) => a >= b, '<=': (a, b) => a <= b, 'abs>=': (a, b) => Math.abs(a) >= b };

// ---------------------------------------------------------------- UI: screener
let grid, tsm;
function buildScreener() {
  const el = $('#tab-screener');
  el.innerHTML = `
    <div class="bar">
      <label>Preset <select id="preset">${Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join('')}</select></label>
      <label>Scope <select id="scope"><option value="commod">Commodities</option><option value="all">All items</option></select></label>
      <label>Min sold/day <input id="minSold" type="number" min="0" step="1"></label>
      <label>Filter <input id="sq" type="search" placeholder="name contains…"></label>
      <span class="conds" id="conds"></span>
      <button id="addCond" title="Add a condition">+ Condition</button>
      <span class="grow"></span>
      <label title="Custom price string. Sources: ${esc(Object.keys(SOURCES).join(', '))}. Functions: min, max, avg, first, round">Custom <input id="customPs" class="ps" spellcheck="false"></label>
      <span id="scrCount" class="muted"></span>
    </div>
    <div id="sgrid"></div>`;
  grid = new VGrid($('#sgrid'), COLS, {
    sort: S.cfg.sort, onSort: s => { S.cfg.sort = s; save(); },
    onSelect: r => select(r.key), onOpen: r => select(r.key, { focusChart: true }),
    onContext: (r, e) => ctxMenu(r, e), empty: 'No symbols match these filters',
  });
  $('#preset').value = S.cfg.preset; $('#scope').value = S.cfg.scope; $('#minSold').value = S.cfg.minSold; $('#sq').value = S.cfg.q; $('#customPs').value = S.cfg.customPs;
  $('#preset').onchange = e => { const p = PRESETS[e.target.value]; S.cfg.preset = e.target.value; S.cfg.conds = p.conds.map(c => ({ ...c })); if (p.sort) { S.cfg.sort = p.sort; grid.sort = p.sort; } save(); renderConds(); renderScreener(); };
  $('#scope').onchange = e => { S.cfg.scope = e.target.value; save(); renderNav(); renderScreener(); };
  $('#minSold').oninput = debounce(e => { S.cfg.minSold = +e.target.value || 0; save(); renderScreener(); }, 250);
  $('#sq').oninput = debounce(e => { S.cfg.q = e.target.value; save(); renderScreener(); }, 200);
  $('#customPs').oninput = debounce(e => {
    const err = validate(e.target.value); e.target.classList.toggle('bad', !!err); e.target.title = err || '';
    if (!err) { S.cfg.customPs = e.target.value; save(); computeCustom(); renderScreener(); }
  }, 350);
  $('#addCond').onclick = () => { S.cfg.conds.push({ k: 'chg24', op: '>=', v: 5 }); save(); renderConds(); renderScreener(); };
  $('#conds').addEventListener('input', debounce(e => {
    const i = +e.target.closest('.cond').dataset.i, c = S.cfg.conds[i], f = e.target.dataset.f;
    if (f === 'v') { const col = COND_COLS.find(x => x.k === c.k); c.v = col?.t === 'm' ? parseMoney(e.target.value) : parseFloat(e.target.value); }
    else { c[f] = e.target.value; if (f === 'k') renderConds(); }
    save(); renderScreener();
  }, 250));
  $('#conds').addEventListener('click', e => { if (e.target.dataset.del != null) { S.cfg.conds.splice(+e.target.dataset.del, 1); save(); renderConds(); renderScreener(); } });
  renderConds();
}
function renderConds() {
  $('#conds').innerHTML = S.cfg.conds.map((c, i) => {
    const col = COND_COLS.find(x => x.k === c.k), v = col?.t === 'm' ? (c.v == null ? '' : moneyTxt(c.v)) : (c.v ?? '');
    return `<span class="cond" data-i="${i}"><select data-f="k">${COND_COLS.map(x => `<option value="${x.k}"${x.k === c.k ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</select>` +
      `<select data-f="op">${Object.keys(OPS).map(o => `<option${o === c.op ? ' selected' : ''}>${o}</option>`).join('')}</select>` +
      `<input data-f="v" value="${esc(v)}" title="${col?.t === 'm' ? 'Gold, e.g. 1g 50s' : col?.t === 'p' ? 'Percent' : 'Number'}"><button data-del="${i}" title="Remove">✕</button></span>`;
  }).join('');
}
export function scopeRows() {
  return S.rows.filter(r => S.cfg.scope === 'all' || r.commod);
}
function renderScreener() {
  if (!grid) return;
  const q = S.cfg.q.trim().toLowerCase(), cat = S.cfg.cat, conds = S.cfg.conds.filter(c => OPS[c.op] && c.v != null && isFinite(c.v));
  const rows = scopeRows().filter(r =>
    (!cat || (r.cls === cat.cls && (cat.sub == null || r.sub === cat.sub))) &&
    (!S.cfg.minSold || (r.spd ?? 0) >= S.cfg.minSold) &&
    (!q || r.name.toLowerCase().includes(q)) &&
    conds.every(c => r[c.k] != null && OPS[c.op](r[c.k], c.v)));
  grid.setRows(rows); grid.setSel(S.sel);
  $('#scrCount').textContent = `${rows.length.toLocaleString()} of ${S.rows.length.toLocaleString()}`;
}

// ---------------------------------------------------------------- UI: navigator
function renderNav() {
  const counts = {};
  for (const r of scopeRows()) { const c = counts[r.cls] ??= { n: 0, subs: {} }; c.n++; c.subs[r.sub] = (c.subs[r.sub] || 0) + 1; }
  const cat = S.cfg.cat;
  $('#navTree').innerHTML = `<div class="leaf${!cat ? ' on' : ''}" data-cls="" style="padding-left:12px"><span>All ${S.cfg.scope === 'commod' ? 'commodities' : 'items'}</span><span class="cnt">${scopeRows().length.toLocaleString()}</span></div>` +
    Object.entries(counts).sort((a, b) => b[1].n - a[1].n).map(([c, v]) => `
      <details${cat?.cls === +c ? ' open' : ''}><summary class="${cat?.cls === +c && cat.sub == null ? 'on' : ''}" data-cls="${c}"><span>${esc(CLS[c] || 'Class ' + c)}</span><span class="cnt">${v.n}</span></summary>
      ${Object.entries(v.subs).sort((a, b) => b[1] - a[1]).map(([s, n]) => `<div class="leaf${cat?.cls === +c && cat.sub === +s ? ' on' : ''}" data-cls="${c}" data-sub="${s}"><span>${esc(subName(+c, +s))}</span><span class="cnt">${n}</span></div>`).join('')}
      </details>`).join('');
}
function bindNav() {
  $('#navTree').addEventListener('click', e => {
    const t = e.target.closest('[data-cls]'); if (!t) return;
    if (t.tagName === 'SUMMARY' && t.parentElement.open && !(S.cfg.cat?.cls === +t.dataset.cls && S.cfg.cat.sub == null)) { /* select without collapsing */ e.preventDefault(); }
    S.cfg.cat = t.dataset.cls === '' ? null : { cls: +t.dataset.cls, sub: t.dataset.sub != null ? +t.dataset.sub : null };
    save(); openTab('screener'); renderNav(); renderScreener();
  });
}

// ---------------------------------------------------------------- UI: Market Watch
function renderMW() {
  const rows = S.cfg.watch.map(k => S.byKey.get(k)).filter(Boolean);
  $('#mwCount').textContent = `${rows.length}`;
  $('#mw').innerHTML = rows.map(r => {
    const p = S.prev.get(r.key), fl = p && r.minp !== p ? (r.minp > p ? ' flash-up' : ' flash-dn') : '';
    return `<div class="mwrow${r.key === S.sel ? ' sel' : ''}${fl}" data-k="${esc(r.key)}" role="option" title="${esc(r.name)}">` +
      `<span style="color:${QUALITY[r.q]}">${r.icon ? `<img class="ic" src="${ICON_URL(r.icon)}" alt=""> ` : ''}${esc(r.name)}</span>` +
      `<span class="num">${esc(moneyTxt(r.minp))}</span><span class="num">${esc(moneyTxt(r.mkt))}</span><span class="num">${num(r.spread, 0)}%</span>` +
      `<span class="num ${updn(r.chg24)}">${pct(r.chg24)}</span><span class="num ${updn(r.c7)}">${pct(r.c7)}</span>` +
      `<span class="num">${num(r.qty)}</span><span class="num">${num(r.spd, 1)}</span>` +
      `<span class="num muted">${S.archived?.[r.key] ? esc(new Date(S.archived[r.key][0] * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })) : '—'}</span></div>`;
  }).join('') || '<div class="empty">Right-click any row → Add to Market Watch, or press Ins.</div>';
  S.prev = new Map();
}
function bindMW() {
  const mw = $('#mw');
  mw.addEventListener('click', e => { const k = e.target.closest('[data-k]')?.dataset.k; if (k) select(k); });
  mw.addEventListener('dblclick', e => { const k = e.target.closest('[data-k]')?.dataset.k; if (k) select(k, { focusChart: true }); });
  mw.addEventListener('contextmenu', e => { const k = e.target.closest('[data-k]')?.dataset.k; if (k) { e.preventDefault(); ctxMenu(S.byKey.get(k), e); } });
}
/** Tell the local server which items to keep an hourly archive of (Market Watch + the open chart). */
const syncArchive = debounce(async () => {
  if (!S.houseId) return;
  const keys = [...new Set([...S.cfg.watch, S.sel].filter(Boolean))];
  const items = keys.map(k => S.byKey.get(k)).filter(Boolean).map(r => ({ id: r.id, bkey: r.bkey || '' }));
  try {
    const res = await fetch('/local/watch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ region: S.cfg.region, house: S.houseId, items }) });
    const j = await res.json(); if (!res.ok) throw new Error(j.error || res.status);
    S.archived = j.archived || {}; renderMW();
    log(`Hourly archive: ${items.length} items kept in the background, ${Object.keys(S.archived).length} archived so far`);
  } catch (e) { log('Hourly archive unavailable: ' + e.message, 'warn'); }
}, 800);
export function toggleWatch(key, on) {
  const w = S.cfg.watch, i = w.indexOf(key);
  if (on ?? i < 0) { if (i < 0) w.push(key); } else if (i >= 0) w.splice(i, 1);
  save(); renderMW(); syncArchive();
}

// ---------------------------------------------------------------- selection, chart, side panels
let chart, selToken = 0;
export function select(key, { force = false, focusChart = false } = {}) {
  const r = S.byKey.get(key); if (!r) return;
  const changed = S.sel !== key; S.sel = key; S.cfg.sel = key; save();
  $$('#mw .mwrow').forEach(el => el.classList.toggle('sel', el.dataset.k === key));
  grid?.setSel(key);
  renderHead(r); renderDW(null);
  if (changed || force) { loadSide(r); }
  loadChart(r);
  if (focusChart) $('#chart').focus?.();
}
function renderHead(r) {
  const col = QUALITY[r.q] || '#ccc';
  $('#chead').innerHTML = `
    <span class="nm">${r.icon ? `<img class="ic lg" src="${ICON_URL(r.icon)}" alt="">` : ''}<a href="${ITEM_URL(r.id)}" target="_blank" rel="noopener" style="color:${col}">${esc(r.name)}</a></span>
    <span class="meta" title="Category · item id · chart timeframe">${esc(r.cat)} · #${esc(r.id)} · ${esc(S.cfg.tf)}</span>
    <span class="px" title="Ask: lowest buyout in the latest scan, the cheapest unit you can buy now">${money(r.minp)}</span><span class="meta" title="Ask: lowest buyout in the latest scan">ask</span>
    <span title="Market value: average of the cheapest 15% of listed units">${money(r.mkt)}</span><span class="meta" title="Market value: average of the cheapest 15% of listed units">market</span>
    <span class="${updn(r.chg24)}" title="Change of the market value over the last 24 hours">${pct(r.chg24)} 24h</span>
    ${r.sig != null ? fmt.sig(r) : ''}`;
}
async function loadChart(r) {
  const tok = ++selToken, tf = S.cfg.tf, hourlyTf = tf === 'H1' || tf === 'H4';
  chart.set({ type: S.cfg.ctype, ind: { ...S.cfg.ind }, alerts: chartAlerts(r) });
  const bq = r.bkey ? '&bkey=' + encodeURIComponent(r.bkey) : '';
  try {
    chart.setData([], tf, 'Loading…');
    // Daily history (whole life of the item) and hourly history (API: last 7 days, plus whatever the
    // local server has archived). Both are needed on every timeframe:
    //   H1/H4: daily bars fill in the days before the first hourly scan;
    //   D1/W1: hourly scans give the true intraday high and low of each day they cover.
    const dailyP = !r.bkey && S.hist?.items[r.id]
      ? Promise.resolve(S.hist.days.map((d, i) => { const v = S.hist.items[r.id][i]; return v ? [d, ...v] : null; }))
      : api(`history/${r.id}?${houseQs()}&period=all${bq}`).then(h => h.points);
    const hourlyP = api(`history/${r.id}?${houseQs()}&period=7d${bq}`).then(h => h.points).catch(() => []);
    const [daily, hourly] = await Promise.all([dailyP, hourlyP]);
    if (tok !== selToken) return;
    const hp = (hourly || []).filter(p => p && p[2] != null);
    const dayHL = new Map(); // UTC day -> intraday high / low of the market value
    for (const p of hp) {
      const d = Math.floor(p[0] / 86400) * 86400, e = dayHL.get(d);
      if (e) { e.h = Math.max(e.h, p[2]); e.l = Math.min(e.l, p[2]); } else dayHL.set(d, { h: p[2], l: p[2] });
    }
    let bars;
    if (hourlyTf) {
      const first = hp[0]?.[0] ?? Infinity;
      // the days before the first hourly scan as daily bars, unless switched off (Daily hist. button)
      const older = S.cfg.ind.dfill === false ? [] : (daily || []).filter(p => p && p[0] + 86400 <= first);
      const dBars = buildBars(older, 0, false, dayHL).map(b => ({ ...b, daily: true }));
      const hBars = buildBars(hp, tf === 'H4' ? 4 * 3600 : 0);
      const lastD = dBars.at(-1);
      if (lastD && hBars[0]) { const b = hBars[0]; b.o = lastD.c; b.h = Math.max(b.h, b.o); b.l = Math.min(b.l, b.o); }
      bars = dBars.concat(hBars);
    } else {
      bars = tf === 'W1' ? buildBars(daily || [], 1, true, dayHL) : buildBars(daily || [], 0, false, dayHL);
    }
    chart.setData(bars, tf, bars.length ? '' : 'No price history for this item in this house');
    renderDW(null);
  } catch (e) { if (tok === selToken) chart.setData([], tf, 'History unavailable: ' + e.message); }
}
// Explanations for the Data Window labels (shown on hover)
const DW_TIPS = {
  'Time': 'Start of the bar under the crosshair (or the latest bar)',
  'Open': 'Market value at the end of the previous bar: candles run close to close across scans',
  'High': 'Highest market value during the bar',
  'Low': 'Lowest market value during the bar',
  'Close (market)': 'Market value at the end of the bar: the average of the cheapest 15% of listed units',
  'Ask (min buyout)': 'Lowest buyout: the single cheapest listing at the scan (on daily bars, the lowest of the day)',
  'Median': 'Median listed price: half of all units are listed below it',
  'Day high': 'Highest market value of this calendar day (from the hourly scans)',
  'Day low': 'Lowest market value of this calendar day (from the hourly scans)',
  'Day lowest buyout': 'Cheapest single listing seen on any scan of this day',
  'Resolution': 'This bar is one day: hourly data does not reach back this far',
  'Units offered': 'Units listed on the auction house: snapshot on H1, average over the bar on H4, D1 and W1',
  'New / gone': 'Units that appeared (new) and disappeared (gone: sold, expired or cancelled) between scans. Net counts, so real turnover is higher',
  'Supply': 'Units listed on the auction house',
  'Volume / MA(20)': 'Units offered divided by their 20-bar average: above 1 more supply than usual',
  'VPA': 'Volume price action: how price and supply moved together on this bar (hover the VPA legend on the chart for each class)',
  'MA(20)': 'Simple moving average of the last 20 closes',
  'EMA(9)': 'Exponential moving average of the last 9 closes',
  'RSI(14)': 'Relative Strength Index: below 30 oversold, above 70 overbought',
  'Sold/day': 'TSM: average units sold per day in one house of this region',
  'Sale rate': 'TSM: share of auctions that end in a sale (0–1)',
  'Avg sale (TSM)': 'TSM: average price the item actually sold for, region-wide',
  '14d median': 'Median of the daily market value over 14 days: a spike-proof reference price',
  '30d mean': 'Average of the daily market value over 30 days',
  'Turnover/day': 'Sold per day × market value: gold that changes hands daily',
  'Days of supply': 'Units listed ÷ sold per day: how long the current stock lasts',
  'Auctions': 'Number of separate auctions (listings) in the latest scan',
  'Item level / req': 'Item level and required character level',
  'Crafting cost': 'Cheapest cost to craft one, with reagents priced by your crafting price string',
};
function renderDW(h) {
  const r = S.byKey.get(S.sel); if (!r) return;
  const b = h?.bar || chart.bars.at(-1);
  const kv = [];
  if (b) {
    kv.push(['Time', esc(new Date(b.t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: S.cfg.tf.startsWith('H') && !b.daily ? '2-digit' : undefined, minute: S.cfg.tf.startsWith('H') && !b.daily ? '2-digit' : undefined }))],
      ['Open', money(b.o)], ['High', money(b.h)], ['Low', money(b.l)], ['Close (market)', money(b.c)], ['Ask (min buyout)', money(b.ask)], ['Median', money(b.med)]);
    const dh = chart.dayRange?.(h?.i ?? chart.bars.indexOf(b));
    if (dh) kv.push(['Day high', money(dh.h)], ['Day low', money(dh.l)], ['Day lowest buyout', money(dh.ask)]);
    if (b.daily) kv.push(['Resolution', 'daily (before hourly data)']);
    const i = h?.i ?? chart.bars.indexOf(b), va = chart.calc?.vpa;
    if (S.cfg.ind.vol || S.cfg.ind.vpa) kv.push(['Units offered', num(b.vol)], ['New / gone', `<span class="up">+${num(b.add)}</span> / <span class="dn">−${num(b.rem)}</span>`]);
    else kv.push(['Supply', num(b.qty)]);
    if (S.cfg.ind.vpa && va && i >= 0) { const c = VPA[va.cls[i]]; kv.push(['Volume / MA(20)', num(va.rv[i], 2) + '×'], ['VPA', `<span title="${esc(c.tip)}" style="color:${c.col === '#484f58' ? 'inherit' : c.col}">${esc(c.label)}</span>`]); }
    if (S.cfg.ind.ma) kv.push(['MA(20)', money(h?.ma ?? chart.calc?.ma[i])]);
    if (S.cfg.ind.ema) kv.push(['EMA(9)', money(h?.ema ?? chart.calc?.ema[i])]);
    if (S.cfg.ind.rsi) kv.push(['RSI(14)', num(h?.rsi ?? chart.calc?.rsi[i], 1)]);
    kv.push(['sep']);
  }
  kv.push(['Sold/day', num(r.spd, 1)], ['Sale rate', num(r.sr, 3)], ['Avg sale (TSM)', money(r.avg)], ['14d median', money(r.ref14)], ['30d mean', money(r.sma30)],
    ['Turnover/day', money(r.liq)], ['Days of supply', num(r.dos, 1)], ['Auctions', num(r.n)], ['Item level / req', `${num(r.ilvl)} / ${num(r.req)}`]);
  const cc = tsm.craftCost(r.id); if (cc != null) kv.push(['Crafting cost', money(cc)]);
  $('#dw').innerHTML = kv.map(([k, v]) => k === 'sep' ? '<div class="sep"></div>' : `<span class="k" title="${esc(DW_TIPS[k] || '')}">${esc(k)}</span><span class="v">${v}</span>`).join('');
}
const loadSide = debounce(async r => {
  const key = r.key;
  $('#houses').innerHTML = '<div class="empty">Loading…</div>'; $('#tooltip').innerHTML = '<div class="empty">Loading…</div>';
  api(`item/${r.id}?region=${S.cfg.region}`).then(d => {
    if (S.sel !== key) return;
    const ps = d.prices.filter(p => (p.bkey || '') === r.bkey && p.minp);
    if (!ps.length) { $('#houses').innerHTML = '<div class="empty">Not listed elsewhere.</div>'; return; }
    const lo = Math.min(...ps.map(p => p.minp)), hi = Math.max(...ps.map(p => p.mkt || 0));
    const fac = { alliance: 'A', horde: 'H', neutral: 'BW' };
    // Same-realm-type arbitrage: buy at the cheapest ask in this set, sell at the best market value of another house in it.
    const mine = ps.filter(p => p.set === S.cfg.set);
    let arb = '';
    if (mine.length > 1) {
      const buy = mine.reduce((a, b) => a.minp < b.minp ? a : b);
      const sell = mine.filter(p => p.house !== buy.house).reduce((a, b) => (a.mkt || 0) > (b.mkt || 0) ? a : b);
      const cut = sell.faction === 'neutral' ? 0.15 : 0.05, prof = sell.mkt * (1 - cut) - buy.minp;
      arb = `<div class="kv"><span class="k">Best route</span><span class="v">${fac[buy.faction]} → ${fac[sell.faction]}</span><span class="k">Profit/unit</span><span class="v ${updn(prof)}">${money(prof)}</span></div><div class="muted" style="padding:0 8px 6px">After ${cut * 100}% house cut. Blackwater (BW) takes 15%.</div>`;
    }
    $('#houses').innerHTML = `<table><tr><th title="Auction house: realm type and faction (A Alliance, H Horde, BW Blackwater). Bold = your house">House</th><th class="r" title="Lowest buyout there. Green row = cheapest house">Ask</th><th class="r" title="Market value there. Red row = most expensive house">Market</th><th class="r" title="Units listed there">Qty</th></tr>` +
      ps.sort((a, b) => a.set.localeCompare(b.set) || a.faction.localeCompare(b.faction)).map(p =>
        `<tr class="${p.minp === lo ? 'best' : p.mkt === hi ? 'worst' : ''}"${p.house === S.houseId ? ' style="font-weight:600"' : ''}><td>${esc(p.label)} ${fac[p.faction] || ''}</td><td class="r">${esc(moneyTxt(p.minp))}</td><td class="r">${esc(moneyTxt(p.mkt))}</td><td class="r">${num(p.qty)}</td></tr>`).join('') + '</table>' + arb;
  }).catch(e => { if (S.sel === key) $('#houses').innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
  api(`item/${r.id}/tooltip?${houseQs()}`).then(t => {
    if (S.sel !== key) return;
    const cls = { y: 'y', g: 'gr', gr: 'muted', r: 'r_', b: 'b' };
    $('#tooltip').innerHTML = `<div style="color:${QUALITY[t.q]};font-weight:600;font-size:14px">${t.icon ? `<img class="ic lg" src="https://wow.zamimg.com/images/wow/icons/large/${encodeURIComponent(t.icon)}.jpg" alt=""> ` : ''}${esc(t.name)}</div>` +
      (t.lines || []).map(l => l.k === 'hr' ? '<div class="hr"></div>' : l.k === 'sp' ? '<div style="height:6px"></div>' :
        `<div class="l ${cls[l.c] || ''}${l.k === 'desc' ? ' desc' : ''}"><span>${esc(l.t)}</span>${l.r ? `<span>${esc(l.r)}</span>` : ''}</div>`).join('') +
      `<div class="hr"></div><a href="${ITEM_URL(r.id)}" target="_blank" rel="noopener">Item page on Umbral Market ↗</a>`;
  }).catch(() => { if (S.sel === key) $('#tooltip').innerHTML = `<div class="empty"><a href="${ITEM_URL(r.id)}" target="_blank" rel="noopener">Item page on Umbral Market ↗</a></div>`; });
}, 250);

// ---------------------------------------------------------------- alerts (MT5 Toolbox > Alerts)
const AF = { minp: ['Ask', 'm'], mkt: ['Market', 'm'], chg24: ['24h change %', 'p'], rsi: ['RSI', 'n'], z: ['Z-score', 'n'], qty: ['Supply', 'n'] };
function chartAlerts(r) { return S.cfg.alerts.filter(a => a.key === r.key && a.on && AF[a.f][1] === 'm').map(a => ({ price: a.v, label: `${AF[a.f][0]} ${a.op} ${moneyTxt(a.v)}` })); }
let unseen = 0;
function checkAlerts() {
  let changed = false;
  for (const a of S.cfg.alerts) {
    const r = S.byKey.get(a.key); if (!r || !a.on) continue;
    const v = r[a.f]; if (v == null) continue;
    const hit = a.op === '<=' ? v <= a.v : v >= a.v;
    if (hit && a.armed !== false) {
      a.armed = false; a.hits = (a.hits || 0) + 1; a.last = Date.now(); changed = true; unseen++;
      const vs = AF[a.f][1] === 'm' ? moneyTxt(v) : num(v, 2), th = AF[a.f][1] === 'm' ? moneyTxt(a.v) : a.v;
      const msg = `${r.name}: ${AF[a.f][0]} ${vs} (${a.op} ${th})`;
      log('ALERT ' + msg, 'alert'); toast('🔔 ' + esc(msg), 'alert'); beep();
      try { if (Notification.permission === 'granted') new Notification('Forever Terminal alert', { body: msg }); } catch { /* no notifications */ }
    } else if (!hit && a.armed === false) { a.armed = true; changed = true; }
  }
  if (changed) save();
  renderAlerts();
}
export function newAlert(r) {
  openTab('alerts'); $('#alF').focus();
  $('#alV').value = moneyTxt(r.minp).replace(/[^\dgsc ]/g, '');
}
function buildAlerts() {
  $('#tab-alerts').innerHTML = `
    <div class="bar">
      <span id="alSym" class="muted"></span>
      <select id="alF">${Object.entries(AF).map(([k, v]) => `<option value="${k}">${esc(v[0])}</option>`).join('')}</select>
      <select id="alOp"><option value="<=">≤</option><option value=">=">≥</option></select>
      <input id="alV" type="text" placeholder="value, e.g. 1g 20s" style="width:120px">
      <button id="alAdd" class="primary">Add alert</button>
      <span class="grow"></span>
      <button id="alPerm" title="Desktop notifications when an alert fires">Enable notifications</button>
    </div>
    <div class="tblwrap" id="alList"></div>`;
  $('#alAdd').onclick = () => {
    const r = S.byKey.get(S.sel); if (!r) return;
    const f = $('#alF').value, raw = $('#alV').value, v = AF[f][1] === 'm' ? parseMoney(raw) : parseFloat(raw);
    if (v == null || !isFinite(v)) { $('#alV').classList.add('bad'); return; }
    $('#alV').classList.remove('bad');
    S.cfg.alerts.push({ id: Date.now().toString(36), key: r.key, name: r.name, f, op: $('#alOp').value, v, on: true, armed: true, hits: 0 });
    save(); log(`Alert added: ${r.name} ${AF[f][0]} ${$('#alOp').value} ${raw}`); checkAlerts(); loadChart(r);
  };
  $('#alPerm').onclick = () => { try { Notification.requestPermission().then(p => toast('Notifications: ' + esc(p))); } catch { toast('Notifications are not available here', 'err'); } };
  $('#alList').addEventListener('click', e => {
    const id = e.target.dataset.id; if (!id) return;
    const i = S.cfg.alerts.findIndex(a => a.id === id);
    if (e.target.dataset.act === 'del') S.cfg.alerts.splice(i, 1); else if (e.target.dataset.act === 'tog') S.cfg.alerts[i].on = !S.cfg.alerts[i].on;
    else if (e.target.dataset.act === 'go') return select(S.cfg.alerts[i].key);
    save(); renderAlerts(); const r = S.byKey.get(S.sel); if (r) loadChart(r);
  });
}
function renderAlerts() {
  const r = S.byKey.get(S.sel);
  if ($('#alSym')) $('#alSym').textContent = r ? `New alert for ${r.name}:` : 'Select a symbol first';
  const b = $('#alertBadge'); b.hidden = !unseen; b.textContent = unseen;
  $('#alList').innerHTML = S.cfg.alerts.length ? `<table><tr><th>Symbol</th><th>Condition</th><th class="r">Now</th><th>State</th><th class="r">Fired</th><th>Last</th><th></th></tr>` +
    S.cfg.alerts.map(a => {
      const row = S.byKey.get(a.key), m = AF[a.f][1] === 'm', cur = row?.[a.f];
      return `<tr><td><a href="#" data-id="${a.id}" data-act="go">${esc(a.name)}</a></td><td>${esc(AF[a.f][0])} ${a.op === '<=' ? '≤' : '≥'} ${m ? money(a.v) : esc(a.v)}</td>` +
        `<td class="r">${m ? money(cur) : num(cur, 2)}</td><td>${!a.on ? '<span class="muted">Off</span>' : a.armed === false ? '<span class="g">Triggered</span>' : 'Armed'}</td>` +
        `<td class="r">${a.hits || 0}</td><td>${a.last ? esc(new Date(a.last).toLocaleString()) : '—'}</td>` +
        `<td><button data-id="${a.id}" data-act="tog">${a.on ? 'Disable' : 'Enable'}</button> <button class="danger" data-id="${a.id}" data-act="del">Delete</button></td></tr>`;
    }).join('') + '</table>' : '<div class="empty">No alerts yet. Select a symbol, pick a condition and add one. Alerts are checked on every hourly scan while this page is open.</div>';
}

// ---------------------------------------------------------------- journal
function renderJournal() {
  const el = $('#tab-journal'); if (el.hidden) return;
  el.innerHTML = '<div class="tblwrap journal">' + journal.entries.map(e =>
    `<div class="${e.level}"><time>${esc(new Date(e.t).toLocaleTimeString())}</time>${esc(e.msg)}</div>`).join('') + '</div>';
}
journal.listeners.add(debounce(renderJournal, 100));

// ---------------------------------------------------------------- context menu
export function ctxMenu(r, e) {
  const m = $('#ctx'), inW = S.cfg.watch.includes(r.key);
  const groups = S.cfg.groups;
  m.innerHTML = `
    <button data-a="chart">Chart window</button>
    <button data-a="watch">${inW ? 'Remove from' : 'Add to'} Market Watch</button>
    <button data-a="alert">New alert…</button>
    <hr>
    ${groups.length ? groups.map(g => `<button data-a="grp" data-g="${esc(g.id)}">${g.items.includes(r.id) ? '✓ ' : ''}Group: ${esc(g.name)}</button>`).join('') : '<button data-a="newgrp">Add to a new group</button>'}
    <button data-a="buy">Record purchase…</button>
    <button data-a="sell">Record sale…</button>
    ${tsm.hasRecipe(r.id) ? '<button data-a="craft">Show in Crafting</button>' : ''}
    <hr>
    <button data-a="web">Open on Umbral Market ↗</button>
    <button data-a="copy">Copy item id (${esc(r.id)})</button>`;
  m.hidden = false;
  const W = innerWidth, H = innerHeight, mw = m.offsetWidth, mh = m.offsetHeight;
  m.style.left = Math.min(e.clientX, W - mw - 4) + 'px'; m.style.top = Math.min(e.clientY, H - mh - 4) + 'px';
  m.onclick = ev => {
    const a = ev.target.dataset.a; if (!a) return; m.hidden = true;
    if (a === 'chart') select(r.key, { focusChart: true });
    else if (a === 'watch') toggleWatch(r.key);
    else if (a === 'alert') { select(r.key); newAlert(r); }
    else if (a === 'grp') tsm.toggleInGroup(ev.target.dataset.g, r.id);
    else if (a === 'newgrp') tsm.newGroup([r.id]);
    else if (a === 'buy' || a === 'sell') tsm.ledgerPrefill(r, a);
    else if (a === 'craft') tsm.showCraft(r.id);
    else if (a === 'web') window.open(ITEM_URL(r.id), '_blank', 'noopener');
    else if (a === 'copy') navigator.clipboard?.writeText(r.id).then(() => toast('Copied ' + esc(r.id)), () => toast('Clipboard unavailable', 'err'));
  };
}
addEventListener('click', e => { if (!e.target.closest('#ctx')) $('#ctx').hidden = true; });
addEventListener('scroll', () => { $('#ctx').hidden = true; }, true);

// ---------------------------------------------------------------- tabs, layout, toolbar
export function openTab(t, expand = true) {
  S.cfg.tab = t; save();
  $$('.tabs [role=tab]').forEach(b => { b.classList.toggle('on', b.dataset.tab === t); b.setAttribute('aria-selected', b.dataset.tab === t); });
  $$('.tabbody').forEach(el => { el.hidden = el.id !== 'tab-' + t; });
  if (expand && S.cfg.tb === false) setLayout({ tb: true });
  if (t === 'alerts') { unseen = 0; renderAlerts(); }
  if (t === 'journal') renderJournal();
  if (t === 'screener') grid?.paint();
  tsm?.onTab(t);
}
function setLayout(p) {
  Object.assign(S.cfg, p); save();
  $('#ws').classList.toggle('no-right', !S.cfg.right);
  $('#toolbox').classList.toggle('collapsed', !S.cfg.tb); $('#toolbox').style.setProperty('--tb-h', S.cfg.tbH + 'px');
  $('#tbToggle').textContent = S.cfg.tb ? '▾' : '▴';
}
function syncToolbar() {
  $('#region').value = S.cfg.region; $('#faction').value = S.cfg.faction;
  $$('#tfs button').forEach(b => b.classList.toggle('on', b.dataset.tf === S.cfg.tf));
  $$('#ctypes button').forEach(b => b.classList.toggle('on', b.dataset.ct === S.cfg.ctype));
  $$('#inds button').forEach(b => b.classList.toggle('on', !!S.cfg.ind[b.dataset.ind]));
}
function renderAll() { renderNav(); renderScreener(); renderMW(); renderAlerts(); }

function setConn(cls, txt) { const c = $('#conn'); c.className = 'conn ' + cls; c.textContent = txt; }

function bindToolbar() {
  $('#region').onchange = e => { S.cfg.region = e.target.value; save(); reload(); };
  $('#set').onchange = e => { S.cfg.set = e.target.value; save(); reload(); };
  $('#faction').onchange = e => { S.cfg.faction = e.target.value; save(); reload(); };
  $('#tfs').onclick = e => { const tf = e.target.dataset.tf; if (!tf) return; S.cfg.tf = tf; save(); syncToolbar(); select(S.sel); };
  $('#ctypes').onclick = e => { const ct = e.target.dataset.ct; if (!ct) return; S.cfg.ctype = ct; save(); syncToolbar(); chart.set({ type: ct }); };
  $('#inds').onclick = e => { const k = e.target.dataset.ind; if (!k) return; S.cfg.ind[k] = !S.cfg.ind[k]; save(); syncToolbar(); chart.set({ ind: { ...S.cfg.ind } }); if (k === 'dfill' && S.cfg.tf.startsWith('H')) { const r = S.byKey.get(S.sel); if (r) loadChart(r); } };
  $('#refresh').onclick = () => reload({ fresh: true });
  $('.tabs').addEventListener('click', e => { const t = e.target.closest('[data-tab]')?.dataset.tab; if (t) openTab(t); });
  $('#tbToggle').onclick = () => setLayout({ tb: !S.cfg.tb });
  // drag the toolbox top edge to resize it
  $('#toolbox').addEventListener('pointerdown', e => {
    const tb = $('#toolbox'), r = tb.getBoundingClientRect(); if (e.clientY > r.top + 4 || !S.cfg.tb) return;
    const y0 = e.clientY, h0 = r.height;
    const mv = ev => setLayout({ tbH: Math.max(140, Math.min(innerHeight - 220, h0 - (ev.clientY - y0))) });
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  });

  // symbol search (local over the loaded house; falls back to the API for items not listed here)
  const box = $('#search'), res = $('#searchRes'); let hits = [], hi = 0;
  const show = () => {
    res.hidden = !hits.length;
    res.innerHTML = hits.map((r, i) => `<div class="${i === hi ? 'sel' : ''}" data-k="${esc(r.key)}">${r.icon ? `<img class="ic" src="${ICON_URL(r.icon)}" alt="">` : ''}<span style="color:${QUALITY[r.q]}">${esc(r.name)}</span><span class="grow"></span><span class="muted">${esc(moneyTxt(r.minp))}</span></div>`).join('');
  };
  box.oninput = () => {
    const q = box.value.trim().toLowerCase(); hi = 0;
    if (q.length < 2) { hits = []; return show(); }
    const exact = [], starts = [], has = [];
    for (const r of S.rows) { const n = r.name.toLowerCase(); if (n === q || r.id === q) exact.push(r); else if (n.startsWith(q)) starts.push(r); else if (n.includes(q)) has.push(r); }
    const by = (a, b) => (b.spd || 0) - (a.spd || 0);
    hits = [...exact, ...starts.sort(by), ...has.sort(by)].slice(0, 20); show();
  };
  box.onkeydown = e => {
    if (e.key === 'ArrowDown') { hi = Math.min(hits.length - 1, hi + 1); show(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { hi = Math.max(0, hi - 1); show(); e.preventDefault(); }
    else if (e.key === 'Enter' && hits[hi]) { select(hits[hi].key); box.value = ''; hits = []; show(); box.blur(); }
    else if (e.key === 'Escape') { box.value = ''; hits = []; show(); box.blur(); }
  };
  res.onmousedown = e => { const k = e.target.closest('[data-k]')?.dataset.k; if (k) { e.preventDefault(); select(k); box.value = ''; hits = []; show(); } };
  box.onblur = () => setTimeout(() => { res.hidden = true; }, 150);
}

function bindKeys() {
  addEventListener('keydown', e => {
    const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName);
    if (e.key === 'F5') { e.preventDefault(); return reload({ fresh: true }); }
    if (e.key === 'F1') { e.preventDefault(); return $('#help').showModal(); }
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'm') { e.preventDefault(); openTab('watch'); }
      else if (k === 'd') { e.preventDefault(); setLayout({ right: !S.cfg.right }); }
      else if (k === 't') { e.preventDefault(); setLayout({ tb: !S.cfg.tb }); }
      return;
    }
    if (e.altKey && ['1', '2', '3'].includes(e.key)) { e.preventDefault(); S.cfg.ctype = ['bar', 'candle', 'line'][+e.key - 1]; save(); syncToolbar(); chart.set({ type: S.cfg.ctype }); return; }
    if (typing) return;
    if (e.key === '/') { e.preventDefault(); $('#search').focus(); }
    else if (e.key === '+' || e.key === '=') chart.zoom(1.2);
    else if (e.key === '-') chart.zoom(1 / 1.2);
    else if (document.activeElement?.closest('.vbody')) return;
    else if (e.key === 'ArrowLeft') chart.scroll(3);
    else if (e.key === 'ArrowRight') chart.scroll(-3);
    else if (e.key === 'Home') chart.scroll(1e6);
    else if (e.key === 'End') chart.reset();
    else if (e.key === 'Insert') { const r = S.byKey.get(S.sel); if (r) toggleWatch(r.key, true); }
    else if (e.key.toLowerCase() === 'a') { const r = S.byKey.get(S.sel); if (r) newAlert(r); }
  });
}

// ---------------------------------------------------------------- scan watcher (be gentle: data changes hourly)
const CHECK_EVERY = 600; let nextCheck = Date.now() + CHECK_EVERY * 1000;
async function checkScan() {
  nextCheck = Date.now() + CHECK_EVERY * 1000;
  try {
    const h = await api(`houses?region=${S.cfg.region}`, { cache: false });
    const set = h.sets.find(s => s.set === S.cfg.set);
    if (set && set.updated > S.updated) { log(`New scan published ${timeStr(set.updated)}; reloading`); toast('New auction house scan: data refreshed'); reload({ fresh: true }); }
  } catch { /* logged by api() */ }
}
function tick() {
  if (S.scanned) $('#stScan').textContent = `Scan ${timeStr(S.updated)} · read ${timeStr(S.scanned)}`; $('#stScan').title = 'Scan: when Blizzard published the auction house data. Read: when Umbral Market fetched it';
  const s = Math.max(0, Math.round((nextCheck - Date.now()) / 1000));
  $('#stNext').title = 'Countdown to the next check for a new scan (every 10 minutes)'; $('#stNext').textContent = `Next check ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  if (s === 0 && !S.loading) checkScan();
}

// ---------------------------------------------------------------- boot
function boot() {
  chart = new Chart($('#chart'), { onHover: h => renderDW(h) });
  $('#chart').tabIndex = 0;
  tsm = initTSM({ S, save, select, ctxMenu, openTab, toggleWatch, price, priceCtx, fmt, nameCol, scopeRows, renderDW: () => renderDW(null), refreshScreener: () => { computeCustom(); renderScreener(); } });
  buildScreener(); buildAlerts(); bindNav(); bindMW(); bindToolbar(); bindKeys();
  syncToolbar(); setLayout({}); openTab(S.cfg.tab || 'screener', false);
  log('Forever Terminal started. Data by Umbral Market (umbralmarket.com/forever).');
  reload();
  setInterval(tick, 1000);
}
boot();
