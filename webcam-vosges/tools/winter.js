import { World } from '../js/world.js';
const seed = +process.argv[2] || 7;
const w = new World(seed, Date.UTC(2026, 11, 1), 60);
for (let d = 0; d < 75; d++) w.advance(24, false);
for (const d of w.daily.slice(-75)) console.log(`${String(d.d).padStart(2)}/${d.m + 1}  ${d.reg.padEnd(6)} min ${d.Tmin.toFixed(1).padStart(5)} max ${d.Tmax.toFixed(1).padStart(5)} moy ${d.Tmean.toFixed(1).padStart(5)} (norm ${d.normal.toFixed(1)})  pluie ${d.rain.toFixed(0).padStart(3)} neige ${d.snowCm.toFixed(0).padStart(3)}cm  sol ${d.depth.toFixed(0).padStart(3)}cm`);
console.log('route', w.road, 'toit', w.roof, 'arbres', w.trees, 'glace', w.ice);
