// Calcule tous les paramètres d'éclairage / atmosphère passés aux shaders à partir de l'état du monde.
import { sunPos, moonPos, dirFromAzEl } from './astro.js';
import { LAT, LON, BANDS, winterness, dayOfYear, legalDate } from './climate.js';
import { CAM } from './scene.js';
import { clamp, mix, smooth } from './rng.js';

const D = Math.PI / 180;
const mul = (a, k) => a.map(v => v * k);
const lerp3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const add = (a, b) => a.map((v, i) => v + b[i]);

export function seasonal(ms, T) {
  const d = dayOfYear(ms);
  const leaves = smooth(118, 140, d) * (1 - smooth(292, 312, d));
  const autumn = smooth(262, 290, d);
  const green = smooth(110, 145, d) * (1 - 0.45 * smooth(230, 300, d)) * (1 - smooth(300, 330, d));
  const dead = 1 - smooth(95, 140, d) + smooth(290, 330, d);
  return [green, leaves, autumn, clamp(dead, 0, 1)];
}

export function computeUniforms(world, st) {
  const E = world.lastEnv, a = E.a, ms = world.t * 3600000;
  const sun = sunPos(ms, LAT, LON), moon = moonPos(ms, LAT, LON);
  const sunDir = dirFromAzEl(sun.az, sun.el, CAM.heading);
  const moonDir = dirFromAzEl(moon.az, moon.el, CAM.heading);
  const elD = sun.el / D;
  const cloud = a.cloud, P = a.P;
  // couleur du soleil (masse d'air)
  const s = Math.max(Math.sin(sun.el), 0) ;
  const m = 1 / (Math.sin(Math.max(sun.el, -0.01)) + 0.15 * Math.pow(Math.max(elD, -1) + 3.885, -1.253));
  const tr = [Math.exp(-0.055 * m), Math.exp(-0.11 * m), Math.exp(-0.24 * m)];
  const sunVis = smooth(-1.5, 3, elD);
  const sunCol = mul(tr, 3.4 * sunVis);
  // ciel clair
  const day = smooth(-7, 12, elD);
  const twi = smooth(-10, -1, elD) * (1 - smooth(2, 12, elD));
  let zen = lerp3([0.004, 0.006, 0.016], [0.10, 0.22, 0.58], day);
  let hor = lerp3([0.010, 0.013, 0.024], [0.55, 0.66, 0.80], day);
  hor = add(hor, mul([0.55, 0.25, 0.12], twi * 0.6));
  zen = add(zen, mul([0.05, 0.05, 0.12], twi * 0.4));
  let amb = lerp3([0.006, 0.008, 0.016], [0.42, 0.52, 0.72], day);
  // lune
  const mv = smooth(-2, 8, moon.el / D) * moon.illum;
  const moonCol = mul([0.10, 0.12, 0.16], mv * (1 - day));
  amb = add(amb, mul([0.022, 0.028, 0.04], mv * (1 - day)));
  hor = add(hor, mul([0.012, 0.016, 0.026], mv * (1 - day)));
  zen = add(zen, mul([0.006, 0.009, 0.02], mv * (1 - day)));
  // nuages : ciel gris, lumière diffuse
  const ov = smooth(0.45, 0.95, cloud);
  const dark = clamp(P / 3, 0, 1);
  let grey = mul([0.62, 0.64, 0.68], (0.15 + 0.85 * day) * (1 - 0.45 * dark) * Math.max(0.08, 0.3 + 0.7 * s));
  // la nuit, les nuages bas renvoient l'éclairage orangé de la vallée (pollution lumineuse)
  const glowN = (1 - day) * ov;
  grey = add(grey, mul([0.016, 0.010, 0.005], glowN * (0.5 + 0.5 * world.snowCover01())));
  amb = lerp3(amb, mul(grey, 0.95), ov * 0.85);
  hor = lerp3(hor, mul(grey, 1.05), ov);
  zen = lerp3(zen, mul(grey, 0.85), ov);
  // brouillard : ambiance très diffuse
  if (E.inCloud) { amb = lerp3(amb, mul(grey, 1.1), 0.6); }
  // visibilité
  const w = winterness(ms);
  let vis = mix(26000, 65000, w) * (1 - 0.5 * cloud);
  const sf = world.sf ?? 0;
  if (P > 0.03) vis = Math.min(vis, sf > 0.5 ? 1300 / Math.pow(P, 0.8) : 7000 / Math.pow(P, 0.6));
  if (world.atm && a.fog > 0.3 && a.fogTop > 1060) vis = Math.min(vis, 400);
  // exposition automatique de la webcam
  const lum = 3.4 * sunVis * s * 0.6 * (1 - 0.75 * ov) + (amb[0] + amb[1] + amb[2]) / 3 * 1.4;
  // la webcam ne compense pas tout : la nuit reste nettement plus sombre que le jour
  const key = 0.62 * mix(0.38, 1, smooth(-14, -2, elD));
  const expo = clamp(key / (lum + 0.004), 0.25, 26);
  const grain = clamp((expo - 3) / 70, 0, 0.05) + 0.01;
  const bands = world.bands;
  const nearT = E.Tz(1070);
  const melt = clamp((nearT + 1) / 3, 0, 1) * 0.6 + clamp(world.meadow.melt * 2, 0, 0.6);
  const ld = legalDate(ms), lh = ld.getUTCHours() + ld.getUTCMinutes() / 60;
  const darkOut = 1 - smooth(-4, 3, elD);
  const windows = darkOut * ((lh > 6 && lh < 8.5) || (lh > 16 && lh < 23.3) ? 1 : 0.06);
  const street = darkOut * ((lh > 5.5 && lh < 23.5) ? 1 : 0.35);
  const lst = ((sun.az, 0) + (280.46061837 + 360.98564736629 * (ms / 86400000 - 10957.5)) + LON) * D;
  return {
    uSunDir: sunDir, uSunCol: sunCol, uMoonDir: moonDir, uMoonCol: moonCol, uZen: zen, uHor: hor, uAmb: amb,
    uSunAz: sun.az, uMoonIll: moon.illum, uCloud: cloud, uBase: a.base, uP: P, uTime: st.real,
    uVis: vis, uFogTop: a.fog > 0.04 ? a.fogTop : 0, uFogDen: clamp(a.fog * 1.4, 0, 1), uExpo: expo, uFlash: st.flash || 0,
    uLst: lst, uWet: st.wet, uGrain: grain, uSeed: (st.frame % 1000) / 1000 + 0.001, uWind: st.drift,
    uBD: { arr: bands.map(b => b.g.depth) }, uBC: { arr: bands.map(b => b.c.load) }, uBT: { arr: bands.map(b => E.Tz(b.z)) },
    uLoc: [world.meadow.depth, world.meadow.age, world.roof.depth, world.roof.depth * 1.15],
    uLoc2: [world.trees.load, world.trees.rime, world.rail.depth, melt],
    uRA: [world.road.snow, world.road.wear, world.road.packed, world.road.slush],
    uRB: [world.road.water, world.road.ice, world.road.salt, world.road.banks],
    uSeas: seasonal(ms, nearT), uLights: [windows, street, street * 0.9, 0],
    // pour le JS (sprites, overlay)
    _: { sun, moon, elD, day, expo, amb, sunCol, hor, vis, ov, grain, darkOut, windows, street, cloud, base: a.base, fogTop: a.fog > 0.04 ? a.fogTop : 0, fogDen: clamp(a.fog * 1.4, 0, 1) },
  };
}
