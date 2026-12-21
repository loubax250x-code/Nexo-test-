// Couche 2D au-dessus du rendu 3D : précipitations, chutes de neige des sapins et des toits, fumées,
// balcon (avec neige), avant-toit et stalactites, piquet à neige, lumières nocturnes, objectif, incrustation webcam.
import { project, CAM, CHALET, FARM, STAKE, NEAR_TREES } from './scene.js';
import { legalDate } from './climate.js';
import { RNG, clamp, mix } from './rng.js';

const W = 1280, H = 720;
const D = Math.PI / 180;
export const hu = x => { x >>>= 0; x ^= x >>> 16; x = Math.imul(x, 0x7feb352d) >>> 0; x ^= x >>> 15; x = Math.imul(x, 0x846ca68b) >>> 0; x ^= x >>> 16; return x >>> 0; };
export const h2s = (ix, iy, s) => hu(((Math.imul(ix >>> 0, 1597334677) ^ hu((iy + 0x9E3779B9) >>> 0)) + Math.imul(s, 0x632BE5AB)) >>> 0) * 2.3283064e-10;
const vroadZ = x => 1830 + 140 * Math.sin(x * 0.0011 + 1.3);
const JOURS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

function softDisc(size, inner = 0.35) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), r = size / 2;
  const gr = g.createRadialGradient(r, r, 0, r, r, r);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(inner, 'rgba(255,255,255,0.85)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  return c;
}
function glowDisc(size, rgb) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), r = size / 2;
  const gr = g.createRadialGradient(r, r, 0, r, r, r);
  gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(0.08, `rgba(${rgb},0.8)`); gr.addColorStop(0.3, `rgba(${rgb},0.18)`); gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  return c;
}
// même courbe que le rendu 3D (ACES + gamma 2,2), pour que la couche 2D s'accorde à la scène
const tone = x => { x = Math.max(0, x); return Math.pow(Math.min(1, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)), 1 / 2.2); };
const RY = 654, TH = 24, RT = RY - 8; // main courante du balcon (haut de la face avant), épaisseur, haut de la texture

// Texture (albédo / 0,5) de la balustrade : main courante + planches chantournées à la vosgienne.
function makeRailTex(r) {
  const c = document.createElement('canvas'); c.width = W; c.height = H - RT;
  const g = c.getContext('2d');
  const A = (rgb, k = 1, a = 1) => `rgba(${Math.min(255, rgb[0] * k * 510) | 0},${Math.min(255, rgb[1] * k * 510) | 0},${Math.min(255, rgb[2] * k * 510) | 0},${a})`;
  const wood = [0.40, 0.25, 0.13], grey = [0.36, 0.30, 0.24];
  // planches
  const y0 = 8 + TH;
  for (let x = -20, i = 0; x < W; x += 64, i++) {
    const k = r.uni(0.85, 1.08);
    g.fillStyle = A(wood, k * 0.9); g.fillRect(x, y0, 58, c.height - y0);
    for (let j = 0; j < 9; j++) { // veinage
      const gx = x + r.uni(3, 55);
      g.strokeStyle = A(wood, k * r.uni(0.65, 0.8), 0.6); g.lineWidth = r.uni(0.6, 1.4);
      g.beginPath(); g.moveTo(gx, y0); for (let yy = y0; yy <= c.height; yy += 6) g.lineTo(gx + 1.5 * Math.sin(yy * 0.08 + j), yy); g.stroke();
    }
    if (r.next() < 0.5) { g.fillStyle = A(wood, 0.55, 0.7); g.beginPath(); g.ellipse(x + r.uni(12, 46), y0 + r.uni(8, 34), 2.5, 3.5, 0, 0, 6.283); g.fill(); }
    // arête d'ombre à gauche, liseré clair à droite
    g.fillStyle = A(wood, 0.45); g.fillRect(x, y0, 2.5, c.height - y0);
    g.fillStyle = A(wood, 1.15, 0.7); g.fillRect(x + 56, y0, 1.5, c.height - y0);
  }
  // découpes décoratives (cœurs / trèfles) entre les planches
  g.globalCompositeOperation = 'destination-out';
  for (let x = -20; x < W + 64; x += 64) {
    const cx = x - 3, cy = y0 + 26;
    g.fillRect(cx - 3, y0, 6, c.height - y0);       // jour entre planches
    g.beginPath(); g.arc(cx - 4, cy - 3, 5.5, 0, 6.283); g.arc(cx + 4, cy - 3, 5.5, 0, 6.283); g.fill();
    g.beginPath(); g.moveTo(cx - 9, cy - 1); g.lineTo(cx, cy + 12); g.lineTo(cx + 9, cy - 1); g.fill();
  }
  g.globalCompositeOperation = 'source-over';
  // main courante : dessus (grisé par les intempéries) et face avant
  g.fillStyle = A(grey, 1.05); g.fillRect(0, 0, W, 8);
  for (let j = 0; j < 30; j++) { g.fillStyle = A(grey, r.uni(0.8, 1.15), 0.5); g.fillRect(r.uni(0, W), r.uni(0, 7), r.uni(30, 200), 1); }
  g.fillStyle = A(wood, 1.0); g.fillRect(0, 8, W, TH);
  for (let j = 0; j < 7; j++) {
    g.strokeStyle = A(wood, r.uni(0.62, 0.8), 0.7); g.lineWidth = r.uni(0.6, 1.3);
    const yy = 10 + j * 3.1 + r.uni(-1, 1);
    g.beginPath(); for (let x = 0; x <= W; x += 20) g.lineTo(x, yy + 1.4 * Math.sin(x * 0.006 + j * 1.7) + 0.6 * Math.sin(x * 0.05 + j)); g.stroke();
  }
  for (let x = 120; x < W; x += r.uni(180, 320)) { g.fillStyle = A(wood, 0.5, 0.8); g.beginPath(); g.ellipse(x, 8 + TH * r.uni(0.3, 0.7), 5, 2.5, 0, 0, 6.283); g.fill(); }
  g.fillStyle = A(wood, 1.3, 0.8); g.fillRect(0, 8, W, 1.5);           // arête éclairée
  g.fillStyle = A(wood, 0.4); g.fillRect(0, 8 + TH - 3, W, 3);          // dessous dans l'ombre
  return c;
}

export class Overlay {
  constructor(canvas, renderer, scale = 1) {
    this.c = canvas; this.os = scale; canvas.width = Math.round(W * scale); canvas.height = Math.round(H * scale);
    this.g = canvas.getContext('2d');
    this.R = renderer;
    this.r = new RNG(4242);
    this.flakes = []; this.drops = []; this.lens = []; this.clumps = []; this.smoke = []; this.puffs = []; this.slabs = [];
    this.disc = softDisc(64); this.discSharp = softDisc(32, 0.6);
    this.gWarm = glowDisc(64, '255,190,110'); this.gWhite = glowDisc(64, '255,250,235'); this.gRed = glowDisc(64, '255,40,30'); this.gOrange = glowDisc(64, '255,150,20'); this.gSodium = glowDisc(64, '255,170,80');
    this.bolt = null; this.flash = 0;
    // profil irrégulier du coussin de neige sur la rambarde
    this.railN = new Float32Array(W + 1);
    for (let x = 0; x <= W; x++) this.railN[x] = 0.5 * Math.sin(x * 0.011 + 1) + 0.3 * Math.sin(x * 0.037 + 2) + 0.2 * Math.sin(x * 0.09 + 0.3) + 0.12 * Math.sin(x * 0.21);
    this.icicles = [];
    // stalactites groupées là où l'eau de fonte coule (au-dessus des chevrons, coins), beaucoup de petites
    for (let x = 6; x < W; x += this.r.uni(9, 30)) {
      const zone = 0.5 + 0.5 * Math.sin(x * 0.009 + 1.3) * Math.sin(x * 0.023 + 0.4);
      if (this.r.next() > 0.25 + 0.75 * zone) continue;
      const f = Math.pow(this.r.next(), 2.2) * (0.35 + 0.65 * zone);
      this.icicles.push({ x, f, w: 3 + 9 * Math.sqrt(f) * this.r.uni(0.7, 1.3), k: this.r.next() });
    }
    this.railTex = makeRailTex(this.r);
    this.small = [];
    for (let i = 0; i < 16; i++) this.small.push({ u: (i + 0.5) / 16 + this.r.uni(-0.02, 0.02), f: this.r.uni(0.3, 1) });
    this.lastDepthScale = 1;
    this.streetLights = null; this.windowLights = null;
    this.occ = [];
  }
  depthAt(x, y) {
    const d = this.R.depth; if (!d) return 1e6;
    const s = this.R.W / W;
    const ix = clamp(Math.round(x * s), 0, this.R.W - 1), iy = clamp(Math.round(y * s), 0, this.R.H - 1);
    return d[iy * this.R.W + ix];
  }
  visible(p, slack = 0.04) { return p && p.x > -20 && p.x < W + 20 && p.y > -20 && p.y < H + 20 && this.depthAt(p.x, p.y) > p.d * (1 - slack) - 1.5; }
  // atténuation d'une source lumineuse lointaine par la brume, les nuages bas et la mer de nuages
  lightAtt(p, wy, L) {
    let a = Math.exp(-p.d * 3 / Math.max(L.vis, 50));
    const dy = 1080 - wy;
    if (L.base < 1080) a *= Math.exp(-Math.min(p.d, dy > 1 ? (1080 - L.base) * p.d / dy : p.d) / 140);
    if (L.fogTop > 0 && wy < L.fogTop) {
      const path = L.fogTop >= 1080 ? p.d : p.d * (L.fogTop - wy) / Math.max(dy, 1);
      a *= Math.exp(-path * 0.012 * L.fogDen);
    }
    return a;
  }
  // une lumière (lointaine) est-elle cachée par un sapin du premier plan ?
  occluded(x, y, d) {
    for (const o of this.occ) {
      if (o.dist > d || y < o.y || y > o.y + o.h) continue;
      const v = (y - o.y) / (o.h * o.crown);
      const hw = v < 1 ? o.w * 0.46 * v : o.w * 0.03;
      if (Math.abs(x - o.x - o.w / 2) < hw) return true;
    }
    return false;
  }
  _initLights() {
    // lampadaires de la vallée
    this.streetLights = [];
    for (let k = -80; k < 80; k++) {
      const x = 46 * k + 23, z = vroadZ(x);
      const p = project(x, 708, z);
      if (p && p.x > 0 && p.x < W && p.y > 0 && p.y < H && this.depthAt(p.x, p.y) > p.d * 0.97) { p.wy = 708; p.k = 0.6 + 0.4 * h2s(k, 3, 9); this.streetLights.push(p); }
    }
    // fenêtres des chalets (même hachage que le shader)
    this.windowLights = [];
    for (const [om, B] of [[1, CHALET], [2, FARM]]) {
      for (let k = -6; k <= 6; k++) for (let row = 0; row < 3; row++) {
        if (row === 2 && om !== 2) continue;
        const u = k * 2.7;
        if (Math.abs(u) > B.hx - 1.2 - 0.3) continue;
        if (om === 2 && row === 0 && Math.abs(u - 4) < 2.4) continue;
        const on = h2s(k + om * 31, row, 5) >= 0.45;
        if (!on) continue;
        const p = project(B.x + u, B.y + [1.52, 4.12, 6.1][row], B.z - B.hz - 0.05);
        if (this.visible(p, 0.03)) { p.wy = B.y; this.windowLights.push(p); }
      }
    }
  }
  lightRGB(L) {
    const s = Math.max(Math.sin(L.sun.el), 0) * (1 - 0.8 * L.ov);
    return [0, 1, 2].map(i => (L.amb[i] * 1.12 + L.sunCol[i] * s * 0.55) * L.expo);
  }
  col(alb, Lr, a = 1) {
    return `rgba(${(tone(alb[0] * Lr[0]) * 255) | 0},${(tone(alb[1] * Lr[1]) * 255) | 0},${(tone(alb[2] * Lr[2]) * 255) | 0},${a})`;
  }

  // ---------------- simulation des particules (temps réel) ----------------
  update(dt, world, L, st) {
    const E = world.lastEnv, a = E.a, r = this.r;
    const P = a.P, sf = world.sf ?? 0, T = world.Tloc ?? 0;
    const windTo = (a.wdir + 180 - CAM.heading) * D;
    const ws = a.wind / 3.6 * 0.35;
    const wx = Math.sin(windTo) * ws, wz = Math.cos(windTo) * ws;
    this.wind = { wx, wz, ws };
    // précipitations
    const snowy = sf > 0.5;
    const target = P > 0.03 ? Math.floor(Math.min(snowy ? 2600 : 1600, (snowy ? 260 + 700 * P : 140 + 260 * P))) : 0;
    while (this.flakes.length < target) this.flakes.push(this._newFlake(snowy, sf, T, true));
    if (this.flakes.length > target) this.flakes.length = Math.max(target, this.flakes.length - 40);
    for (let i = 0; i < this.flakes.length; i++) {
      const f = this.flakes[i];
      if (f.snow) {
        f.t += dt;
        f.x += (wx + Math.sin(f.t * f.w + f.ph) * 0.35) * dt;
        f.z += (wz + Math.cos(f.t * f.w * 0.7 + f.ph) * 0.25) * dt;
        f.y -= f.v * dt;
      } else { f.x += wx * 1.5 * dt; f.z += wz * 1.5 * dt; f.y -= f.v * dt; }
      if (f.y < -0.62 * f.z - 3 || f.z < 0.6 || f.z > 42 || Math.abs(f.x) > f.z * 0.9 + 2) this.flakes[i] = this._newFlake(f.snow && snowy || (!f.snow && !snowy) ? f.snow : snowy, sf, T, false);
    }
    // gouttes / flocons sur l'objectif (vent vers la caméra)
    const toward = clamp(-wz / Math.max(ws, 0.01), 0, 1);
    if (P > 0.1 && r.next() < dt * (0.2 + P * 0.5) * (0.25 + toward)) {
      this.lens.push({ x: r.uni(0, W), y: r.uni(0, H * 0.85), r: snowy ? r.uni(6, 22) : r.uni(4, 16), life: 1, snow: snowy && T < 0.5 });
      if (this.lens.length > 40) this.lens.shift();
    }
    for (const d of this.lens) { d.life -= dt * (d.snow ? 0.03 : 0.05) * (P > 0.1 ? 0.6 : 1.6); if (d.snow && T > 0.5) d.snow = false; d.y += d.snow ? 0 : dt * 2; }
    this.lens = this.lens.filter(d => d.life > 0);
    // événements du monde
    for (const ev of world.events) {
      if (ev.type === 'treeDrop') this._treeDrop(ev.amount, world);
      if (ev.type === 'slide') this._slide(ev, world);
      if (ev.type === 'icicle') this._icicleFall(ev);
    }
    world.events.length = 0;
    // le vent secoue la neige des sapins même sans événement
    if (world.trees.load > 1 && a.wind > 18 && r.next() < dt * (a.wind - 18) / 25) this._treeDrop(0.3, world);
    for (const c of this.clumps) {
      c.vy += 9.8 * c.s * dt * 0.8; c.x += (c.vx + wx * c.s * 0.5) * dt; c.y += c.vy * dt; c.life -= dt;
      if (c.powder) { c.r += dt * c.s * 1.2; c.a *= Math.exp(-dt * 1.5); }
    }
    this.clumps = this.clumps.filter(c => c.life > 0 && c.y < H + 50);
    for (const s of this.slabs) { s.vy += 9.8 * 380 * dt * 0.35; s.y += s.vy * dt; s.rot += s.vr * dt; }
    this.slabs = this.slabs.filter(s => s.y < H + 200);
    // fumée des cheminées (chauffage selon la température)
    const heat = clamp((15 - T) / 20, 0, 1);
    for (const B of [CHALET, FARM]) {
      if (r.next() < dt * (0.6 + 3 * heat)) {
        this.smoke.push({ x: B.x + B.hx * 0.45, y: B.y + B.wall + B.ridge * 1.2 + 0.7, z: B.z - B.hz * 0.25, r: 0.4, a: 0.35 + 0.35 * heat, t: 0 });
      }
    }
    const rise = 0.5 + 0.4 * heat;
    for (const s of this.smoke) { s.t += dt; s.x += wx * 1.6 * dt; s.z += wz * 1.6 * dt; s.y += rise * dt * Math.exp(-s.t / 10); s.r += dt * 0.35; s.a *= Math.exp(-dt / 5); }
    this.smoke = this.smoke.filter(s => s.a > 0.02);
    for (const p of this.puffs) { p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += p.g * dt; p.r += p.gr * dt; p.a *= Math.exp(-dt * p.k); }
    this.puffs = this.puffs.filter(p => p.a > 0.02 && p.t < 4);
    // gouttes qui tombent des stalactites
    if (T > 0.3 && world.ice.own > 2 && r.next() < dt * 3) {
      const ic = this.icicles[(r.next() * this.icicles.length) | 0];
      const L2 = this._icLen(ic, world);
      if (L2 > 4) this.drops.push({ x: ic.x, y: 24 + L2, vy: 0 });
    }
    if ((world.ownRoof.melt > 0.05 || (P > 0.1 && sf < 0.5)) && r.next() < dt * 6) this.drops.push({ x: r.uni(0, W), y: 26, vy: 0 });
    for (const d of this.drops) { d.vy += 2400 * dt; d.y += d.vy * dt; }
    this.drops = this.drops.filter(d => d.y < H);
    // éclairs
    this.flash *= Math.exp(-dt * 9);
    if (a.conv > 0.15 && r.next() < dt * a.conv * 1.5) {
      this.flash = 1;
      const x0 = r.uni(150, W - 150);
      const pts = [[x0, r.uni(40, 120)]];
      let x = pts[0][0], y = pts[0][1];
      const yEnd = r.uni(240, 330);
      while (y < yEnd) { x += r.uni(-22, 22); y += r.uni(8, 22); pts.push([x, y]); }
      this.bolt = { pts, life: 0.18 };
    }
    if (this.bolt) { this.bolt.life -= dt; if (this.bolt.life <= 0) this.bolt = null; }
    st.flash = this.flash;
  }
  _newFlake(snow, sf, T, anywhere) {
    const r = this.r;
    const z = 0.8 + Math.pow(r.next(), 1.6) * 40;
    const yTop = z * 0.55 + 4;
    const wet = T > 0.3;
    return {
      snow, x: r.uni(-1, 1) * (z * 0.85 + 1), z, y: anywhere ? r.uni(-0.62 * z - 3, yTop) : yTop + r.uni(0, 3),
      v: snow ? (wet ? r.uni(1.4, 2.1) : r.uni(0.7, 1.3)) * (sf < 0.85 ? 1.8 : 1) : r.uni(5.5, 8),
      size: snow ? (wet ? r.uni(0.008, 0.02) : r.uni(0.004, 0.011)) : r.uni(0.0012, 0.0022),
      t: 0, w: r.uni(0.8, 2.2), ph: r.uni(0, 6.28),
    };
  }
  _treeDrop(amount, world) {
    const r = this.r;
    const n = Math.min(6, 1 + Math.floor(amount * 4));
    for (let k = 0; k < n; k++) {
      const t = NEAR_TREES[(r.next() * NEAR_TREES.length) | 0];
      const b = project(t.x, t.y, t.z), top = project(t.x, t.y + t.h, t.z);
      if (!b) continue;
      const hgt = b.y - top.y;
      const y = top.y + hgt * r.uni(0.1, 0.85);
      const x = b.x + (r.next() - 0.5) * hgt * 0.42 * ((y - top.y) / hgt);
      const s = b.s;
      if (x < -50 || x > W + 50) continue;
      const big = r.uni(0.15, 0.45) * s;
      this.clumps.push({ x, y, vx: r.uni(-0.3, 0.3) * s, vy: 0, s, r: big, life: 2.5, a: 0.9, powder: false });
      this.clumps.push({ x, y: y + big, vx: 0, vy: 0.4 * s, s: s * 0.15, r: big * 1.5, life: 2, a: 0.35, powder: true });
    }
  }
  _slide(ev, world) {
    const r = this.r;
    if (ev.which === 'own') {
      const n = Math.min(10, 2 + Math.floor(ev.amount / 5));
      for (let i = 0; i < n; i++) this.slabs.push({ x: r.uni(0, W), y: r.uni(-120, -20), vy: r.uni(100, 300), w: r.uni(60, 260), h: r.uni(30, 90), rot: r.uni(-0.3, 0.3), vr: r.uni(-1, 1) });
    } else {
      const B = CHALET;
      for (let i = 0; i < 30; i++) {
        const u = r.uni(-1, 1);
        const p = project(B.x + u * (B.hx + 1), B.y + B.wall + 0.3, B.z - B.hz - 1.1);
        if (!p) continue;
        this.puffs.push({ x: p.x, y: p.y, vx: r.uni(-3, 3), vy: r.uni(0, 10), g: 9.8 * p.s, r: r.uni(0.3, 0.9) * p.s, gr: p.s * 0.6, a: 0.9, k: 0.9, t: 0, snow: true });
      }
    }
  }
  _icicleFall() {
    const ic = this.icicles[(this.r.next() * this.icicles.length) | 0];
    this.slabs.push({ x: ic.x, y: 20, vy: 50, w: ic.w, h: 40, rot: 0, vr: this.r.uni(-2, 2), ice: true });
  }
  _icLen(ic, world) { return world.ice.own * 3.4 * (0.06 + 0.94 * ic.f); }

  // ---------------- dessin ----------------
  draw(world, L, st, traffic) {
    const g = this.g, r = this.r;
    if (!this.streetLights && this.R.depth) this._initLights();
    g.setTransform(this.os, 0, 0, this.os, 0, 0);
    g.clearRect(0, 0, W, H);
    const Lr = this.lightRGB(L);
    const bright = clamp((Lr[0] + Lr[1] + Lr[2]) / 3, 0.02, 1.6);
    const night = L.darkOut;
    // fumée
    for (const s of this.smoke) {
      const p = project(s.x, s.y, s.z);
      if (!p || this.depthAt(p.x, p.y) < p.d * 0.97) continue;
      const rad = s.r * p.s * 2.2;
      g.globalAlpha = s.a * 0.55 * clamp(bright, 0.15, 1);
      g.drawImage(this.disc, p.x - rad, p.y - rad, rad * 2, rad * 2);
    }
    g.globalAlpha = 1;
    // piquet à neige gradué (20 cm rouge / blanc)
    const sd = world.meadow.depth / 100;
    const pb = project(STAKE.x, STAKE.y + sd, STAKE.z), pt = project(STAKE.x, STAKE.y + 2.0, STAKE.z);
    if (pb && pt && pb.y > pt.y) {
      const wpx = Math.max(2, 0.05 * pb.s);
      for (let k = 0; k < 10; k++) {
        const y0 = STAKE.y + k * 0.2, y1 = y0 + 0.2;
        if (y1 < STAKE.y + sd) continue;
        const a = project(STAKE.x, Math.max(y0, STAKE.y + sd), STAKE.z), b = project(STAKE.x, y1, STAKE.z);
        g.fillStyle = this.col(k % 2 ? [0.8, 0.8, 0.78] : [0.62, 0.07, 0.05], Lr);
        g.fillRect(a.x - wpx / 2, b.y, wpx, a.y - b.y + 0.5);
      }
      if (world.rail.depth > 0.5) { g.fillStyle = this.col([0.92, 0.94, 0.96], Lr); g.beginPath(); g.ellipse(pt.x, pt.y, wpx * 0.9, Math.min(6, world.rail.depth * 0.25 + 1), 0, Math.PI, 0); g.fill(); }
    }
    // stalactites du chalet voisin
    if (world.ice.roof > 1) {
      const B = CHALET;
      const a = project(B.x - B.hx - 0.88, B.y + B.wall - 0.05, B.z - B.hz - 1.1), b = project(B.x + B.hx + 0.88, B.y + B.wall - 0.05, B.z - B.hz - 1.1);
      if (a && b) {
        g.strokeStyle = this.col([0.75, 0.85, 0.92], Lr, 0.85); g.lineWidth = 1;
        for (const ic of this.small) {
          const x = mix(a.x, b.x, ic.u), y = mix(a.y, b.y, ic.u);
          const len = world.ice.roof / 100 * ic.f * a.s;
          if (len < 0.6) continue;
          g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + len); g.stroke();
        }
      }
    }
    // neige qui tombe des toits / bouffées
    for (const p of this.puffs) {
      if (p.d && this.occluded(p.x, p.y, p.d)) continue;
      g.globalAlpha = p.a * (p.snow ? 0.9 : 0.5) * clamp(bright, 0.2, 1);
      g.drawImage(this.disc, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
    }
    // paquets de neige tombant des sapins
    g.globalAlpha = 1;
    for (const c of this.clumps) {
      g.globalAlpha = c.a * clamp(bright, 0.25, 1) * (c.powder ? 0.6 : 1);
      g.drawImage(c.powder ? this.disc : this.discSharp, c.x - c.r, c.y - c.r, c.r * 2, c.r * 2);
    }
    g.globalAlpha = 1;
    // lumières nocturnes (halos)
    g.globalCompositeOperation = 'lighter';
    if (this.streetLights && L.street > 0.05) {
      for (const p of this.streetLights) {
        const a = L.street * 0.8 * p.k * this.lightAtt(p, p.wy, L);
        if (a < 0.02 || this.occluded(p.x, p.y, p.d)) continue;
        // halo plus large dans la brume légère
        const s = 5 + 6 * clamp(4000 / Math.max(L.vis, 300) - 0.3, 0, 1);
        g.globalAlpha = Math.min(1, a); g.drawImage(this.gSodium, p.x - s / 2, p.y - s / 2, s, s);
      }
    }
    if (this.windowLights && L.windows > 0.05) {
      for (const p of this.windowLights) {
        const a = L.windows * 0.6 * this.lightAtt(p, p.wy, L);
        if (a < 0.02 || this.occluded(p.x, p.y, p.d)) continue;
        const s = 2.2 * p.s; g.globalAlpha = a; g.drawImage(this.gWarm, p.x - s / 2, p.y - s / 2, s, s);
      }
    }
    if (traffic) traffic.drawLights(g, this, L);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    // précipitations
    this._drawPrecip(g, world, L, Lr, bright, 2.6, 1e9);
    // éclair
    if (this.bolt) {
      g.strokeStyle = 'rgba(235,240,255,0.95)'; g.lineWidth = 2.2; g.shadowColor = 'rgba(190,200,255,1)'; g.shadowBlur = 18;
      g.beginPath(); this.bolt.pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke();
      g.shadowBlur = 0;
    }
    // balcon
    this._drawRail(g, world, L, Lr);
    // flocons très proches (devant le balcon)
    this._drawPrecip(g, world, L, Lr, bright, 0, 2.6);
    // avant-toit + stalactites
    this._drawEave(g, world, L, Lr);
    // gouttes qui tombent
    g.fillStyle = this.col([0.7, 0.75, 0.8], Lr, 0.6);
    for (const d of this.drops) g.fillRect(d.x, d.y, 2, 9);
    for (const s of this.slabs) {
      g.save(); g.translate(s.x, s.y); g.rotate(s.rot);
      g.fillStyle = s.ice ? this.col([0.7, 0.8, 0.88], Lr, 0.8) : this.col([0.9, 0.92, 0.95], Lr, 0.92);
      g.filter = s.ice ? 'none' : 'blur(3px)';
      g.beginPath(); g.ellipse(0, 0, s.w / 2, s.h / 2, 0, 0, Math.PI * 2); g.fill();
      g.restore();
    }
    g.filter = 'none';
    // objectif : gouttes et flocons collés
    for (const d of this.lens) {
      const a = clamp(d.life, 0, 1);
      if (d.snow) { g.globalAlpha = 0.5 * a * clamp(bright, 0.3, 1); g.drawImage(this.disc, d.x - d.r, d.y - d.r, d.r * 2, d.r * 2); }
      else {
        const gr = g.createRadialGradient(d.x - d.r * 0.3, d.y - d.r * 0.3, 0, d.x, d.y, d.r);
        gr.addColorStop(0, `rgba(255,255,255,${0.22 * a})`); gr.addColorStop(0.7, `rgba(200,210,220,${0.08 * a})`); gr.addColorStop(1, `rgba(20,25,30,${0.28 * a})`);
        g.globalAlpha = 1; g.fillStyle = gr; g.beginPath(); g.arc(d.x, d.y, d.r, 0, Math.PI * 2); g.fill();
      }
    }
    g.globalAlpha = 1;
    // givre sur les bords de l'objectif par grand froid humide
    const T = world.Tloc ?? 0;
    if (T < -6) {
      const k = clamp((-6 - T) / 10, 0, 1) * 0.35;
      const gr = g.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, W * 0.62);
      gr.addColorStop(0, 'rgba(220,230,240,0)'); gr.addColorStop(1, `rgba(220,230,240,${k * clamp(bright, 0.3, 1)})`);
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
    }
    this._osd(g, world);
  }
  _drawPrecip(g, world, L, Lr, bright, zMin, zMax) {
    const b = clamp(bright * 1.1, 0.05, 1);
    const wind = this.wind || { wx: 0, wz: 0 };
    const flakeCol = this.col([0.74, 0.76, 0.8], Lr), rainCol = this.col([0.8, 0.83, 0.87], Lr);
    for (const f of this.flakes) {
      if (f.z < zMin || f.z >= zMax) continue;
      const p = project(f.x, CAM.y + f.y, f.z);
      if (!p || p.x < -40 || p.x > W + 40 || p.y < -40 || p.y > H + 40) continue;
      if (f.snow) {
        let rad = f.size * p.s;
        if (f.z < 3) {
          // flocons tout près de l'objectif : gros disques flous
          rad = Math.max(1, rad) + (3 - f.z) * 3;
          g.globalAlpha = 0.35 * b;
          g.drawImage(this.disc, p.x - rad, p.y - rad, rad * 2, rad * 2);
          continue;
        }
        // flou de bouger (pose ~1/40 s) : courte traînée verticale ; teinte grise contre le ciel clair,
        // blanche devant la forêt sombre, comme sur une vraie webcam
        const streak = f.v * 0.025 * p.s;
        const a = 0.9 * clamp(1.5 - f.z / 34, 0.35, 1);
        g.globalAlpha = a;
        g.fillStyle = flakeCol;
        if (rad < 1.3) g.fillRect(p.x - 0.6, p.y - streak, Math.max(1.1, rad * 1.6), Math.max(1.4, rad * 1.6 + streak));
        else { g.beginPath(); g.ellipse(p.x, p.y - streak / 2, rad, rad + streak / 2, 0, 0, 6.283); g.fill(); }
      } else {
        const sh = 0.03;
        const q = project(f.x - wind.wx * 1.5 * sh, CAM.y + f.y + f.v * sh, f.z - wind.wz * 1.5 * sh);
        if (!q) continue;
        g.globalAlpha = (f.z < 3 ? 0.12 : 0.28) * b;
        g.strokeStyle = rainCol; g.lineWidth = Math.max(0.8, f.size * p.s);
        g.beginPath(); g.moveTo(q.x, q.y); g.lineTo(p.x, p.y); g.stroke();
      }
    }
    g.globalAlpha = 1;
  }
  _drawRail(g, world, L, Lr) {
    const sunTo = Math.cos(L.sun.az - (CAM.heading + 180) * D);
    const sunF = Math.max(0, sunTo) * Math.max(Math.sin(L.sun.el), 0) * (1 - 0.8 * L.ov);
    const front = [0, 1, 2].map(i => Lr[i] * 0.72 + L.sunCol[i] * sunF * 0.6 * L.expo);
    const top = [0, 1, 2].map(i => Lr[i] * 1.05 + L.sunCol[i] * Math.max(Math.sin(L.sun.el), 0) * (1 - 0.8 * L.ov) * 0.5 * L.expo);
    const wet = world.rail.depth < 0.5 && (world.lastEnv.P > 0.1 || world.rail.melt > 0) ? 0.68 : 1;
    // éclairage de la texture (multiplication), en tenant compte de la courbe de tonalité
    const fac = (Lx) => { const v = [0, 1, 2].map(i => clamp(tone(0.3 * wet * Lx[i]) / 0.6, 0, 1) * 255 | 0); return `rgb(${v[0]},${v[1]},${v[2]})`; };
    if (!this.railLit) { this.railLit = document.createElement('canvas'); this.railLit.width = W; this.railLit.height = H - RT; }
    const lc = this.railLit, lg = lc.getContext('2d');
    lg.globalCompositeOperation = 'source-over'; lg.clearRect(0, 0, W, lc.height); lg.drawImage(this.railTex, 0, 0);
    lg.globalCompositeOperation = 'multiply';
    lg.fillStyle = fac(top); lg.fillRect(0, 0, W, 8);
    lg.fillStyle = fac(front); lg.fillRect(0, 8, W, lc.height - 8);
    lg.globalCompositeOperation = 'destination-in'; lg.drawImage(this.railTex, 0, 0);
    g.drawImage(lc, 0, RT);
    // coussin de neige
    const d = world.rail.depth;
    if (d > 0.2) {
      const hp = d * 3.0;
      const topY = x => RY - 8 - hp * (0.93 + 0.08 * this.railN[x | 0]);
      const lip = x => RY + Math.min(TH, hp * 0.3) * (0.55 + 0.45 * Math.abs(Math.sin(x * 0.05 + this.railN[x | 0] * 3)));
      const melt = world.rail.melt > 0.02;
      const snowC = melt ? [0.84, 0.87, 0.9] : [0.93, 0.95, 0.98];
      // face avant (corniche) éclairée comme la face avant du bois, un peu plus diffuse
      const fm = [0, 1, 2].map(i => mix(front[i], Lr[i], 0.5) * 0.92);
      g.fillStyle = this.col(snowC.map(v => v * 0.9), fm);
      g.beginPath(); g.moveTo(0, RY - 9);
      for (let x = 0; x <= W; x += 10) g.lineTo(x, RY - 9 + 2 * Math.sin(x * 0.07));
      for (let x = W; x >= 0; x -= 10) g.lineTo(x, lip(x));
      g.fill();
      // dessus
      g.fillStyle = this.col(snowC, top);
      g.beginPath(); g.moveTo(0, RY - 6);
      for (let x = 0; x <= W; x += 8) g.lineTo(x, topY(x));
      g.lineTo(W, RY - 6);
      for (let x = W; x >= 0; x -= 10) g.lineTo(x, RY - 8 + 2 * Math.sin(x * 0.07) + Math.min(6, hp * 0.12));
      g.closePath(); g.fill();
      // modelé doux de la surface
      const gr = g.createLinearGradient(0, RY - 8 - hp * 1.1, 0, RY);
      gr.addColorStop(0, 'rgba(255,255,255,0.10)'); gr.addColorStop(1, 'rgba(60,70,90,0.10)');
      g.fillStyle = gr; g.beginPath(); g.moveTo(0, RY - 6); for (let x = 0; x <= W; x += 8) g.lineTo(x, topY(x)); g.lineTo(W, RY - 6); g.closePath(); g.fill();
      if (melt) { g.fillStyle = this.col([0.5, 0.55, 0.6], Lr, 0.25); g.fillRect(0, RY - 10, W, 3); }
    }
  }
  _drawEave(g, world, L, Lr) {
    const base = 24;
    const wood = [0.22, 0.14, 0.08];
    const under = Lr.map(v => v * 0.55);
    g.fillStyle = this.col(wood, under);
    g.fillRect(0, 0, W, base);
    g.fillStyle = this.col(wood.map(v => v * 1.3), under);
    for (let x = 40; x < W; x += 150) { g.fillRect(x, 0, 26, base + 12); g.fillStyle = this.col([0.4, 0.3, 0.2], under); g.fillRect(x + 2, base + 4, 22, 7); g.fillStyle = this.col(wood.map(v => v * 1.3), under); }
    // neige qui déborde du toit
    const rd = world.ownRoof.depth;
    if (rd > 8) {
      g.fillStyle = this.col([0.9, 0.92, 0.95], Lr.map(v => v * 0.8));
      g.beginPath(); g.moveTo(0, 0);
      for (let x = 0; x <= W; x += 12) g.lineTo(x, base * 0.3 + (rd - 8) * 0.35 * (0.6 + 0.5 * Math.abs(Math.sin(x * 0.013 + 0.7))));
      g.lineTo(W, 0); g.fill();
    }
    // stalactites
    if (world.ice.own > 0.8) {
      for (const ic of this.icicles) {
        const len = this._icLen(ic, world);
        if (len < 2) continue;
        const w = ic.w * clamp(len / 60, 0.35, 1);
        const gr = g.createLinearGradient(ic.x - w / 2, 0, ic.x + w / 2, 0);
        gr.addColorStop(0, this.col([0.55, 0.65, 0.75], Lr, 0.65)); gr.addColorStop(0.35, this.col([0.95, 0.98, 1], Lr, 0.85)); gr.addColorStop(1, this.col([0.5, 0.6, 0.7], Lr, 0.6));
        g.fillStyle = gr;
        g.beginPath(); g.moveTo(ic.x - w / 2, base - 2);
        const n = 6;
        for (let i = 1; i <= n; i++) { const u = i / n; g.lineTo(ic.x - w / 2 * (1 - u) * (1 + 0.15 * Math.sin(u * 17 + ic.k * 9)), base + len * u); }
        for (let i = n; i >= 0; i--) { const u = i / n; g.lineTo(ic.x + w / 2 * (1 - u) * (1 + 0.15 * Math.cos(u * 13 + ic.k * 7)), base + len * u); }
        g.fill();
      }
    }
  }
  _osd(g, world) {
    const ld = legalDate(world.t * 3600000);
    const hh = String(ld.getUTCHours()).padStart(2, '0'), mm = String(ld.getUTCMinutes()).padStart(2, '0');
    const T = world.lastEnv.T1080;
    g.font = '600 19px "Barlow Condensed", "Arial Narrow", sans-serif';
    g.textBaseline = 'alphabetic';
    const txt = (s, x, y, al = 'left') => { g.textAlign = al; g.fillStyle = 'rgba(0,0,0,0.55)'; g.fillText(s, x + 1.5, y + 1.5); g.fillStyle = 'rgba(255,255,255,0.92)'; g.fillText(s, x, y); };
    txt('Hautes-Vosges · balcon du chalet · 1080 m', 18, 58);
    txt(`${JOURS[ld.getUTCDay()]} ${ld.getUTCDate()} ${MOIS[ld.getUTCMonth()]} ${ld.getUTCFullYear()}  ${hh}:${mm}`, W - 18, 58, 'right');
    g.font = '600 26px "Barlow Condensed", "Arial Narrow", sans-serif';
    txt(`${T >= 0 ? '' : '−'}${Math.abs(T).toFixed(1).replace('.', ',')} °C`, W - 18, 92, 'right');
  }
}
