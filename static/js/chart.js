// Canvas price chart in the MetaTrader 5 manner: right price scale, bottom time scale,
// crosshair, wheel zoom, drag scroll, last-price and ask lines, overlay + sub-window indicators.
import { moneyTxt } from './util.js';

const C = {
  bg: '#0d1117', grid: '#1a212b', axis: '#8b949e', text: '#c9d1d9', cross: '#6e7681',
  up: '#26a69a', dn: '#ef5350', line: '#58a6ff', ask: '#ef5350', med: '#a371f7',
  ma: '#e3b341', ema: '#f778ba', bb: '#58a6ff', rsi: '#d2a8ff', vol: '#30363d', volUp: '#1f6f66', volDn: '#7a2f2e', volMa: '#e3b341',
  alert: '#e3b341', label: '#161b22', dH: 'rgba(63,185,80,.75)', dL: 'rgba(248,81,73,.75)', seam: '#8b949e', sun: 'rgba(227,179,65,.07)', sunTxt: 'rgba(227,179,65,.55)',
};
const WEEKDAY_MARKS = [
  { k: 'sun', day: 0, label: 'Sun', fill: C.sun, txt: C.sunTxt },
  { k: 'tue', day: 2, label: 'Tue', fill: 'rgba(88,166,255,.07)', txt: 'rgba(88,166,255,.6)' },
];
// Explanations shown when hovering a label drawn on the chart
export const TIPS = {
  ma: 'MA(20): simple moving average of the last 20 closes (market value). Smooths noise; price above it = uptrend.',
  ema: 'EMA(9): exponential moving average of the last 9 closes. Reacts faster than the MA.',
  bb: 'Bollinger Bands(20, 2): MA(20) ± 2 standard deviations. Price at the upper band is stretched high, at the lower band stretched low.',
  ask: 'Ask (min buyout): the cheapest single listing at each scan. Dips here are cheap stacks you could have bought; the candles use the market value instead.',
  med: 'Median: the middle price of all listed units.',
  last: 'Last close: the market value at the latest scan (average of the cheapest 15% of units). Green if it rose over the bar, red if it fell.',
  askTag: 'Current ask: the lowest buyout in the latest scan.',
  priceAxis: 'Price scale (market value per unit).',
  timeAxis: 'Time scale: local time on hourly bars, dates on daily bars.',
  supply: 'Supply: units listed (offered) on the auction house per bar. H1 = snapshot at the scan; H4/D1/W1 = average over the bar. "+new" = units that appeared since the previous scan, "−gone" = units that disappeared (sold, expired or cancelled). Bar colour follows the candle above it.',
  supplyMa: 'MA(20) of supply: the average number of units offered over the last 20 bars.',
  supplyMax: 'Top of the supply scale: the most units offered on any visible bar.',
  vpa: 'VPA (volume price action): bar height = units offered ÷ its MA(20); colour = how price and supply moved together on that bar. Above 1.0× more supply than usual, above 1.5× unusually much.',
  vpaLevel: 'Relative volume level: 1.0× = average supply, 1.5× = 50% above average.',
  rsi: 'RSI(14): Relative Strength Index of the market value, 0–100. Below 30 = oversold (often bounces), above 70 = overbought (often pulls back).',
  rsiLevel: 'RSI levels 30 (oversold) and 70 (overbought).',
  dayH: 'Day high: the highest market value on this calendar day (hourly bars). The dot marks the hour it happened; the weekday follows.',
  dayL: 'Day low: the lowest market value on this calendar day (hourly bars). The dot marks the hour it happened.',
  sun: 'Sunday: shaded so weekly patterns stand out (toggle with the Sun button).',
  tue: 'Tuesday: shaded so weekly patterns stand out (toggle with the Tue button).',
  seam: 'Resolution change: left of this line each bar is one day (older history), right of it each bar is one hour (API: last 7 days, plus your local hourly archive).',
  flood: '▼ Supply flood: price fell while at least 1.3× the usual number of units were offered. Sellers are dumping; often bearish short term.',
  absorb: '▲ Absorption: price rose despite heavy supply (≥ 1.3× average). Buyers are taking everything; strong demand.',
  dry: '▲ Supply dry-up: price rose while supply was thin (≤ 0.75× average). Little stock left; prices can jump.',
  alert: 'Alert level: you get a sound, a toast and an optional notification when the price crosses it. Manage alerts in the Alerts tab.',
};

const AXIS_W = 74, TIME_H = 22, SUB_H = 92, PAD_T = 10;

export const ind = {
  sma(v, n) { const o = Array(v.length).fill(null); let s = 0; for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= n) s -= v[i - n]; if (i >= n - 1) o[i] = s / n; } return o; },
  ema(v, n) { const o = Array(v.length).fill(null), k = 2 / (n + 1); let e = null; for (let i = 0; i < v.length; i++) { e = e == null ? v[i] : v[i] * k + e * (1 - k); if (i >= n - 1) o[i] = e; } return o; },
  bb(v, n = 20, m = 2) {
    const mid = ind.sma(v, n), up = Array(v.length).fill(null), lo = Array(v.length).fill(null);
    for (let i = n - 1; i < v.length; i++) { let s = 0; for (let j = i - n + 1; j <= i; j++) s += (v[j] - mid[i]) ** 2; const sd = Math.sqrt(s / n); up[i] = mid[i] + m * sd; lo[i] = mid[i] - m * sd; }
    return { mid, up, lo };
  },
  rsi(v, n = 14) {
    const o = Array(v.length).fill(null); if (v.length <= n) return o;
    let g = 0, l = 0;
    for (let i = 1; i <= n; i++) { const d = v[i] - v[i - 1]; if (d > 0) g += d; else l -= d; }
    g /= n; l /= n; o[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    for (let i = n + 1; i < v.length; i++) { const d = v[i] - v[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); }
    return o;
  },
};

function niceStep(range, target) {
  const raw = range / Math.max(1, target), p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}

export class Chart {
  constructor(canvas, { onHover } = {}) {
    this.cv = canvas; this.ctx = canvas.getContext('2d'); this.onHover = onHover;
    this.bars = []; this.tf = 'D1'; this.type = 'candle';
    this.ind = { ma: true, ema: false, bb: false, rsi: true, vol: true, vpa: true, ask: true, med: false, sun: true, tue: true, dhl: true };
    this.alerts = []; this.bw = 10; this.shift = 0; this.mouse = null; this.msg = 'Select a symbol';
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(canvas.parentElement);
    this.bind(); this.resize();
  }
  bind() {
    const cv = this.cv; let drag = null;
    cv.addEventListener('wheel', e => { e.preventDefault(); this.zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
    cv.addEventListener('pointerdown', e => { drag = { x: e.clientX, s: this.shift }; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointerup', () => { drag = null; });
    cv.addEventListener('pointermove', e => {
      const r = cv.getBoundingClientRect(); this.mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (drag) this.shift = Math.max(-20, Math.min(this.bars.length - 5, drag.s + Math.round((e.clientX - drag.x) / this.bw)));
      this.draw(); this.showTip(drag ? null : this.mouse);
    });
    cv.addEventListener('pointerleave', () => { this.mouse = null; this.draw(); this.onHover?.(null); this.showTip(null); });
    cv.addEventListener('dblclick', () => this.reset());
  }
  /** Register a hover area on the canvas: text label (measured with the current font/alignment) or a box. */
  hitText(txt, px, py, tip) {
    if (!tip) return;
    const w = this.ctx.measureText(txt).width, al = this.ctx.textAlign;
    const x0 = al === 'center' ? px - w / 2 : al === 'right' || al === 'end' ? px - w : px;
    this.hits.push({ x: x0 - 2, y: py - 8, w: w + 4, h: 16, tip });
  }
  hitBox(x, y, w, h, tip) { if (tip) this.hits.push({ x, y, w, h, tip }); }
  showTip(m) {
    let el = this.tipEl;
    if (!el) { el = this.tipEl = document.createElement('div'); el.className = 'ctip'; el.hidden = true; this.cv.parentElement.appendChild(el); }
    const h = m && [...this.hits].reverse().find(h => m.x >= h.x && m.x <= h.x + h.w && m.y >= h.y && m.y <= h.y + h.h);
    if (!h) { el.hidden = true; return; }
    el.textContent = h.tip; el.hidden = false;
    const pw = this.W, ph = this.H, r = el.getBoundingClientRect();
    el.style.left = Math.max(4, Math.min(pw - r.width - 4, m.x + 14)) + 'px';
    el.style.top = (m.y + 18 + r.height > ph ? m.y - r.height - 10 : m.y + 18) + 'px';
  }
  zoom(f) { this.bw = Math.max(2, Math.min(48, this.bw * f)); this.draw(); }
  scroll(n) { this.shift = Math.max(-20, Math.min(this.bars.length - 5, this.shift + n)); this.draw(); }
  reset() { this.shift = 0; this.fit(); this.draw(); }
  fit() { const w = this.W - AXIS_W; this.bw = Math.max(2, Math.min(18, (w - 30) / Math.max(20, this.bars.length))); } // whole history when it fits
  resize() {
    const r = this.cv.parentElement.getBoundingClientRect(), d = devicePixelRatio || 1;
    this.W = Math.max(200, r.width); this.H = Math.max(160, r.height);
    this.cv.width = this.W * d; this.cv.height = this.H * d; this.cv.style.width = this.W + 'px'; this.cv.style.height = this.H + 'px';
    this.ctx.setTransform(d, 0, 0, d, 0, 0); this.draw();
  }
  setData(bars, tf, msg) {
    this.bars = bars || []; this.tf = tf; this.msg = msg || ''; this.shift = 0;
    const c = this.bars.map(b => b.c);
    this.calc = { ma: ind.sma(c, 20), ema: ind.ema(c, 9), bb: ind.bb(c, 20, 2), rsi: ind.rsi(c, 14), vpa: vpa(this.bars) };
    // calendar days (local time) of the hourly bars: intraday high / low / lowest buyout
    this.days = []; this.dayIx = new Array(this.bars.length).fill(-1);
    if (tf === 'H1' || tf === 'H4') {
      let cur = null;
      this.bars.forEach((b, i) => {
        if (b.daily) return;
        const k = new Date(b.t * 1000).toDateString();
        if (!cur || cur.k !== k) this.days.push(cur = { k, a: i, b: i, h: b.h, l: b.l, ask: b.ask || Infinity, hi: i, li: i });
        cur.b = i; if (b.h > cur.h) { cur.h = b.h; cur.hi = i; } if (b.l < cur.l) { cur.l = b.l; cur.li = i; }
        if (b.ask && b.ask < cur.ask) cur.ask = b.ask;
        this.dayIx[i] = this.days.length - 1;
      });
    }
    this.fit(); this.draw();
  }
  /** Intraday high / low / lowest buyout of the calendar day that bar i belongs to (hourly charts). */
  dayRange(i) { const d = this.days?.[this.dayIx?.[i]]; return d ? { h: d.h, l: d.l, ask: isFinite(d.ask) ? d.ask : null } : null; }
  set(opts) { Object.assign(this, opts); this.draw(); }

  layout() {
    const keys = ['vpa', 'rsi'].filter(k => this.ind[k]); // volume is an overlay at the foot of the main pane
    const plotW = this.W - AXIS_W, sh = Math.min(SUB_H, Math.max(56, Math.floor((this.H - TIME_H) * 0.5 / Math.max(1, keys.length))));
    const mainH = this.H - TIME_H - keys.length * sh;
    const panes = [{ k: 'main', y: 0, h: mainH }]; let y = mainH;
    for (const k of keys) { panes.push({ k, y, h: sh }); y += sh; }
    const n = Math.floor((plotW - 8) / this.bw), last = this.bars.length - 1 - this.shift, first = Math.max(0, last - n + 1);
    return { plotW, panes, first, last: Math.min(last, this.bars.length - 1), xOf: i => plotW - 8 - (last - i) * this.bw - this.bw / 2 };
  }

  draw() {
    const x = this.ctx, W = this.W, H = this.H; if (!W) return;
    this.hits = [];
    x.fillStyle = C.bg; x.fillRect(0, 0, W, H);
    x.font = '11px system-ui, -apple-system, Segoe UI, sans-serif'; x.textBaseline = 'middle';
    if (!this.bars.length) { x.fillStyle = C.axis; x.textAlign = 'center'; x.fillText(this.msg || 'No data', W / 2, H / 2); return; }
    const L = this.layout(), B = this.bars;
    const vis = []; for (let i = L.first; i <= L.last; i++) if (i >= 0) vis.push(i);
    if (!vis.length) return;

    // ---- main pane scale
    const main = L.panes[0];
    let lo = Infinity, hi = -Infinity;
    for (const i of vis) {
      const b = B[i]; lo = Math.min(lo, b.l); hi = Math.max(hi, b.h);
      if (this.ind.ask && b.ask) { lo = Math.min(lo, b.ask); }
      if (this.ind.med && b.med) hi = Math.max(hi, b.med);
      if (this.ind.bb && this.calc.bb.up[i] != null) { hi = Math.max(hi, this.calc.bb.up[i]); lo = Math.min(lo, this.calc.bb.lo[i]); }
    }
    for (const a of this.alerts) if (a.price > lo * 0.7 && a.price < hi * 1.3) { lo = Math.min(lo, a.price); hi = Math.max(hi, a.price); }
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    if (hi - lo < 1) { hi += 1; lo = Math.max(0, lo - 1); }
    const padP = (hi - lo) * 0.08; lo = Math.max(0, lo - padP); hi += padP;
    const volH = this.ind.vol ? Math.round(Math.min(110, Math.max(40, main.h * 0.2))) : 0;
    const top = main.y + PAD_T, bot = main.y + main.h - 6 - (volH ? volH + 6 : 0);
    const yOf = v => bot - (v - lo) / (hi - lo) * (bot - top);
    const vOf = y => lo + (bot - y) / (bot - top) * (hi - lo);

    // Weekday markers (Sunday, Tuesday): shaded columns across every pane (not on W1, where one bar is a week).
    // Daily bars are stamped 00:00 UTC, so their weekday is taken in UTC; hourly bars use local time.
    if (this.tf !== 'W1') {
      const wday = b => (this.tf === 'D1' || b.daily) ? new Date(b.t * 1000).getUTCDay() : new Date(b.t * 1000).getDay();
      for (const m of WEEKDAY_MARKS) {
        if (!this.ind[m.k]) continue;
        const spans = []; let cur = null;
        for (const i of vis) {
          if (wday(B[i]) === m.day) { if (cur && cur.b === i - 1) cur.b = i; else spans.push(cur = { a: i, b: i }); }
        }
        x.textAlign = 'left';
        for (const s of spans) {
          const x0 = Math.max(0, L.xOf(s.a) - this.bw / 2), x1 = Math.min(L.plotW, L.xOf(s.b) + this.bw / 2);
          x.fillStyle = m.fill; x.fillRect(x0, 0, x1 - x0, H - TIME_H);
          x.fillStyle = m.txt; if (x1 - x0 >= 22) { x.fillText(m.label, x0 + 3, bot - 4); this.hitText(m.label, x0 + 3, bot - 4, TIPS[m.k]); }
        }
      }
    }

    // seam where daily bars (older history) hand over to hourly bars
    const seam = B.findIndex((b, i) => i && B[i - 1].daily && !b.daily);
    if (seam > 0 && seam >= L.first && seam <= L.last) {
      const sx = Math.round(L.xOf(seam) - this.bw / 2) + 0.5;
      x.strokeStyle = C.seam; x.setLineDash([2, 2]); x.beginPath(); x.moveTo(sx, 0); x.lineTo(sx, H - TIME_H); x.stroke(); x.setLineDash([]);
      x.fillStyle = C.seam; x.textAlign = 'right'; x.fillText('daily ◂', sx - 4, bot - 4); this.hitText('daily ◂', sx - 4, bot - 4, TIPS.seam); x.textAlign = 'left'; x.fillText('▸ hourly', sx + 4, bot - 4); this.hitText('▸ hourly', sx + 4, bot - 4, TIPS.seam);
    }
    // grid + price axis
    const step = niceStep(hi - lo, Math.max(3, main.h / 48));
    x.strokeStyle = C.grid; x.lineWidth = 1; x.fillStyle = C.axis; x.textAlign = 'left';
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const y = Math.round(yOf(v)) + 0.5; x.beginPath(); x.moveTo(0, y); x.lineTo(L.plotW, y); x.stroke();
      x.fillText(moneyTxt(v), L.plotW + 6, y); this.hitText(moneyTxt(v), L.plotW + 6, y, TIPS.priceAxis);
    }
    // time axis + vertical grid
    const every = Math.max(1, Math.ceil(90 / this.bw));
    x.textAlign = 'center';
    for (const i of vis) if ((B.length - 1 - i) % every === 0) {
      const xx = Math.round(L.xOf(i)) + 0.5;
      x.strokeStyle = C.grid; x.beginPath(); x.moveTo(xx, 0); x.lineTo(xx, H - TIME_H); x.stroke();
      x.fillStyle = C.axis; x.fillText(this.fmtT(B[i].t, false, B[i].daily), xx, H - TIME_H / 2); this.hitText(this.fmtT(B[i].t, false, B[i].daily), xx, H - TIME_H / 2, TIPS.timeAxis);
    }
    x.strokeStyle = '#30363d'; x.beginPath(); x.moveTo(L.plotW + 0.5, 0); x.lineTo(L.plotW + 0.5, H); x.moveTo(0, H - TIME_H + 0.5); x.lineTo(W, H - TIME_H + 0.5); x.stroke();

    x.save(); x.beginPath(); x.rect(0, main.y, L.plotW, main.h); x.clip();
    // Bollinger fill
    if (this.ind.bb) {
      const { up, lo: bl, mid } = this.calc.bb, pts = vis.filter(i => up[i] != null);
      if (pts.length > 1) {
        x.fillStyle = 'rgba(88,166,255,.07)'; x.beginPath();
        pts.forEach((i, k) => k ? x.lineTo(L.xOf(i), yOf(up[i])) : x.moveTo(L.xOf(i), yOf(up[i])));
        [...pts].reverse().forEach(i => x.lineTo(L.xOf(i), yOf(bl[i]))); x.fill();
        this.path(vis, up, L, yOf, C.bb, 1); this.path(vis, bl, L, yOf, C.bb, 1); this.path(vis, mid, L, yOf, C.bb, 1, [3, 3]);
      }
    }
    // supply (units offered) under each candle, coloured like the candle, with MA(20)
    if (volH) {
      const vb = main.y + main.h - 2, vt = vb - volH, mx = Math.max(1, ...vis.map(i => B[i].vol || 0));
      const yV = v => vb - v / mx * (vb - vt), bwV = Math.max(1, Math.min(this.bw * 0.7, this.bw - 1));
      x.strokeStyle = C.grid; x.beginPath(); x.moveTo(0, vt - 3.5); x.lineTo(L.plotW, vt - 3.5); x.stroke();
      for (const i of vis) {
        const b = B[i]; x.fillStyle = b.c >= b.o ? 'rgba(38,166,154,.45)' : 'rgba(239,83,80,.45)';
        x.fillRect(Math.round(L.xOf(i) - bwV / 2), yV(b.vol || 0), Math.max(1, Math.round(bwV)), vb - yV(b.vol || 0));
      }
      this.path(vis, this.calc.vpa.ma, L, yV, C.volMa, 1.1);
      this.volZone = { vt, vb, mx };
    } else this.volZone = null;
    // price series
    const bw = Math.max(1, Math.min(this.bw * 0.7, this.bw - 1));
    if (this.type === 'candle' || this.type === 'bar') {
      for (const i of vis) {
        const b = B[i], xx = Math.round(L.xOf(i)), up = b.c >= b.o, col = up ? C.up : C.dn;
        x.strokeStyle = col; x.fillStyle = col; x.lineWidth = 1;
        x.beginPath(); x.moveTo(xx + 0.5, yOf(b.h)); x.lineTo(xx + 0.5, yOf(b.l)); x.stroke();
        if (this.type === 'candle') {
          const y1 = yOf(Math.max(b.o, b.c)), y2 = yOf(Math.min(b.o, b.c));
          x.fillRect(Math.round(xx - bw / 2) + 0.5, Math.round(y1), Math.max(1, Math.round(bw)), Math.max(1, Math.round(y2 - y1)));
        } else {
          x.beginPath(); x.moveTo(xx - bw / 2, yOf(b.o) + 0.5); x.lineTo(xx + 0.5, yOf(b.o) + 0.5);
          x.moveTo(xx + 0.5, yOf(b.c) + 0.5); x.lineTo(xx + bw / 2, yOf(b.c) + 0.5); x.stroke();
        }
      }
    } else {
      const cl = B.map(b => b.c);
      if (this.type === 'area') {
        x.beginPath(); vis.forEach((i, k) => k ? x.lineTo(L.xOf(i), yOf(cl[i])) : x.moveTo(L.xOf(i), yOf(cl[i])));
        x.lineTo(L.xOf(vis.at(-1)), bot); x.lineTo(L.xOf(vis[0]), bot); x.closePath();
        const g = x.createLinearGradient(0, top, 0, bot); g.addColorStop(0, 'rgba(88,166,255,.28)'); g.addColorStop(1, 'rgba(88,166,255,0)');
        x.fillStyle = g; x.fill();
      }
      this.path(vis, cl, L, yOf, C.line, 1.6);
    }
    if (this.ind.ask) this.path(vis, B.map(b => b.ask || null), L, yOf, C.ask, 1, [2, 3]);
    if (this.ind.med) this.path(vis, B.map(b => b.med || null), L, yOf, C.med, 1, [5, 3]);
    if (this.ind.ma) this.path(vis, this.calc.ma, L, yOf, C.ma, 1.3);
    if (this.ind.ema) this.path(vis, this.calc.ema, L, yOf, C.ema, 1.3);
    // daily high / low of the market value over each day's hourly bars
    if (this.ind.dhl && this.days.length) {
      x.lineWidth = 1; x.setLineDash([4, 3]); x.textAlign = 'left';
      for (const d of this.days) {
        if (d.b < L.first || d.a > L.last) continue;
        const x0 = L.xOf(d.a) - this.bw / 2, x1 = L.xOf(d.b) + this.bw / 2;
        for (const [v, col, ix, lab] of [[d.h, C.dH, d.hi, 'H'], [d.l, C.dL, d.li, 'L']]) {
          const y = Math.round(yOf(v)) + 0.5;
          x.strokeStyle = col; x.beginPath(); x.moveTo(x0, y); x.lineTo(x1, y); x.stroke();
          x.fillStyle = col; x.beginPath(); x.arc(L.xOf(ix), y, 2.5, 0, Math.PI * 2); x.fill(); this.hitBox(L.xOf(ix) - 5, y - 5, 10, 10, lab === 'H' ? TIPS.dayH : TIPS.dayL);
          if (x1 - x0 >= 64) {
            const wd = lab === 'H' ? ' ' + new Date(B[d.a].t * 1000).toLocaleDateString([], { weekday: 'short' }) : '';
            x.fillText(`${lab} ${moneyTxt(v)}${wd}`, x0 + 3, y + (lab === 'H' ? -7 : 8)); this.hitText(`${lab} ${moneyTxt(v)}${wd}`, x0 + 3, y + (lab === 'H' ? -7 : 8), lab === 'H' ? TIPS.dayH : TIPS.dayL);
          }
        }
      }
      x.setLineDash([]);
    }
    // VPA markers: supply flood above the bar, absorption / supply dry-up below it
    if (this.ind.vpa) {
      const sg = this.calc.vpa.sig, s = Math.max(3, Math.min(6, this.bw * 0.4));
      for (const i of vis) {
        const k = sg[i]; if (!k) continue;
        const xx = L.xOf(i), down = k === 'flood', y0 = down ? yOf(B[i].h) - 4 : yOf(B[i].l) + 4;
        x.fillStyle = down ? C.dn : k === 'absorb' ? '#3fb950' : '#58a6ff';
        x.beginPath();
        if (down) { x.moveTo(xx, y0); x.lineTo(xx - s, y0 - s * 1.6); x.lineTo(xx + s, y0 - s * 1.6); }
        else { x.moveTo(xx, y0); x.lineTo(xx - s, y0 + s * 1.6); x.lineTo(xx + s, y0 + s * 1.6); }
        x.closePath(); x.fill();
        this.hitBox(xx - s - 2, down ? y0 - s * 1.6 - 2 : y0 - 2, 2 * s + 4, s * 1.6 + 4, TIPS[k]);
      }
    }
    // alert lines
    for (const a of this.alerts) {
      const y = Math.round(yOf(a.price)) + 0.5; x.strokeStyle = C.alert; x.setLineDash([6, 4]); x.lineWidth = 1;
      x.beginPath(); x.moveTo(0, y); x.lineTo(L.plotW, y); x.stroke(); x.setLineDash([]);
      x.fillStyle = C.alert; x.textAlign = 'right'; x.fillText('🔔 ' + a.label, L.plotW - 8, y - 8); this.hitText('🔔 ' + a.label, L.plotW - 8, y - 8, TIPS.alert);
    }
    x.restore();

    if (this.volZone) {
      const { vt, mx } = this.volZone, lb = B[vis.at(-1)], per = this.tf === 'H1' ? 'hour' : this.tf === 'H4' ? '4 h, avg' : this.tf === 'W1' ? 'week, avg' : 'day';
      x.textAlign = 'left'; x.fillStyle = C.axis;
      const st = `Supply: units offered per ${per}  ${(lb.vol || 0).toLocaleString('en-US')}   +${lb.add.toLocaleString('en-US')} new  −${lb.rem.toLocaleString('en-US')} gone`;
      x.fillText(st, 6, vt + 4); this.hitText(st, 6, vt + 4, TIPS.supply);
      x.fillStyle = C.volMa; x.fillText('MA(20)', L.plotW - 46, vt + 4); this.hitText('MA(20)', L.plotW - 46, vt + 4, TIPS.supplyMa);
      x.fillStyle = C.axis; x.fillText(Math.round(mx).toLocaleString('en-US'), L.plotW + 6, vt + 4); this.hitText(Math.round(mx).toLocaleString('en-US'), L.plotW + 6, vt + 4, TIPS.supplyMax);
    }
    // last price + ask labels on the axis
    const lastB = B[B.length - 1];
    const tag = (v, col, txt, tip) => {
      const y = Math.round(yOf(v)); if (y < main.y || y > main.y + main.h) return;
      x.strokeStyle = col; x.setLineDash([1, 2]); x.beginPath(); x.moveTo(0, y + 0.5); x.lineTo(L.plotW, y + 0.5); x.stroke(); x.setLineDash([]);
      x.fillStyle = col; x.fillRect(L.plotW + 1, y - 8, AXIS_W - 1, 16); x.fillStyle = '#fff'; x.textAlign = 'left'; x.fillText(txt, L.plotW + 5, y);
      this.hitBox(L.plotW + 1, y - 8, AXIS_W - 1, 16, tip);
    };
    if (this.ind.ask && lastB.ask) tag(lastB.ask, C.ask, moneyTxt(lastB.ask), TIPS.askTag);
    tag(lastB.c, lastB.c >= lastB.o ? C.up : C.dn, moneyTxt(lastB.c), TIPS.last);

    // ---- sub windows
    for (const p of L.panes.slice(1)) {
      x.strokeStyle = '#30363d'; x.beginPath(); x.moveTo(0, p.y + 0.5); x.lineTo(W, p.y + 0.5); x.stroke();
      x.save(); x.beginPath(); x.rect(0, p.y, L.plotW, p.h); x.clip();
      const pt = p.y + 14, pb = p.y + p.h - 4;
      if (p.k === 'vpa') {
        const { rv, cls } = this.calc.vpa, top = 3, yA = v => pb - Math.min(v, top) / top * (pb - pt);
        for (const i of vis) { x.fillStyle = VPA[cls[i]].col; x.fillRect(Math.round(L.xOf(i) - bw / 2), yA(rv[i]), Math.max(1, Math.round(bw)), pb - yA(rv[i])); }
        x.strokeStyle = C.cross; x.setLineDash([3, 3]);
        for (const lv of [1, 1.5]) { x.beginPath(); x.moveTo(0, Math.round(yA(lv)) + 0.5); x.lineTo(L.plotW, Math.round(yA(lv)) + 0.5); x.stroke(); }
        x.setLineDash([]); x.restore();
        const li = vis.at(-1); x.textAlign = 'left'; x.fillStyle = C.axis;
        const vt2 = `VPA: volume vs MA(20), coloured by price × supply   ${rv[li].toFixed(2)}×  ${VPA[cls[li]].label}`;
        x.fillText(vt2, 6, p.y + 9); this.hitText(vt2, 6, p.y + 9, TIPS.vpa);
        let kx = L.plotW - 8; x.textAlign = 'right';
        for (const k of ['flat', 'undercut', 'flood', 'reprice', 'absorb', 'demand']) {
          const t = VPA[k].label; x.fillStyle = C.axis; x.fillText(t, kx, p.y + 9); this.hitBox(kx - x.measureText(t).width - 16, p.y + 1, x.measureText(t).width + 18, 16, `${t}: ${VPA[k].tip}.`); kx -= x.measureText(t).width + 4;
          x.fillStyle = VPA[k].col; x.fillRect(kx - 8, p.y + 5, 8, 8); kx -= 18;
        }
        x.textAlign = 'left'; x.fillStyle = C.axis;
        for (const lv of [1, 1.5]) { x.fillText(lv.toFixed(1) + '×', L.plotW + 6, yA(lv)); this.hitText(lv.toFixed(1) + '×', L.plotW + 6, yA(lv), TIPS.vpaLevel); }
      } else {
        const yR = v => pb - v / 100 * (pb - pt);
        x.fillStyle = 'rgba(210,168,255,.06)'; x.fillRect(0, yR(70), L.plotW, yR(30) - yR(70));
        x.strokeStyle = C.grid; x.setLineDash([3, 3]); for (const lv of [30, 70]) { x.beginPath(); x.moveTo(0, yR(lv) + 0.5); x.lineTo(L.plotW, yR(lv) + 0.5); x.stroke(); } x.setLineDash([]);
        this.path(vis, this.calc.rsi, L, yR, C.rsi, 1.3);
        x.restore(); x.fillStyle = C.axis; x.textAlign = 'left';
        const rv = this.calc.rsi[vis.at(-1)], rt = 'RSI(14) ' + (rv == null ? '' : rv.toFixed(1)); x.fillText(rt, 6, p.y + 9); this.hitText(rt, 6, p.y + 9, TIPS.rsi);
        for (const lv of [30, 70]) { x.fillText(String(lv), L.plotW + 6, yR(lv)); this.hitText(String(lv), L.plotW + 6, yR(lv), TIPS.rsiLevel); }
      }
    }

    // legend
    x.textAlign = 'left'; x.fillStyle = C.axis; let lx = 8;
    const leg = [['MA(20)', C.ma, this.ind.ma, TIPS.ma], ['EMA(9)', C.ema, this.ind.ema, TIPS.ema], ['BB(20,2)', C.bb, this.ind.bb, TIPS.bb], ['Ask (min buyout)', C.ask, this.ind.ask, TIPS.ask], ['Median', C.med, this.ind.med, TIPS.med]];
    for (const [t, c, on, tip] of leg) if (on) { x.fillStyle = c; x.fillRect(lx, main.y + 8, 10, 2); x.fillStyle = C.axis; x.fillText(t, lx + 14, main.y + 9); this.hitBox(lx, main.y + 1, x.measureText(t).width + 16, 16, tip); lx += x.measureText(t).width + 28; }

    // crosshair
    const m = this.mouse;
    if (m && m.x < L.plotW && m.y < H - TIME_H) {
      const i = Math.max(L.first, Math.min(L.last, Math.round(L.last - (L.plotW - 8 - this.bw / 2 - m.x) / this.bw)));
      const cx = Math.round(L.xOf(i)) + 0.5;
      x.strokeStyle = C.cross; x.setLineDash([4, 3]); x.beginPath(); x.moveTo(cx, 0); x.lineTo(cx, H - TIME_H); x.moveTo(0, Math.round(m.y) + 0.5); x.lineTo(L.plotW, Math.round(m.y) + 0.5); x.stroke(); x.setLineDash([]);
      const tl = this.fmtT(B[i].t, true, B[i].daily) + (B[i].daily ? ' (daily)' : ''), tw = x.measureText(tl).width + 12;
      x.fillStyle = '#30363d'; x.fillRect(cx - tw / 2, H - TIME_H + 1, tw, TIME_H - 2); x.fillStyle = C.text; x.textAlign = 'center'; x.fillText(tl, cx, H - TIME_H / 2);
      if (m.y < main.y + main.h) {
        const vz = this.volZone, inVol = vz && m.y >= vz.vt - 3;
        const t = inVol ? Math.max(0, Math.round((vz.vb - m.y) / (vz.vb - vz.vt) * vz.mx)).toLocaleString('en-US') : moneyTxt(vOf(m.y));
        x.fillStyle = '#30363d'; x.fillRect(L.plotW + 1, m.y - 8, AXIS_W - 1, 16); x.fillStyle = C.text; x.textAlign = 'left'; x.fillText(t, L.plotW + 5, m.y);
      }
      this.onHover?.({ bar: B[i], i, ma: this.calc.ma[i], ema: this.calc.ema[i], rsi: this.calc.rsi[i], bbU: this.calc.bb.up[i], bbL: this.calc.bb.lo[i] });
    }
  }
  path(vis, arr, L, yOf, col, w, dash) {
    const x = this.ctx; x.strokeStyle = col; x.lineWidth = w; x.setLineDash(dash || []); x.beginPath(); let on = false;
    for (const i of vis) { const v = arr[i]; if (v == null) { on = false; continue; } const px = L.xOf(i), py = yOf(v); on ? x.lineTo(px, py) : x.moveTo(px, py); on = true; }
    x.stroke(); x.setLineDash([]); x.lineWidth = 1;
  }
  fmtT(t, full, daily) {
    const d = new Date(t * 1000), md = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    if ((this.tf === 'H1' || this.tf === 'H4') && !daily) return (full || d.getHours() === 0 ? md + ' ' : '') + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return full ? d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) : md;
  }
}

/** Build close-to-close candles from [ts, minp, mkt, med, qty] points, aggregated to `sec` buckets.
 *  Volume is supply-based (the API has no trade prints): vol = average units offered during the bar,
 *  add / rem = units that appeared / disappeared between successive scans (net, per scan). */
export function buildBars(points, sec, weekly = false, dayHL = null) {
  const base = []; let prev = null, prevQ = null;
  for (const p of points) {
    if (!p || p[2] == null) continue;
    const [t, minp, mkt, med, qty] = p, o = prev ?? mkt, d = qty != null && prevQ != null ? qty - prevQ : 0;
    let h = Math.max(o, mkt), l = Math.min(o, mkt);
    const hl = dayHL?.get(Math.floor(t / 86400) * 86400); // true intraday range where hourly scans exist
    if (hl) { h = Math.max(h, hl.h); l = Math.min(l, hl.l); }
    base.push({ t, o, c: mkt, h, l, ask: minp, med, qty, vol: qty ?? 0, n: 1, add: Math.max(0, d), rem: Math.max(0, -d) });
    prev = mkt; if (qty != null) prevQ = qty;
  }
  let out = base;
  if (sec) {
    out = [];
    for (const b of base) {
      const k = weekly ? Math.floor((b.t - 345600) / 604800) * 604800 + 345600 : Math.floor(b.t / sec) * sec;
      const cur = out.at(-1);
      if (cur && cur.t === k) {
        cur.c = b.c; cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.ask = Math.min(cur.ask || Infinity, b.ask || Infinity); cur.med = b.med; cur.qty = b.qty;
        cur.vol = (cur.vol * cur.n + b.vol) / (cur.n + 1); cur.n++; cur.add += b.add; cur.rem += b.rem;
      } else out.push({ ...b, t: k });
    }
  }
  for (const b of out) b.vol = Math.round(b.vol);
  return out;
}

/** Volume price action: how price and supply moved together on each bar.
 *  On an auction house, supply is the sell side, so falling supply with a rising price is demand. */
export const VPA = {
  demand: { label: 'Demand', col: '#26a69a', tip: 'Price up while listings are bought out' },
  absorb: { label: 'Absorption', col: '#2ea043', tip: 'Price up despite heavy new supply: strong buying' },
  reprice: { label: 'Re-price', col: '#3c8f86', tip: 'Price up with more units: sellers lifting asks' },
  flood: { label: 'Supply flood', col: '#ef5350', tip: 'Price down as new units pour in' },
  undercut: { label: 'Undercut', col: '#a8504d', tip: 'Price down without extra supply: sellers cutting' },
  flat: { label: 'Neutral', col: '#484f58', tip: 'No price change' },
};
export function vpa(bars, n = 20) {
  const vol = bars.map(b => b.vol || 0), ma = ind.sma(vol, Math.min(n, Math.max(2, bars.length))), rv = [], cls = [], sig = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i], avg = ma[i] ?? (vol.slice(0, i + 1).reduce((s, v) => s + v, 0) / (i + 1));
    // dead-bands: price moves under 0.5% are flat; supply moves under 3% count as unchanged
    const r = avg ? vol[i] / avg : 1, pv = i ? vol[i - 1] : vol[i];
    const dp = b.o ? (b.c - b.o) / b.o : 0, ds = pv ? (vol[i] - pv) / pv : 0;
    rv.push(r);
    const k = Math.abs(dp) < 0.005 ? 'flat'
      : dp > 0 ? (ds < -0.03 ? 'demand' : r >= 1.3 ? 'absorb' : 'reprice')
      : (ds > 0.03 ? 'flood' : 'undercut');
    cls.push(k);
    // markers: only the notable bars
    sig.push(k === 'flood' && r >= 1.3 ? 'flood' : k === 'absorb' ? 'absorb' : k === 'demand' && r <= 0.75 ? 'dry' : null);
  }
  return { ma, rv, cls, sig };
}
