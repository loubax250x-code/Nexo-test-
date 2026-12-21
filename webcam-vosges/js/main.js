// Boucle principale : temps de jeu, simulation, rendu.
import { World } from './world.js';
import { Renderer } from './gl.js';
import { computeUniforms } from './lighting.js';
import { Overlay } from './overlay.js';
import { Traffic } from './traffic.js';
import { HUD } from './hud.js';
import { makeFir } from './sprites.js';
import { NEAR_TREES, project, CAM } from './scene.js';
import { DT } from './atmosphere.js';
import { clamp } from './rng.js';

const $ = id => document.getElementById(id);
// vitesses : 1 jour = 24 s (×1), 5 s (×2), 1 s (×4)  → heures de jeu par seconde réelle
const SPEEDS = { 0: 0, 1: 1, 2: 24 / 5, 4: 24 };
const q = new URLSearchParams(location.search);
// définition interne : 1280×720 par défaut, 1600×900 quand l'image est affichée en grand
let QUAL = 1, GW = 1280, GH = 720;
function pickQuality() {
  const px = ($('gl').clientWidth || 1280) * (window.devicePixelRatio || 1);
  QUAL = q.get('q') ? clamp(+q.get('q'), 0.4, 1.5) : px > 1500 ? 1.25 : 1;
  GW = Math.round(1280 * QUAL / 2) * 2; GH = Math.round(720 * QUAL / 2) * 2;
}
const TEST = q.has('test');

const st = { speed: 1, real: 0, frame: 0, wet: 0, drift: [0, 0], flash: 0 };
let world, renderer, overlay, traffic, hud;
let seed = +(q.get('seed') || 0) || ((Math.random() * 1e9) | 0);
let startMs;

function nowLocalAsUTC() {
  const d = new Date();
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()) - (d.getMonth() > 2 && d.getMonth() < 10 ? 2 : 1) * 3600000;
}

function newWorld(ms, s) {
  seed = s; startMs = ms;
  world = new World(seed, ms);
  world.advance(0.01, false);
  $('seed').textContent = String(seed);
  const gd = new Date(ms); $('month').value = gd.getUTCMonth(); $('year').value = gd.getUTCFullYear();
  if (traffic) { traffic.cars = []; traffic.far = []; traffic.plow = null; }
}

async function boot(saved) {
  const bar = $('loadbar'), msg = $('loadmsg');
  try {
    pickQuality();
    renderer = new Renderer($('gl'), GW, GH);
  } catch (e) {
    msg.textContent = 'Ce navigateur ne permet pas le rendu WebGL 2 nécessaire à la webcam : ' + e.message;
    document.title = 'ERR'; return;
  }
  msg.textContent = 'Calcul du relief, de la forêt et des ombres…';
  for (const p of renderer.precompute()) { bar.style.width = (p * 85).toFixed(0) + '%'; await new Promise(r => requestAnimationFrame(r)); }
  renderer.readDepths();
  msg.textContent = 'Simulation des 100 derniers jours de météo…';
  bar.style.width = '90%';
  await new Promise(r => setTimeout(r, 20));
  const t0 = saved && saved.start ? saved.start : (q.get('d') ? Date.parse(q.get('d')) : nowLocalAsUTC());
  newWorld(t0, saved && saved.seed ? saved.seed : seed);
  if (saved && saved.t > world.t) world.advance(saved.t - world.t, false);
  if (q.get('skip')) world.advance(+q.get('skip'), false);
  if (saved && saved.speed !== undefined) setSpeed(saved.speed);
  // sapins proches
  for (let k = 0; k < 3; k++) { const f = makeFir(31 + k * 17, k); renderer.addSprite('fir' + k, f.color, f.snow); }
  overlay = new Overlay($('ov'), renderer, Math.max(1, QUAL));
  traffic = new Traffic(renderer);
  hud = new HUD();
  bar.style.width = '100%';
  $('loading').classList.add('done');
  if (TEST) { applyTest(); }
  requestAnimationFrame(loop);
}

function applyTest() {
  const v = q.get('snow');
  if (v) { const d = +v; world.meadow.depth = d; world.meadow.swe = d * 2.5; world.bands.forEach(b => { b.g.depth = d * (0.6 + b.z / 2000); b.c.load = 7; }); world.trees.load = 7; world.roof.depth = d * 0.6; world.ownRoof.depth = d * 0.6; world.rail.depth = Math.min(25, d * 0.7); world.road.snow = 2.5; world.road.wear = 0.7; world.road.banks = 25; world.ice.own = +(q.get('ice') || 30); world.ice.roof = 25; }
  if (q.get('speed')) setSpeed(+q.get('speed'));
}

let last = 0, hudT = 0, stepPulse = -1;
const perf = { avg: 0.016, half: false };
function loop(ts) {
  const dt = Math.min(0.1, last ? (ts - last) / 1000 : 0.016);
  last = ts;
  st.real += dt; st.frame++;
  const hps = SPEEDS[st.speed];
  const before = world.atm.t;
  if (hps > 0) world.advance(dt * hps, true);
  if (world.atm.t !== before) { stepPulse = ts; }
  const E = world.lastEnv, a = E.a;
  // surfaces mouillées
  const raining = a.P > 0.05 && (world.sf ?? 0) < 0.6;
  st.wet = raining ? Math.min(1, st.wet + dt * hps / 0.5) : Math.max(0, st.wet - dt * hps / (3 + 6 * a.cloud));
  if (world.meadow.melt > 0.05) st.wet = Math.max(st.wet, 0.4);
  // dérive des nuages (vent)
  const wa = (a.wdir + 180 - CAM.heading) * Math.PI / 180, wv = a.wind / 3.6 * 60 * dt * (0.6 + 0.4 * Math.min(4, Math.max(1, hps)));
  st.drift[0] -= Math.sin(wa) * wv; st.drift[1] -= Math.cos(wa) * wv;
  const U = computeUniforms(world, st);
  overlay.update(dt, world, U._, st);
  if (TEST && q.has('plow') && st.frame === 1) { world.road.plowReq = true; world.road.plowReqT = world.t; }
  traffic.update(dt, world, U._, overlay);
  if (TEST && q.has('plow') && traffic.plow && !traffic.plow.placed) { traffic.plow.placed = true; traffic.plow.s = traffic.mid - traffic.plow.dir * (+q.get('plow') || 25); }
  U.uFlash = st.flash;
  // carte graphique modeste : on ne redessine la scène 3D qu'une image sur deux (la couche 2D reste fluide)
  if (dt < 0.099) perf.avg = perf.avg * 0.97 + dt * 0.03; // (ignore les retours d'onglet en arrière-plan)
  if (st.frame > 90 && perf.avg > 0.04) perf.half = true;
  const drawGL = !perf.half || st.frame % 2 === 0;
  if (drawGL) renderer.shade(U);
  // sprites
  const L = U._;
  const s = Math.max(Math.sin(L.sun.el), 0) * (1 - 0.85 * L.ov);
  const light = [0, 1, 2].map(i => L.amb[i] * 0.95 + L.sunCol[i] * s * 0.55 + st.flash * 0.6);
  const fogCol = [0, 1, 2].map(i => L.hor[i] * 0.55 + L.amb[i] * 1.1 * 0.45);
  const vis = U.uVis;
  const fogOf = d => clamp(1 - Math.exp(-3 * d / vis) * (U.uBase < 1080 ? Math.exp(-d / 140) : 1), 0, 1);
  const load = Math.max(1 - Math.exp(-world.trees.load / 3.5), Math.min(1, world.trees.rime / 4) * 0.8);
  const list = [];
  NEAR_TREES.forEach((t, i) => {
    const b = project(t.x, t.y, t.z); if (!b) return;
    const h = t.h * b.s, w = h * 0.4;
    list.push({ key: 'fir' + t.k, x: b.x - w / 2, y: b.y - h, w, h: h * 1.0, dist: b.d, light, load, fog: fogOf(b.d), sway: (0.003 + a.wind / 9000) * Math.sin(st.real * (1.1 + i * 0.13) + i) });
  });
  overlay.occ = list.map(o => ({ x: o.x, y: o.y, w: o.w, h: o.h, dist: o.dist, crown: 0.9 }));
  list.push(...traffic.sprites(L, light, fogOf));
  list.sort((p, q2) => q2.dist - p.dist);
  if (drawGL) renderer.drawSprites(list, { expo: L.expo, fogCol, snowCol: [0.92, 0.94, 0.97] });
  overlay.draw(world, L, st, traffic);
  if (ts - hudT > 250) {
    hudT = ts;
    hud.update(world, U, st);
    const pulse = ts - stepPulse < 300;
    $('calc').classList.toggle('on', pulse);
    snapshot();
  }
  if (TEST) window.__dbg = { traffic, world, overlay, renderer, list };
  if (TEST && st.frame === +(q.get('frames') || 3)) document.title = 'READY';
  requestAnimationFrame(loop);
}

function setSpeed(v) {
  st.speed = v;
  document.querySelectorAll('[data-speed]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.speed === v)));
}
function snapshot() { try { window.claude?.hot?.snapshot?.(() => ({ seed, start: startMs, t: world.t, speed: st.speed })); } catch (e) { } }

{
  document.querySelectorAll('[data-speed]').forEach(b => b.addEventListener('click', () => setSpeed(+b.dataset.speed)));
  addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key === ' ') { e.preventDefault(); setSpeed(st.speed ? 0 : 1); }
    if (e.key === '1') setSpeed(1); if (e.key === '2') setSpeed(2); if (e.key === '4') setSpeed(4);
  });
  $('goto').addEventListener('click', () => {
    const m = +$('month').value, y = +$('year').value;
    newWorld(Date.UTC(y, m, 1, 8), seed);
  });
  $('reseed').addEventListener('click', () => newWorld(world.t * 3600000, (Math.random() * 1e9) | 0));
  const hot = window.claude?.hot;
  if (hot?.ready) hot.ready(d => boot(d)); else boot(hot?.data);
}
