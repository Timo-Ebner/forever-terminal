// TradeSkillMaster-style tools on top of the screener:
//   Crafting  – recipe cost / value / profit from price strings, reagent overrides, shopping list
//   Deals     – sniper: listings below a % of a value price string (+ group shopping operations)
//   Groups    – item groups with Auctioning (min/normal/max/undercut) and Shopping (max price) operations
//   Ledger    – manual accounting of purchases, sales, expenses with realised P/L and holdings
import { $, esc, money, moneyTxt, parseMoney, num, pct, updn, api, log, toast, debounce, ITEM_URL, ICON_URL, QUALITY } from './util.js';
import { VGrid } from './grid.js';
import { validate, SOURCES } from './pricing.js';

const CUT = 0.05; // faction auction house cut

export function initTSM(app) {
  const { S, save, select, ctxMenu, openTab, toggleWatch, price, fmt, nameCol, scopeRows } = app;
  let recipes = null, byProduct = new Map(), memo = new Map(), profs = {};

  // ------------------------------------------------------------ crafting engine
  async function loadRecipes() {
    if (recipes) return;
    try {
      const d = await api('recipes');
      recipes = d.recipes.filter(r => r.product); profs = d.professions;
      byProduct = new Map();
      for (const r of recipes) { const k = String(r.product); if (!byProduct.has(k)) byProduct.set(k, []); byProduct.get(k).push(r); }
      log(`Loaded ${recipes.length.toLocaleString()} recipes`);
      memo.clear(); app.refreshScreener(); app.renderDW();
      if (S.cfg.tab === 'crafting') renderCrafting(); else if (S.cfg.tab === 'groups') renderGroup();
    } catch (e) { log('Recipes unavailable: ' + e.message, 'warn'); }
  }
  /** Reagent cost of one craft and per unit, with per-reagent detail. */
  function recipeCost(rc) {
    let total = 0, missing = 0;
    const parts = rc.reagents.map(([rid, q]) => {
      const id = String(rid), p = price(S.cfg.craft.reagentPs, id);
      if (p == null) missing++; else total += p * q;
      return { id, q, p };
    });
    return { total, unit: total / (rc.qty || 1), missing, parts };
  }
  function craftCost(id) {
    id = String(id);
    if (memo.has(id)) return memo.get(id);
    memo.set(id, null); // cycle guard while computing
    let best = null;
    for (const rc of byProduct.get(id) || []) { const c = recipeCost(rc); if (!c.missing && (best == null || c.unit < best)) best = c.unit; }
    memo.set(id, best); return best;
  }
  const invalidate = () => { memo.clear(); };

  // ------------------------------------------------------------ Crafting tab
  let cgrid, craftSel = null;
  function buildCrafting() {
    const c = S.cfg.craft;
    $('#tab-crafting').innerHTML = `
      <div class="bar">
        <label>Profession <select id="cProf"><option value="">All</option></select></label>
        <label>Filter <input id="cQ" type="search" placeholder="product name…"></label>
        <label>Min sold/day <input id="cMin" type="number" min="0" step="1"></label>
        <label><input id="cPriced" type="checkbox"> Fully priced only</label>
        <span class="grow"></span>
        <label title="How each reagent is priced. Sources: ${esc(Object.keys(SOURCES).join(', '))}">Reagent cost <input id="cRps" class="ps" spellcheck="false"></label>
        <label title="What the product sells for">Product value <input id="cVps" class="ps" spellcheck="false"></label>
      </div>
      <div class="split" style="grid-template-columns:minmax(0,1fr) 360px"><div id="cgrid" style="display:flex;flex-direction:column"></div><div id="cdet"></div></div>`;
    $('#cQ').value = c.q; $('#cMin').value = c.minSold; $('#cPriced').checked = c.priced; $('#cRps').value = c.reagentPs; $('#cVps').value = c.valuePs;
    const upd = () => { save(); renderCrafting(); };
    $('#cProf').onchange = e => { c.prof = e.target.value; upd(); };
    $('#cQ').oninput = debounce(e => { c.q = e.target.value; upd(); }, 200);
    $('#cMin').oninput = debounce(e => { c.minSold = +e.target.value || 0; upd(); }, 250);
    $('#cPriced').onchange = e => { c.priced = e.target.checked; upd(); };
    for (const [id, k] of [['#cRps', 'reagentPs'], ['#cVps', 'valuePs']]) $(id).oninput = debounce(e => {
      const err = validate(e.target.value); e.target.classList.toggle('bad', !!err); e.target.title = err || '';
      if (!err) { c[k] = e.target.value; invalidate(); upd(); app.refreshScreener(); }
    }, 350);
    cgrid = new VGrid($('#cgrid'), [
      nameCol,
      { k: 'prof', label: 'Profession', w: 110 },
      { k: 'skill', label: 'Skill', w: 50, r: 1, tip: 'Skill at which the recipe turns yellow' },
      { k: 'cost', label: 'Cost/unit', w: 96, r: 1, f: fmt.money('cost') },
      { k: 'value', label: 'Value', w: 96, r: 1, f: fmt.money('value') },
      { k: 'profit', label: 'Profit/unit', w: 100, r: 1, f: r => `<span class="${updn(r.profit)}">${money(r.profit)}</span>`, tip: 'Value after the 5% house cut − cost' },
      { k: 'margin', label: 'Margin', w: 76, r: 1, f: fmt.pct('margin') },
      { k: 'spd', label: 'Sold/day', w: 70, r: 1, f: fmt.num('spd', 1) },
      { k: 'daily', label: 'Profit/day', w: 100, r: 1, f: r => `<span class="${updn(r.daily)}">${money(r.daily)}</span>`, tip: 'Profit/unit × sold per day' },
      { k: 'missing', label: 'Unpriced', w: 66, r: 1, f: r => r.missing ? `<span class="g">${r.missing}</span>` : '' },
    ], { sort: { k: 'daily', d: -1 }, onSelect: r => { craftSel = r.rc; renderCraftDetail(); select(r.id); }, onOpen: r => select(r.id, { focusChart: true }), onContext: (r, e) => { const row = S.byId.get(r.id); if (row) ctxMenu(row, e); }, empty: recipes ? 'No recipes match' : 'Loading recipes…' });
    $('#cdet').addEventListener('change', e => {
      const id = e.target.dataset.ov; if (id == null) return;
      const v = e.target.value.trim() ? parseMoney(e.target.value) : null;
      if (e.target.value.trim() && v == null) { e.target.classList.add('bad'); return; }
      if (v == null) delete S.cfg.overrides[id]; else S.cfg.overrides[id] = v;
      log(`Price override ${id}: ${v == null ? 'cleared' : moneyTxt(v)}`);
      invalidate(); save(); renderCrafting(); app.refreshScreener();
    });
    $('#cdet').addEventListener('input', e => { if (e.target.id === 'cN') renderShopList(); });
    $('#cdet').addEventListener('click', e => {
      const a = e.target.dataset.a; if (!a || !craftSel) return;
      if (a === 'watch') { craftSel.reagents.forEach(([rid]) => S.byId.has(String(rid)) && toggleWatch(String(rid), true)); toast('Reagents added to Market Watch'); }
      if (a === 'group') newGroup([String(craftSel.product)], craftSel.name);
      if (a === 'copy') { const t = $('#cShop')?.innerText || ''; navigator.clipboard?.writeText(t).then(() => toast('Shopping list copied'), () => toast('Clipboard unavailable', 'err')); }
    });
  }
  function craftRows() {
    if (!recipes) return [];
    const c = S.cfg.craft, q = c.q.trim().toLowerCase();
    const out = [];
    for (const rc of recipes) {
      if (c.prof && rc.profession !== c.prof) continue;
      const id = String(rc.product), row = S.byId.get(id);
      const name = row?.name || rc.name;
      if (q && !name.toLowerCase().includes(q)) continue;
      const cost = recipeCost(rc), value = price(c.valuePs, id);
      if (c.priced && (cost.missing || value == null)) continue;
      if (c.minSold && (row?.spd ?? 0) < c.minSold) continue;
      const unit = cost.missing ? null : cost.unit, profit = value != null && unit != null ? value * (1 - CUT) - unit : null;
      out.push({ key: 's' + rc.spell, rc, id, name, icon: row?.icon, q: row?.q ?? 1, prof: profs[rc.profession] || rc.profession, skill: rc.yellow,
        cost: unit, value, profit, margin: profit != null && unit ? profit / unit * 100 : null, spd: row?.spd ?? null,
        daily: profit != null && row?.spd ? profit * row.spd : null, missing: cost.missing });
    }
    return out;
  }
  function renderCrafting() {
    if (!cgrid) return;
    const sel = $('#cProf');
    if (sel.options.length < 2 && Object.keys(profs).length) {
      sel.innerHTML = '<option value="">All</option>' + Object.entries(profs).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('');
      sel.value = S.cfg.craft.prof;
    }
    cgrid.opts.empty = recipes ? 'No recipes match. Try clearing “Fully priced only” or setting reagent overrides.' : 'Loading recipes…';
    cgrid.setRows(craftRows()); renderCraftDetail();
  }
  function renderCraftDetail() {
    const el = $('#cdet');
    if (!craftSel) { el.innerHTML = '<div class="empty">Select a recipe to see its reagents, set your own prices for vendor or unlisted reagents, and build a shopping list.</div>'; return; }
    const rc = craftSel, cost = recipeCost(rc), id = String(rc.product), prod = S.byId.get(id), value = price(S.cfg.craft.valuePs, id);
    el.innerHTML = `
      <div style="padding:8px 10px;border-bottom:1px solid var(--line)">
        <div style="font-weight:600;font-size:13px"><a href="${ITEM_URL(id)}" target="_blank" rel="noopener" style="color:${QUALITY[prod?.q ?? 1]}">${esc(prod?.name || rc.name)}</a>${rc.qty > 1 ? ` <span class="muted">× ${rc.qty}</span>` : ''}</div>
        <div class="muted">${esc(profs[rc.profession] || rc.profession)} · yellow ${esc(rc.yellow ?? '—')} · grey ${esc(rc.grey ?? '—')}${rc.taught_by?.length ? ' · from a recipe item' : ' · trainer'}</div>
      </div>
      <table><tr><th>Reagent</th><th class="r">Qty</th><th class="r">Unit</th><th class="r">Total</th><th>Override</th></tr>
      ${cost.parts.map(p => { const r = S.byId.get(p.id), ov = S.cfg.overrides[p.id];
        return `<tr><td>${r?.icon ? `<img class="ic" src="${ICON_URL(r.icon)}" alt=""> ` : ''}<a href="${ITEM_URL(p.id)}" target="_blank" rel="noopener" style="color:${QUALITY[r?.q ?? 1]}">${esc(r?.name || 'Item ' + p.id)}</a></td>
          <td class="r">${p.q}</td><td class="r">${p.p == null ? '<span class="g">unpriced</span>' : money(p.p)}</td><td class="r">${p.p == null ? '—' : money(p.p * p.q)}</td>
          <td><input data-ov="${esc(p.id)}" value="${ov != null ? esc(moneyTxt(ov)) : ''}" placeholder="${r ? '' : 'vendor price'}" style="width:80px" title="Your price for this item (used by the 'custom' source). Empty clears it."></td></tr>`; }).join('')}
      </table>
      <div class="kv"><span class="k">Cost per craft</span><span class="v">${cost.missing ? '<span class="g">incomplete</span>' : money(cost.total)}</span>
        <span class="k">Value per unit</span><span class="v">${money(value)}</span>
        <span class="k">Profit per unit</span><span class="v">${!cost.missing && value != null ? `<span class="${updn(value * (1 - CUT) - cost.unit)}">${money(value * (1 - CUT) - cost.unit)}</span>` : '—'}</span></div>
      <div class="bar"><label>Crafts <input id="cN" type="number" min="1" value="10" style="width:64px"></label><button data-a="copy">Copy list</button><button data-a="watch">Reagents → Market Watch</button><button data-a="group">New group</button></div>
      <div id="cShop" style="padding:6px 10px"></div>`;
    renderShopList();
  }
  function renderShopList() {
    const n = Math.max(1, +$('#cN')?.value || 1), rc = craftSel, cost = recipeCost(rc);
    $('#cShop').innerHTML = cost.parts.map(p => `<div>${p.q * n} × ${esc(S.byId.get(p.id)?.name || 'Item ' + p.id)}${p.p != null ? ` · ${esc(moneyTxt(p.p * p.q * n))}` : ''}</div>`).join('') +
      `<div style="margin-top:4px"><b>Total ${cost.missing ? '(incomplete) ' : ''}${esc(moneyTxt(cost.total * n))}</b> for ${n * (rc.qty || 1)} × ${esc(S.byId.get(String(rc.product))?.name || rc.name)}</div>`;
  }
  function showCraft(id) {
    openTab('crafting');
    const rc = byProduct.get(String(id))?.[0]; if (!rc) return;
    S.cfg.craft.q = S.byId.get(String(id))?.name || ''; S.cfg.craft.prof = ''; $('#cQ').value = S.cfg.craft.q; $('#cProf').value = '';
    craftSel = rc; save(); renderCrafting();
  }

  // ------------------------------------------------------------ Deals tab (sniper + group shopping)
  let dgrid;
  function buildDeals() {
    const d = S.cfg.deals;
    $('#tab-deals').innerHTML = `
      <div class="bar">
        <label title="What an item is worth">Value <input id="dPs" class="ps" spellcheck="false"></label>
        <label>Ask ≤ <input id="dPct" type="number" min="1" max="200" step="1">% of value</label>
        <label>Min sold/day <input id="dMin" type="number" min="0" step="1"></label>
        <label>Min sale rate <input id="dRate" type="number" min="0" max="1" step="0.01"></label>
        <label>Scope <select id="dScope"><option value="commod">Commodities</option><option value="all">All items</option></select></label>
        <span class="grow"></span><span id="dCount" class="muted"></span>
      </div><div id="dgrid"></div>`;
    $('#dPs').value = d.ps; $('#dPct').value = d.pct; $('#dMin').value = d.minSold; $('#dRate').value = d.minRate; $('#dScope').value = d.scope;
    const upd = debounce(() => { save(); renderDeals(); }, 250);
    $('#dPs').oninput = e => { const err = validate(e.target.value); e.target.classList.toggle('bad', !!err); e.target.title = err || ''; if (!err) { d.ps = e.target.value; upd(); } };
    $('#dPct').oninput = e => { d.pct = +e.target.value || 70; upd(); };
    $('#dMin').oninput = e => { d.minSold = +e.target.value || 0; upd(); };
    $('#dRate').oninput = e => { d.minRate = +e.target.value || 0; upd(); };
    $('#dScope').onchange = e => { d.scope = e.target.value; upd(); };
    dgrid = new VGrid($('#dgrid'), [
      nameCol,
      { k: 'src', label: 'Found by', w: 130 },
      { k: 'minp', label: 'Ask', w: 92, r: 1, f: fmt.money('minp') },
      { k: 'value', label: 'Value / max', w: 96, r: 1, f: fmt.money('value') },
      { k: 'ofv', label: '% of value', w: 74, r: 1, f: r => num(r.ofv, 0) + '%' },
      { k: 'profit', label: 'Profit/unit', w: 96, r: 1, f: r => `<span class="${updn(r.profit)}">${money(r.profit)}</span>`, tip: 'Value after the 5% cut − ask' },
      { k: 'qty', label: 'Supply', w: 70, r: 1, f: fmt.num('qty') },
      { k: 'spd', label: 'Sold/day', w: 70, r: 1, f: fmt.num('spd', 1) },
      { k: 'sr', label: 'Sale rate', w: 66, r: 1, f: fmt.num('sr', 3) },
      { k: 'pot', label: 'Potential/day', w: 104, r: 1, f: fmt.money('pot'), tip: 'Profit/unit × min(sold/day, supply): what resale could plausibly return per day' },
    ], { sort: { k: 'pot', d: -1 }, onSelect: r => select(r.key), onOpen: r => select(r.key, { focusChart: true }), onContext: (r, e) => ctxMenu(S.byKey.get(r.key), e), empty: 'No deals right now. Raise the % or lower the liquidity filters.' });
  }
  function renderDeals() {
    if (!dgrid) return;
    const d = S.cfg.deals, out = new Map();
    const base = d.scope === 'all' ? S.rows : S.rows.filter(r => r.commod);
    for (const r of base) {
      if (r.bkey || !r.minp || (r.spd ?? 0) < d.minSold || (r.sr ?? 0) < d.minRate) continue;
      const v = price(d.ps, r.id); if (!v || r.minp > v * d.pct / 100) continue;
      out.set(r.key, deal(r, v, 'Sniper'));
    }
    for (const g of S.cfg.groups) {
      if (!g.shop?.max) continue;
      for (const id of g.items) {
        const r = S.byId.get(id); if (!r?.minp) continue;
        const mx = price(g.shop.max, id); if (mx == null || r.minp > mx) continue;
        out.set(r.key, deal(r, mx, 'Group: ' + g.name));
      }
    }
    const rows = [...out.values()];
    dgrid.setRows(rows); dgrid.setSel(S.sel); $('#dCount').textContent = `${rows.length} deals`;
  }
  const deal = (r, v, src) => {
    const profit = v * (1 - CUT) - r.minp;
    return { key: r.key, id: r.id, name: r.name, icon: r.icon, q: r.q, src, minp: r.minp, value: v, ofv: r.minp / v * 100, profit, qty: r.qty, spd: r.spd, sr: r.sr, pot: profit > 0 ? profit * Math.min(r.spd || 0, r.qty || 0) : null };
  };

  // ------------------------------------------------------------ Groups & Operations tab
  let gSel = null;
  const OPDEF = () => ({
    post: { min: 'max(60% first(avgsale, ref14, market), crafting)', normal: 'first(avgsale, ref14, market)', max: '200% first(avgsale, ref14, market)', undercut: '1c', below: 'max' },
    shop: { max: '80% first(avgsale, ref14, market)' },
  });
  function newGroup(ids = [], name) {
    const g = { id: Date.now().toString(36), name: name || `Group ${S.cfg.groups.length + 1}`, items: [...new Set(ids)], ...OPDEF() };
    S.cfg.groups.push(g); gSel = g.id; save(); openTab('groups'); renderGroups();
    log(`Group created: ${g.name}`);
  }
  function toggleInGroup(gid, id) {
    const g = S.cfg.groups.find(g => g.id === gid); if (!g) return;
    const i = g.items.indexOf(id); i < 0 ? g.items.push(id) : g.items.splice(i, 1);
    save(); toast(`${i < 0 ? 'Added to' : 'Removed from'} ${esc(g.name)}`); if (S.cfg.tab === 'groups') renderGroups();
  }
  function buildGroups() {
    $('#tab-groups').innerHTML = `<div class="split"><div><div class="bar"><button id="gNew" class="primary">+ New group</button></div><div id="gList" class="list"></div></div><div id="gDet" style="display:flex;flex-direction:column"></div></div>`;
    $('#gNew').onclick = () => newGroup(S.sel && S.byId.has(S.sel) ? [S.sel] : []);
    $('#gList').onclick = e => { const id = e.target.closest('[data-g]')?.dataset.g; if (id) { gSel = id; renderGroups(); } };
    const det = $('#gDet');
    det.addEventListener('input', debounce(e => {
      const g = cur(); if (!g) return; const f = e.target.dataset.f; if (!f) return;
      if (f === 'name') { g.name = e.target.value; save(); renderGroupList(); return; }
      const [op, k] = f.split('.');
      if (k !== 'below' && k !== 'undercut') { const err = validate(e.target.value); e.target.classList.toggle('bad', !!err); e.target.title = err || ''; if (err) return; }
      if (k === 'undercut' && parseMoney(e.target.value) == null) { e.target.classList.add('bad'); return; }
      e.target.classList.remove('bad'); g[op][k] = e.target.value; save(); renderGroupItems();
    }, 300));
    det.addEventListener('click', e => {
      const g = cur(); if (!g) return; const a = e.target.dataset.a;
      if (a === 'add') { const r = S.byKey.get(S.sel); if (r && !r.bkey && !g.items.includes(r.id)) { g.items.push(r.id); save(); renderGroups(); } }
      else if (a === 'addwatch') { g.items = [...new Set([...g.items, ...S.cfg.watch.filter(k => S.byId.has(k))])]; save(); renderGroups(); }
      else if (a === 'rm') { g.items = g.items.filter(x => x !== e.target.dataset.id); save(); renderGroups(); }
      else if (a === 'del') { S.cfg.groups = S.cfg.groups.filter(x => x !== g); gSel = null; save(); renderGroups(); }
      else if (a === 'go') select(e.target.dataset.id);
      else if (a === 'copy') { const t = postRows(g).filter(r => r.post != null).map(r => `${r.name}\t${moneyTxt(r.post)}`).join('\n'); navigator.clipboard?.writeText(t).then(() => toast('Post list copied'), () => toast('Clipboard unavailable', 'err')); }
    });
  }
  const cur = () => S.cfg.groups.find(g => g.id === gSel);
  function renderGroupList() {
    $('#gList').innerHTML = S.cfg.groups.map(g => `<div data-g="${esc(g.id)}" class="${g.id === gSel ? 'on' : ''}"><span>${esc(g.name)}</span><span class="muted">${g.items.length}</span></div>`).join('') || '<div class="empty" style="cursor:default">No groups yet.</div>';
  }
  function renderGroups() {
    if (!$('#gList')) return;
    if (!cur()) gSel = S.cfg.groups[0]?.id ?? null;
    renderGroupList(); renderGroup();
  }
  function renderGroup() {
    const g = cur(), det = $('#gDet'); if (!det) return;
    if (!g) { det.innerHTML = '<div class="empty">A group bundles items you trade the same way. Give it an <b>Auctioning</b> operation (min, normal and max price strings plus an undercut) and a <b>Shopping</b> operation (the most you will pay). The table then tells you, per item, what to post at and whether to buy. Create one, or right-click any symbol → Add to a new group.</div>'; return; }
    const ps = (f, v, hint) => `<input class="ps" data-f="${f}" value="${esc(v)}" spellcheck="false"${hint ? ` title="${esc(hint)}"` : ''}>`;
    det.innerHTML = `
      <div class="form">
        <label>Name</label><span style="display:flex;gap:6px"><input data-f="name" value="${esc(g.name)}" style="flex:1"><button class="danger" data-a="del">Delete group</button></span>
        <label>Min price</label>${ps('post.min', g.post.min)}
        <label>Normal price</label>${ps('post.normal', g.post.normal)}
        <label>Max price</label>${ps('post.max', g.post.max)}
        <label>Undercut</label><span style="display:flex;gap:10px;align-items:center"><input data-f="post.undercut" value="${esc(g.post.undercut)}" style="width:80px"><label style="color:var(--ink2)">Below min: <select data-f="post.below"><option value="max"${g.post.below === 'max' ? ' selected' : ''}>post at max</option><option value="skip"${g.post.below === 'skip' ? ' selected' : ''}>don't post</option></select></label></span>
        <label>Shopping max</label>${ps('shop.max', g.shop.max)}
        <span class="hint">Sources: ${esc(Object.keys(SOURCES).join(', '))}. Functions: min, max, avg, first, round. E.g. <code>max(80% avgsale, 2g 50s)</code>.</span>
      </div>
      <div class="bar"><button data-a="add">+ Add selected symbol</button><button data-a="addwatch">+ Add Market Watch</button><button data-a="copy">Copy post list</button><span class="grow"></span><span id="gSum" class="muted"></span></div>
      <div class="tblwrap" id="gItems"></div>`;
    renderGroupItems();
  }
  function postRows(g) {
    const uc = parseMoney(g.post.undercut) ?? 1;
    return g.items.map(id => {
      const r = S.byId.get(id), ask = r?.minp || null;
      const mn = price(g.post.min, id), nm = price(g.post.normal, id), mx = price(g.post.max, id), sh = price(g.shop.max, id);
      let action, post = null, cls;
      if (mn == null || nm == null || mx == null) { action = 'No price'; cls = 'n'; }
      else if (ask == null) { action = 'No competition: post at max'; post = mx; cls = 'reset'; }
      else if (ask < mn) { if (g.post.below === 'skip') { action = 'Below min: don\'t post'; cls = 'hold'; } else { action = 'Below min: post at max'; post = mx; cls = 'hold'; } }
      else if (ask > mx) { action = 'Above max: post at max'; post = mx; cls = 'reset'; }
      else { post = Math.max(mn, ask - uc); action = 'Undercut'; cls = 'post'; }
      return { id, name: r?.name || 'Item ' + id, r, ask, mn, nm, mx, sh, post, action, cls, buy: ask != null && sh != null && ask <= sh };
    });
  }
  function renderGroupItems() {
    const g = cur(), el = $('#gItems'); if (!g || !el) return;
    const rows = postRows(g);
    $('#gSum').textContent = `${rows.filter(r => r.post != null).length} to post · ${rows.filter(r => r.buy).length} to buy`;
    el.innerHTML = rows.length ? `<table><tr><th>Item</th><th class="r">Ask</th><th class="r">Min</th><th class="r">Normal</th><th class="r">Max</th><th>Auctioning</th><th class="r">Post at</th><th class="r">Shop max</th><th>Shopping</th><th></th></tr>` +
      rows.map(x => `<tr><td>${x.r?.icon ? `<img class="ic" src="${ICON_URL(x.r.icon)}" alt=""> ` : ''}<a href="#" data-a="go" data-id="${esc(x.id)}" style="color:${QUALITY[x.r?.q ?? 1]}">${esc(x.name)}</a> <a href="${ITEM_URL(x.id)}" target="_blank" rel="noopener" class="muted">↗</a></td>
        <td class="r">${money(x.ask)}</td><td class="r">${money(x.mn)}</td><td class="r">${money(x.nm)}</td><td class="r">${money(x.mx)}</td>
        <td><span class="tag ${x.cls}">${esc(x.action)}</span></td><td class="r"><b>${money(x.post)}</b></td>
        <td class="r">${money(x.sh)}</td><td>${x.buy ? `<span class="tag sb">Buy ${esc(num(x.ask / x.sh * 100))}%</span>` : '<span class="muted">—</span>'}</td>
        <td><button class="ghost" data-a="rm" data-id="${esc(x.id)}" title="Remove from group">✕</button></td></tr>`).join('') + '</table>'
      : '<div class="empty">No items yet. Select a symbol and press “Add selected symbol”.</div>';
  }

  // ------------------------------------------------------------ Ledger tab
  const LT = { sale: 'Sale', buy: 'Purchase', expense: 'Expense', income: 'Income' };
  function buildLedger() {
    $('#tab-ledger').innerHTML = `
      <form class="bar" id="lForm" autocomplete="off">
        <select id="lType">${Object.entries(LT).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
        <input id="lItem" list="lItems" placeholder="Item name (or note for expenses)" style="width:230px">
        <datalist id="lItems"></datalist>
        <label>Qty <input id="lQty" type="number" min="1" value="1" style="width:70px"></label>
        <label>Unit price <input id="lPrice" placeholder="1g 20s" style="width:96px"></label>
        <input id="lWhen" type="datetime-local">
        <button class="primary">Record</button>
        <span class="grow"></span>
        <button type="button" id="lCsv">Export CSV</button>
      </form>
      <div class="sum" id="lSum"></div>
      <div class="split" style="grid-template-columns:minmax(0,1.1fr) minmax(0,1fr)"><div id="lItemsTbl"></div><div id="lEntries"></div></div>`;
    $('#lForm').onsubmit = e => {
      e.preventDefault();
      const type = $('#lType').value, nm = $('#lItem').value.trim(), qty = Math.max(1, +$('#lQty').value || 1), unit = parseMoney($('#lPrice').value);
      if (unit == null) { $('#lPrice').classList.add('bad'); return; } $('#lPrice').classList.remove('bad');
      if (!nm) { $('#lItem').classList.add('bad'); return; } $('#lItem').classList.remove('bad');
      const id = nameToId.get(nm.toLowerCase()) || null, when = $('#lWhen').value ? new Date($('#lWhen').value).getTime() : Date.now();
      S.cfg.ledger.unshift({ id: Date.now().toString(36), t: when, type, item: id, name: S.byId.get(id)?.name || nm, qty, unit });
      save(); log(`Ledger: ${LT[type]} ${qty} × ${nm} @ ${moneyTxt(unit)}`); $('#lPrice').value = ''; renderLedger();
    };
    $('#lItem').onchange = () => { const r = S.byId.get(nameToId.get($('#lItem').value.trim().toLowerCase())); if (r && !$('#lPrice').value) $('#lPrice').value = moneyTxt($('#lType').value === 'buy' ? r.minp : r.mkt); };
    $('#lEntries').addEventListener('click', e => { const id = e.target.dataset.del; if (id) { S.cfg.ledger = S.cfg.ledger.filter(x => x.id !== id); save(); renderLedger(); } });
    $('#lCsv').onclick = () => {
      const rows = [['date', 'type', 'item_id', 'item', 'qty', 'unit_copper', 'total_copper'], ...S.cfg.ledger.map(x => [new Date(x.t).toISOString(), x.type, x.item ?? '', x.name, x.qty, x.unit, x.unit * x.qty])];
      const csv = rows.map(r => r.map(v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\n');
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: 'forever-ledger.csv' });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    };
  }
  let nameToId = new Map();
  function ledgerPrefill(r, kind) {
    openTab('ledger');
    $('#lType').value = kind === 'buy' ? 'buy' : 'sale'; $('#lItem').value = r.name;
    $('#lPrice').value = moneyTxt(kind === 'buy' ? r.minp : r.mkt); $('#lQty').focus();
  }
  function renderLedger() {
    if (!$('#lSum')) return;
    if (!$('#lWhen').value) { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); $('#lWhen').value = d.toISOString().slice(0, 16); }
    nameToId = new Map(S.rows.filter(r => !r.bkey).map(r => [r.name.toLowerCase(), r.id]));
    const dl = $('#lItems'); if (!dl.options.length) dl.innerHTML = scopeRows().filter(r => !r.bkey).map(r => `<option value="${esc(r.name)}">`).join('');
    const L = S.cfg.ledger, tot = { sale: 0, buy: 0, expense: 0, income: 0 };
    const per = new Map();
    for (const x of L) {
      tot[x.type] += x.qty * x.unit;
      if (x.type !== 'sale' && x.type !== 'buy') continue;
      const k = x.item || x.name, p = per.get(k) || { name: x.name, id: x.item, bq: 0, bc: 0, sq: 0, sv: 0 };
      if (x.type === 'buy') { p.bq += x.qty; p.bc += x.qty * x.unit; } else { p.sq += x.qty; p.sv += x.qty * x.unit; }
      per.set(k, p);
    }
    let realised = 0, holdVal = 0;
    const items = [...per.values()].map(p => {
      const ac = p.bq ? p.bc / p.bq : null, as = p.sq ? p.sv / p.sq : null, hold = Math.max(0, p.bq - p.sq);
      const rp = ac != null && as != null ? (as - ac) * Math.min(p.sq, p.bq) : null, mk = p.id ? S.byId.get(p.id)?.mkt : null;
      if (rp != null) realised += rp; if (mk && hold) holdVal += mk * hold;
      return { ...p, ac, as, hold, rp, hv: mk && hold ? mk * hold : null, unreal: mk && hold && ac != null ? (mk * (1 - CUT) - ac) * hold : null };
    }).sort((a, b) => (b.rp ?? 0) - (a.rp ?? 0));
    const net = tot.sale + tot.income - tot.buy - tot.expense;
    $('#lSum').innerHTML = [['Sales', tot.sale], ['Purchases', -tot.buy], ['Expenses', -tot.expense], ['Income', tot.income], ['Cash flow', net], ['Realised profit', realised], ['Holdings at market', holdVal]]
      .map(([k, v]) => `<div><span>${k}</span><b class="${k === 'Cash flow' || k === 'Realised profit' ? updn(v) : ''}">${money(v)}</b></div>`).join('');
    $('#lItemsTbl').innerHTML = items.length ? `<table><tr><th>Item</th><th class="r">Bought</th><th class="r">Avg cost</th><th class="r">Sold</th><th class="r">Avg sale</th><th class="r">Realised</th><th class="r">Holding</th><th class="r">Unrealised</th></tr>` +
      items.map(p => `<tr><td>${p.id ? `<a href="${ITEM_URL(p.id)}" target="_blank" rel="noopener">${esc(p.name)}</a>` : esc(p.name)}</td><td class="r">${num(p.bq)}</td><td class="r">${money(p.ac)}</td><td class="r">${num(p.sq)}</td><td class="r">${money(p.as)}</td>
        <td class="r ${updn(p.rp)}">${money(p.rp)}</td><td class="r">${num(p.hold)}</td><td class="r ${updn(p.unreal)}">${money(p.unreal)}</td></tr>`).join('') + '</table>'
      : '<div class="empty">Record what you buy and sell to track realised profit, average cost and the market value of what you still hold. Right-click any symbol → Record purchase or sale.</div>';
    $('#lEntries').innerHTML = L.length ? `<table><tr><th>When</th><th>Type</th><th>Item</th><th class="r">Qty</th><th class="r">Unit</th><th class="r">Total</th><th></th></tr>` +
      L.slice(0, 500).map(x => `<tr><td>${esc(new Date(x.t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}</td><td>${LT[x.type]}</td><td>${esc(x.name)}</td><td class="r">${num(x.qty)}</td><td class="r">${money(x.unit)}</td>
        <td class="r ${x.type === 'sale' || x.type === 'income' ? 'up' : 'dn'}">${money(x.qty * x.unit)}</td><td><button class="ghost" data-del="${esc(x.id)}" title="Delete">✕</button></td></tr>`).join('') + '</table>' : '';
  }

  // ------------------------------------------------------------ wiring
  buildCrafting(); buildDeals(); buildGroups(); buildLedger();
  return {
    craftCost,
    hasRecipe: id => byProduct.has(String(id)),
    toggleInGroup, newGroup, ledgerPrefill, showCraft,
    onData() { invalidate(); loadRecipes(); this.onTab(S.cfg.tab); },
    onTab(t) {
      if (!S.rows.length) return;
      if (t === 'crafting') renderCrafting(); else if (t === 'deals') renderDeals();
      else if (t === 'groups') renderGroups(); else if (t === 'ledger') renderLedger();
    },
  };
}
