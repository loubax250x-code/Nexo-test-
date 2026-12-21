// Vérifie le climat simulé sur de nombreuses années et propose les corrections de calibration.
// Usage : node tools/calibrate.js [années] [graine]
import { World } from '../js/world.js';
import { climT, climP, CAL, MONTHS } from '../js/climate.js';
const years = +process.argv[2] || 40, seed = +process.argv[3] || 1234;
const H = 3600000;
const start = Date.UTC(2001, 0, 1);
const w = new World(seed, start, 60);
const acc = Array.from({ length: 12 }, () => ({ T: 0, T7: 0, n: 0, P: 0, Pn: 0, cT: 0, cT7: 0, snowDays: 0, depthDays: 0, days: 0, snowCm: 0, maxDay: 0 }));
const regCount = {}; let lastReg = null; const regEvents = {};
const winterRedoux = [], winterCold = [];
for (let d = 0; d < years * 365; d++) {
  let maxDepth = 0, snowCm = 0;
  for (let hh = 0; hh < 24; hh++) {
    w.advance(1, false);
    const E = w.lastEnv, ms = w.t * H, m = new Date(ms).getUTCMonth();
    const A = acc[m];
    A.T += E.T1080; A.T7 += E.T700; A.n++; A.cT += climT(ms, 1080); A.cT7 += climT(ms, 700);
    A.P += E.P; A.Pn += climP(ms, 1080) / 24;
    regCount[E.a.reg] = (regCount[E.a.reg] || 0) + 1;
    if (E.a.reg !== lastReg) { regEvents[E.a.reg] = (regEvents[E.a.reg] || 0) + 1; lastReg = E.a.reg; }
    maxDepth = Math.max(maxDepth, w.meadow.depth);
  }
  const m = new Date(w.t * H - 12 * H).getUTCMonth();
  const dd = w.daily[w.daily.length - 1];
  acc[m].days++; if (maxDepth >= 1) acc[m].depthDays++;
  if (dd) { acc[m].snowCm += dd.snowCm; if (dd.snowCm >= 1) acc[m].snowDays++; acc[m].maxDay = Math.max(acc[m].maxDay, dd.snowCm); }
}
console.log('mois       T1080 sim/norm   T700 sim/norm    P sim/norm (mm)  j.neige  j.sol>=1cm  neige fraîche cm/mois  max/jour');
const sugT = [], sugT7 = [], sugP = [];
for (let m = 0; m < 12; m++) {
  const A = acc[m], yrs = A.days / (A.days ? (A.days / years) : 1);
  const T = A.T / A.n, cT = A.cT / A.n, T7 = A.T7 / A.n, cT7 = A.cT7 / A.n;
  const P = A.P / years, Pn = A.Pn / years;
  console.log(MONTHS[m].padEnd(10), T.toFixed(2).padStart(6), cT.toFixed(2).padStart(6), ' ', T7.toFixed(2).padStart(6), cT7.toFixed(2).padStart(6), ' ', P.toFixed(0).padStart(5), Pn.toFixed(0).padStart(5), '   ', (A.snowDays / years).toFixed(1).padStart(5), (A.depthDays / years).toFixed(1).padStart(8), (A.snowCm / years).toFixed(0).padStart(12), A.maxDay.toFixed(0).padStart(10));
  sugT.push(+(CAL.t1080[m] + (cT - T)).toFixed(2)); sugT7.push(+(CAL.t700[m] + (cT7 - T7)).toFixed(2)); sugP.push(+(CAL.p[m] * Pn / P).toFixed(3));
}
const tot = Object.values(regCount).reduce((a, b) => a + b, 0);
console.log('régimes (temps %, épisodes/an):', Object.entries(regCount).map(([k, v]) => `${k} ${(100 * v / tot).toFixed(0)}% ${(regEvents[k] / years).toFixed(1)}`).join(' | '));
console.log('suggestion CAL.t1080 =', JSON.stringify(sugT));
console.log('suggestion CAL.t700  =', JSON.stringify(sugT7));
console.log('suggestion CAL.p     =', JSON.stringify(sugP));
