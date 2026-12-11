// Custom price strings (TradeSkillMaster-style), e.g.
//   "max(80% market, 5g)"   "first(custom, min(minbuyout, market))"   "avgsale * 0.95 - 1s"
// Sources resolve per item; "market(2589)" reads another item's source.
// Every value is copper; a missing source is null and propagates (min/max/first skip nulls).

export const SOURCES = {
  minbuyout: 'Lowest buyout in this house',
  market: 'Market value: average of the cheapest 15% of units',
  median: 'Median listed price',
  avgsale: 'TSM region average sale price',
  sma30: '30-day average of the daily market value (this house)',
  ref14: '14-day median of the daily market value (robust to spikes)',
  low30: 'Lowest daily minimum buyout over 30 days',
  high30: 'Highest daily market value over 30 days',
  crafting: 'Cheapest crafting cost (reagents priced by the crafting reagent string)',
  custom: 'Your own price override for this item (Crafting tab)',
  soldperday: 'Units sold per day (TSM, number, not copper)',
  salerate: 'Sale rate 0–1 (TSM, number)',
  qty: 'Units listed now (number)',
};
const ALIAS = {
  dbminbuyout: 'minbuyout', dbmarket: 'market', dbmedian: 'median', dbregionsaleavg: 'avgsale',
  dbhistorical: 'sma30', historical: 'sma30', dbregionsoldperday: 'soldperday', dbregionsalerate: 'salerate',
  craftingcost: 'crafting', matprice: 'custom', vendor: 'custom',
};
const FUNCS = {
  min: a => { const v = a.filter(x => x != null); return v.length ? Math.min(...v) : null; },
  max: a => { const v = a.filter(x => x != null); return v.length ? Math.max(...v) : null; },
  avg: a => { const v = a.filter(x => x != null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; },
  first: a => a.find(x => x != null && x > 0) ?? null,
  round: a => a[0] == null ? null : Math.round(a[0]),
  floor: a => a[0] == null ? null : Math.floor(a[0]),
  ceil: a => a[0] == null ? null : Math.ceil(a[0]),
};

function tokenize(s) {
  const out = []; let i = 0;
  const re = /\s*(?:(\d+(?:\.\d+)?)\s*([gsc%])?|([a-z_][a-z0-9_]*)|([-+*/(),]))/iy;
  while (i < s.length) {
    re.lastIndex = i;
    const m = re.exec(s);
    if (!m || m[0].length === 0) {
      if (/^\s*$/.test(s.slice(i))) break;
      throw new Error(`Unexpected “${s.slice(i).trim()[0]}” at position ${i + 1}`);
    }
    i = re.lastIndex;
    if (m[1] != null) out.push({ t: m[2] ? (m[2] === '%' ? 'pct' : 'money') : 'num', v: parseFloat(m[1]), u: m[2]?.toLowerCase() });
    else if (m[3]) out.push({ t: 'id', v: m[3].toLowerCase() });
    else out.push({ t: m[4] });
  }
  return out;
}

/** Compile a price string to fn(id, ctx) -> number|null. Throws with a readable message. */
export function compile(src) {
  const toks = tokenize(String(src || ''));
  if (!toks.length) throw new Error('Empty price string');
  let p = 0;
  const peek = () => toks[p], next = () => toks[p++];
  const expect = t => { if (peek()?.t !== t) throw new Error(`Expected “${t}”`); p++; };
  const startsFactor = k => k && (k.t === 'num' || k.t === 'money' || k.t === 'pct' || k.t === 'id' || k.t === '(' || k.t === '-');
  const bin = (a, b, f) => (id, c) => { const x = a(id, c), y = b(id, c); return x == null || y == null ? null : f(x, y); };

  function expr() {
    let l = term();
    while (peek()?.t === '+' || peek()?.t === '-') { const o = next().t; const r = term(); l = bin(l, r, o === '+' ? (x, y) => x + y : (x, y) => x - y); }
    return l;
  }
  function term() {
    let l = factor();
    while (peek()?.t === '*' || peek()?.t === '/') { const o = next().t; const r = factor(); l = bin(l, r, o === '*' ? (x, y) => x * y : (x, y) => y ? x / y : null); }
    return l;
  }
  function factor() {
    const k = next();
    if (!k) throw new Error('Unexpected end');
    if (k.t === '-') { const f = factor(); return (id, c) => { const v = f(id, c); return v == null ? null : -v; }; }
    if (k.t === 'num') return () => k.v;
    if (k.t === 'money') {
      let total = k.v * ({ g: 1e4, s: 100, c: 1 })[k.u];
      while (peek()?.t === 'money') { const m = next(); total += m.v * ({ g: 1e4, s: 100, c: 1 })[m.u]; }
      return () => total;
    }
    if (k.t === 'pct') {
      const f = k.v / 100;
      if (startsFactor(peek())) { const r = factor(); return (id, c) => { const v = r(id, c); return v == null ? null : v * f; }; }
      return () => f;
    }
    if (k.t === '(') { const e = expr(); expect(')'); return e; }
    if (k.t === 'id') {
      const name = ALIAS[k.v] || k.v;
      if (FUNCS[name]) {
        expect('('); const args = [];
        if (peek()?.t !== ')') { args.push(expr()); while (peek()?.t === ',') { p++; args.push(expr()); } }
        expect(')');
        return (id, c) => FUNCS[name](args.map(a => a(id, c)));
      }
      if (SOURCES[name]) {
        if (peek()?.t === '(' && toks[p + 1]?.t === 'num' && toks[p + 2]?.t === ')') {
          const other = toks[p + 1].v; p += 3;
          return (_id, c) => c.src(other, name);
        }
        return (id, c) => c.src(id, name);
      }
      throw new Error(`Unknown source or function “${k.v}”`);
    }
    throw new Error(`Unexpected “${k.t}”`);
  }
  const fn = expr();
  if (p < toks.length) throw new Error(`Unexpected “${toks[p].t === 'id' ? toks[p].v : toks[p].t}”`);
  return fn;
}

const cache = new Map();
/** Safe evaluation: returns null on a bad string instead of throwing. */
export function evalPrice(src, id, ctx) {
  let fn = cache.get(src);
  if (fn === undefined) { try { fn = compile(src); } catch { fn = null; } cache.set(src, fn); }
  if (!fn) return null;
  const v = fn(id, ctx);
  return v == null || !isFinite(v) ? null : v;
}
export function validate(src) { try { compile(src); return null; } catch (e) { return e.message; } }
