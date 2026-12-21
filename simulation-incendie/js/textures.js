// Textures procédurales (générées sur canvas au démarrage, aucune image externe)
import * as THREE from 'three';

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Bruit de valeur périodique (texture sans raccord)
function makeNoise(seed) {
  const R = rng(seed), P = 256, tab = new Float32Array(P * P);
  for (let i = 0; i < tab.length; i++) tab[i] = R();
  const at = (x, y, per) => tab[((((y % per) + per) % per) * P + (((x % per) + per) % per))];
  return (x, y, per) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = at(xi, yi, per), b = at(xi + 1, yi, per), c = at(xi, yi + 1, per), d = at(xi + 1, yi + 1, per);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}
// fbm périodique : u,v dans [0,1)
function fbmFn(seed) {
  const n = makeNoise(seed);
  return (u, v, base = 4, oct = 4, gain = 0.5) => {
    let s = 0, amp = 1, tot = 0, per = base;
    for (let o = 0; o < oct; o++) {
      s += amp * n(u * per, v * per, per); tot += amp; amp *= gain; per *= 2;
    }
    return s / tot;
  };
}

function canvas(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return { c, g: c.getContext('2d', { willReadFrequently: true }) };
}
function toTex(c, srgb = true, repeat = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
function pixels(w, h, fn) {
  const { c, g } = canvas(w, h);
  const img = g.createImageData(w, h), d = img.data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4; const r = fn(x / w, y / h, x, y);
    d[i] = r[0]; d[i + 1] = r[1]; d[i + 2] = r[2]; d[i + 3] = r[3] === undefined ? 255 : r[3];
  }
  g.putImageData(img, 0, 0);
  return { c, g };
}
const cl = (v) => v < 0 ? 0 : v > 255 ? 255 : v;

export function buildTextures(progress = () => {}) {
  const T = {};
  const f1 = fbmFn(11), f2 = fbmFn(23), f3 = fbmFn(37), f4 = fbmFn(51);
  const R = rng(7);

  // Crépi extérieur (couvre 1,5 m)
  T.crepi = toTex(pixels(256, 256, (u, v) => {
    const n = f1(u, v, 8, 5); const sp = f2(u, v, 64, 2);
    let k = 0.86 + 0.12 * n + (sp > 0.72 ? 0.07 : sp < 0.25 ? -0.06 : 0);
    return [cl(226 * k), cl(214 * k), cl(192 * k)];
  }).c);
  progress(0.08);

  // Plâtre peint (teinté par pièce)
  T.plaster = toTex(pixels(256, 256, (u, v) => {
    const k = 0.95 + 0.05 * f3(u, v, 4, 4) + 0.02 * (f1(u, v, 64, 1) - 0.5);
    return [cl(255 * k), cl(255 * k), cl(252 * k)];
  }).c);

  // Parpaings (couvre 1 m) : blocs 50x20
  {
    const { c, g } = canvas(256, 256);
    g.fillStyle = '#7d7a73'; g.fillRect(0, 0, 256, 256);
    const img = g.getImageData(0, 0, 256, 256), d = img.data;
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const row = Math.floor(y / 51.2), off = (row % 2) * 64;
      const bx = ((x + off) % 128), by = y % 51.2;
      const joint = bx < 3 || by < 3;
      const n = f2(x / 256, y / 256, 32, 3);
      const k = joint ? 0.62 : 0.78 + 0.25 * n;
      const i = (y * 256 + x) * 4;
      d[i] = cl(170 * k); d[i + 1] = cl(167 * k); d[i + 2] = cl(158 * k);
    }
    g.putImageData(img, 0, 0); T.blocks = toTex(c);
  }
  progress(0.16);

  // Parquet chêne (couvre 2 m) : lames de 20 cm
  {
    const W = 512, { c, g } = canvas(W, W);
    const img = g.createImageData(W, W), d = img.data;
    const strips = 10, sh = W / strips;
    const cuts = [];
    for (let s = 0; s < strips; s++) {
      const arr = []; let x = R() * 200;
      while (x < W + 400) { arr.push(x); x += 150 + R() * 200; }
      cuts.push(arr.map(v => v % W).sort((a, b) => a - b));
    }
    for (let y = 0; y < W; y++) {
      const s = Math.floor(y / sh), ys = y - s * sh;
      for (let x = 0; x < W; x++) {
        const cs = cuts[s]; let seg = 0;
        for (let k = 0; k < cs.length; k++) if (x >= cs[k]) seg = k + 1;
        let edge = ys < 1.5 || cs.some(cx => Math.abs(x - cx) < 1.2);
        const hue = rng(s * 97 + seg * 13 + 5)();
        const grain = f4((x / W) * 0.25 + hue, (y / W) * 3 + hue * 2, 4, 4);
        const fine = Math.sin((y + grain * 40) * 0.9 + hue * 10) * 0.5 + 0.5;
        let k = 0.78 + hue * 0.28 + (grain - 0.5) * 0.35 + fine * 0.06;
        if (edge) k *= 0.55;
        const i = (y * W + x) * 4;
        d[i] = cl(178 * k); d[i + 1] = cl(126 * k); d[i + 2] = cl(78 * k); d[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0); T.parquet = toTex(c);
  }
  progress(0.3);

  // Carrelage (couvre 1,2 m) : carreaux de 30 cm
  T.tiles = toTex(pixels(256, 256, (u, v, x, y) => {
    const tx = Math.floor(x / 64), ty = Math.floor(y / 64);
    const gx = x % 64, gy = y % 64;
    if (gx < 2 || gy < 2) return [168, 164, 156];
    const h = rng(tx * 31 + ty * 7 + 3)();
    const n = f1(u, v, 16, 3);
    const k = 0.9 + h * 0.08 + (n - 0.5) * 0.08;
    return [cl(222 * k), cl(214 * k), cl(200 * k)];
  }).c);

  // Planches brutes des combles (couvre 1,2 m)
  T.boards = toTex(pixels(256, 256, (u, v, x, y) => {
    const b = Math.floor(y / 42.6), yb = y % 42.6;
    const h = rng(b * 17 + 2)();
    const grain = f2(u * 0.3 + h, v * 4 + h, 4, 4);
    let k = 0.75 + h * 0.2 + (grain - 0.5) * 0.4;
    if (yb < 1.5) k *= 0.45;
    const kx = (u * 7 + h * 3) % 1, ky = yb / 42.6;
    const knot = Math.hypot((kx - 0.5) * 3, (ky - 0.5) * 1.5);
    if (knot < 0.25 && h > 0.5) k *= 0.6 + knot * 1.2;
    return [cl(196 * k), cl(160 * k), cl(112 * k)];
  }).c);
  progress(0.38);

  // Tuiles terre cuite (couvre 2 m) : 10 colonnes x 6 rangs
  {
    const W = 512, { c, g } = canvas(W, W);
    const img = g.createImageData(W, W), d = img.data;
    const cols = 10, rows = 6, cw = W / cols, rh = W / rows;
    for (let y = 0; y < W; y++) {
      const r = Math.floor(y / rh), yr = (y - r * rh) / rh;
      const off = (r % 2) * cw * 0.5;
      for (let x = 0; x < W; x++) {
        const xx = (x + off) % W, cI = Math.floor(xx / cw), xr = (xx - cI * cw) / cw;
        const h = rng(r * 131 + cI * 17 + 9)();
        const curve = Math.cos((xr - 0.5) * Math.PI) ;
        let k = 0.55 + 0.45 * curve;
        k *= 0.7 + 0.45 * yr;                 // ombre du rang supérieur
        if (yr > 0.93) k *= 0.55;             // bord de recouvrement
        if (xr < 0.03 || xr > 0.97) k *= 0.35;
        const n = f3(x / W, y / W, 16, 4);
        k *= 0.85 + n * 0.3;
        const age = h < 0.15 ? 0.7 : 1;
        const i = (y * W + x) * 4;
        d[i] = cl((168 + h * 30) * k * age); d[i + 1] = cl((78 + h * 18) * k * age); d[i + 2] = cl((48 + h * 8) * k * age); d[i + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0); T.roof = toTex(c);
  }
  progress(0.5);

  // Veinage bois générique (neutre, teinté)
  T.wood = toTex(pixels(256, 256, (u, v) => {
    const w = f4(u * 0.5, v * 6, 4, 4);
    const ring = Math.sin((v * 40 + w * 12) * Math.PI) * 0.5 + 0.5;
    const k = 0.78 + ring * 0.14 + (f1(u, v, 32, 2) - 0.5) * 0.1;
    return [cl(255 * k), cl(240 * k), cl(220 * k)];
  }).c);

  // Carbonisation : craquelures en écailles (Voronoï)
  {
    const W = 128, pts = [];
    for (let i = 0; i < 42; i++) pts.push([R(), R() * 1, R()]);
    T.char = toTex(pixels(W, W, (u, v) => {
      let d1 = 9, d2 = 9, cv = 0;
      for (const p of pts) {
        for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
          const dx = (p[0] + ox - u) * 1.0, dy = (p[1] + oy - v) * 1.6;
          const dd = dx * dx + dy * dy;
          if (dd < d1) { d2 = d1; d1 = dd; cv = p[2]; } else if (dd < d2) d2 = dd;
        }
      }
      const e = Math.sqrt(d2) - Math.sqrt(d1);
      const crack = Math.max(0, 1 - e / 0.03);
      const n = f2(u, v, 8, 4);
      return [cl(crack * 255), cl(n * 255), cl(cv * 255), 255];
    }).c, false);
  }
  progress(0.62);

  // Herbe, bitume, trottoir, béton
  T.grass = toTex(pixels(256, 256, (u, v) => {
    const n = f1(u, v, 8, 5), b = f2(u, v, 128, 1);
    const k = 0.7 + n * 0.45 + (b - 0.5) * 0.25;
    return [cl(78 * k), cl(112 * k), cl(48 * k)];
  }).c);
  T.asphalt = toTex(pixels(256, 256, (u, v) => {
    const n = f3(u, v, 8, 3), s = f4(u, v, 128, 1);
    let k = 0.75 + n * 0.25 + (s > 0.7 ? 0.25 : 0) - (s < 0.2 ? 0.15 : 0);
    return [cl(64 * k), cl(64 * k), cl(66 * k)];
  }).c);
  T.paving = toTex(pixels(256, 256, (u, v, x, y) => {
    const gx = x % 128, gy = y % 128;
    let k = 0.85 + f1(u, v, 16, 3) * 0.2;
    if (gx < 2 || gy < 2) k = 0.55;
    return [cl(190 * k), cl(186 * k), cl(178 * k)];
  }).c);
  T.concrete = toTex(pixels(256, 256, (u, v) => {
    const k = 0.75 + f2(u, v, 8, 5) * 0.3;
    return [cl(170 * k), cl(168 * k), cl(162 * k)];
  }).c);
  progress(0.72);

  // Détail mobilier (RGBA linéaire) : R veinage, G trame tissu, B bruit, A grain fin
  T.detail = toTex(pixels(256, 256, (u, v, x, y) => {
    const w = f4(u * 0.5, v * 8, 4, 4);
    const ring = Math.sin((v * 50 + w * 14) * Math.PI) * 0.5 + 0.5;
    const weave = ((x >> 1) % 2 === (y >> 1) % 2) ? 0.85 : 0.35;
    const wv = weave * 0.7 + f1(u, v, 64, 2) * 0.3;
    return [cl(ring * 200 + w * 55), cl(wv * 255), cl(f3(u, v, 8, 4) * 255), cl(f2(u, v, 64, 2) * 255)];
  }).c, false);
  progress(0.8);

  // Sprites de particules : flamme (atlas 2x2), fumée (2x2), étincelle, brûlure
  {
    const W = 256, H = 128;
    const { c, g } = canvas(W, W);
    const img = g.createImageData(W, W), d = img.data;
    for (let q = 0; q < 4; q++) {
      const fo = fbmFn(100 + q), ox = (q % 2) * H, oy = Math.floor(q / 2) * H;
      for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
        const u = x / H - 0.5, v = y / H - 0.5;
        const yy = v + 0.12;
        const wob = (fo(x / H, y / H, 4, 3) - 0.5) * 0.35;
        const rx = (u + wob * (0.5 - v)) / (0.22 + 0.2 * (0.5 - Math.abs(yy)) + 0.12 * (yy > 0 ? yy : 0));
        const ry = yy / 0.48;
        let r = Math.sqrt(rx * rx + ry * ry);
        let a = Math.max(0, 1 - r); a = a * a * (3 - 2 * a);
        a *= 0.75 + 0.25 * fo(x / H, y / H, 8, 2);
        const i = ((oy + y) * W + ox + x) * 4, val = cl(a * 255);
        d[i] = val; d[i + 1] = val; d[i + 2] = val; d[i + 3] = val;
      }
    }
    g.putImageData(img, 0, 0); T.flame = toTex(c, false, false);
  }
  {
    const W = 256, H = 128;
    const { c, g } = canvas(W, W);
    const img = g.createImageData(W, W), d = img.data;
    for (let q = 0; q < 4; q++) {
      const fo = fbmFn(200 + q), ox = (q % 2) * H, oy = Math.floor(q / 2) * H;
      for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
        const u = x / H - 0.5, v = y / H - 0.5;
        const r = Math.sqrt(u * u + v * v) * 2;
        const n = fo(x / H, y / H, 4, 5);
        let a = Math.max(0, 1 - r * (0.9 + (0.5 - n) * 0.8));
        a = Math.pow(a, 1.3) * (0.55 + 0.6 * n);
        const shade = 0.75 + 0.35 * fo(x / H + 0.3, y / H + 0.6, 4, 3) - v * 0.25;
        const i = ((oy + y) * W + ox + x) * 4;
        d[i] = cl(255 * shade); d[i + 1] = cl(255 * shade); d[i + 2] = cl(255 * shade); d[i + 3] = cl(a * 255);
      }
    }
    g.putImageData(img, 0, 0); T.smoke = toTex(c, false, false);
  }
  T.spark = toTex(pixels(32, 32, (u, v) => {
    const r = Math.hypot(u - 0.5, v - 0.5) * 2; const a = Math.max(0, 1 - r); const k = a * a;
    return [255, 255, 255, cl(k * 255)];
  }).c, false, false);
  T.scorch = toTex(pixels(128, 128, (u, v) => {
    const fo = f3; const dx = u - 0.5, dy = v - 0.5;
    const ang = Math.atan2(dy, dx);
    const rr = Math.hypot(dx, dy) * 2 / (0.8 + 0.25 * Math.sin(ang * 5 + 1) + 0.2 * fo(u, v, 8, 2));
    const a = Math.pow(Math.max(0, 1 - rr), 0.8);
    const k = 0.04 + 0.3 * Math.max(0, rr - 0.4);
    return [cl(60 * k + 8), cl(40 * k + 6), cl(25 * k + 5), cl(a * 255)];
  }).c, true, false);
  T.glow = toTex(pixels(64, 64, (u, v) => {
    const r = Math.hypot(u - 0.5, v - 0.5) * 2; const a = Math.max(0, 1 - r);
    return [255, 255, 255, cl(a * a * 255)];
  }).c, false, false);
  progress(1);
  return T;
}
