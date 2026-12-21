// Construction de la maison : R+1 avec combles, charpente traditionnelle, tuiles, pignons maçonnés.
import * as THREE from 'three';
import { InstGroup, Structure, wedgeGeometry, GROUND } from './structure.js';
import { makeSimMaterial } from './materials.js';
import { Catalog, FurnitureSet, Furn } from './furniture.js';

const D2R = Math.PI / 180, PITCH = 40 * D2R;
const T40 = Math.tan(PITCH), C40 = Math.cos(PITCH), S40 = Math.sin(PITCH);
export const HD = { X0: -6, X1: 6, Z0: -4.5, Z1: 4.5, TH: 0.25, G0: 0.2, G1: 2.7, F1: 2.95, C1: 5.45, A1: 5.65, KNEE: 6.15, PLATE: 6.3, RIDGE: 6.3 + 4.5 * T40 };
export const roofBottomY = (z) => HD.PLATE + (4.5 - Math.abs(z)) * T40;

export const ROOMS = [
  { name: 'le salon', level: 0, x0: -5.75, x1: -1.075, z0: -4.25, z1: 4.25, y0: 0.2, y1: 2.7, tint: 0xe3d5bd, floor: 0 },
  { name: 'l\u2019entrée', level: 0, x0: -0.925, x1: 1.425, z0: -4.25, z1: 4.25, y0: 0.2, y1: 2.7, tint: 0xdedbd3, floor: 1 },
  { name: 'la cuisine', level: 0, x0: 1.575, x1: 5.75, z0: -4.25, z1: 0.425, y0: 0.2, y1: 2.7, tint: 0xeee0b0, floor: 1 },
  { name: 'la salle d\u2019eau', level: 0, x0: 1.575, x1: 5.75, z0: 0.575, z1: 4.25, y0: 0.2, y1: 2.7, tint: 0xd3e3e8, floor: 1 },
  { name: 'la chambre parentale', level: 1, x0: -5.75, x1: -1.075, z0: 0.275, z1: 4.25, y0: 2.95, y1: 5.45, tint: 0xb7c6aa, floor: 0 },
  { name: 'le bureau', level: 1, x0: -5.75, x1: -1.075, z0: -4.25, z1: 0.125, y0: 2.95, y1: 5.45, tint: 0xaec1d8, floor: 0 },
  { name: 'le palier', level: 1, x0: -0.925, x1: 1.425, z0: -4.25, z1: 4.25, y0: 2.95, y1: 5.45, tint: 0xe8e4dc, floor: 0 },
  { name: 'la chambre d\u2019enfant', level: 1, x0: 1.575, x1: 5.75, z0: 0.575, z1: 4.25, y0: 2.95, y1: 5.45, tint: 0xf2cdb6, floor: 0 },
  { name: 'la salle de bain', level: 1, x0: 1.575, x1: 5.75, z0: -4.25, z1: 0.425, y0: 2.95, y1: 5.45, tint: 0xd9e6eb, floor: 1 },
  { name: 'les combles', level: 2, x0: -5.75, x1: 5.75, z0: -3.05, z1: 3.05, y0: 5.65, y1: 8.4, tint: 0xffffff, floor: 2 },
];

function roomAt(x, y, z) {
  for (let i = 0; i < ROOMS.length; i++) { const r = ROOMS[i]; if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1 && y >= r.y0 - 0.05 && y <= r.y1 + 0.05) return i; }
  return -1;
}

export function buildHouse(scene, T, opts) {
  const std = opts.standard;
  const box = new THREE.BoxGeometry(1, 1, 1);
  const pal = ROOMS.map(r => new THREE.Color(r.tint)).concat([new THREE.Color(0xffffff)]);
  const wallMat = makeSimMaterial({ mode: 1, instanced: true, standard: std, mapA: T.crepi, sA: 1.5, mapB: T.plaster, sB: 1.3, mapC: T.blocks, sC: 1, extColor: 0xf3e7d2, roughness: 0.92 });
  const partMat = makeSimMaterial({ mode: 5, instanced: true, standard: std, mapA: T.plaster, sA: 1.3, roughness: 0.9 });
  partMat.userData.u.uPal = { value: pal };
  partMat.onBeforeCompile = ((orig) => (sh) => { orig(sh); sh.uniforms.uPal = partMat.userData.u.uPal; sh.fragmentShader = sh.fragmentShader.replace('uniform vec4 uScale;', 'uniform vec4 uScale; uniform vec3 uPal[11];').replace('sCol = texture2D(uMapA, sUV * uScale.x).rgb * (sAN.z > 0.5 ? vSimTint : vec3(0.95));', 'sCol = texture2D(uMapA, sUV * uScale.x).rgb * (sAN.z > 0.5 ? (vSimLN.z > 0.0 ? vSimTint : uPal[int(vSimSt.z + 0.5)]) : vec3(0.95));'); })(partMat.onBeforeCompile);
  const floorMat = makeSimMaterial({ mode: 2, instanced: true, standard: std, mapA: T.parquet, sA: 2, mapB: T.tiles, sB: 1.2, mapC: T.boards, sC: 1.2, mapD: T.plaster, sD: 1.4, roughness: 0.7 });
  const timberMat = makeSimMaterial({ mode: 0, instanced: true, standard: std, mapA: T.wood, sA: 1.2, roughness: 0.8 });
  const tileMat = makeSimMaterial({ mode: 3, instanced: true, standard: std, mapA: T.roof, sA: 2, mapB: T.wood, sB: 1, roughness: 0.8 });
  const groups = {
    ext: new InstGroup('ext', box, wallMat, 420),
    wedge: new InstGroup('wedge', wedgeGeometry(), wallMat, 40),
    part: new InstGroup('part', box, partMat, 140),
    floor: new InstGroup('floor', box, floorMat, 150),
    timber: new InstGroup('timber', box, timberMat, 300),
    tile: new InstGroup('tile', box, tileMat, 100),
  };
  const S = new Structure(scene, groups);
  S.roofY = roofBottomY;
  S.rooms = ROOMS;
  const F = new FurnitureSet(scene, T, std);
  const windows = [], doors = [], conns = [];
  const wallLines = [];

  // ---------- Murs ----------
  function wallLine(o) {
    const L = { o, chunks: [] };
    const ys = new Set(o.rows);
    for (const op of o.openings) { if (op.y0 > o.rows[0] && op.y0 < o.rows[o.rows.length - 1]) ys.add(op.y0); if (op.y1 > o.rows[0] && op.y1 < o.rows[o.rows.length - 1]) ys.add(op.y1); }
    const yl = [...ys].sort((a, b) => a - b);
    for (let r = 0; r < yl.length - 1; r++) {
      const yb = yl[r], yt = yl[r + 1];
      if (yt - yb < 0.01) continue;
      const ops = o.openings.filter(op => op.y0 < yt - 1e-3 && op.y1 > yb + 1e-3);
      const hard = [o.a0, o.a1];
      for (const op of ops) hard.push(op.a0, op.a1);
      const soft = [];
      const n = Math.max(1, Math.round((o.a1 - o.a0) / o.chunk));
      for (let i = 1; i < n; i++) soft.push(o.a0 + i * (o.a1 - o.a0) / n);
      let cuts = hard.concat(soft.filter(s => hard.every(h => Math.abs(h - s) > 0.32)));
      cuts = cuts.sort((a, b) => a - b).filter((v, i, a) => i === 0 || v - a[i - 1] > 0.01);
      let prev = null;
      for (let i = 0; i < cuts.length - 1; i++) {
        const s0 = cuts[i], s1 = cuts[i + 1], mid = (s0 + s1) / 2;
        if (ops.some(op => mid > op.a0 && mid < op.a1)) { prev = null; continue; }
        const e = makeWallChunk(o, s0, s1, yb, yt);
        L.chunks.push(e);
        if (prev && Math.abs(prev._a1 - s0) < 1e-3) { e.archL = prev; prev.archR = e; }
        prev = e;
      }
    }
    wallLines.push(L);
    return L;
  }
  function makeWallChunk(o, s0, s1, yb, yt, wedge, wedgeSide) {
    const mid = (s0 + s1) / 2, yc = (yb + yt) / 2, len = s1 - s0, h = yt - yb;
    const pos = o.axis === 'x' ? [mid, yc, o.c] : [o.c, yc, mid];
    let rotY = o.axis === 'x' ? 0 : -Math.PI / 2;
    if (wedge && wedgeSide < 0) rotY = o.axis === 'x' ? Math.PI : Math.PI / 2;
    // pièces de part et d'autre
    const nx = o.axis === 'x' ? 0 : 1, nz = o.axis === 'x' ? 1 : 0, off = o.thick / 2 + 0.25;
    const rA = roomAt(pos[0] + nx * off, yc, pos[2] + nz * off), rB = roomAt(pos[0] - nx * off, yc, pos[2] - nz * off);
    let tint = 0xffffff, variant = o.variant || 0;
    if (o.kind === 'wall') { const r = rA >= 0 ? rA : rB; if (r >= 0) tint = ROOMS[r].tint; }
    else {
      // cloison : face locale +z -> tint, face -z -> palette
      const lpz = o.axis === 'x' ? rA : rB, lmz = o.axis === 'x' ? rB : rA;
      tint = lpz >= 0 ? ROOMS[lpz].tint : 0xf2f0ec; variant = lmz >= 0 ? lmz : 10;
    }
    const e = S.add({
      kind: o.kind, label: o.label, group: wedge ? 'wedge' : o.group, pos, rotY, size: [len, h, o.thick], smat: o.smat, fire: o.fire,
      nonflam: o.nonflam, tint, variant, wedge: !!wedge, collide: true,
      sep: (rA !== rB) ? [Math.max(rA, rB) === rA ? rA : rB, Math.max(rA, rB) === rA ? rB : rA] : null,
    });
    if (e.sep && e.sep[0] < 0) e.sep = [e.sep[1], -1];
    e.sepArea = len * h * (wedge ? 0.5 : 1);
    e._a0 = s0; e._a1 = s1; e.line = o.name;
    return e;
  }

  const ROWS_GF = [0, 1.35, HD.G1], ROWS_1F = [HD.G1, 4.1, HD.C1];
  const ext = { kind: 'wall', group: 'ext', smat: 'masonry', thick: HD.TH, chunk: 1.5, label: 'Mur extérieur en parpaings enduits', nonflam: 'masonry' };
  const WIN = [
    { wall: 'front', a0: -4.5, a1: -2.7, y0: 1.1, y1: 2.35, room: 0 },
    { wall: 'left', a0: -0.9, a1: 0.9, y0: 1.1, y1: 2.35, room: 0 },
    { wall: 'back', a0: -4.6, a1: -3.0, y0: 0.2, y1: 2.35, room: 0, french: true },
    { wall: 'back', a0: 3.2, a1: 4.6, y0: 1.2, y1: 2.35, room: 2 },
    { wall: 'right', a0: -3.2, a1: -1.8, y0: 1.2, y1: 2.35, room: 2 },
    { wall: 'front', a0: 3.3, a1: 4.1, y0: 1.6, y1: 2.35, room: 3 },
    { wall: 'front', a0: -4.2, a1: -2.6, y0: 3.85, y1: 5.1, room: 4 },
    { wall: 'back', a0: -4.2, a1: -2.6, y0: 3.85, y1: 5.1, room: 5 },
    { wall: 'left', a0: -3.7, a1: -2.7, y0: 3.85, y1: 5.1, room: 5 },
    { wall: 'front', a0: 2.8, a1: 4.4, y0: 3.85, y1: 5.1, room: 7 },
    { wall: 'back', a0: 3.4, a1: 4.2, y0: 4.3, y1: 5.1, room: 8 },
    { wall: 'right', a0: 1.8, a1: 3.0, y0: 3.85, y1: 5.1, room: 7 },
    { wall: 'front', a0: -0.4, a1: 0.4, y0: 4.0, y1: 5.1, room: 6 },
    { wall: 'left', a0: -0.45, a1: 0.45, y0: 6.93, y1: 7.56, room: 9 },
    { wall: 'right', a0: -0.45, a1: 0.45, y0: 6.93, y1: 7.56, room: 9 },
  ];
  const FRONT_DOOR = { wall: 'front', a0: -0.5, a1: 0.5, y0: 0.2, y1: 2.3 };
  const opsOf = (w) => WIN.filter(o => o.wall === w).concat(w === 'front' ? [FRONT_DOOR] : []);
  const front = wallLine({ ...ext, name: 'front', axis: 'x', c: 4.375, a0: -6, a1: 6, rows: [...ROWS_GF, ...ROWS_1F.slice(1), HD.KNEE], openings: opsOf('front') });
  const back = wallLine({ ...ext, name: 'back', axis: 'x', c: -4.375, a0: -6, a1: 6, rows: [...ROWS_GF, ...ROWS_1F.slice(1), HD.KNEE], openings: opsOf('back') });
  const sideRows = [...ROWS_GF, ...ROWS_1F.slice(1), HD.PLATE];
  const left = wallLine({ ...ext, name: 'left', axis: 'z', c: -5.875, a0: -4.25, a1: 4.25, rows: sideRows, openings: opsOf('left') });
  const right = wallLine({ ...ext, name: 'right', axis: 'z', c: 5.875, a0: -4.25, a1: 4.25, rows: sideRows, openings: opsOf('right') });
  // Pignons : rangs triangulaires au-dessus de la sablière
  const gableRows = [6.3, 6.93, 7.56, 8.19, 8.82, 9.45, HD.RIDGE];
  const hw = (y) => Math.max(0, 4.5 - (y - HD.PLATE) / T40);
  for (const L of [left, right]) {
    const o = { ...L.o, label: 'Pignon en parpaings', variant: 1 };
    for (let r = 0; r < gableRows.length - 1; r++) {
      const yb = gableRows[r], yt = gableRows[r + 1];
      const h1 = hw(yt), h0 = hw(yb);
      const ops = o.openings.filter(op => op.y0 < yt - 1e-3 && op.y1 > yb + 1e-3);
      let prev = null;
      if (h1 > 0.05) {
        const hard = [-h1, h1]; for (const op of ops) hard.push(op.a0, op.a1);
        const n = Math.max(1, Math.round(2 * h1 / 1.5)); const soft = [];
        for (let i = 1; i < n; i++) soft.push(-h1 + i * 2 * h1 / n);
        let cuts = hard.concat(soft.filter(s => hard.every(h => Math.abs(h - s) > 0.32))).sort((a, b) => a - b).filter((v, i, a) => i === 0 || v - a[i - 1] > 0.01);
        const wl = makeWallChunk(o, -h0, -h1, yb, yt, true, -1); wl.gable = true; L.chunks.push(wl); prev = wl;
        for (let i = 0; i < cuts.length - 1; i++) {
          const s0 = cuts[i], s1 = cuts[i + 1], mid = (s0 + s1) / 2;
          if (ops.some(op => mid > op.a0 && mid < op.a1)) { prev = null; continue; }
          const e = makeWallChunk(o, s0, s1, yb, yt); e.gable = true; L.chunks.push(e);
          if (prev) { e.archL = prev; prev.archR = e; } prev = e;
        }
        const wr = makeWallChunk(o, h1, h0, yb, yt, true, 1); wr.gable = true; L.chunks.push(wr);
        if (prev) { wr.archL = prev; prev.archR = wr; }
      } else {
        const wl = makeWallChunk(o, -h0, 0, yb, yt, true, -1), wr = makeWallChunk(o, 0, h0, yb, yt, true, 1);
        wl.gable = wr.gable = true; L.chunks.push(wl, wr); wl.archR = wr; wr.archL = wl;
      }
    }
  }
  for (const L of [left, right]) for (const e of L.chunks) if (e.aabb.min.y >= HD.C1 - 0.01) e.gable = true;

  // ---------- Cloisons ----------
  const part = { kind: 'partition', group: 'part', smat: 'plaster', fire: 'plasterboard', chunk: 1.4, label: 'Cloison en plaque de plâtre' };
  const DOORS = [
    { line: 'x-1', a0: 0.9, a1: 2.3, y0: 0.2, y1: 2.4, passage: true, a: 0, b: 1 },
    { line: 'x1.5', a0: -3.6, a1: -2.8, y0: 0.2, y1: 2.25, a: 1, b: 2, hinge: -1 },
    { line: 'x1.5', a0: 3.3, a1: 4.1, y0: 0.2, y1: 2.25, a: 1, b: 3, hinge: 1 },
    { line: 'x-1', a0: 1.5, a1: 2.3, y0: 2.95, y1: 5.0, a: 6, b: 4, hinge: 1 },
    { line: 'x-1', a0: -2.2, a1: -1.4, y0: 2.95, y1: 5.0, a: 6, b: 5, hinge: -1 },
    { line: 'x1.5', a0: 3.3, a1: 4.1, y0: 2.95, y1: 5.0, a: 6, b: 7, hinge: -1 },
    { line: 'x1.5', a0: -2.2, a1: -1.4, y0: 2.95, y1: 5.0, a: 6, b: 8, hinge: -1 },
  ];
  const dOps = (line, lo, hi) => DOORS.filter(d => d.line === line && d.y0 >= lo - 0.01 && d.y1 <= hi + 0.01).map(d => ({ a0: d.a0, a1: d.a1, y0: d.y0, y1: d.y1 }));
  const pl = [];
  pl.push(wallLine({ ...part, name: 'x-1g', label: 'Cloison porteuse (ossature bois et plâtre)', axis: 'z', c: -1.0, a0: -4.25, a1: 4.25, thick: 0.15, rows: [HD.G0, HD.G1], openings: dOps('x-1', 0, 2.7) }));
  pl.push(wallLine({ ...part, name: 'x15g', label: 'Cloison porteuse (ossature bois et plâtre)', axis: 'z', c: 1.5, a0: -4.25, a1: 4.25, thick: 0.15, rows: [HD.G0, HD.G1], openings: dOps('x1.5', 0, 2.7) }));
  pl.push(wallLine({ ...part, name: 'z05g', axis: 'x', c: 0.5, a0: 1.575, a1: 5.75, thick: 0.1, rows: [HD.G0, HD.G1], openings: [] }));
  pl.push(wallLine({ ...part, name: 'x-1f', label: 'Cloison porteuse (ossature bois et plâtre)', axis: 'z', c: -1.0, a0: -4.25, a1: 4.25, thick: 0.15, rows: [HD.F1, HD.C1], openings: dOps('x-1', 2.9, 5.5) }));
  pl.push(wallLine({ ...part, name: 'x15f', label: 'Cloison porteuse (ossature bois et plâtre)', axis: 'z', c: 1.5, a0: -4.25, a1: 4.25, thick: 0.15, rows: [HD.F1, HD.C1], openings: dOps('x1.5', 2.9, 5.5) }));
  pl.push(wallLine({ ...part, name: 'z05f', axis: 'x', c: 0.5, a0: 1.575, a1: 5.75, thick: 0.1, rows: [HD.F1, HD.C1], openings: [] }));
  pl.push(wallLine({ ...part, name: 'z02f', axis: 'x', c: 0.2, a0: -5.75, a1: -1.075, thick: 0.1, rows: [HD.F1, HD.C1], openings: [] }));

  // ---------- Sols ----------
  // dalle du rez-de-chaussée (béton) + revêtements
  for (let i = 0; i < 4; i++) {
    const r = ROOMS[i];
    S.add({ kind: 'slab', label: i === 0 ? 'Parquet sur dalle béton' : 'Carrelage sur dalle béton', group: 'floor', pos: [(r.x0 + r.x1) / 2, 0.1, (r.z0 + r.z1) / 2], size: [r.x1 - r.x0 + 0.1, 0.2, r.z1 - r.z0 + 0.1], fixed: true, smat: 'stone', nonflam: 'concrete', variant: r.floor, tint: i === 0 ? 0xffffff : 0xffffff });
  }
  S.add({ kind: 'slab', label: 'Seuil en pierre', group: 'floor', pos: [0, 0.1, 4.75], size: [1.4, 0.2, 0.5], fixed: true, smat: 'stone', nonflam: 'stone', variant: 1, tint: 0xb8b2a6 });
  // planchers bois (étage et combles)
  const xZones = [[-5.85, -1.0], [-1.0, 0.4], [0.4, 1.5], [1.5, 5.85]];
  const zCuts = [-4.35, -2.9, -1.45, 0, 1.45, 2.9, 4.35];
  const hole = { x0: 0.4, x1: 1.5, z0: -0.7, z1: 3.0 };
  function floorLevel(yb, yt, label) {
    const out = [];
    for (const [x0, x1] of xZones) for (let i = 0; i < zCuts.length - 1; i++) {
      let segs = [[zCuts[i], zCuts[i + 1]]];
      if (x0 >= hole.x0 - 1e-3 && x1 <= hole.x1 + 1e-3) {
        segs = [];
        const [a, b] = [zCuts[i], zCuts[i + 1]];
        if (a < hole.z0) segs.push([a, Math.min(b, hole.z0)]);
        if (b > hole.z1) segs.push([Math.max(a, hole.z1), b]);
      }
      for (const [z0, z1] of segs) {
        if (z1 - z0 < 0.05) continue;
        const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
        const ra = roomAt(cx, yt + 0.3, cz), rb = roomAt(cx, yb - 0.3, cz);
        const fl = ra >= 0 ? ROOMS[ra].floor : 0;
        const e = S.add({ kind: 'floor', label, group: 'floor', pos: [cx, (yb + yt) / 2, cz], size: [x1 - x0 - 0.004, yt - yb, z1 - z0 - 0.004], smat: 'floor', fire: 'floorwood', variant: fl, tint: fl === 0 ? 0xffffff : fl === 2 ? 0xe8dcc8 : 0xffffff, span: 'x', shrink: [0.13, 0.02, 0.05] });
        e.sep = [ra, rb]; if (e.sep[0] < 0) e.sep = [rb, -1]; e.sepArea = (x1 - x0) * (z1 - z0); e.below = rb; e.above = ra;
        out.push(e);
      }
    }
    return out;
  }
  const floor1 = floorLevel(HD.G1, HD.F1, 'Plancher bois (solives, parquet, plafond plâtre)');
  const floor2 = floorLevel(HD.C1, HD.A1, 'Plancher des combles (solives et planches)');
  // poutres maîtresses sous le bord de la trémie
  const beams = [];
  for (const [yb, yt] of [[HD.G1 - 0.25, HD.G1], [HD.C1 - 0.25, HD.C1]]) {
    const e = S.add({ kind: 'beam', label: 'Poutre maîtresse en chêne', group: 'timber', pos: [0.4, (yb + yt) / 2, 0], size: [0.2, 0.25, 8.5], smat: 'wood', fire: 'timber', tint: 0x9a6a40, span: 'manual', supports: [], shrink: [0.03, 0.02, 0.06] });
    beams.push(e);
  }

  // ---------- Escaliers ----------
  const stairs = [];
  function stair(yb, yt, botSup, topSup) {
    const n = 15, rise = (yt - yb) / n, go = 0.26, z0 = 3.0;
    const run = go * (n - 1), len = Math.hypot(run, yt - yb), ang = Math.atan2(yt - yb, run);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI + ang);
    const strs = [];
    for (const x of [0.555, 1.395]) {
      const cz = z0 - run / 2, cy = (yb + yt) / 2 - 0.16;
      strs.push(S.add({ kind: 'stair', label: 'Limon d\u2019escalier en chêne', group: 'timber', pos: [x, cy, cz], quat: q, size: [0.05, 0.28, len + 0.25], smat: 'wood', fire: 'timber', tint: 0x8a5a33, span: 'manual', supports: [], sides: [], collide: false, shrink: [0.01, 0.02, 0.2] }));
    }
    for (let k = 1; k < n; k++) {
      const top = yb + k * rise, zc = z0 - (k - 0.5) * go;
      const e = S.add({ kind: 'stair', label: 'Marche d\u2019escalier en chêne', group: 'timber', pos: [0.975, top - 0.025, zc - 0.01], size: [0.8, 0.05, 0.29], smat: 'wood', fire: 'hardwood', tint: 0xa06a3a, supports: strs, sides: [0, 0] });
      stairs.push(e);
    }
    return strs;
  }

  // ---------- Charpente ----------
  const timber = (o) => S.add({ group: 'timber', smat: 'wood', fire: 'timber', tint: 0xb08a5c, ...o });
  const segX = [[-5.75, -2.0], [-2.0, 2.0], [2.0, 5.75]];
  const plates = [];
  for (const zc of [4.375, -4.375]) for (const [a, b] of [[-6, -2], [-2, 2], [2, 6]]) {
    plates.push(timber({ kind: 'plate', label: 'Sablière en chêne', pos: [(a + b) / 2, (HD.KNEE + HD.PLATE) / 2, zc], size: [b - a - 0.004, HD.PLATE - HD.KNEE, HD.TH], tint: 0x8f6a44 }));
  }
  // fermes (x = ±2)
  const truss = {};
  for (const xt of [-2, 2]) {
    const prs = [];
    for (const sgn of [1, -1]) {
      const zc = 2.16, topY = 7.339 + (3 - zc) * T40;
      const n = new THREE.Vector3(0, C40, S40 * sgn);
      const c = new THREE.Vector3(xt, topY, zc * sgn).addScaledVector(n, -0.1);
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), PITCH * sgn);
      prs.push(timber({ kind: 'principal', label: 'Arbalétrier de ferme', pos: c.toArray(), quat: q, size: [0.15, 0.2, 5.33], supports: [], shrink: [0.02, 0.02, 0.3] }));
    }
    const collar = timber({ kind: 'beam', label: 'Entrait retroussé', pos: [xt, 7.9, 0], size: [0.15, 0.2, 4.0], supports: prs, sides: [-1, 1], span: 'manual', shrink: [0.02, 0.02, 0.15] });
    const kp = timber({ kind: 'post', label: 'Poinçon', pos: [xt, (8.0 + HD.RIDGE - 0.25) / 2, 0], size: [0.15, HD.RIDGE - 0.25 - 8.0, 0.15], supports: [collar], shrink: [0.02, 0.06, 0.02] });
    truss[xt] = { prs, collar, kp };
  }
  // pannes et faîtage
  const findIn = (list, x, y, z) => list.filter(e => x >= e.aabb.min.x - 0.01 && x <= e.aabb.max.x + 0.01 && y >= e.aabb.min.y - 0.01 && y <= e.aabb.max.y + 0.01 && z >= e.aabb.min.z - 0.01 && z <= e.aabb.max.z + 0.01);
  const gableOf = (x) => (x < 0 ? left : right).chunks;
  const purlins = { };
  for (const zp of [3.0, 1.5, -1.5, -3.0, 0]) {
    const ridge = zp === 0;
    const top = ridge ? HD.RIDGE : roofBottomY(zp);
    const hgt = ridge ? 0.25 : 0.22, yc = top - hgt / 2;
    const arr = [];
    for (const [a, b] of segX) {
      const sup = [], sides = [];
      const gx = a < -5 ? -5.875 : b > 5 ? 5.875 : null;
      if (gx !== null) { for (const g of findIn(gableOf(gx), gx, yc, zp)) { sup.push(g); sides.push(gx < 0 ? -1 : 1); } }
      for (const xt of [-2, 2]) if (Math.abs(a - xt) < 0.01 || Math.abs(b - xt) < 0.01) {
        const t = truss[xt]; const s = Math.abs(a - xt) < 0.01 ? -1 : 1;
        if (ridge) { sup.push(t.kp); sides.push(s); }
        else { sup.push(t.prs[zp > 0 ? 0 : 1]); sides.push(s); }
      }
      arr.push(timber({ kind: ridge ? 'ridge' : 'purlin', label: ridge ? 'Faîtage en sapin' : 'Panne en sapin', pos: [(a + b) / 2, yc, zp], size: [b - a - 0.004, hgt, 0.16], supports: sup, sides, span: 'manual', shrink: [0.06, 0.02, 0.02] }));
    }
    for (const gx of [-5.875, 5.875]) {
      const sup = findIn(gableOf(gx), gx, yc, zp);
      const x0 = gx < 0 ? -6.45 : 6.0, x1 = gx < 0 ? -6.0 : 6.45;
      arr.push(timber({ kind: ridge ? 'ridge' : 'purlin', label: ridge ? 'Faîtage (débord)' : 'Panne (débord de toit)', pos: [(x0 + x1) / 2, yc, zp], size: [x1 - x0 - 0.004, hgt, 0.16], supports: sup, sides: sup.map(() => 0), shrink: [0.02, 0.02, 0.02] }));
    }
    purlins[zp] = arr;
  }
  for (const xt of [-2, 2]) for (let i = 0; i < 2; i++) {
    const pr = truss[xt].prs[i], zs = i === 0 ? 4.375 : -4.375;
    pr.supports = findIn(plates, xt, 6.2, zs).concat(findIn(front.chunks.concat(back.chunks), xt, 5.8, zs));
    pr.sides = pr.supports.map(() => 0);
  }
  for (const b of beams) {
    const y = b.aabb.min.y - 0.1;
    b.supports = findIn(front.chunks, 0.4, y, 4.375).concat(findIn(back.chunks, 0.4, y, -4.375));
    b.sides = b.supports.map(s => s.pos.z > 0 ? 1 : -1);
  }
  // chevrons
  const rafters = [];
  const segOf = (arr, x) => arr.filter(e => x >= e.aabb.min.x - 0.02 && x <= e.aabb.max.x + 0.02);
  for (let x = -6.3; x <= 6.31; x += 0.6) {
    for (const sgn of [1, -1]) {
      const n = new THREE.Vector3(0, C40, S40 * sgn);
      const zc = 2.5, p = new THREE.Vector3(x, roofBottomY(zc), zc * sgn).addScaledVector(n, 0.09);
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), PITCH * sgn);
      const sup = [], sides = [];
      for (const e of segOf(plates.filter(pp => Math.sign(pp.pos.z) === sgn), x)) { sup.push(e); sides.push(-1); }
      for (const e of segOf(purlins[3 * sgn], x)) { sup.push(e); sides.push(0); }
      for (const e of segOf(purlins[1.5 * sgn], x)) { sup.push(e); sides.push(0); }
      for (const e of segOf(purlins[0], x)) { sup.push(e); sides.push(1); }
      rafters.push(timber({ kind: 'rafter', label: 'Chevron en sapin', pos: p.toArray(), quat: q, size: [0.07, 0.18, 5.0 / C40], supports: sup, sides, span: 'manual', collide: false, shrink: [0.01, 0.02, 0.1], _sgn: sgn }));
      rafters[rafters.length - 1].rx = x; rafters[rafters.length - 1].sgn = sgn;
    }
  }
  // tuiles (panneaux de 1,6 m x 1,63 m) et faîtières
  const slopeLen = 5.0 / C40, rowsN = 4, colsN = 8, rl = slopeLen / rowsN;
  const tilesTop = [];
  for (const sgn of [1, -1]) for (let r = 0; r < rowsN; r++) for (let c = 0; c < colsN; c++) {
    const x0 = -6.4 + c * 1.6, x1 = x0 + 1.6, sm = (r + 0.5) * rl;
    const zh = 5.0 - sm * C40;
    const n = new THREE.Vector3(0, C40, S40 * sgn);
    const p = new THREE.Vector3((x0 + x1) / 2, roofBottomY(zh), zh * sgn).addScaledVector(n, 0.18 + 0.035);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), PITCH * sgn);
    const sup = rafters.filter(rf => rf.sgn === sgn && rf.rx > x0 - 0.05 && rf.rx < x1 + 0.05);
    const e = S.add({ kind: 'tile', label: 'Toiture en tuiles de terre cuite', group: 'tile', pos: p.toArray(), quat: q, size: [1.598, 0.07, rl - 0.004], smat: 'tile', nonflam: 'tile', supports: sup, sides: sup.map(() => 0), needFrac: 0.5, collide: false, shrink: [0.04, 0.01, 0.04] });
    e.sep = [9, -1]; e.sepArea = 1.6 * rl; e.roof = true;
    if (r === rowsN - 1) tilesTop.push(e);
  }
  for (let c = 0; c < 4; c++) {
    const x0 = -6.4 + c * 3.2, x1 = x0 + 3.2;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 4);
    const sup = tilesTop.filter(t => t.pos.x > x0 - 0.1 && t.pos.x < x1 + 0.1);
    S.add({ kind: 'tile', label: 'Tuiles faîtières', group: 'tile', pos: [(x0 + x1) / 2, HD.RIDGE + 0.18 / C40 + 0.08, 0], quat: q, size: [3.198, 0.2, 0.2], smat: 'tile', nonflam: 'tile', supports: sup, sides: sup.map(() => 0), needFrac: 0.5, collide: false, shrink: [0.05, 0.02, 0.02] });
  }
  // murs nains des combles (lambris)
  for (const zc of [3.05, -3.05]) for (const [a, b] of [[-5.75, -3.85], [-3.85, -1.95], [-1.95, 0], [0, 1.95], [1.95, 3.85], [3.85, 5.75]]) {
    const e = S.add({ kind: 'partition', label: 'Mur nain en lambris de pin', group: 'timber', pos: [(a + b) / 2, HD.A1 + 0.8, zc], size: [b - a - 0.004, 1.6, 0.05], smat: 'wood', fire: 'softwood', tint: 0xd8b98a });
  }

  // ---------- Fenêtres ----------
  const glassMat = new THREE.MeshPhysicalMaterial({ color: 0xcfe6f0, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
  if (!std) { glassMat.dispose(); }
  const gMat = std ? glassMat : new THREE.MeshLambertMaterial({ color: 0xcfe6f0, transparent: true, opacity: 0.25, depthWrite: false, side: THREE.DoubleSide });
  const frameMat = std ? new THREE.MeshStandardMaterial({ color: 0xf4f2ee, roughness: 0.5 }) : new THREE.MeshLambertMaterial({ color: 0xf4f2ee });
  const sillMat = std ? new THREE.MeshStandardMaterial({ color: 0xbdb6a8, roughness: 0.85 }) : new THREE.MeshLambertMaterial({ color: 0xbdb6a8 });
  const wallC = { front: [0, 4.375, 1], back: [0, -4.375, -1], left: [1, -5.875, -1], right: [1, 5.875, 1] };
  for (const w of WIN) {
    const [ax, c, out] = wallC[w.wall];
    const wd = w.a1 - w.a0, ht = w.y1 - w.y0, am = (w.a0 + w.a1) / 2, ym = (w.y0 + w.y1) / 2;
    const g = new THREE.Group();
    if (ax === 0) { g.position.set(am, ym, c); g.rotation.y = out > 0 ? 0 : Math.PI; }
    else { g.position.set(c, ym, am); g.rotation.y = out > 0 ? Math.PI / 2 : -Math.PI / 2; }
    const fr = 0.06, dp = 0.07;
    const parts = [[wd, fr, dp, 0, ht / 2 - fr / 2], [wd, fr, dp, 0, -ht / 2 + fr / 2], [fr, ht, dp, -wd / 2 + fr / 2, 0], [fr, ht, dp, wd / 2 - fr / 2, 0]];
    if (wd > 1.0) parts.push([fr * 0.8, ht, dp, 0, 0]);
    for (const [a, b, d, x, y] of parts) { const m = new THREE.Mesh(new THREE.BoxGeometry(a, b, d), frameMat); m.position.set(x, y, 0.02); m.castShadow = false; m.receiveShadow = true; g.add(m); }
    if (!w.french && w.y0 > 0.5) { const s = new THREE.Mesh(new THREE.BoxGeometry(wd + 0.1, 0.05, 0.22), sillMat); s.position.set(0, -ht / 2 - 0.025, 0.14); s.receiveShadow = true; g.add(s); }
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(wd - fr, ht - fr), gMat);
    glass.position.z = 0.02; glass.renderOrder = 1; g.add(glass);
    scene.add(g);
    const nrm = ax === 0 ? new THREE.Vector3(0, 0, out) : new THREE.Vector3(out, 0, 0);
    const pos = g.position.clone();
    const win = { ...w, pos, normal: nrm, w: wd, yb: w.y0, yt: w.y1, group: g, glass, broken: false, heat: 0, limit: 260 + Math.random() * 240, chunks: [] };
    // blocs de mur autour (si l'un tombe, la fenêtre part avec)
    const L = { front, back, left, right }[w.wall];
    for (const e of L.chunks) {
      const a = ax === 0 ? e.pos.x : e.pos.z;
      if (Math.abs(a - am) < wd / 2 + 0.8 && e.pos.y > w.y0 - 0.9 && e.pos.y < w.y1 + 0.9) win.chunks.push(e);
    }
    windows.push(win);
    const opos = pos.clone().addScaledVector(nrm, 0.2); opos.y = w.y1 - 0.1;
    conns.push({ kind: 'window', win, a: w.room, b: -1, yb: w.y0, yt: w.y1, w: wd, pos: opos, normal: nrm });
    win.collider = (w.french) ? new THREE.Box3().setFromCenterAndSize(pos, ax === 0 ? new THREE.Vector3(wd, ht, 0.25) : new THREE.Vector3(0.25, ht, wd)) : null;
  }

  // ---------- Portes ----------
  class Door extends Furn {
    constructor(def, d) {
      super(F, def);
      this.d = d; this.open = d.open; this.ang = d.open ? d.openA : 0; this.target = this.ang; this.gone = false;
      this.kind = 'door';
      this.pivot = def.parent; this.base = this.pivot.rotation.y; this.pivot.rotation.y = this.base + this.ang;
      this.mesh.updateMatrixWorld(true); this.updateAabb();
    }
    toggle() { if (this.state !== 0) return; this.open = !this.open; this.target = this.open ? this.d.openA : 0; }
    tick(dt) {
      if (this.state !== 0) return;
      if (Math.abs(this.ang - this.target) > 1e-3) {
        const s = Math.sign(this.target - this.ang) * Math.min(Math.abs(this.target - this.ang), dt * 2.2);
        this.ang += s; this.pivot.rotation.y = this.base + this.ang; this.pivot.updateMatrixWorld(true); this.updateAabb();
      }
    }
  }
  function addDoor(o) {
    const pivot = new THREE.Group();
    pivot.position.set(...o.hingePos); pivot.rotation.y = o.rotY; scene.add(pivot);
    const def = Catalog.doorLeaf(o.w, o.h, o.color, o.front);
    def.pos = [0, 0, 0]; def.parent = pivot; def.collide = true;
    const door = new Door(def, o);
    F.list.push(door);
    doors.push(door);
    conns.push({ kind: 'door', door, a: o.a, b: o.b, yb: o.y0, yt: o.y0 + o.h, w: o.w, pos: o.vent, normal: o.vn });
    return door;
  }
  // porte d'entrée : charnière à x = -0.48, s'ouvre vers l'intérieur (-z)
  addDoor({ hingePos: [-0.48, 0.2, 4.38], rotY: 0, w: 0.96, h: 2.08, y0: 0.2, front: true, color: 0x2f4a3c, open: false, openA: Math.PI / 2 * 0.97, a: 1, b: -1, vent: new THREE.Vector3(0, 2.1, 4.75), vn: new THREE.Vector3(0, 0, 1) });
  for (const d of DOORS) {
    if (d.passage) { conns.push({ kind: 'static', a: d.a, b: d.b, yb: d.y0, yt: d.y1, w: d.a1 - d.a0, area: (d.a1 - d.a0) * (d.y1 - d.y0) }); continue; }
    const x = d.line === 'x-1' ? -1.0 : 1.5;
    const w = d.a1 - d.a0 - 0.04;
    // charnière côté a0 ou a1 ; la porte s'ouvre vers le palier/l'entrée et se rabat contre la cloison
    const hz = d.hinge < 0 ? d.a0 + 0.02 : d.a1 - 0.02;
    const rotY = d.hinge < 0 ? -Math.PI / 2 : Math.PI / 2;
    const side = d.line === 'x-1' ? -1 : 1; // la porte s'ouvre vers la pièce
    const openA = (d.hinge < 0 ? 1 : -1) * side * Math.PI / 2 * 0.95;
    addDoor({ hingePos: [x, d.y0, hz], rotY, w, h: 2.04, y0: d.y0, open: true, openA, a: d.a, b: d.b, color: 0xf1ede6 });
  }
  conns.push({ kind: 'static', a: 1, b: 6, vertical: true, area: 1.1 * 3.7, yb: 2.7, yt: 2.95 });
  conns.push({ kind: 'static', a: 6, b: 9, vertical: true, area: 1.1 * 3.7, yb: 5.45, yt: 5.65 });

  // ---------- Mobilier ----------
  const put = (fn, pos, rotY = 0, extra = {}) => { const def = typeof fn === 'function' ? fn() : fn; Object.assign(def, extra); def.pos = pos; def.rotY = rotY; return F.add(def); };
  const P2 = Math.PI / 2, PI = Math.PI;
  const g0 = 0.2, g1 = HD.F1, g2 = HD.A1;
  // Salon
  put(Catalog.tvStand, [-5.5, g0, 2.3], P2);
  put(Catalog.tv, [-5.5, g0 + 0.45, 2.3], P2);
  put(Catalog.rug(2.2, 1.5, 0x7c3a2c), [-3.75, g0, 2.3], P2);
  put(Catalog.sofa(0x4f6b86), [-2.3, g0 + 0.012, 2.3], -P2);
  put(Catalog.coffeeTable, [-3.85, g0 + 0.012, 2.3], P2);
  put(Catalog.magazines, [-3.85, g0 + 0.012 + 0.445, 2.15], 0.3);
  put(Catalog.armchair(0x8a4b3a), [-3.9, g0, 0.55], 0.25);
  put(Catalog.floorLamp, [-5.3, g0, 3.95]);
  put(Catalog.bookshelf(1.0, 1.95, 0.32, 0x8a5a33), [-1.36, g0, 3.6], -P2);
  put(Catalog.diningTable, [-3.4, g0, -2.0], 0);
  for (const [x, z, r] of [[-3.85, -1.3, PI], [-2.95, -1.3, PI], [-3.85, -2.7, 0], [-2.95, -2.7, 0]]) put(Catalog.chair(0xb88956), [x, g0, z], r);
  put(Catalog.sideboard, [-5.48, g0, -2.4], P2);
  put(Catalog.plant, [-1.5, g0, -3.85]);
  put(Catalog.radiator(1.2), [-3.6, g0, 4.17]);
  put(Catalog.curtain(0.7, 2.3, 0xcdb28c), [-4.85, g0 + 0.05, 4.15], PI);
  put(Catalog.curtain(0.7, 2.3, 0xcdb28c), [-2.35, g0 + 0.05, 4.15], PI);
  put(Catalog.curtain(0.6, 2.3, 0xcdb28c), [-5.65, g0 + 0.05, -1.2], P2);
  put(Catalog.curtain(0.6, 2.3, 0xcdb28c), [-5.65, g0 + 0.05, 1.2], P2);
  put(Catalog.curtain(0.7, 2.3, 0xe7dcc8), [-4.95, g0 + 0.05, -4.15], 0);
  put(Catalog.curtain(0.7, 2.3, 0xe7dcc8), [-2.65, g0 + 0.05, -4.15], 0);
  put(Catalog.frame(0.8, 0.55, 0x8aa6c1), [-1.09, 1.7, -2.0], -P2);
  put(Catalog.frame(0.5, 0.65, 0xc9946a), [-5.73, 1.75, 2.3], P2);
  // Entrée
  put(Catalog.doormat, [0, g0, 3.85]);
  put(Catalog.coatRack, [-0.9, g0, 3.4], P2);
  put(Catalog.shoeCabinet, [-0.77, g0, 2.55], P2);
  put(Catalog.frame(0.5, 0.7, 0x5f7f5a), [-0.91, 1.65, -2.6], P2);
  // Cuisine
  put(Catalog.kitchenRun(2.4, true), [3.45, g0, -3.95], 0);
  put(Catalog.stove, [1.95, g0, -3.95], 0);
  put(Catalog.fridge, [5.3, g0, -3.92], 0);
  put(Catalog.upperCabinets(1.2), [2.4, g0 + 1.45, -4.08], 0);
  put(Catalog.paperTowel, [2.6, g0 + 0.9, -3.95]);
  put(Catalog.kitchenTable, [3.6, g0, -1.4], 0);
  put(Catalog.chair(0xc79a62), [3.2, g0, -0.75], PI);
  put(Catalog.chair(0xc79a62), [4.0, g0, -0.75], PI);
  put(Catalog.chair(0xc79a62), [3.6, g0, -2.05], 0);
  put(Catalog.curtain(0.45, 1.25, 0xe9c46a), [5.65, g0 + 1.0, -3.45], -P2);
  put(Catalog.curtain(0.45, 1.25, 0xe9c46a), [5.65, g0 + 1.0, -1.55], -P2);
  put(Catalog.cardboardBox(0.5, 0.45, 0.4), [5.3, g0, -0.6], 0.2);
  put(Catalog.towel(0xc0504d), [1.95, g0 + 0.55, -3.64], 0, { mount: 'floor' });
  // Salle d'eau
  put(Catalog.toilet, [5.45, g0, 1.3], -P2);
  put(Catalog.sinkCabinet(0.8), [3.2, g0, 0.87], 0);
  put(Catalog.shower, [5.2, g0, 3.65]);
  put(Catalog.towel(0x6f9fb8), [2.3, g0 + 0.9, 0.62], 0);
  // Escalier et rambardes
  const st1 = stair(HD.G0, HD.F1, GROUND, null);
  const st2 = stair(HD.F1, HD.A1, null, null);
  put(Catalog.railing(3.7), [0.36, g1, 1.15], P2);
  put(Catalog.railing(3.7), [0.36, g2, 1.15], P2);
  put(Catalog.railing(1.05), [0.95, g2, 3.04], 0);
  put(Catalog.railing(3.7), [1.54, g2, 1.15], P2);
  // Chambre parentale
  put(Catalog.doubleBedFrame, [-4.65, g1, 2.3], P2);
  put(Catalog.mattressDouble(0xe9e4d8, 0x6d8aa6), [-4.6, g1 + 0.4, 2.3], P2);
  put(Catalog.nightstand, [-5.45, g1, 1.0], P2);
  put(Catalog.nightstand, [-5.45, g1, 3.6], P2);
  put(Catalog.lamp, [-5.45, g1 + 0.55, 1.0]);
  put(Catalog.lamp, [-5.45, g1 + 0.55, 3.6]);
  put(Catalog.wardrobe, [-2.0, g1, 0.62], 0);
  put(Catalog.dresser, [-1.38, g1, 3.2], -P2);
  put(Catalog.rug(1.2, 1.9, 0x9c8c6a), [-3.2, g1, 2.3], 0);
  put(Catalog.curtain(0.7, 2.3, 0x8fa38a), [-4.55, g1 + 0.05, 4.15], PI);
  put(Catalog.curtain(0.7, 2.3, 0x8fa38a), [-2.25, g1 + 0.05, 4.15], PI);
  put(Catalog.frame(0.9, 0.6, 0xd3b48c), [-5.73, g1 + 1.65, 2.3], P2);
  // Bureau
  put(Catalog.desk, [-3.4, g1, -3.75], 0);
  put(Catalog.paperSheet, [-3.65, g1 + 0.775, -3.55], 0.25);
  put(Catalog.paperStack, [-2.95, g1 + 0.775, -3.9], -0.1);
  put(Catalog.laptop, [-3.25, g1 + 0.775, -3.75], 0);
  put(Catalog.officeChair, [-3.4, g1, -2.85], PI);
  put(Catalog.bookshelf(1.0, 1.95, 0.32, 0xc79a62), [-5.55, g1, -1.6], P2);
  put(Catalog.bookshelf(1.0, 1.95, 0.32, 0xc79a62), [-5.55, g1, -0.55], P2);
  put(Catalog.bin, [-2.35, g1, -4.0]);
  put(Catalog.cardboardBox(0.5, 0.4, 0.4), [-1.45, g1, -3.9], 0.1);
  put(Catalog.cardboardBox(0.45, 0.35, 0.38), [-1.45, g1 + 0.4, -3.9], -0.2);
  put(Catalog.curtain(0.6, 2.3, 0xd8d2c4), [-4.5, g1 + 0.05, -4.15], 0);
  put(Catalog.curtain(0.6, 2.3, 0xd8d2c4), [-2.3, g1 + 0.05, -4.15], 0);
  // Palier
  put(Catalog.rug(0.8, 3.0, 0x5d4a72), [-0.25, g1, 1.0], 0);
  put(Catalog.frame(0.6, 0.45, 0xb05f4a), [-0.91, g1 + 1.6, -3.0], P2);
  // Chambre d'enfant
  put(Catalog.singleBedFrame, [4.7, g1, 1.25], -P2);
  put(Catalog.mattressSingle(0xe07a5f), [4.65, g1 + 0.37, 1.25], -P2);
  put(Catalog.plush, [4.2, g1 + 0.62, 1.1]);
  put(Catalog.toyChest, [2.15, g1, 1.1], P2);
  put(Catalog.beanbag, [4.0, g1, 2.9]);
  put(Catalog.kidDesk, [2.4, g1, 3.9], 0);
  put(Catalog.drawings, [2.4, g1 + 0.655, 3.85], 0.1);
  put(Catalog.rug(1.4, 1.0, 0x7fb3a6), [3.4, g1, 2.5], 0);
  put(Catalog.curtain(0.6, 2.3, 0xf0a7a0), [2.5, g1 + 0.05, 4.15], PI);
  put(Catalog.curtain(0.6, 2.3, 0xf0a7a0), [4.7, g1 + 0.05, 4.15], PI);
  // Salle de bain
  put(Catalog.bathtub, [4.85, g1, -3.85], 0);
  put(Catalog.sinkCabinet(0.9), [2.6, g1, 0.14], PI);
  put(Catalog.toilet, [2.0, g1, -3.9], 0);
  put(Catalog.towel(0xf2e8d5), [3.7, g1 + 1.0, 0.41], PI);
  put(Catalog.towel(0x8fb4a0), [5.73, g1 + 1.0, -2.0], -P2);
  // Combles
  put(Catalog.cardboardBox(0.6, 0.4, 0.45), [-4.5, g2, -2.3], 0.1);
  put(Catalog.cardboardBox(0.55, 0.38, 0.42), [-4.48, g2 + 0.4, -2.32], -0.15);
  put(Catalog.cardboardBox(0.5, 0.4, 0.4), [-3.75, g2, -2.4], 0.3);
  put(Catalog.cardboardBox(0.6, 0.45, 0.45), [3.5, g2, 2.2], 0.2);
  put(Catalog.cardboardBox(0.5, 0.4, 0.4), [4.25, g2, 2.3], -0.1);
  put(Catalog.cardboardBox(0.45, 0.35, 0.35), [4.25, g2 + 0.4, 2.3], 0.3);
  put(Catalog.armchair(0x6b6a3a), [-2.0, g2, 2.2], PI);
  put(Catalog.trunk, [2.6, g2, -2.35], 0);
  put(Catalog.newspapers, [-4.9, g2, 1.4], 0.2);
  put(Catalog.oldMattress, [3.9, g2, -0.9], P2);
  put(Catalog.rolledCarpet, [-3.0, g2, -0.4], 0);
  put(Catalog.crate, [5.0, g2, 0.5], 0.4);
  put(Catalog.crate, [-5.0, g2, 0.3], -0.2);
  // Plafonniers (et sources de lumière la nuit)
  const lamps = [];
  const ceil = [[-3.4, 2.7, 2.3, 0], [-3.4, 2.7, -2.0, 0], [-0.25, 2.7, 3.4, 1], [-0.25, 2.7, -2.5, 1], [3.6, 2.7, -2.0, 2], [3.6, 2.7, 2.4, 3],
    [-3.4, 5.45, 2.3, 4], [-3.4, 5.45, -2.0, 5], [-0.25, 5.45, -2.5, 6], [3.6, 5.45, 2.4, 7], [3.6, 5.45, -2.0, 8]];
  for (const [x, y, z, r] of ceil) {
    const f = put(Catalog.ceilingLamp, [x, y, z], 0);
    lamps.push({ pos: new THREE.Vector3(x, y - 0.45, z), room: r, furn: f });
  }

  // ---------- Finalisation ----------
  S.finalize();
  // limons : appuis sur les planchers
  const fAt = (list, x, y, z) => list.filter(e => e.state === 0 && x >= e.aabb.min.x && x <= e.aabb.max.x && z >= e.aabb.min.z && z <= e.aabb.max.z && Math.abs(e.aabb.max.y - y) < 0.05);
  for (const s of st1) { s.supports = [GROUND, ...fAt(floor1, 0.95, HD.F1, -1.0)]; s.sides = [-1, ...s.supports.slice(1).map(() => 1)]; }
  for (const s of st2) { s.supports = [...fAt(floor1, 0.95, HD.F1, 3.6), ...fAt(floor2, 0.95, HD.A1, -1.0)]; s.sides = s.supports.map(e => e.pos.z > 1 ? -1 : 1); }
  for (const e of [...st1, ...st2]) for (const s of e.supports) if (s !== GROUND && !s.dependents.includes(e)) s.dependents.push(e);
  // pans de murs : basculement si les liaisons (planchers, charpente) disparaissent
  const tieKinds = new Set(['floor', 'beam', 'plate', 'purlin', 'ridge', 'principal', 'partition', 'rafter']);
  function panel(chunks, ax, dirOut, thr, rate, rooms) {
    if (!chunks.length) return;
    const bb = new THREE.Box3(); for (const e of chunks) bb.union(e.aabb);
    const q = bb.clone().expandByScalar(0.16);
    const ties = [];
    for (const e of S.query(q, [])) {
      if (chunks.includes(e)) continue;
      if (!e.aabb.intersectsBox(q)) continue;
      if (tieKinds.has(e.kind)) ties.push({ e, w: e.kind === 'rafter' ? 0.25 : 1 });
      else if (e.kind === 'wall' && e.line !== chunks[0].line) ties.push({ e, w: 0.5 });
    }
    if (!ties.length) return;
    let dir = dirOut; if (Math.random() < 0.33) dir = -dir;
    const pivot = new THREE.Vector3((bb.min.x + bb.max.x) / 2, bb.min.y, (bb.min.z + bb.max.z) / 2);
    S.addPanel({ elems: chunks, ties, thr, rate, rooms, pivot, axis: ax === 'x' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1), dir, ax });
  }
  const segs = (L, lo, hi, n, a0, a1, filt) => {
    const out = []; for (let i = 0; i < n; i++) out.push([]);
    for (const e of L.chunks) {
      if (filt && !filt(e)) continue;
      if (e.pos.y < lo || e.pos.y > hi) continue;
      const a = L.o.axis === 'x' ? e.pos.x : e.pos.z;
      out[Math.min(n - 1, Math.max(0, Math.floor((a - a0) / (a1 - a0) * n)))].push(e);
    }
    return out;
  };
  // sens de chute : rotation +dir autour de l'axe du mur
  for (const s of segs(front, 2.7, 6.2, 3, -6, 6)) panel(s, 'x', 1, 0.45, 0.05, [4, 6, 7]);
  for (const s of segs(back, 2.7, 6.2, 3, -6, 6)) panel(s, 'x', -1, 0.45, 0.05, [5, 6, 8]);
  for (const s of segs(left, 2.7, 5.45, 2, -4.25, 4.25, e => !e.gable)) panel(s, 'z', 1, 0.45, 0.05, [4, 5]);
  for (const s of segs(right, 2.7, 5.45, 2, -4.25, 4.25, e => !e.gable)) panel(s, 'z', -1, 0.45, 0.05, [7, 8]);
  panel(left.chunks.filter(e => e.gable), 'z', 1, 0.55, 0.12, [9]);
  panel(right.chunks.filter(e => e.gable), 'z', -1, 0.55, 0.12, [9]);
  for (const s of segs(front, 0, 2.7, 3, -6, 6)) panel(s, 'x', 1, 0.3, 0.018, [0, 1, 3]);
  for (const s of segs(back, 0, 2.7, 3, -6, 6)) panel(s, 'x', -1, 0.3, 0.018, [0, 2]);
  for (const s of segs(left, 0, 2.7, 2, -4.25, 4.25)) panel(s, 'z', 1, 0.3, 0.018, [0]);
  for (const s of segs(right, 0, 2.7, 2, -4.25, 4.25)) panel(s, 'z', -1, 0.3, 0.018, [2, 3]);

  return { S, F, rooms: ROOMS, windows, doors, conns, lamps, roomAt, stairs };
}
