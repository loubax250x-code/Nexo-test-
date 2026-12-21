// Panneaux d'information sous la webcam.
import { climT, climP, MONTHS, BANDS, legalDate, daysInMonth, T1100, T700, P1100 } from './climate.js';
import { precipInfo, REGIME_INFO, snowFraction, rhoNew } from './world.js';
import { clamp } from './rng.js';

const $ = id => document.getElementById(id);
const f1 = v => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',').replace('-', '−');
const f0 = v => String(Math.round(v)).replace('-', '−');
const JOURS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
const dirName = d => DIRS[Math.round(((d % 360) + 360) % 360 / 22.5) % 16];

function sky(cloud, P, sf, night, conv) {
  if (conv > 0.15) return 'Orage';
  if (P > 0.05) return null;
  if (cloud < 0.15) return night ? 'Nuit étoilée' : 'Ciel bleu';
  if (cloud < 0.4) return night ? 'Quelques nuages' : 'Soleil et quelques nuages';
  if (cloud < 0.7) return 'Ciel voilé à nuageux';
  if (cloud < 0.9) return 'Très nuageux';
  return 'Ciel gris, couvert';
}
function roadState(R, T) {
  if (R.snow > 3) return R.wear > 0.5 ? 'Enneigée, traces de roues' : 'Enneigée';
  if (R.snow > 0.6) return R.wear > 0.5 ? 'Neige tassée par endroits' : 'Pellicule de neige';
  if (R.ice > 0.3) return 'Verglas';
  if (R.slush > 0.6) return 'Neige fondue (gadoue)';
  if (R.packed > 0.4 && R.snow > 0.15) return 'Plaques de neige tassée';
  if (R.water > 0.25) return 'Mouillée';
  if (R.salt > 0.2) return 'Sèche, traces de sel';
  return 'Sèche';
}
const icon = (reg, cloud, P, snow, conv) => {
  if (conv > 0.1 || reg === 'ORAGE' && P > 2) return '⛈';
  if (P > 0.4) return snow ? '❄' : '☂';
  if (cloud > 0.75) return '☁';
  if (cloud > 0.35) return '⛅';
  return '☀';
};

export class HUD {
  constructor() {
    this.chart = $('chart');
    this.lastF = -1; this.fc = null;
  }
  update(world, U, st) {
    const E = world.lastEnv, a = E.a, ms = world.t * 3600000;
    const T = E.T1080, T7 = E.T700, sf = world.sf ?? 0;
    const night = U._.darkOut > 0.5;
    const pi = precipInfo(a.P, sf, world.Tloc, a.reg, a.conv, world.freezingRain);
    $('nowT').textContent = f1(T) + ' °C';
    $('nowT7').textContent = f1(T7) + ' °C';
    const wc = a.wind > 5 && T < 10 ? 13.12 + 0.6215 * T - 11.37 * Math.pow(a.wind, 0.16) + 0.3965 * T * Math.pow(a.wind, 0.16) : T;
    $('nowFeel').textContent = f0(wc) + ' °C';
    $('nowCond').textContent = pi ? `${pi.label} ${pi.lvl}` : sky(a.cloud, a.P, sf, night, a.conv);
    $('nowRate').textContent = a.P > 0.05 ? `${f1(a.P)} mm/h` + (sf > 0.5 ? ` · ≈ ${f1(a.P / rhoNew(T) * 100)} cm/h` : '') : '—';
    $('nowWind').textContent = `${f0(a.wind)} km/h ${dirName(a.wdir)}` + (a.wind > 35 ? ` (rafales ${f0(a.wind * 1.55)})` : '');
    $('nowCloud').textContent = `${f0(a.cloud * 100)} %` + (E.inCloud ? ' · dans le brouillard' : a.fog > 0.3 && a.fogTop > 0 ? ` · mer de nuages vers ${f0(a.fogTop / 10) * 10} m` : '');
    $('nowVis').textContent = U._.vis > 20000 ? '> 20 km' : U._.vis > 1000 ? `${f1(U._.vis / 1000)} km` : `${f0(U._.vis / 10) * 10} m`;
    // limite pluie-neige et isotherme 0 °C
    let iso = null, lim = null;
    for (let z = 650; z <= 1600; z += 10) { if (iso === null && E.Tz(z) <= 0) iso = z; }
    const m24 = world.mean24(world.bands.length);
    for (let z = 650; z <= 1600; z += 10) { if (lim === null && snowFraction(E.Tz(z), m24 + (E.Tz(z) - T), Math.max(a.P, 0.5)) > 0.5) lim = z; }
    $('iso0').textContent = iso === null ? '> 1600 m' : iso <= 650 ? 'sous 650 m' : `${iso} m`;
    $('limSnow').textContent = lim === null ? '> 1600 m' : lim <= 650 ? 'sous 650 m' : `${lim} m`;
    // neige
    $('snowGround').textContent = `${f0(world.meadow.depth)} cm`;
    const fresh24 = world.hourly.slice(-24).reduce((s, h) => s + h.P * h.sf / rhoNew(-2) * 100, 0);
    $('snowFresh').textContent = `${f0(fresh24)} cm`;
    $('snowRoof').textContent = `${f0(world.roof.depth)} cm`;
    $('snowTrees').textContent = world.trees.load > 0.2 ? `${f0(clamp(world.trees.load / 9, 0, 1) * 100)} %` + (world.trees.rime > 0.5 ? ' (givre)' : '') : 'aucune';
    $('snowRail').textContent = `${f0(world.rail.depth)} cm`;
    $('snowValley').textContent = `${f0(world.bands[0].g.depth)} cm`;
    $('snowTop').textContent = `${f0(world.bands[9].g.depth)} cm`;
    $('ice').textContent = world.ice.roof > 1 ? `${f0(world.ice.roof)} cm` : 'aucune';
    // route
    const R = world.road;
    $('roadState').textContent = roadState(R, T);
    $('roadSnow').textContent = `${f1(R.snow)} cm`;
    $('roadSalt').textContent = R.salt > 0.02 ? `${f0(R.salt * 100)} % (encore ≈ ${f0(Math.max(0, Math.log(R.salt / 0.05) * 30))} h)` : 'aucun';
    $('roadPlow').textContent = R.plowReq ? 'en route…' : R.lastPlow > -90 ? `il y a ${f0(world.t - R.lastPlow)} h` : '—';
    $('roadT').textContent = f1(R.T) + ' °C';
    // situation
    const info = REGIME_INFO[a.reg];
    $('regName').textContent = info.name;
    $('regDesc').textContent = info.desc;
    const nrm = climT(ms, 1080);
    const dmean = world.dayAcc ? world.dayAcc.Ts / Math.max(world.dayAcc.n, 0.01) : T;
    $('normal').textContent = f1(nrm) + ' °C';
    const an = a.Tm - nrm;
    $('anom').textContent = (an >= 0 ? '+' : '') + f1(an) + ' °C';
    $('anom').className = an > 1.5 ? 'warm' : an < -1.5 ? 'cold' : '';
    const prev = world.daily.length ? world.daily[world.daily.length - 1] : null;
    $('trend').textContent = prev ? `${(dmean - prev.Tmean >= 0 ? '+' : '')}${f1(dmean - prev.Tmean)} °C` : '—';
    // prévisions
    const key = Math.floor(world.t / 6);
    if (key !== this.lastF) { this.lastF = key; this.fc = world.forecast(5); this._forecast(); }
    // profil altitude
    this._profile(world, E);
    this._month(world, ms);
    if (!this._chartT || performance.now() - this._chartT > 1000) { this._chartT = performance.now(); this._drawChart(world); }
  }
  _forecast() {
    $('fc').innerHTML = this.fc.map(d => {
      const snow = d.snow >= 1;
      const reg = REGIME_INFO[d.reg].name;
      return `<div class="fday"><b>${JOURS[d.date.getUTCDay()]} ${d.date.getUTCDate()}</b><span class="ic">${icon(d.reg, d.cloud, d.P / 24, snow)}</span>
      <span><span class="cold">${f0(d.tmin)}°</span> / <span class="warm">${f0(d.tmax)}°</span></span>
      <span class="small">${d.P >= 1 ? (snow ? `${f0(d.snow)} cm neige` : `${f0(d.P)} mm`) : 'sec'}</span><span class="small mute">${reg}</span></div>`;
    }).join('');
  }
  _profile(world, E) {
    const rows = [...world.bands].reverse().map(b => {
      const d = b.g.depth, t = E.Tz(b.z);
      return `<div class="prow"><span>${b.z} m</span><span class="bar"><i style="width:${clamp(d / 80, 0, 1) * 100}%"></i></span><span>${f0(d)} cm</span><span class="${t < 0 ? 'cold' : 'warm'}">${f1(t)}°</span></div>`;
    }).join('');
    $('profile').innerHTML = rows;
  }
  _month(world, ms) {
    const ld = legalDate(ms), y = ld.getUTCFullYear(), m = ld.getUTCMonth();
    const days = world.daily.filter(d => d.y === y && d.m === m);
    const cur = world.dayAcc && world.dayAcc.m === m ? [world.dayAcc] : [];
    const n = days.length;
    $('mName').textContent = MONTHS[m] + ' ' + y;
    if (!n) { $('mT').textContent = '—'; $('mP').textContent = '—'; $('mS').textContent = '—'; return; }
    const Tm = days.reduce((s, d) => s + d.Tmean, 0) / n;
    const Tn = days.reduce((s, d) => s + d.normal, 0) / n;
    const P = days.reduce((s, d) => s + d.rain + d.snowMM, 0);
    let Pn = 0; for (const d of days) Pn += climP(d.t * 3600000, 1080);
    const S = days.reduce((s, d) => s + d.snowCm, 0);
    $('mT').innerHTML = `${f1(Tm)} °C <span class="mute">(normale ${f1(Tn)} °C)</span>`;
    $('mP').innerHTML = `${f0(P)} mm <span class="mute">(normale ${f0(Pn)} mm sur ${n} j)</span>`;
    $('mS').textContent = `${f0(S)} cm · ${days.filter(d => d.snowCm >= 1).length} j de neige`;
  }
  _drawChart(world) {
    const c = this.chart; if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const Wc = c.clientWidth, Hc = c.clientHeight;
    if (c.width !== Wc * dpr) { c.width = Wc * dpr; c.height = Hc * dpr; }
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, Wc, Hc);
    const days = world.daily.slice(-30);
    if (!days.length) return;
    const n = 30, bw = (Wc - 34) / n, x0 = 30;
    const tH = Hc * 0.62, pTop = tH + 14, pH = Hc - pTop - 4;
    let tmin = Math.min(...days.map(d => Math.min(d.Tmin, d.normal - 4)), -5), tmax = Math.max(...days.map(d => d.Tmax), 10);
    tmin = Math.floor(tmin / 5) * 5; tmax = Math.ceil(tmax / 5) * 5;
    const ty = v => 6 + (1 - (v - tmin) / (tmax - tmin)) * (tH - 12);
    g.font = '11px Barlow, sans-serif'; g.fillStyle = 'rgba(200,215,205,0.6)'; g.textAlign = 'right';
    for (let v = tmin; v <= tmax; v += 5) {
      g.strokeStyle = v === 0 ? 'rgba(124,196,255,0.55)' : 'rgba(255,255,255,0.07)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(x0, ty(v)); g.lineTo(Wc - 4, ty(v)); g.stroke();
      g.fillText(String(v).replace('-', '−') + '°', x0 - 4, ty(v) + 4);
    }
    const off = n - days.length;
    // normale
    g.strokeStyle = 'rgba(255,255,255,0.45)'; g.setLineDash([3, 3]); g.beginPath();
    days.forEach((d, i) => { const x = x0 + (i + off + 0.5) * bw; i ? g.lineTo(x, ty(d.normal)) : g.moveTo(x, ty(d.normal)); });
    g.stroke(); g.setLineDash([]);
    days.forEach((d, i) => {
      const x = x0 + (i + off) * bw;
      const gr = g.createLinearGradient(0, ty(d.Tmax), 0, ty(d.Tmin));
      gr.addColorStop(0, '#ff8a5c'); gr.addColorStop(1, '#7cc4ff');
      g.fillStyle = gr; g.fillRect(x + bw * 0.2, ty(d.Tmax), bw * 0.6, Math.max(2, ty(d.Tmin) - ty(d.Tmax)));
    });
    // précipitations et hauteur de neige
    const pmax = Math.max(30, ...days.map(d => d.rain + d.snowMM));
    const dmax = Math.max(20, ...days.map(d => d.depth));
    g.fillStyle = 'rgba(124,196,255,0.10)';
    g.beginPath(); g.moveTo(x0 + (off + 0.5) * bw, Hc - 4);
    days.forEach((d, i) => g.lineTo(x0 + (i + off + 0.5) * bw, Hc - 4 - d.depth / dmax * pH));
    g.lineTo(x0 + (days.length - 1 + off + 0.5) * bw, Hc - 4); g.fill();
    days.forEach((d, i) => {
      const x = x0 + (i + off) * bw;
      const hr = d.rain / pmax * pH, hs = d.snowMM / pmax * pH;
      g.fillStyle = '#3b8fd9'; g.fillRect(x + bw * 0.2, Hc - 4 - hr, bw * 0.6, hr);
      g.fillStyle = '#eef6ff'; g.fillRect(x + bw * 0.2, Hc - 4 - hr - hs, bw * 0.6, hs);
    });
    g.fillStyle = 'rgba(200,215,205,0.7)'; g.textAlign = 'left';
    g.fillText(`précip. (max ${Math.round(pmax)} mm/j) · zone bleutée : neige au sol (max ${Math.round(dmax)} cm)`, x0, pTop - 2);
  }
}
