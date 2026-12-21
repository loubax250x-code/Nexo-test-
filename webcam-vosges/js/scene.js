// Géométrie de la scène partagée entre JS et GLSL (caméra, relief proche, route, chalets, arbres proches).
export const CAM = { x: 0, y: 1080, z: 0, heading: 75, pitch: -9, vfov: 42 };
export const W = 1280, H = 720;

const sst = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// versant où se trouve le chalet (identique au GLSL hillH)
export function hillH(x, z) {
  const u = Math.min(1, Math.max(0, z / 1750));
  let h = 700 + 372 * Math.pow(1 - u, 1.3);
  h += 60 * sst(-150, -1100, x) * Math.exp(-Math.pow((z - 380) / 650, 2));
  h -= 45 * sst(150, 1300, x) * sst(0, 600, z);
  return h;
}

// route du col : polyligne (x, z) → altitude lissée, abscisse curviligne
const CTRL = [[-300, 42], [-180, 56], [-95, 68], [-35, 78], [15, 88], [65, 103], [115, 123], [175, 147], [255, 172], [360, 200]];
function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [0, 1].map(i => 0.5 * ((2 * p1[i]) + (-p0[i] + p2[i]) * t + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 + (-p0[i] + 3 * p1[i] - 3 * p2[i] + p3[i]) * t3));
}
export const ROAD = (() => {
  const pts = [];
  for (let i = 0; i < CTRL.length - 1; i++) {
    const p0 = CTRL[Math.max(0, i - 1)], p1 = CTRL[i], p2 = CTRL[i + 1], p3 = CTRL[Math.min(CTRL.length - 1, i + 2)];
    const n = 4;
    for (let k = 0; k < n; k++) pts.push(catmull(p0, p1, p2, p3, k / n));
  }
  pts.push(CTRL[CTRL.length - 1]);
  // altitude : terrain lissé, légèrement entaillé
  let ys = pts.map(([x, z]) => hillH(x, z) - 0.8);
  for (let it = 0; it < 4; it++) ys = ys.map((y, i) => i === 0 || i === ys.length - 1 ? y : (ys[i - 1] + 2 * y + ys[i + 1]) / 4);
  let s = 0;
  return pts.map(([x, z], i) => { if (i) s += Math.hypot(x - pts[i - 1][0], z - pts[i - 1][1]); return [x, z, ys[i], s]; });
})();
export const ROAD_LEN = ROAD[ROAD.length - 1][3];
// position sur la route à l'abscisse s, décalage latéral lat (>0 : côté éloigné pour un sens +x)
export function roadPoint(s, lat) {
  let i = 0; while (i < ROAD.length - 2 && ROAD[i + 1][3] < s) i++;
  const a = ROAD[i], b = ROAD[i + 1], f = Math.min(1, Math.max(0, (s - a[3]) / (b[3] - a[3])));
  const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz);
  const nx = -dz / l, nz = dx / l; // normale gauche (côté z croissant pour dx>0)
  return { x: a[0] + dx * f + nx * lat, z: a[1] + dz * f + nz * lat, y: a[2] + (b[2] - a[2]) * f, dir: Math.atan2(dz, dx) };
}
// seconde route, plus bas dans la pente (lointaine)
export const road2Z = x => 300 + 0.06 * x + 18 * Math.sin(x / 85);
export const road2Y = x => hillH(x, road2Z(x)) - 1;

export const CHALET = { x: 38, z: 136, hx: 6.5, hz: 4.6, wall: 6.2, ridge: 3.2, over: 1.1 };
export const FARM = { x: -78, z: 178, hx: 13, hz: 7, wall: 7.5, ridge: 6, over: 1.2 };
CHALET.y = hillH(CHALET.x, CHALET.z) - 0.6;
FARM.y = hillH(FARM.x, FARM.z) - 0.6;
export const STAKE = { x: 9, z: 47 };
STAKE.y = hillH(STAKE.x, STAKE.z);

// sapins proches dessinés en sprites (x, z, hauteur, prototype)
export const NEAR_TREES = [
  [-21, 34, 24, 0], [-33, 52, 21, 1], [25, 38, 20, 2], [37, 58, 22, 0], [-52, 104, 20, 1], [-44, 122, 23, 2],
  [96, 150, 21, 1], [84, 166, 24, 0],
].map(([x, z, h, k]) => ({ x, z, h, k, y: hillH(x, z) - 0.3 }));

// base caméra
const D = Math.PI / 180;
export function camBasis() {
  const p = CAM.pitch * D;
  const f = [0, Math.sin(p), Math.cos(p)], r = [1, 0, 0], u = [0, Math.cos(p), -Math.sin(p)];
  const tanV = Math.tan(CAM.vfov / 2 * D), tanH = tanV * W / H;
  return { f, r, u, tanV, tanH };
}
const B = camBasis();
// projection d'un point du monde vers l'écran (pixels internes 1280×720)
export function project(x, y, z) {
  const vx = x - CAM.x, vy = y - CAM.y, vz = z - CAM.z;
  const zc = vx * B.f[0] + vy * B.f[1] + vz * B.f[2];
  if (zc <= 0.1) return null;
  const xc = vx * B.r[0] + vy * B.r[1] + vz * B.r[2];
  const yc = vx * B.u[0] + vy * B.u[1] + vz * B.u[2];
  const sx = xc / (zc * B.tanH), sy = yc / (zc * B.tanV);
  return { x: (sx * 0.5 + 0.5) * W, y: (0.5 - sy * 0.5) * H, s: H / (2 * B.tanV * zc), d: Math.hypot(vx, vy, vz) };
}
