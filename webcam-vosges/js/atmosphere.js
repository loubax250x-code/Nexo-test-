// Moteur atmosphérique : régimes de temps, anomalies, nébulosité, précipitations.
// Un pas = DT heures de jeu (2 h = 2 secondes réelles en vitesse ×1).
import { RNG, clamp, mix } from './rng.js';
import { climT, climP, calT, calP, winterness } from './climate.js';
import { sunPos } from './astro.js';
import { LAT, LON } from './climate.js';

export const DT = 2;
const H = 3600000;

export const REGIME_INFO = {
  ANTI: { name: 'Anticyclone', desc: 'Hautes pressions, temps sec et calme' },
  OUEST: { name: 'Flux d\'ouest perturbé', desc: 'Passages pluvieux ou neigeux successifs' },
  REDOUX: { name: 'Redoux', desc: 'Air doux de sud-ouest, pluie jusqu\'en altitude' },
  TRAINE: { name: 'Retour froid (traîne)', desc: 'Air froid de nord-ouest, averses de neige' },
  FROID: { name: 'Vague de froid', desc: 'Bise de nord-est, ciel souvent dégagé et glacial' },
  ORAGE: { name: 'Temps orageux', desc: 'Chaleur humide, orages l\'après-midi' },
};

// paramètres d'un épisode de régime (dur en heures, cible d'anomalie °C, vitesse °C/jour…)
function params(key, w, r) {
  switch (key) {
    case 'ANTI': return { dur: r.uni(60, 190), target: mix(1.8, 1.2, w) + r.normal() * 0.8, rate: 0.8, cloud: 0.12, pMult: 0.05, wetFrac: 0.03, wetDur: 3, wind: r.uni(4, 12), wdir: r.uni(0, 360) };
    case 'OUEST': return { dur: r.uni(48, 140), target: mix(-0.8, 1.0, w) + r.normal() * 0.8, rate: 1.2, cloud: 0.8, pMult: 1.7, wetFrac: 0.42, wetDur: 9, wind: r.uni(18, 40), wdir: r.uni(230, 290) };
    case 'REDOUX': return { dur: r.uni(36, 110), target: mix(r.uni(3, 6), r.uni(4, 10), w), rate: r.uni(1, 3), cloud: 0.85, pMult: mix(0.8, 1.7, w), wetFrac: mix(0.3, 0.5, w), wetDur: 12, wind: r.uni(30, 65), wdir: r.uni(200, 250) };
    case 'TRAINE': return { dur: r.uni(24, 84), target: r.uni(-5, -1.5), rate: r.uni(1.5, 2.5), cloud: 0.66, pMult: 1.35, wetFrac: 0.38, wetDur: 4, wind: r.uni(22, 45), wdir: r.uni(290, 340) };
    case 'FROID': return { dur: r.uni(72, 220), target: mix(r.uni(-5, -2.5), r.uni(-12, -4), w), rate: r.uni(1, 3), cloud: 0.16, pMult: 0.12, wetFrac: 0.06, wetDur: 6, wind: r.uni(10, 30), wdir: r.uni(30, 80) };
    case 'ORAGE': return { dur: r.uni(24, 72), target: r.uni(1.5, 4), rate: 1.5, cloud: 0.35, pMult: 1.4, wetFrac: 0.14, wetDur: 2.5, wind: r.uni(5, 15), wdir: r.uni(180, 260) };
  }
}
// probabilités de transition (hiver / été), mélangées selon la saison
const TW = {
  ANTI: { OUEST: .45, REDOUX: .15, TRAINE: .05, FROID: .22, ANTI: .13 },
  OUEST: { ANTI: .20, REDOUX: .25, TRAINE: .35, FROID: .08, OUEST: .12 },
  REDOUX: { TRAINE: .55, OUEST: .30, ANTI: .10, FROID: .05 },
  TRAINE: { ANTI: .35, OUEST: .35, FROID: .16, REDOUX: .09, TRAINE: .05 },
  FROID: { OUEST: .35, REDOUX: .30, ANTI: .25, TRAINE: .10 },
  ORAGE: { OUEST: .5, TRAINE: .3, ANTI: .2 },
};
const TS = {
  ANTI: { ORAGE: .35, OUEST: .33, ANTI: .17, REDOUX: .10, FROID: .05 },
  OUEST: { ANTI: .40, TRAINE: .25, OUEST: .15, ORAGE: .10, REDOUX: .10 },
  REDOUX: { ORAGE: .45, OUEST: .30, TRAINE: .20, ANTI: .05 },
  TRAINE: { ANTI: .55, OUEST: .30, FROID: .08, TRAINE: .07 },
  FROID: { ANTI: .55, OUEST: .35, ORAGE: .10 },
  ORAGE: { OUEST: .40, TRAINE: .30, ANTI: .20, ORAGE: .10 },
};

export class Atmosphere {
  constructor(seed, tStartH) {
    this.r = new RNG(seed);
    this.t = Math.floor(tStartH / DT) * DT;
    const w = winterness(this.t * H);
    this.reg = 'OUEST';
    this.p = params(this.reg, w, this.r);
    this.left = this.p.dur * this.r.next();
    this.anom = 0; this.hf = 0; this.cloud = 0.6;
    this.wet = false; this.epi = 0; this.noise = 0;
    this.wind = 15; this.wdir = 250; this.inv = 0; this.fog = 0; this.forced = 0; this.forcedI = 0; this.front = 0;
    this.records = [];
  }
  _switch() {
    const w = winterness(this.t * H);
    const a = TW[this.reg], b = TS[this.reg], weights = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      let v = (a[k] || 0) * w + (b[k] || 0) * (1 - w);
      if (k === 'ORAGE' && w > 0.6) v = 0;
      weights[k] = v;
    }
    const prev = this.reg;
    this.reg = this.r.pickWeighted(weights);
    this.p = params(this.reg, w, this.r);
    this.left = this.p.dur;
    // fronts : passage pluvio-neigeux marqué au changement de masse d'air
    const wetPrev = prev === 'REDOUX' || prev === 'OUEST';
    if ((this.reg === 'TRAINE' && wetPrev) || (this.reg === 'FROID' && prev !== 'ANTI' && this.r.next() < 0.45)) {
      this.forced = this.r.uni(5, 12);
      this.forcedI = this.r.uni(1.0, 3.2) * (0.6 + 0.6 * w);
    }
    // passage d'un front froid : chute rapide de quelques degrés en quelques heures
    if ((this.reg === 'TRAINE' || this.reg === 'FROID') && this.anom > this.p.target) this.front = Math.min(this.anom - this.p.target, this.r.uni(1.5, 4));
  }
  step() {
    const r = this.r, ms = this.t * H, w = winterness(ms), p = this.p, dtd = DT / 24;
    const sun = sunPos(ms, LAT, LON);
    // --- température synoptique ---
    const d = p.target - this.anom, maxd = p.rate * dtd;
    this.anom += clamp(d, -maxd, maxd) + r.normal() * 0.22 * Math.sqrt(dtd);
    if (this.front > 0) { const q = Math.min(this.front, 0.8); this.anom -= q; this.front -= q; }
    const a = Math.exp(-DT / 30);
    this.hf = this.hf * a + Math.sqrt(1 - a * a) * 1.1 * r.normal();
    // --- précipitations (épisodes markoviens) ---
    const pclim = climP(ms, 1080) * calP(ms);
    let f = p.wetFrac, wd = p.wetDur;
    let startBoost = 1;
    if (this.reg === 'ORAGE') { const h = sun.solar; startBoost = h > 12 && h < 20 ? 4.2 : h > 20 || h < 2 ? 0.6 : 0.08; }
    if (this.wet) {
      if (r.next() < 1 - Math.exp(-DT / wd)) this.wet = false;
    } else {
      const dry = wd * (1 - f) / f;
      if (r.next() < (1 - Math.exp(-DT / dry)) * startBoost) {
        this.wet = true;
        this.epi = r.gamma(1.25, pclim * p.pMult / (24 * f));
      }
    }
    const an = Math.exp(-DT / 4);
    this.noise = this.noise * an + Math.sqrt(1 - an * an) * 0.45 * r.normal();
    let P = this.wet ? this.epi * Math.exp(this.noise - 0.1) : 0;
    if (this.forced > 0) { P = Math.max(P, this.forcedI * Math.exp(this.noise * 0.5)); this.forced -= DT; }
    if (P < 0.03) P = 0;
    // --- nébulosité ---
    let ct = p.cloud + 0.12 * r.normal();
    if (this.reg === 'ORAGE' || (this.reg === 'ANTI' && w < 0.5)) {
      const h = sun.solar; ct += (h > 11 && h < 19 ? 0.35 : 0) * (1 - w);
    }
    if (P > 0) ct = Math.max(ct, 0.9 + 0.1 * Math.min(1, P));
    else if (this.wet === false && this.forced <= 0 && this.reg === 'OUEST' && r.next() < 0.3) ct -= 0.35; // éclaircies
    this.cloud += (clamp(ct, 0, 1) - this.cloud) * (1 - Math.exp(-DT / (P > 0 ? 2 : 6)));
    this.cloud = clamp(this.cloud, 0, 1);
    // --- vent ---
    this.wind += (p.wind * (P > 0 ? 1.15 : 1) - this.wind) * (1 - Math.exp(-DT / 8)) + r.normal() * 2.5;
    this.wind = clamp(this.wind, 0, 110);
    let dd = ((p.wdir - this.wdir + 540) % 360) - 180; this.wdir = (this.wdir + dd * 0.25 + r.normal() * 8 + 360) % 360;
    // --- inversion hivernale et brouillards de vallée ---
    const calm = clamp(1 - this.wind / 25, 0, 1);
    if (this.reg === 'ANTI' && w > 0.3) this.inv = Math.min(6, this.inv + 1.3 * dtd * calm);
    else this.inv = Math.max(0, this.inv - 4 * dtd);
    // brouillard : mer de nuages persistante en hiver, brouillard matinal en automne
    let fogT = 0;
    if (this.inv > 1.2 && P === 0) fogT = clamp((this.inv - 1.2) / 2, 0, 1);
    const autumn = clamp(1 - Math.abs(new Date(ms).getUTCMonth() - 9.5) / 2.5, 0, 1);
    if (P === 0 && this.cloud < 0.4 && calm > 0.5) {
      const h = sun.solar, night = h < sun.sunrise + 2.5 || h > sun.sunset + 3;
      if (night) fogT = Math.max(fogT, 0.75 * autumn * calm);
    }
    this.fog += (fogT - this.fog) * (1 - Math.exp(-DT / 5));
    // --- grandeurs dérivées ---
    const Tbase = climT(ms, 1080) + calT(ms, 1080) + this.anom + this.hf;
    const Tval = climT(ms, 700) + calT(ms, 700) + this.anom + this.hf - this.inv * (0.6 + 0.6 * this.fog);
    const ampClear = mix(11.5, 7.8, w);
    const amp = (ampClear * (1 - 0.75 * this.cloud) + 1.2) * (1 - 0.45 * clamp(this.wind / 50, 0, 1));
    const amp700 = amp * 1.2 + 3.5 * (1 - this.cloud) * calm - 4 * this.fog;
    let base = this.reg === 'ANTI' ? 2800 : this.reg === 'FROID' ? 1900 : 1500 + 300 * r.next();
    if (P > 0) base = 1360 - 125 * Math.min(P, 3.5) + 80 * r.normal() + Math.max(0, Tbase) * 25;
    if (this.reg === 'TRAINE') base = Math.min(base, 1180 + 220 * r.next());
    const fogTop = this.fog > 0.05 ? 740 + this.inv * 45 + 60 * this.fog + 30 * r.normal() : 0;
    const conv = this.reg === 'ORAGE' && P > 2 ? clamp(P / 8, 0, 1) : 0;
    const rec = {
      t: this.t, reg: this.reg, anom: this.anom + this.hf, Tm: Tbase, Tm700: Tval, amp: Math.max(1, amp), amp700: Math.max(1, amp700),
      cloud: this.cloud, P, wind: this.wind, wdir: this.wdir, base, fogTop, fog: this.fog, inv: this.inv, conv,
      cover: this.cloud,
    };
    this.records.push(rec);
    this.left -= DT;
    if (this.left <= 0) this._switch();
    this.t += DT;
    return rec;
  }
  // garde l'historique utile, libère le reste
  prune(tKeepH) { let i = 0; while (i < this.records.length - 2 && this.records[i + 1].t < tKeepH) i++; if (i) this.records.splice(0, i); }
  ensure(tH) { while (this.t <= tH + DT) this.step(); }
  at(tH) {
    const R = this.records, t0 = R[0].t, k = clamp(Math.floor((tH - t0) / DT), 0, R.length - 2);
    const a = R[k], b = R[k + 1], f = clamp((tH - a.t) / DT, 0, 1);
    const o = {};
    for (const key in a) o[key] = typeof a[key] === 'number' ? a[key] + (b[key] - a[key]) * f : (f < 0.5 ? a[key] : b[key]);
    o.wdir = a.wdir + ((((b.wdir - a.wdir) % 360) + 540) % 360 - 180) * f;
    // l'intensité de précipitation suit l'épisode (pas de rampe artificielle sur 2 h quand ça démarre)
    o.P = a.P > 0 && b.P > 0 ? o.P : (f < 0.5 ? a.P : b.P) * (a.P > 0 && b.P > 0 ? 1 : 1);
    return o;
  }
  serialize() { const { r, ...rest } = this; return { ...rest, rs: r.state() }; }
}
