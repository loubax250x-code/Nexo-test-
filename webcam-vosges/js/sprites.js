// Sprites procéduraux : sapins proches (avec carte de neige), voitures, déneigeuse.
import { RNG } from './rng.js';

function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
const rgb = (r, g, b, a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;

// Sapin / épicéa. Construit en 3D simplifiée : verticilles de branches réparties en azimut,
// dessinées de l'arrière vers l'avant, avec rameaux pendants (épicéa) et masses d'aiguilles.
// La carte de neige encode en R le seuil de charge à partir duquel le pixel est enneigé, en G la luminosité.
export function makeFir(seed, kind = 0, W = 320, H = 800) {
  const r = new RNG(seed);
  const col = canvas(W, H), sn = canvas(W, H);
  const c = col.getContext('2d'), s = sn.getContext('2d');
  const cx = W / 2 + r.uni(-3, 3);
  const top = 4, bottom = H * (kind === 2 ? 0.87 : 0.91);
  const pend = kind === 1 ? 1.0 : kind === 2 ? 0.35 : 0.7;    // importance des rameaux pendants
  const droopK = kind === 1 ? 0.30 : kind === 2 ? 0.10 : 0.20;
  const widthK = kind === 2 ? 0.40 : kind === 1 ? 0.44 : 0.47;
  // tronc
  const tg = c.createLinearGradient(0, top, 0, H);
  tg.addColorStop(0, rgb(22, 30, 24)); tg.addColorStop(0.75, rgb(34, 32, 26)); tg.addColorStop(1, rgb(66, 50, 38));
  c.fillStyle = tg;
  c.beginPath(); c.moveTo(cx - 1.5, top + 20); c.lineTo(cx + 1.5, top + 20); c.lineTo(cx + 9, H); c.lineTo(cx - 9, H); c.fill();
  c.fillStyle = 'rgba(20,16,12,0.55)'; c.beginPath(); c.moveTo(cx + 0.5, top + 20); c.lineTo(cx + 1.5, top + 20); c.lineTo(cx + 9, H); c.lineTo(cx + 3, H); c.fill();
  // branches
  const br = [];
  let y = top + 10;
  let gapSeed = 0;
  while (y < bottom) {
    const t = (y - top) / (bottom - top);
    // trous dans la silhouette : certaines hauteurs ont des branches plus courtes
    if (r.next() < 0.15) gapSeed = r.uni(0.55, 0.8); else gapSeed = 1;
    const L = (W * widthK) * Math.pow(t, 0.88) * r.uni(0.82, 1.06) * gapSeed + 3;
    const nb = 5 + Math.floor(r.next() * 3), ph = r.uni(0, 6.283);
    for (let k = 0; k < nb; k++) {
      const phi = ph + k * 6.283 / nb + r.uni(-0.35, 0.35);
      br.push({ y: y + r.uni(-3, 3), t, phi, len: L * r.uni(0.72, 1.04), depth: Math.cos(phi), sx: Math.sin(phi) });
    }
    y += (5 + 13 * Math.pow(t, 0.7)) * r.uni(0.75, 1.3);
  }
  br.sort((a, b) => a.depth - b.depth);
  const pal = kind === 1
    ? [[20, 34, 27], [27, 45, 33], [35, 57, 40], [49, 74, 50], [67, 93, 62]]
    : kind === 2 ? [[22, 38, 33], [29, 49, 40], [37, 60, 47], [52, 78, 58], [70, 96, 72]]
    : [[18, 32, 27], [24, 42, 34], [31, 53, 40], [45, 70, 50], [62, 88, 62]];
  const shadeCol = (ci, k) => { const p = pal[ci]; return rgb(p[0] * k, p[1] * k, p[2] * k, 0.96); };
  const S = []; // points de dessus de branche (pour la neige)
  for (const b of br) {
    const lit = 0.55 + 0.45 * (0.5 + 0.5 * b.depth); // arrière plus sombre
    const side = 1 + 0.08 * Math.sign(-b.sx);          // côté gauche un peu plus éclairé
    const n = Math.max(4, Math.floor(b.len * Math.abs(b.sx) / 2.6) + 3);
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const x = cx + b.sx * b.len * u;
      const yy = b.y + b.len * (droopK * Math.pow(u, 1.4) - (kind === 0 ? 0.07 : 0.03) * u * u * u) + b.depth * 3 * u;
      pts.push([x, yy, u]);
    }
    // axe
    c.strokeStyle = rgb(40 * lit, 32 * lit, 25 * lit, 0.8); c.lineWidth = 1.6;
    c.beginPath(); pts.forEach(([x, yy], i) => i ? c.lineTo(x, yy) : c.moveTo(x, yy)); c.stroke();
    for (const [x, yy, u] of pts) {
      if (u < 0.03) continue;
      const fade = 1 - 0.25 * u;
      // rameaux pendants (dessous, sombres)
      const nh = Math.floor((1 + 3 * pend) * r.uni(0.5, 1.2));
      for (let j = 0; j < nh; j++) {
        const len = r.uni(4, 9 + 14 * pend * b.t) * fade;
        const dx = r.uni(-2.5, 2.5) + b.sx * r.uni(0, 3);
        c.strokeStyle = shadeCol(Math.floor(r.next() * 2), lit * side * 0.9);
        c.lineWidth = r.uni(1.4, 2.6);
        c.beginPath(); c.moveTo(x + r.uni(-1.5, 1.5), yy); c.quadraticCurveTo(x + dx * 0.4, yy + len * 0.6, x + dx, yy + len); c.stroke();
      }
      // masse d'aiguilles autour de l'axe
      const nm = 3 + Math.floor(r.next() * 3);
      for (let j = 0; j < nm; j++) {
        const a = r.uni(0, 6.283), rr = r.uni(1, 4.5);
        const ci = r.next() < 0.5 ? 2 : r.next() < 0.6 ? 1 : 3;
        c.fillStyle = shadeCol(ci, lit * side);
        c.beginPath(); c.ellipse(x + Math.cos(a) * rr, yy + Math.sin(a) * rr * 0.6, r.uni(1.6, 3.4), r.uni(1.2, 2.4), r.uni(-0.6, 0.6), 0, 6.283); c.fill();
      }
      // pousses claires sur le dessus
      if (r.next() < 0.75) {
        const ci = r.next() < 0.6 ? 3 : 4;
        c.strokeStyle = shadeCol(ci, lit * side);
        c.lineWidth = r.uni(1.1, 1.9);
        const a = -Math.PI / 2 + r.uni(-1.1, 1.1) + b.sx * 0.5;
        const len = r.uni(2.5, 6);
        c.beginPath(); c.moveTo(x, yy - 1); c.lineTo(x + Math.cos(a) * len, yy - 1 + Math.sin(a) * len * 0.6); c.stroke();
      }
      if (b.depth > -0.45 && u > 0.12) S.push([x, yy, u, b]);
    }
  }
  // carte de neige : coussins posés sur le dessus des branches, irréguliers
  s.globalCompositeOperation = 'darken';
  s.fillStyle = 'rgb(255,255,255)';
  const per = new Map();
  for (const [x, yy, u, b] of S) {
    let o = per.get(b);
    if (!o) { o = { base: r.uni(0.03, 0.4) + (b.depth < 0 ? 0.15 : 0) + (1 - b.t) * 0.1, seg: r.uni(0, 0.3) }; per.set(b, o); }
    if (r.next() < 0.18) o.seg = r.uni(0, 0.4);
    const th0 = Math.min(0.95, o.base + o.seg + u * 0.22);
    const horiz = 0.4 + 0.6 * Math.abs(b.sx);
    for (let k = 0; k < 4; k++) {
      const th = Math.min(0.98, th0 + k * 0.16);
      const ry = (1.4 + k * 1.5) * r.uni(0.75, 1.25);
      const rx = (2.5 + k * 1.3) * r.uni(0.8, 1.3) * horiz + 1;
      s.fillStyle = rgb(th * 255, 110 + 45 * (3 - k) * (0.6 + 0.4 * b.depth), 0, 1);
      s.beginPath(); s.ellipse(x + r.uni(-1, 1), yy - ry * 0.5 - 1.2, rx, ry, b.sx * 0.15, 0, 6.283); s.fill();
    }
  }
  s.fillStyle = rgb(0.08 * 255, 200, 0); s.beginPath(); s.ellipse(cx, top + 10, 3, 6, 0, 0, 6.283); s.fill();
  // pas de neige sous les branches : on efface sous l'axe des branches avant
  s.globalCompositeOperation = 'destination-out';
  s.fillStyle = 'rgba(0,0,0,0.85)';
  for (const [x, yy, u, b] of S) if (b.depth > 0.2 && r.next() < 0.6) { s.beginPath(); s.ellipse(x, yy + 4.5, 2.5, 2, 0, 0, 6.283); s.fill(); }
  // la neige ne dépasse pas la silhouette de l'arbre de plus de quelques pixels
  s.globalCompositeOperation = 'destination-in';
  const m = canvas(W, H), mg = m.getContext('2d');
  mg.filter = 'blur(2px)'; mg.drawImage(col, 0, -3); mg.drawImage(col, 0, 0);
  s.drawImage(m, 0, 0);
  return { color: col, snow: sn, trunkFrac: 1 - bottom / H };
}

// Voiture vue de côté, légèrement du dessus, orientée vers la droite.
export function makeCar(seed, color) {
  const r = new RNG(seed);
  const W = 200, H = 90, c = canvas(W, H), g = c.getContext('2d');
  const body = color, dk = body.map(v => v * 0.6), lt = body.map(v => Math.min(255, v * 1.25 + 20));
  const type = r.next();
  const roofL = type < 0.4 ? 0.62 : 0.5; // break / compacte
  const y0 = 66, x0 = 12, x1 = 188;
  // toit vu du dessus
  g.fillStyle = rgb(...lt);
  g.beginPath(); g.moveTo(58, 22); g.lineTo(58 + 100 * roofL + 10, 22); g.lineTo(58 + 100 * roofL + 4, 30); g.lineTo(62, 30); g.fill();
  // carrosserie
  g.fillStyle = rgb(...body);
  g.beginPath();
  g.moveTo(x0, y0); g.lineTo(x0 + 2, 46); g.quadraticCurveTo(x0 + 6, 40, 40, 38);
  g.lineTo(58, 26); g.lineTo(58 + 100 * roofL + 6, 26); g.lineTo(150, 38); g.quadraticCurveTo(x1 - 4, 40, x1, 50); g.lineTo(x1, y0);
  g.closePath(); g.fill();
  // ombrage bas
  g.fillStyle = rgb(...dk); g.fillRect(x0 + 2, 56, x1 - x0 - 4, 10);
  // vitres
  g.fillStyle = 'rgb(38,48,62)';
  g.beginPath(); g.moveTo(46, 38); g.lineTo(61, 29); g.lineTo(58 + 100 * roofL + 3, 29); g.lineTo(143, 38); g.closePath(); g.fill();
  g.fillStyle = rgb(...body); g.fillRect(96, 29, 5, 10);
  g.fillStyle = 'rgba(160,190,210,0.25)'; g.beginPath(); g.moveTo(66, 31); g.lineTo(90, 31); g.lineTo(84, 37); g.lineTo(56, 37); g.fill();
  // poignées, phares
  g.fillStyle = rgb(...dk); g.fillRect(84, 44, 8, 2); g.fillRect(118, 44, 8, 2);
  g.fillStyle = 'rgb(235,235,220)'; g.fillRect(x1 - 6, 46, 6, 5);
  g.fillStyle = 'rgb(200,30,30)'; g.fillRect(x0, 46, 5, 6);
  // roues
  for (const wx of [44, 156]) {
    g.fillStyle = 'rgb(18,18,20)'; g.beginPath(); g.arc(wx, 66, 13, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgb(120,122,126)'; g.beginPath(); g.arc(wx, 66, 6, 0, Math.PI * 2); g.fill();
  }
  // neige sur le toit (carte de neige)
  const sn = canvas(W, H), s = sn.getContext('2d');
  s.fillStyle = rgb(0.2 * 255, 200, 0);
  s.beginPath(); s.moveTo(60, 26); s.quadraticCurveTo(100, 14, 58 + 100 * roofL + 6, 26); s.lineTo(58 + 100 * roofL, 23); s.lineTo(62, 23); s.fill();
  return { color: c, snow: sn, len: 4.4, hgt: 4.4 * H / (x1 - x0) };
}

export function makePlow() {
  const W = 300, H = 130, c = canvas(W, H), g = c.getContext('2d');
  // caisse / saleuse
  g.fillStyle = 'rgb(70,72,76)'; g.fillRect(20, 40, 160, 58);
  g.fillStyle = 'rgb(95,98,104)'; g.fillRect(24, 30, 150, 14);
  g.fillStyle = 'rgb(55,57,60)'; for (let i = 0; i < 7; i++) g.fillRect(30 + i * 21, 48, 3, 44);
  // cabine orange
  g.fillStyle = 'rgb(232,118,20)';
  g.beginPath(); g.moveTo(182, 98); g.lineTo(182, 34); g.lineTo(236, 34); g.lineTo(252, 62); g.lineTo(256, 98); g.fill();
  g.fillStyle = 'rgb(40,52,64)'; g.beginPath(); g.moveTo(190, 40); g.lineTo(232, 40); g.lineTo(244, 62); g.lineTo(190, 62); g.fill();
  g.fillStyle = 'rgb(250,250,250)'; g.fillRect(186, 74, 60, 5);
  // gyrophares
  g.fillStyle = 'rgb(255,170,20)'; g.fillRect(196, 26, 10, 8); g.fillRect(222, 26, 10, 8);
  // lame
  g.fillStyle = 'rgb(240,170,20)';
  g.beginPath(); g.moveTo(258, 70); g.lineTo(292, 84); g.lineTo(296, 118); g.lineTo(256, 112); g.fill();
  g.fillStyle = 'rgb(30,30,30)'; for (let i = 0; i < 4; i++) g.fillRect(262 + i * 8, 86 + i * 2, 4, 22);
  g.fillStyle = 'rgb(210,40,30)'; g.fillRect(16, 82, 6, 8);
  for (const wx of [52, 140, 214]) {
    g.fillStyle = 'rgb(16,16,18)'; g.beginPath(); g.arc(wx, 104, 17, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgb(110,112,116)'; g.beginPath(); g.arc(wx, 104, 7, 0, Math.PI * 2); g.fill();
  }
  return { color: c, snow: null, len: 9.5, hgt: 9.5 * H / 290 };
}

export const CAR_COLORS = [[225, 228, 232], [30, 32, 36], [150, 22, 26], [38, 62, 120], [140, 144, 150], [190, 192, 196], [44, 78, 52], [95, 60, 40], [220, 220, 214]];
