// Virtualised, sortable, keyboard-navigable grid (handles 30k rows smoothly).
import { esc } from './util.js';

const RH = 22;

export class VGrid {
  /**
   * cols: [{k, label, w, r (right-align), tip, v(row) -> sort value, f(row) -> cell HTML (already escaped)}]
   * opts: {onSelect(row), onOpen(row), onContext(row, ev), sort: {k, d}, onSort(sort), empty}
   */
  constructor(el, cols, opts = {}) {
    this.el = el; this.opts = opts; this.rows = []; this.sort = opts.sort || null; this.selKey = null;
    el.classList.add('vgrid');
    el.innerHTML = '<div class="vhead"></div><div class="vbody" tabindex="0"><div class="vspace"></div></div>';
    this.head = el.firstChild; this.body = el.lastChild; this.space = this.body.firstChild;
    this.body.addEventListener('scroll', () => this.paint());
    this.ro = new ResizeObserver(() => this.paint()); this.ro.observe(this.body);
    this.head.addEventListener('click', e => {
      const k = e.target.closest('[data-k]')?.dataset.k; if (!k) return;
      this.sort = this.sort?.k === k ? { k, d: -this.sort.d } : { k, d: this.cols.find(c => c.k === k)?.r ? -1 : 1 };
      opts.onSort?.(this.sort); this.setRows(this.raw);
    });
    const rowOf = e => { const el = e.target.closest('.vrow'); return el ? this.rows[+el.dataset.i] : null; };
    this.body.addEventListener('click', e => { if (e.target.closest('a')) return; const r = rowOf(e); if (r) this.select(r); });
    this.body.addEventListener('dblclick', e => { const r = rowOf(e); if (r) opts.onOpen?.(r); });
    this.body.addEventListener('contextmenu', e => { const r = rowOf(e); if (r && opts.onContext) { e.preventDefault(); this.select(r); opts.onContext(r, e); } });
    this.body.addEventListener('keydown', e => {
      if (!this.rows.length) return;
      let i = this.rows.findIndex(r => r.key === this.selKey);
      const page = Math.max(1, Math.floor(this.body.clientHeight / RH) - 1);
      const mv = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page }[e.key];
      if (mv) { e.preventDefault(); i = Math.max(0, Math.min(this.rows.length - 1, (i < 0 ? 0 : i + mv))); this.select(this.rows[i]); this.reveal(i); }
      else if (e.key === 'Enter' && i >= 0) opts.onOpen?.(this.rows[i]);
      else if (e.key === 'Home') { e.preventDefault(); this.select(this.rows[0]); this.reveal(0); }
      else if (e.key === 'End') { e.preventDefault(); this.select(this.rows.at(-1)); this.reveal(this.rows.length - 1); }
    });
    this.setCols(cols);
  }
  setCols(cols) {
    this.cols = cols;
    this.tpl = cols.map(c => c.w + 'px').join(' ');
    this.width = cols.reduce((s, c) => s + c.w, 0);
    this.head.style.gridTemplateColumns = this.tpl; this.head.style.width = this.width + 'px';
    this.body.style.minWidth = this.width + 'px';
    this.renderHead();
  }
  renderHead() {
    this.head.innerHTML = this.cols.map(c => {
      const s = this.sort?.k === c.k ? (this.sort.d > 0 ? ' ▲' : ' ▼') : '';
      return `<span data-k="${esc(c.k)}" class="${c.r ? 'r' : ''}${s ? ' sorted' : ''}" title="${esc(c.tip || '')}">${esc(c.label)}${s}</span>`;
    }).join('');
  }
  setRows(rows) {
    this.raw = rows || [];
    const c = this.sort && this.cols.find(c => c.k === this.sort.k);
    if (c) {
      const val = c.v || (r => r[c.k]), d = this.sort.d;
      const keyed = this.raw.map(r => [val(r), r]);
      keyed.sort((a, b) => {
        const x = a[0], y = b[0];
        if (x == null || (typeof x === 'number' && !isFinite(x))) return 1;
        if (y == null || (typeof y === 'number' && !isFinite(y))) return -1;
        return (typeof x === 'string' ? x.localeCompare(y) : x - y) * d;
      });
      this.rows = keyed.map(k => k[1]);
    } else this.rows = this.raw.slice();
    this.space.style.height = this.rows.length * RH + 'px';
    this.renderHead(); this.paint();
  }
  select(r) { this.selKey = r.key; this.paint(); this.opts.onSelect?.(r); }
  setSel(key) { this.selKey = key; this.paint(); }
  reveal(i) {
    const top = i * RH, b = this.body;
    if (top < b.scrollTop) b.scrollTop = top; else if (top + RH > b.scrollTop + b.clientHeight) b.scrollTop = top + RH - b.clientHeight;
  }
  paint() {
    const b = this.body, h = b.clientHeight || 300;
    if (!this.rows.length) { this.space.innerHTML = `<div class="empty">${esc(this.opts.empty || 'No rows')}</div>`; return; }
    const i0 = Math.max(0, Math.floor(b.scrollTop / RH) - 6), i1 = Math.min(this.rows.length, Math.ceil((b.scrollTop + h) / RH) + 6);
    let html = '';
    for (let i = i0; i < i1; i++) {
      const r = this.rows[i];
      html += `<div class="vrow${r.key === this.selKey ? ' sel' : ''}" data-i="${i}" style="top:${i * RH}px;width:${this.width}px;grid-template-columns:${this.tpl}">` +
        this.cols.map(c => `<span class="${c.r ? 'r' : ''}">${c.f ? c.f(r) : esc(r[c.k] ?? '')}</span>`).join('') + '</div>';
    }
    this.space.innerHTML = html;
  }
}
