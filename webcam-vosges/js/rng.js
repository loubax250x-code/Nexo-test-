// Générateur pseudo-aléatoire déterministe (reproductible avec une graine)
export class RNG {
  constructor(seed) { this.s = (seed >>> 0) || 1; this._g = null; }
  next() {
    let a = (this.s = (this.s + 0x6D2B79F5) | 0);
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  uni(a, b) { return a + (b - a) * this.next(); }
  normal() {
    if (this._g !== null) { const g = this._g; this._g = null; return g; }
    let u = 0, v = 0;
    while (u < 1e-12) u = this.next();
    v = this.next();
    const r = Math.sqrt(-2 * Math.log(u));
    this._g = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  }
  // Loi gamma (forme k, moyenne m) — Marsaglia & Tsang
  gamma(k, mean) {
    const k0 = k;
    let boost = 1;
    if (k < 1) { boost = Math.pow(this.next(), 1 / k); k += 1; }
    const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x, v;
      do { x = this.normal(); v = 1 + c * x; } while (v <= 0);
      v = v * v * v;
      const u = this.next();
      if (u < 1 - 0.0331 * x * x * x * x || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v)))
        return d * v * boost * (mean / k0);
    }
  }
  pickWeighted(w) {
    let s = 0; for (const k in w) s += w[k];
    let r = this.next() * s;
    for (const k in w) { r -= w[k]; if (r <= 0) return k; }
    return Object.keys(w)[0];
  }
  state() { return this.s; }
  setState(s) { this.s = s; this._g = null; }
}
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const mix = (a, b, t) => a + (b - a) * t;
export const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
