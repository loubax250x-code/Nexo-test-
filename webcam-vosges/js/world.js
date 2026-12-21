// Monde simulé : atmosphère + manteau neigeux (sol par altitude, arbres, toits, balcon) + route.
import { RNG, clamp, mix } from './rng.js';
import { Atmosphere, DT, REGIME_INFO } from './atmosphere.js';
import { climT, climP, BANDS, LAT, LON, legalDate, monthFrac } from './climate.js';
import { sunPos, moonPos } from './astro.js';

const H = 3600000;
export const SPINUP_DAYS = 100;
const D2R = Math.PI / 180;

// Courbe journalière de température (moyenne nulle) : minimum au lever du soleil, maximum vers 14 h 30 solaire
export function diurnal(h, sr) {
  const tmin = sr + 0.4, tmax = 14.4, rise = tmax - tmin, fall = 24 - rise;
  const x = (((h - tmin) % 24) + 24) % 24;
  let s;
  if (x < rise) s = -Math.cos(Math.PI * x / rise);
  else { const u = (x - rise) / fall, e3 = Math.exp(-3); s = -1 + 2 * (Math.exp(-3 * u) - e3) / (1 - e3); }
  return s + 0.4382 * fall / 24;
}
// densité de la neige fraîche (kg/m³) selon la température (Hedstrom & Pomeroy)
// (÷0,7 : neige fraîche un peu plus dense que la formule d'origine → 30 % de hauteur en moins pour la même eau)
export const rhoNew = T => clamp((67 + 51 * Math.exp(T / 2.6)) / 0.7, 80, 330);

// fraction neigeuse : neige dès 0 °C, et jusqu'à +3 °C si les dernières 24 h ont été froides
export function snowFraction(T, mean24, rate) {
  const cold = clamp((1.0 - mean24) / 4, 0, 1);
  const lim = Math.min(3, 3 * cold + Math.min(0.4, 0.2 * rate));
  return clamp(1 - (T - lim) / 0.9, 0, 1);
}

function newPack() { return { swe: 0, depth: 0, age: 999, soilT: 4, fresh: 0, melt: 0 }; }
function newCanopy() { return { load: 0, rime: 0, drop: 0 }; }

// manteau neigeux générique. Retourne la fonte (mm) pendant le pas.
function packStep(p, h, e, par) {
  const T = e.T;
  const ins = clamp(p.swe / 15, 0, 1);
  const tgt = mix(T, Math.min(0, T * 0.15), ins);
  p.soilT += (tgt - p.soilT) * (1 - Math.exp(-h / par.soilTau));
  if (e.snow > 0) {
    let s = e.snow * (par.catch ?? 1);
    if (p.soilT > 0 && p.swe < 12) { const m = Math.min(s, p.soilT * par.contact * h * (1 - p.swe / 12)); s -= m; p.soilT -= m * 0.25; }
    const rho = rhoNew(T);
    p.swe += s; p.depth += s / rho * 100; p.age = 0; p.fresh += s / rho * 100;
  } else p.age += h;
  if (p.swe <= 0.01) { p.swe = 0; p.depth = 0; p.melt = 0; return 0; }
  const albedo = 0.5 + 0.38 * Math.exp(-p.age / 80);
  let melt = 0;
  if (T > 0) melt += par.ddf * (1 + (e.rain > 0 ? 0.5 : 0) + e.wind / 80) * T * h / 24;
  melt += e.sunAbs * (1 - albedo) * par.rad * h * clamp((T + 8) / 8, 0, 1);
  if (p.soilT > -0.5) melt += par.basal * h / 24;
  if (e.rain > 0 && T > 0) melt += e.rain * T / 80;
  melt = Math.min(melt, p.swe);
  const rho0 = p.swe / Math.max(p.depth, 1e-6) * 100;
  p.swe -= melt;
  // vent : érosion des surfaces exposées (toits, balcon)
  if (par.scour && e.wind > par.scour && T < 0 && p.age < 48) {
    const f = Math.exp(-h * (e.wind - par.scour) / 300); p.swe *= f;
  }
  const wet = T > 0 || e.rain > 0;
  const rhoMax = wet ? 500 : 340 + Math.min(110, p.swe * 0.6);
  const rho = rho0 + (rhoMax - rho0) * (1 - Math.exp(-h / (wet ? 30 : 130)));
  p.depth = p.swe / rho * 100;
  if (e.rain > 0 && T <= 0.5) { p.swe += e.rain * 0.5; } // pluie qui regèle dans le manteau froid
  let lost = 0;
  if (par.maxDepth && p.depth > par.maxDepth) { const f = par.maxDepth / p.depth; lost = p.swe * (1 - f); p.swe *= f; p.depth = par.maxDepth; }
  if (p.swe < 0.05) { p.swe = 0; p.depth = 0; }
  p.melt = melt / h;
  return melt + lost;
}
// neige interceptée par les sapins : tient beaucoup moins que la neige au sol
function canopyStep(c, h, e) {
  const T = e.T;
  const cap = T > -1.5 ? 11 : T < -9 ? 5 : 5 + 6 * (T + 9) / 7.5;
  let inter = 0;
  if (e.snow > 0) {
    inter = Math.max(0, (cap - c.load) * (1 - Math.exp(-0.75 * e.snow / cap)));
    inter = Math.min(inter, e.snow * 0.85); c.load += inter;
  }
  if (e.inCloud && T < -0.5) { const g = 0.06 * h * (0.4 + e.wind / 25); c.load += g; c.rime = Math.min(6, c.rime + g); }
  let melt = 0, unload = 0;
  if (T > 0) melt += c.load * (1 - Math.exp(-h * 0.11 * T));
  const s = c.load * (1 - Math.exp(-h * e.sunAbs * 0.18 * clamp((T + 10) / 10, 0, 1)));
  unload += s * 0.6; melt += s * 0.4;
  unload += c.load * (1 - Math.exp(-h * e.wind / 110));
  unload += c.load * (1 - Math.exp(-h * 0.006));
  if (T > -2.5) unload += c.load * (1 - Math.exp(-h * 0.05 * (T + 2.5)));
  if (e.rain > 0) unload += c.load * (1 - Math.exp(-h * 0.35 * Math.min(3, e.rain / h)));
  const sub = T < 0 ? 0.025 * h * (1 - e.cloud) * (1 + e.wind / 30) : 0;
  const tot = Math.min(c.load, melt + unload + sub);
  const scale = melt + unload + sub > 0 ? tot / (melt + unload + sub) : 0;
  c.load -= tot; c.drop += unload * scale;
  c.rime = Math.min(c.rime, c.load);
  if (c.load < 0.02) c.load = 0;
  return { through: e.snow - inter, unload: unload * scale };
}

const GROUND = { ddf: 3.4, rad: 3.6, basal: 0.35, soilTau: 110, contact: 0.7 };
const BAND = { ddf: 3.2, rad: 2.6, basal: 0.35, soilTau: 110, contact: 0.7 };
const ROOF = { ddf: 4.6, rad: 5.0, basal: 3.2, soilTau: 3, contact: 1.5, scour: 22, catch: 0.72 }; // toit pentu, chauffé, balayé par le vent
const RAIL = { ddf: 4.6, rad: 3.4, basal: 0, soilTau: 3, contact: 1.2, scour: 15, maxDepth: 26, catch: 0.9 };

export class World {
  constructor(seed, startMs, spinupDays = SPINUP_DAYS) {
    this.seed = seed;
    this.t = startMs / H - spinupDays * 24;
    this.atm = new Atmosphere(seed, this.t);
    this.rs = new RNG((seed * 2654435761) >>> 0);
    this.bands = BANDS.map(z => ({ z, g: newPack(), c: newCanopy() }));
    this.meadow = newPack(); this.roof = newPack(); this.ownRoof = newPack(); this.rail = newPack();
    this.trees = newCanopy();
    this.road = { snow: 0, slush: 0, water: 0, ice: 0, salt: 0, wear: 1, packed: 0, banks: 0, T: 5, pending: 0, plowReq: false, plowReqT: 0, lastPlow: -99, plows: 0, passes: 0 };
    this.ice = { roof: 0, own: 0 };
    this.ring = []; this.hourKey = -1;
    this.hourly = []; this.daily = []; this.dayAcc = null;
    this.events = [];
    this.lastEnv = null;
    this.months = {};
    this.advance(spinupDays * 24, false);
    this.events.length = 0;
  }
  get ms() { return this.t * H; }
  snowCover01() { return clamp(this.meadow.depth / 5, 0, 1); }

  // ---- état instantané de l'atmosphère au temps tH ----
  env(tH) {
    this.atm.ensure(tH + 24 * 7);
    const a = this.atm.at(tH), ms = tH * H;
    const sun = sunPos(ms, LAT, LON);
    const sh = diurnal(sun.solar, sun.sunrise);
    const elDeg = sun.el / D2R;
    const night = clamp((2 - elDeg) / 8, 0, 1);
    const calm = clamp(1 - a.wind / 30, 0, 1);
    const cov = clamp(this.meadow.depth / 10, 0, 1), covV = clamp(this.bands[0].g.depth / 10, 0, 1);
    const rad = (1 - a.cloud) * calm * night;
    const evap = a.P > 0 ? -Math.min(1.4, 0.8 * Math.sqrt(a.P)) : 0;
    const T1080 = a.Tm + a.amp / 2 * sh - 2.6 * rad * cov + evap;
    const T700 = a.Tm700 + a.amp700 / 2 * sh - 3.2 * rad * covV + evap;
    const lapse = (climT(ms, 1100) - climT(ms, 700)) / 400;
    const Tz = z => (z <= 1080 ? T700 + (T1080 - T700) * (z - 700) / 380 : T1080 + lapse * (z - 1080));
    const inCloud = a.base < 1095;
    let sunAbs = Math.max(0, Math.sin(sun.el)) * (1 - 0.8 * a.cloud) * (inCloud ? 0.35 : 1);
    const pr = climP(ms, 1080);
    const Pz = z => a.P * climP(ms, z) / pr;
    return { a, ms, tH, sun, T1080, T700, Tz, Pz, inCloud, sunAbs, night, cloud: a.cloud, wind: a.wind, P: a.P };
  }
  mean24(i) {
    if (!this.ring.length) return 5;
    let s = 0; for (const r of this.ring) s += r[i]; return s / this.ring.length;
  }

  // ---- avance du temps (heures de jeu) ----
  advance(dtH, visual = true) {
    let rem = dtH;
    while (rem > 1e-9) { const h = Math.min(0.25, rem); this._sub(h, visual); rem -= h; }
    this.atm.prune(this.t - 30);
  }
  _sub(h, visual) {
    const E = this.env(this.t + h / 2);
    this.lastEnv = E;
    const nb = this.bands.length;
    // --- bandes d'altitude ---
    for (let i = 0; i < nb; i++) {
      const b = this.bands[i], T = E.Tz(b.z), P = E.Pz(b.z) * h;
      const sf = snowFraction(T, this.mean24(i), E.P);
      const e = { T, snow: P * sf, rain: P * (1 - sf), wind: E.wind, sunAbs: E.sunAbs, cloud: E.cloud, inCloud: E.a.base < b.z + 15 };
      canopyStep(b.c, h, e);
      packStep(b.g, h, e, BAND);
    }
    // --- environs du chalet (1070 m) ---
    const T = E.Tz(1070), P = E.Pz(1070) * h, m24 = this.mean24(nb);
    const sf = snowFraction(T, m24, E.P);
    const e = { T, snow: P * sf, rain: P * (1 - sf), wind: E.wind, sunAbs: E.sunAbs, cloud: E.cloud, inCloud: E.inCloud };
    this.sf = sf; this.Tloc = T;
    const fr = e.rain > 0 && T > -0.5 && T < 2.5 && this.meadow.soilT < -1 && m24 < -2.5;
    this.freezingRain = fr;
    packStep(this.meadow, h, e, GROUND);
    const heated = T < 16 ? 1 : 0;
    const roofMelt = packStep(this.roof, h, e, { ...ROOF, basal: ROOF.basal * heated });
    const ownMelt = packStep(this.ownRoof, h, e, { ...ROOF, basal: ROOF.basal * 0.8 * heated });
    packStep(this.rail, h, { ...e, sunAbs: e.sunAbs * 0.8 }, RAIL);
    const tr = canopyStep(this.trees, h, fr ? { ...e, snow: e.snow + e.rain * 0.4 } : e);
    // glissements de neige des toits
    for (const [key, pk] of [['roof', this.roof], ['own', this.ownRoof]]) {
      if (pk.depth > 7 && (T > -0.5 || pk.melt > 0.06)) {
        const prob = (0.01 + 0.07 * clamp((pk.depth - 7) / 35, 0, 1)) * (T > 0 ? 1.5 : 0.6) * h;
        if (this.rs.next() < prob) {
          const f = this.rs.uni(0.35, 0.95);
          const amount = pk.depth * f;
          pk.swe *= 1 - f; pk.depth *= 1 - f;
          if (visual) this.events.push({ type: 'slide', which: key, amount });
        }
      }
    }
    // stalactites de glace (fonte sur le toit chauffé + regel au bord)
    for (const [k, pk, mm] of [['roof', this.roof, roofMelt], ['own', this.ownRoof, ownMelt]]) {
      const rate = mm / h;
      if (pk.swe > 2 && rate > 0 && T < -0.3) this.ice[k] = Math.min(75, this.ice[k] + 9 * rate * h * clamp(-T / 3, 0.25, 1));
      if (T > 0.5) {
        const before = this.ice[k];
        this.ice[k] = Math.max(0, this.ice[k] - (0.22 * T + E.sunAbs * 1.4) * h);
        if (visual && before > 15 && this.rs.next() < 0.04 * h * T) { this.events.push({ type: 'icicle', which: k }); this.ice[k] *= 0.6; }
      }
    }
    if (visual && tr.unload > 0) this.events.push({ type: 'treeDrop', amount: tr.unload });
    this._road(h, E, e, visual);
    // --- comptabilité horaire / journalière ---
    this.t += h;
    const hk = Math.floor(this.t + 1e-6);
    if (hk !== this.hourKey) {
      this.hourKey = hk;
      const row = []; for (let i = 0; i < nb; i++) row.push(E.Tz(this.bands[i].z)); row.push(T);
      this.ring.push(row); if (this.ring.length > 24) this.ring.shift();
    }
    this._stats(h, E, T, P, sf);
  }

  _road(h, E, e, visual) {
    const R = this.road, T = e.T, sunA = E.sunAbs;
    const cover = clamp(R.snow / 2, 0, 1);
    R.T += (T + sunA * 9 * (1 - cover) + (E.night > 0.5 ? -0.6 : 0) - R.T) * (1 - Math.exp(-h / 2.5));
    const eff = () => R.salt * clamp((R.T + 9) / 9, 0, 1); // le sel n'agit plus sous -9 °C environ
    if (e.snow > 0) {
      const cm = e.snow / rhoNew(T) * 100;
      const contact = clamp(R.T / 2.5, 0, 1) * (R.snow < 1 ? 1 : 0.3);
      const m = cm * Math.max(contact, Math.min(0.9, eff() * 1.1));
      R.snow += cm - m; R.slush += m * 0.5;
      R.wear *= Math.exp(-cm * 0.55); R.packed *= Math.exp(-cm * 0.08);
      R.salt = Math.max(0, R.salt - e.snow * 0.012);
    }
    if (e.rain > 0) {
      R.water += e.rain;
      if (R.T < 0 && eff() < 0.2) R.ice = Math.min(1, R.ice + e.rain * 0.5 * clamp(-R.T / 2, 0, 1) + (this.freezingRain ? e.rain * 0.4 : 0));
      R.salt = Math.max(0, R.salt - e.rain * 0.025);
      R.snow -= Math.min(R.snow, e.rain * (T > 0 ? 0.25 + T * 0.1 : 0.05));
    }
    if (R.snow > 0) { const m = Math.min(R.snow, (eff() * 0.9 + Math.max(0, R.T) * 0.13) * h); R.snow -= m; R.slush += m * 0.45; R.water += m * 0.3; }
    if (R.slush > 0) { const m = Math.min(R.slush, (Math.max(0, R.T) * 0.2 + eff() * 0.4 + 0.05) * h); R.slush -= m; R.water += m * 0.5; }
    if (R.T < -1 && eff() < 0.15 && R.slush > 0.2) { const f = Math.min(R.slush, 0.3 * h); R.slush -= f; R.ice = Math.min(1, R.ice + f * 0.25); R.packed = Math.min(1, R.packed + 0.1 * h); }
    if (R.packed > 0 && (R.T > 0 || eff() > 0.2)) R.packed = Math.max(0, R.packed - (Math.max(0, R.T) * 0.07 + eff() * 0.3) * h);
    if (R.snow < 0.05 && R.T > 0.5) R.packed = Math.max(0, R.packed - 0.2 * h);
    R.water = Math.min(1.5, R.water);
    R.water = Math.max(0, R.water - h * (0.05 + 0.3 * sunA + E.wind / 400) * (R.T > 0 ? 1 : 0.25));
    if (R.T < -0.3 && eff() < 0.15 && R.water > 0.02 && R.snow < 0.5) { const f = Math.min(R.water, 0.4 * h); R.water -= f; R.ice = Math.min(1, R.ice + f * 0.8); }
    if (R.ice > 0 && (R.T > 0.3 || eff() > 0.2)) { const m = Math.min(R.ice, (Math.max(0, R.T) * 0.3 + eff() * 1.2) * h); R.ice -= m; R.water += m * 0.5; }
    R.salt *= Math.exp(-h / 30); // le sel agit 1 à 2 jours
    if (R.salt < 0.01) R.salt = 0;
    if (R.banks > 0) R.banks = Math.max(0, R.banks - h * (Math.max(0, T) * 0.06 + sunA * 0.05 + (e.rain > 0 ? 0.08 : 0)));
    // trafic
    R.pending += trafficRate(this.t * H) * h;
    if (!visual || R.pending > 40) this.carsPassed();
    // déneigeuse : passe quand la route se couvre (surtout de jour, la nuit si fortes chutes)
    const lh = legalDate(this.t * H).getUTCHours();
    const active = (lh >= 4 && lh < 21) || R.snow > 6;
    const need = R.snow > 2.5 || R.slush > 3 || ((R.ice > 0.3 || R.packed > 0.6) && eff() < 0.2 && T > -12);
    if (need && active && this.t - R.lastPlow > 1.5 && !R.plowReq) { R.plowReq = true; R.plowReqT = this.t; }
    if (R.plowReq && (!visual || this.t - R.plowReqT > 3)) this.plowPassed();
  }
  carsPassed() {
    const R = this.road, n = R.pending; R.pending = 0;
    if (n <= 0) return;
    const k = 1 - Math.exp(-n * 0.07);
    const eff = R.salt * clamp((R.T + 9) / 9, 0, 1);
    const warm = clamp((R.T + 1.5) / 3, 0, 1);
    if (R.snow > 0.15) {
      const ability = clamp(Math.max(warm, eff * 1.5) * clamp(4 / R.snow, 0.25, 1), 0.06, 1);
      R.wear += (1 - R.wear) * k * ability;
      R.packed += (1 - R.packed) * k * (1 - ability) * 0.8;
      R.snow -= R.snow * k * 0.06;
      R.slush *= 1 - k * 0.15;
    } else R.wear += (1 - R.wear) * k;
    R.passes += n;
  }
  plowPassed() {
    const R = this.road, T = this.Tloc ?? 0;
    R.banks = Math.min(90, R.banks + R.snow * 0.6 + R.slush * 0.35);
    R.snow *= 0.06; R.slush *= 0.2; R.packed *= 0.65; R.ice *= 0.6;
    R.wear = Math.max(R.wear, 0.5);
    R.salt = T > -12 ? 1 : 0.3;
    R.plowReq = false; R.lastPlow = this.t; R.plows++;
  }

  _stats(h, E, T, P, sf) {
    const ld = legalDate(this.t * H);
    const dayKey = ld.getUTCFullYear() * 10000 + ld.getUTCMonth() * 100 + ld.getUTCDate();
    if (!this.dayAcc || this.dayAcc.key !== dayKey) {
      if (this.dayAcc) {
        const d = this.dayAcc; d.Tmean = d.Ts / d.n; d.T700 = d.T7 / d.n;
        delete d.Ts; delete d.T7;
        this.daily.push(d); if (this.daily.length > 400) this.daily.shift();
        const mk = d.y * 12 + d.m;
        const M = this.months[mk] || (this.months[mk] = { y: d.y, m: d.m, days: 0, Tsum: 0, T7sum: 0, P: 0, snowCm: 0, nsnow: 0 });
        M.days++; M.Tsum += d.Tmean; M.T7sum += d.T700; M.P += d.rain + d.snowMM; M.snowCm += d.snowCm; if (d.snowCm >= 1) M.nsnow++;
      }
      this.dayAcc = { key: dayKey, y: ld.getUTCFullYear(), m: ld.getUTCMonth(), d: ld.getUTCDate(), t: this.t, Tmin: 99, Tmax: -99, Ts: 0, T7: 0, n: 0, rain: 0, snowMM: 0, snowCm: 0, depth: 0, reg: E.a.reg, normal: climT(this.t * H, 1080) };
    }
    const d = this.dayAcc;
    d.Tmin = Math.min(d.Tmin, T); d.Tmax = Math.max(d.Tmax, T);
    d.Ts += T * h; d.T7 += E.T700 * h; d.n += h;
    d.rain += P * (1 - sf); d.snowMM += P * sf; d.snowCm += P * sf / rhoNew(T) * 100;
    d.depth = Math.max(d.depth, this.meadow.depth); d.reg = E.a.reg;
    const hk = Math.floor(this.t + 1e-6);
    const last = this.hourly[this.hourly.length - 1];
    if (!last || last.k !== hk) {
      this.hourly.push({ k: hk, t: this.t, T, T7: E.T700, P: 0, sf, depth: this.meadow.depth });
      if (this.hourly.length > 24 * 32) this.hourly.shift();
    }
    const cur = this.hourly[this.hourly.length - 1];
    cur.P += P; cur.depth = this.meadow.depth;
  }

  // ---- prévisions (modèle imparfait : erreur croissante avec l'échéance) ----
  forecast(days = 5) {
    const out = [];
    const ld = legalDate(this.t * H);
    const off = (this.t * H - ld.getTime()) + (ld.getTime() - Date.UTC(ld.getUTCFullYear(), ld.getUTCMonth(), ld.getUTCDate()));
    const day0 = this.t - off / H;
    const fr = new RNG(((Math.floor(this.t / 6) * 7919) ^ this.seed) >>> 0);
    for (let k = 1; k <= days; k++) {
      const t0 = day0 + k * 24;
      this.atm.ensure(t0 + 30);
      let tmin = 99, tmax = -99, P = 0, snow = 0, cloud = 0, wind = 0, n = 0;
      const regs = {};
      const err = fr.normal() * 0.6 * k, perr = Math.exp(fr.normal() * 0.18 * k);
      for (let hh = 0; hh < 24; hh += 1) {
        const a = this.atm.at(t0 + hh), ms = (t0 + hh) * H, s = sunPos(ms, LAT, LON);
        const T = a.Tm + a.amp / 2 * diurnal(s.solar, s.sunrise) + err - (a.P > 0 ? 0.8 * Math.sqrt(a.P) : 0);
        tmin = Math.min(tmin, T); tmax = Math.max(tmax, T);
        const p = a.P * perr; P += p;
        if (T < 1.2) snow += p / rhoNew(T) * 100;
        cloud += a.cloud; wind = Math.max(wind, a.wind); n++;
        regs[a.reg] = (regs[a.reg] || 0) + 1;
      }
      const d = legalDate((t0 + 12) * H);
      out.push({ date: d, tmin, tmax, P, snow, cloud: cloud / n, wind, reg: Object.entries(regs).sort((a, b) => b[1] - a[1])[0][0] });
    }
    return out;
  }
}

// voitures par heure sur la route du col selon l'heure (plus le week-end d'hiver : skieurs)
export function trafficRate(ms) {
  const ld = legalDate(ms), h = ld.getUTCHours(), wd = ld.getUTCDay();
  const base = [1, .6, .4, .4, .8, 3, 9, 20, 17, 12, 11, 12, 14, 12, 12, 13, 16, 21, 18, 12, 8, 6, 4, 2][h];
  const we = (wd === 0 || wd === 6) && h > 7 && h < 19 ? 1.5 : 1;
  return base * we;
}

export function precipInfo(P, sf, T, reg, conv, fr) {
  if (P < 0.05) return null;
  const lvl = P < 0.5 ? 'faible' : P < 2 ? 'modérée' : P < 5 ? 'forte' : 'très forte';
  if (conv > 0.15) return { type: sf > 0.5 ? 'snow' : 'rain', label: 'Orage', lvl };
  if (sf >= 0.85) {
    const show = reg === 'TRAINE';
    if (T > 0.3) return { type: 'snow', label: show ? 'Averses de neige mouillée' : 'Neige mouillée', lvl };
    if (T < -6) return { type: 'snow', label: 'Neige poudreuse', lvl };
    return { type: 'snow', label: show ? 'Averses de neige' : 'Neige', lvl };
  }
  if (sf > 0.15) return { type: 'mix', label: reg === 'TRAINE' ? 'Averses de grésil' : 'Pluie et neige mêlées', lvl };
  if (fr) return { type: 'rain', label: 'Pluie verglaçante', lvl };
  if (P < 0.3 && reg !== 'ORAGE') return { type: 'rain', label: 'Bruine', lvl };
  return { type: 'rain', label: reg === 'TRAINE' || reg === 'ORAGE' ? 'Averses' : 'Pluie', lvl };
}
export { REGIME_INFO };
