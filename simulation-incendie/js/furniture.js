// Mobilier : modélisation procédurale (géométrie fusionnée, couleurs par sommet, type de surface),
// objets combustibles qui tombent, s'affaissent en brûlant ou disparaissent en cendres.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { makeSimMaterial } from './materials.js';
import { SpatialGrid } from './structure.js';

// surfaces : 0 bois, 1 tissu, 2 métal, 3 plastique, 4 papier, 5 céramique/verre, 6 mousse, 7 cuir, 8 laqué
export const SURF = { wood: 0, fabric: 1, metal: 2, plastic: 3, paper: 4, ceramic: 5, foam: 6, leather: 7, lacq: 8 };
const _c = new THREE.Color(), _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _m = new THREE.Matrix4();

export class Kit {
  constructor() { this.parts = []; }
  _add(g, x, y, z, color, surf, o = {}) {
    g = g.index ? g.toNonIndexed() : g;
    g.deleteAttribute('uv');
    _e.set(o.rx || 0, o.ry || 0, o.rz || 0);
    _q.setFromEuler(_e);
    _m.compose(_v.set(x, y, z), _q, new THREE.Vector3(o.sx || 1, o.sy || 1, o.sz || 1));
    g.applyMatrix4(_m);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3), sf = new Float32Array(n);
    _c.set(color);
    const jit = o.jit ?? 0.04;
    for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; sf[i] = surf; }
    if (jit) { const k = 1 + (Math.random() - 0.5) * jit; for (let i = 0; i < n * 3; i++) col[i] *= k; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aSurf', new THREE.BufferAttribute(sf, 1));
    this.parts.push(g);
    return this;
  }
  box(w, h, d, x, y, z, color, surf = 0, o) { return this._add(new THREE.BoxGeometry(w, h, d), x, y, z, color, surf, o); }
  rbox(w, h, d, r, x, y, z, color, surf = 1, o) { return this._add(new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2, h / 2, d / 2) * 0.99), x, y, z, color, surf, o); }
  cyl(rt, rb, h, x, y, z, color, surf = 0, o = {}) { return this._add(new THREE.CylinderGeometry(rt, rb, h, o.seg || 12, 1, !!o.open), x, y, z, color, surf, o); }
  sph(r, x, y, z, color, surf = 1, o = {}) { return this._add(new THREE.SphereGeometry(r, o.seg || 10, o.seg2 || 8), x, y, z, color, surf, o); }
  geo(g, x, y, z, color, surf, o) { return this._add(g, x, y, z, color, surf, o); }
  build() {
    const g = mergeGeometries(this.parts, false);
    for (const p of this.parts) p.dispose();
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }
}

// Rideau ondulé
function curtainGeo(w, h, folds = 6) {
  const g = new THREE.PlaneGeometry(w, h, folds * 4, 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i); p.setZ(i, Math.sin((x / w) * folds * Math.PI * 2) * 0.045); }
  g.computeVertexNormals();
  return g;
}

let FID = 0;
export class Furn {
  constructor(M, def) {
    this.id = FID++;
    this.M = M; this.label = def.label; this.fireKey = def.fire || null; this.fireOpts = def.fireOpts || null; this.nonflam = def.nonflam || null;
    this.kind = def.kind || 'furn';
    const mat = makeSimMaterial({ mode: 4, vertexColors: true, mapA: M.T.detail, sA: 0.45, standard: M.standard, side: def.double ? THREE.DoubleSide : undefined });
    this.mesh = new THREE.Mesh(def.geo, mat);
    this.mesh.position.fromArray(def.pos);
    this.mesh.rotation.y = def.rotY || 0;
    this.mesh.castShadow = def.shadow ?? true; this.mesh.receiveShadow = true;
    this.object3d = this.mesh; this.mesh.userData.furn = this;
    (def.parent || M.scene).add(this.mesh);
    this.mesh.updateMatrixWorld(true);
    this.lb = def.geo.boundingBox.clone();
    this.aabb = new THREE.Box3();
    this.updateAabb();
    const s = this.lb.getSize(new THREE.Vector3());
    this.mass = def.mass ?? Math.max(0.2, s.x * s.y * s.z * (def.density ?? 180));
    this.collide = def.collide ?? (Math.min(s.x, s.z) > 0.25 && s.y > 0.3);
    this.soft = ['foam', 'fabric', 'paper', 'cardboard'].includes(this.fireKey);
    this.ash = ['paper', 'cardboard'].includes(this.fireKey) || def.ash;
    this.state = 0; this.supports = []; this.supW = []; this.node = null; this.room = -1;
    this.mount = def.mount || 'floor';
    this.sy0 = 1;
    this.lbBase = this.lb.clone();
  }
  get pos() { return this.mesh.position; }
  get quat() { return this.mesh.quaternion; }
  localBox() { return this.lb; }
  updateAabb() { this.mesh.updateWorldMatrix(true, false); this.aabb.copy(this.lb).applyMatrix4(this.mesh.matrixWorld); }
  worldToLocal(p, out = new THREE.Vector3()) { return this.mesh.worldToLocal(out.copy(p)); }
  localToWorld(p, out = new THREE.Vector3()) { return this.mesh.localToWorld(out.copy(p)); }
  writeFire() {
    const n = this.node; if (!n) return;
    const u = this.mesh.material.userData.u;
    u.uChar.value = n.charVis; u.uBurn.value = n.glow;
    u.uIgn.value.set(n.ign.x, n.ign.y, n.ign.z, n.front);
  }
  physInit(dyn) {
    const c = this.lb.getCenter(new THREE.Vector3());
    const s = this.lb.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    const k = dyn ? 0.02 : 0;
    const pos = this.localToWorld(c, new THREE.Vector3());
    this._c = c;
    return { pos, quat: this.mesh.getWorldQuaternion(new THREE.Quaternion()), shapes: [{ half: { x: Math.max(0.01, s.x - k), y: Math.max(0.008, s.y - k), z: Math.max(0.01, s.z - k) }, off: { x: 0, y: 0, z: 0 } }], mass: this.mass };
  }
  physSync(p, q) {
    if (this.mesh.parent !== this.M.scene) this.M.scene.attach(this.mesh);
    this.mesh.quaternion.set(q.x, q.y, q.z, q.w);
    _v.copy(this._c).multiply(this.mesh.scale).applyQuaternion(this.mesh.quaternion);
    this.mesh.position.set(p.x - _v.x, p.y - _v.y, p.z - _v.z);
    this.updateAabb();
  }
  // Raycast précis sur la géométrie
  raycast(ray, far) {
    const hits = [];
    this.M.rc.ray.copy(ray); this.M.rc.far = far; this.M.rc.near = 0;
    this.mesh.raycast(this.M.rc, hits);
    if (!hits.length) return null;
    hits.sort((a, b) => a.distance - b.distance);
    const h = hits[0];
    const nW = h.face.normal.clone().transformDirection(this.mesh.matrixWorld);
    return { t: h.distance, point: h.point.clone(), normal: nW, local: this.worldToLocal(h.point) };
  }
}

// Gestionnaire du mobilier
export class FurnitureSet {
  constructor(scene, T, standard) {
    this.scene = scene; this.T = T; this.standard = standard; this.list = []; this.grid = new SpatialGrid(2);
    this.rc = new THREE.Raycaster();
    this.acc = 0; this.physics = null; this.events = null;
  }
  add(def) { const f = new Furn(this, def); this.list.push(f); return f; }
  finalize(S, fire) {
    for (const f of this.list) { f.updateAabb(); this.grid.insert(f); }
    for (const f of this.list) {
      if (f.fireKey && fire) fire.addNode(f, f.fireKey, f.fireOpts);
      f.room = fire ? fire.roomAt(_v.copy(f.aabb.min).add(f.aabb.max).multiplyScalar(0.5)) : -1;
      this.findSupports(f, S);
    }
  }
  findSupports(f, S) {
    const b = f.aabb;
    f.supports = []; f.supW = [];
    if (f.mount === 'wall') {
      const q = new THREE.Box3().copy(b).expandByScalar(0.12);
      for (const e of S.query(q, [])) if ((e.kind === 'wall' || e.kind === 'partition') && e.aabb.intersectsBox(q)) { f.supports.push(e); f.supW.push(1); }
      return;
    }
    if (f.mount === 'ceiling') {
      const q = new THREE.Box3(new THREE.Vector3(b.min.x, b.max.y - 0.05, b.min.z), new THREE.Vector3(b.max.x, b.max.y + 0.4, b.max.z));
      for (const e of S.query(q, [])) if (e.kind === 'floor' && Math.abs(e.aabb.min.y - b.max.y) < 0.08 && e.aabb.intersectsBox(q)) { f.supports.push(e); f.supW.push(1); }
      return;
    }
    if (b.min.y < 0.25) return; // rez-de-chaussée : dalle béton
    const q = new THREE.Box3(new THREE.Vector3(b.min.x, b.min.y - 0.35, b.min.z), new THREE.Vector3(b.max.x, b.min.y + 0.03, b.max.z));
    for (const e of S.query(q, [])) {
      if (e.kind !== 'floor' && e.kind !== 'stair' && e.kind !== 'beam') continue;
      if (Math.abs(e.aabb.max.y - b.min.y) > 0.08) continue;
      const ox = Math.min(b.max.x, e.aabb.max.x) - Math.max(b.min.x, e.aabb.min.x);
      const oz = Math.min(b.max.z, e.aabb.max.z) - Math.max(b.min.z, e.aabb.min.z);
      if (ox > 0 && oz > 0) { f.supports.push(e); f.supW.push(ox * oz); }
    }
    for (const g of this.grid.query(q, [])) {
      if (g === f) continue;
      if (Math.abs(g.aabb.max.y - b.min.y) > 0.06) continue;
      const ox = Math.min(b.max.x, g.aabb.max.x) - Math.max(b.min.x, g.aabb.min.x);
      const oz = Math.min(b.max.z, g.aabb.max.z) - Math.max(b.min.z, g.aabb.min.z);
      if (ox > 0.01 && oz > 0.01) { f.supports.push(g); f.supW.push(ox * oz * 3); }
    }
  }
  update(dt) {
    this.acc += dt; if (this.acc < 0.2) return; const st = this.acc; this.acc = 0;
    for (const f of this.list) {
      if (f.state === 3) continue;
      const n = f.node;
      // affaissement des matières molles en brûlant
      if (n && f.soft && n.char > 0.05) {
        const k = 1 - 0.7 * Math.min(1, n.char);
        if (Math.abs(k - f.mesh.scale.y) > 0.01) { f.mesh.scale.y = k; f.updateAabb(); }
      }
      if (n && f.ash && n.state === 2) { this.vanish(f); continue; }
      if (f.state !== 0) continue;
      // chute si les appuis cèdent
      if (f.supports.length) {
        let tot = 0, ok = 0;
        for (let i = 0; i < f.supports.length; i++) { tot += f.supW[i]; if (f.supports[i].state === 0) ok += f.supW[i]; }
        if (ok < tot * 0.45) { this.fall(f); continue; }
      }
      if (n && !f.soft && n.char > 0.88 && f.mount !== 'wall' && Math.random() < st * 0.2) { this.fall(f, true); continue; }
      if (f.mount === 'wall' && n && n.char > 0.7) { this.fall(f); continue; }
    }
  }
  fall(f, crumble) {
    if (f.state !== 0) return;
    this.grid.remove(f);
    if (this.physics) {
      const ang = crumble ? new THREE.Vector3((Math.random() - 0.5) * 2, 0, (Math.random() - 0.5) * 2) : null;
      this.physics.makeDynamic(f, null, ang);
    } else f.state = 1;
    if (this.events) this.events.furnFell(f);
  }
  vanish(f) {
    if (f.state === 3) return;
    if (this.physics) this.physics.remove(f); else f.state = 3;
    this.grid.remove(f);
    f.mesh.visible = false;
    f.state = 3;
  }
  raycast(ray, far) {
    const b = new THREE.Box3().setFromPoints([ray.origin, _v.copy(ray.origin).addScaledVector(ray.direction, far)]).expandByScalar(0.2);
    let best = null;
    const cands = this.grid.query(b, []);
    for (const f of this.list) if (f.state === 1 || f.state === 2) cands.push(f);
    for (const f of cands) {
      if (f.state === 3 || !f.mesh.visible) continue;
      if (!ray.intersectsBox(f.aabb)) continue;
      const h = f.raycast(ray, far);
      if (h && (!best || h.t < best.t)) { best = h; best.furn = f; }
    }
    return best;
  }
}

// ---------- Catalogue ----------
const C = {
  oak: 0x8a5a33, oakDark: 0x5a3a22, pine: 0xc79a62, walnut: 0x4e3524, white: 0xeeeae2, chip: 0xd9cfbf,
  metal: 0xb9bcc0, black: 0x1a1a1c, steel: 0x8d9196,
};

export const Catalog = {
  sofa(col = 0x56708a) {
    const k = new Kit();
    k.box(2.1, 0.22, 0.88, 0, 0.2, 0, 0x2b2522, SURF.wood);
    for (const x of [-0.98, 0.98]) for (const z of [-0.38, 0.38]) k.cyl(0.025, 0.02, 0.1, x, 0.05, z, C.walnut, SURF.wood);
    for (let i = 0; i < 3; i++) k.rbox(0.62, 0.17, 0.66, 0.06, -0.64 + i * 0.64, 0.39, 0.08, col, SURF.foam);
    for (let i = 0; i < 3; i++) k.rbox(0.62, 0.48, 0.2, 0.08, -0.64 + i * 0.64, 0.64, -0.3, col, SURF.foam, { rx: -0.12 });
    for (const x of [-1.0, 1.0]) k.rbox(0.18, 0.5, 0.88, 0.07, x, 0.47, 0, col, SURF.fabric);
    k.rbox(2.1, 0.2, 0.18, 0.05, 0, 0.45, -0.36, col, SURF.fabric);
    k.rbox(0.42, 0.36, 0.13, 0.06, -0.7, 0.62, -0.12, 0xc9a14a, SURF.fabric, { rz: 0.2, rx: -0.2 });
    return { geo: k.build(), fire: 'foam', label: 'Canapé', mass: 75 };
  },
  armchair(col = 0x8a4b3a) {
    const k = new Kit();
    k.box(0.85, 0.22, 0.85, 0, 0.2, 0, 0x2b2522, SURF.wood);
    for (const x of [-0.38, 0.38]) for (const z of [-0.36, 0.36]) k.cyl(0.025, 0.02, 0.1, x, 0.05, z, C.walnut, SURF.wood);
    k.rbox(0.55, 0.16, 0.62, 0.06, 0, 0.39, 0.06, col, SURF.foam);
    k.rbox(0.6, 0.55, 0.18, 0.07, 0, 0.62, -0.33, col, SURF.foam, { rx: -0.12 });
    for (const x of [-0.36, 0.36]) k.rbox(0.14, 0.45, 0.82, 0.06, x, 0.45, 0, col, SURF.fabric);
    return { geo: k.build(), fire: 'foam', label: 'Fauteuil', mass: 30 };
  },
  coffeeTable() {
    const k = new Kit();
    k.box(1.1, 0.05, 0.6, 0, 0.42, 0, C.oak, SURF.wood);
    k.box(1.0, 0.03, 0.5, 0, 0.12, 0, C.oak, SURF.wood);
    for (const x of [-0.5, 0.5]) for (const z of [-0.25, 0.25]) k.box(0.06, 0.42, 0.06, x, 0.2, z, C.oakDark, SURF.wood);
    return { geo: k.build(), fire: 'hardwood', label: 'Table basse en chêne massif', mass: 28 };
  },
  magazines() {
    const k = new Kit();
    for (let i = 0; i < 4; i++) k.box(0.22, 0.008, 0.29, (Math.random() - 0.5) * 0.03, 0.004 + i * 0.008, 0, [0xd8d0c0, 0xc23b2a, 0x3b6ea8, 0xe9e2d0][i], SURF.paper, { ry: (Math.random() - 0.5) * 0.3, jit: 0 });
    return { geo: k.build(), fire: 'paper', label: 'Pile de magazines', mass: 1, collide: false, shadow: false };
  },
  paperSheet() {
    const k = new Kit();
    k.box(0.21, 0.002, 0.297, 0, 0.001, 0, 0xf4f2ec, SURF.paper, { jit: 0 });
    return { geo: k.build(), fire: 'paper', label: 'Feuille de papier', mass: 0.005, collide: false, shadow: false };
  },
  paperStack() {
    const k = new Kit();
    k.box(0.22, 0.05, 0.3, 0, 0.025, 0, 0xefece4, SURF.paper, { jit: 0 });
    k.box(0.22, 0.01, 0.3, 0.02, 0.055, 0.01, 0xe8e2d4, SURF.paper, { ry: 0.15, jit: 0 });
    return { geo: k.build(), fire: 'paper', label: 'Liasse de papiers', mass: 1.2, collide: false, shadow: false, fireOpts: { fuelF: 6 } };
  },
  tvStand() {
    const k = new Kit();
    k.box(1.6, 0.45, 0.42, 0, 0.225, 0, 0x3a3532, SURF.lacq);
    k.box(0.75, 0.3, 0.01, -0.38, 0.22, 0.212, 0x4a4440, SURF.lacq);
    k.box(0.75, 0.3, 0.01, 0.38, 0.22, 0.212, 0x4a4440, SURF.lacq);
    return { geo: k.build(), fire: 'chipboard', label: 'Meuble TV en aggloméré', mass: 35 };
  },
  tv() {
    const k = new Kit();
    k.box(1.23, 0.72, 0.05, 0, 0.45, 0, C.black, SURF.plastic);
    k.box(1.19, 0.68, 0.01, 0, 0.45, 0.026, 0x05070a, SURF.lacq, { jit: 0 });
    k.box(0.3, 0.02, 0.2, 0, 0.01, 0, C.black, SURF.plastic);
    k.box(0.05, 0.1, 0.04, 0, 0.06, 0, C.black, SURF.plastic);
    return { geo: k.build(), fire: 'plastic', label: 'Téléviseur', mass: 12, collide: false };
  },
  bookshelf(w = 1.0, h = 1.9, d = 0.32, wood = C.pine) {
    const k = new Kit();
    k.box(0.025, h, d, -w / 2, h / 2, 0, wood, SURF.wood); k.box(0.025, h, d, w / 2, h / 2, 0, wood, SURF.wood);
    k.box(w, 0.01, d, 0, h / 2, -d / 2 + 0.005, wood, SURF.wood);
    const shelves = 5;
    for (let i = 0; i <= shelves; i++) k.box(w, 0.025, d, 0, 0.04 + i * (h - 0.06) / shelves, 0, wood, SURF.wood);
    const cols = [0x8a2c22, 0x2d4a6b, 0x355e3b, 0xc9a14a, 0x5b3f6b, 0xd8cfbf, 0x222222, 0xa9502a];
    for (let i = 0; i < shelves; i++) {
      let x = -w / 2 + 0.03; const y0 = 0.055 + i * (h - 0.06) / shelves;
      while (x < w / 2 - 0.06) {
        const bw = 0.02 + Math.random() * 0.035, bh = 0.18 + Math.random() * 0.1;
        if (Math.random() < 0.08) { x += 0.08; continue; }
        k.box(bw, bh, 0.2 + Math.random() * 0.05, x + bw / 2, y0 + bh / 2, 0.02, cols[(Math.random() * cols.length) | 0], SURF.paper, { jit: 0.15 });
        x += bw + 0.003;
      }
    }
    return { geo: k.build(), fire: 'books', label: 'Bibliothèque remplie de livres', mass: 90 };
  },
  diningTable() {
    const k = new Kit();
    k.box(1.8, 0.06, 0.95, 0, 0.75, 0, C.oak, SURF.wood);
    k.box(1.6, 0.1, 0.8, 0, 0.67, 0, C.oakDark, SURF.wood);
    for (const x of [-0.82, 0.82]) for (const z of [-0.4, 0.4]) k.box(0.08, 0.72, 0.08, x, 0.36, z, C.oakDark, SURF.wood);
    return { geo: k.build(), fire: 'hardwood', label: 'Table de salle à manger en chêne massif', mass: 60 };
  },
  chair(wood = C.pine) {
    const k = new Kit();
    k.box(0.44, 0.04, 0.44, 0, 0.45, 0, wood, SURF.wood);
    for (const x of [-0.19, 0.19]) for (const z of [-0.19, 0.19]) k.box(0.035, 0.45, 0.035, x, 0.225, z, wood, SURF.wood);
    for (const x of [-0.19, 0.19]) k.box(0.035, 0.5, 0.035, x, 0.72, -0.19, wood, SURF.wood);
    k.box(0.4, 0.12, 0.02, 0, 0.88, -0.19, wood, SURF.wood);
    k.box(0.4, 0.05, 0.02, 0, 0.62, -0.19, wood, SURF.wood);
    return { geo: k.build(), fire: 'softwood', label: 'Chaise en pin', mass: 5, collide: true };
  },
  sideboard() {
    const k = new Kit();
    k.box(1.7, 0.85, 0.48, 0, 0.47, 0, C.oak, SURF.wood);
    k.box(1.74, 0.04, 0.52, 0, 0.91, 0, C.oakDark, SURF.wood);
    for (const x of [-0.6, 0, 0.6]) { k.box(0.52, 0.66, 0.02, x, 0.48, 0.245, C.oak, SURF.wood); k.box(0.03, 0.1, 0.02, x + 0.2, 0.55, 0.26, C.steel, SURF.metal); }
    k.box(1.7, 0.06, 0.44, 0, 0.03, 0, C.oakDark, SURF.wood);
    return { geo: k.build(), fire: 'hardwood', label: 'Buffet en chêne massif', mass: 85 };
  },
  rug(w = 2.0, d = 1.4, col = 0x8b3a2e) {
    const k = new Kit();
    k.box(w, 0.012, d, 0, 0.006, 0, col, SURF.fabric);
    k.box(w - 0.2, 0.013, d - 0.2, 0, 0.0065, 0, 0xc9a77a, SURF.fabric);
    k.box(w - 0.4, 0.014, d - 0.4, 0, 0.007, 0, col, SURF.fabric);
    return { geo: k.build(), fire: 'fabric', label: 'Tapis', mass: 6, collide: false, shadow: false };
  },
  curtain(w = 0.7, h = 2.2, col = 0xd9c7a5) {
    const k = new Kit();
    k.geo(curtainGeo(w, h), 0, h / 2, 0, col, SURF.fabric);
    k.cyl(0.012, 0.012, w + 0.1, 0, h + 0.02, 0, C.steel, SURF.metal, { rz: Math.PI / 2, seg: 6 });
    return { geo: k.build(), fire: 'fabric', label: 'Rideau', mass: 2, collide: false, double: true, mount: 'wall', shadow: false, ash: true };
  },
  floorLamp() {
    const k = new Kit();
    k.cyl(0.15, 0.15, 0.03, 0, 0.015, 0, C.black, SURF.metal);
    k.cyl(0.012, 0.012, 1.5, 0, 0.77, 0, C.black, SURF.metal, { seg: 6 });
    k.cyl(0.14, 0.22, 0.28, 0, 1.55, 0, 0xefe2c4, SURF.fabric, { open: true, seg: 16 });
    return { geo: k.build(), fire: 'fabric', label: 'Lampadaire (abat-jour en tissu)', mass: 4, collide: false, fireOpts: { areaF: 0.25, fuelF: 0.5 } };
  },
  plant() {
    const k = new Kit();
    k.cyl(0.16, 0.12, 0.3, 0, 0.15, 0, 0xb5653d, SURF.ceramic);
    for (let i = 0; i < 9; i++) { const a = i * 0.7; k.sph(0.12 + Math.random() * 0.06, Math.cos(a) * 0.13, 0.45 + Math.random() * 0.45, Math.sin(a) * 0.13, 0x3e6b34, SURF.fabric, { sy: 1.6 }); }
    return { geo: k.build(), fire: 'softwood', label: 'Plante verte', mass: 8, collide: false, fireOpts: { areaF: 0.4 } };
  },
  kitchenRun(len = 3.0, withSink = true) {
    const k = new Kit();
    k.box(len, 0.82, 0.58, 0, 0.45, 0, 0xf2efe8, SURF.lacq);
    k.box(len, 0.1, 0.52, 0, 0.05, -0.02, 0x2a2826, SURF.plastic);
    k.box(len + 0.02, 0.04, 0.62, 0, 0.88, 0.01, 0x6b5844, SURF.wood);
    const n = Math.round(len / 0.6);
    for (let i = 0; i < n; i++) { const x = -len / 2 + 0.3 + i * (len / n); k.box(len / n - 0.01, 0.68, 0.02, x, 0.46, 0.295, 0xe9e4da, SURF.lacq); k.box(0.14, 0.015, 0.02, x, 0.76, 0.31, C.steel, SURF.metal); }
    if (withSink) { k.box(0.8, 0.02, 0.48, len / 2 - 0.7, 0.905, 0.01, 0xc8ccd0, SURF.metal); k.cyl(0.015, 0.015, 0.25, len / 2 - 0.7, 1.02, -0.2, C.steel, SURF.metal); }
    return { geo: k.build(), fire: 'chipboard', label: 'Meubles de cuisine (aggloméré mélaminé)', mass: 120 };
  },
  upperCabinets(len = 2.4) {
    const k = new Kit();
    k.box(len, 0.7, 0.34, 0, 0.35, 0, 0xf2efe8, SURF.lacq);
    const n = Math.round(len / 0.6);
    for (let i = 0; i < n; i++) { const x = -len / 2 + 0.3 + i * (len / n); k.box(len / n - 0.01, 0.66, 0.02, x, 0.35, 0.175, 0xe9e4da, SURF.lacq); k.box(0.02, 0.12, 0.02, x + 0.22, 0.12, 0.19, C.steel, SURF.metal); }
    return { geo: k.build(), fire: 'chipboard', label: 'Placards muraux (aggloméré)', mass: 40, mount: 'wall', collide: false };
  },
  fridge() {
    const k = new Kit();
    k.box(0.6, 1.85, 0.65, 0, 0.925, 0, 0xdfe2e4, SURF.metal);
    k.box(0.02, 0.45, 0.03, 0.24, 1.35, 0.34, C.steel, SURF.metal);
    k.box(0.58, 0.005, 0.01, 0, 1.15, 0.326, 0x9aa0a4, SURF.metal);
    return { geo: k.build(), nonflam: 'metal', label: 'Réfrigérateur', mass: 70 };
  },
  stove() {
    const k = new Kit();
    k.box(0.6, 0.86, 0.6, 0, 0.43, 0, 0xd4d7da, SURF.metal);
    k.box(0.56, 0.02, 0.56, 0, 0.87, 0, 0x111111, SURF.ceramic);
    for (const x of [-0.14, 0.14]) for (const z of [-0.12, 0.12]) k.cyl(0.08, 0.08, 0.005, x, 0.883, z, 0x333333, SURF.metal, { seg: 16 });
    k.box(0.5, 0.35, 0.01, 0, 0.45, 0.3, 0x15181a, SURF.ceramic);
    return { geo: k.build(), nonflam: 'metal', label: 'Cuisinière', mass: 45 };
  },
  kitchenTable() {
    const k = new Kit();
    k.box(1.2, 0.04, 0.8, 0, 0.74, 0, C.pine, SURF.wood);
    for (const x of [-0.55, 0.55]) for (const z of [-0.35, 0.35]) k.box(0.05, 0.72, 0.05, x, 0.36, z, C.pine, SURF.wood);
    return { geo: k.build(), fire: 'softwood', label: 'Table de cuisine en pin', mass: 18 };
  },
  paperTowel() {
    const k = new Kit();
    k.cyl(0.055, 0.055, 0.26, 0, 0.13, 0, 0xf4f2ee, SURF.paper, { seg: 14 });
    return { geo: k.build(), fire: 'paper', label: 'Rouleau d\u2019essuie-tout', mass: 0.3, collide: false, fireOpts: { fuelF: 5 } };
  },
  towel(col = 0x6f9fb8) {
    const k = new Kit();
    k.box(0.5, 0.6, 0.03, 0, 0.3, 0, col, SURF.fabric);
    return { geo: k.build(), fire: 'fabric', label: 'Serviette', mass: 0.6, collide: false, mount: 'wall', shadow: false, ash: true };
  },
  toilet() {
    const k = new Kit();
    k.cyl(0.18, 0.15, 0.4, 0, 0.2, 0.05, 0xf6f6f4, SURF.ceramic, { seg: 16, sz: 1.3 });
    k.box(0.4, 0.35, 0.18, 0, 0.6, -0.2, 0xf6f6f4, SURF.ceramic);
    k.cyl(0.2, 0.2, 0.03, 0, 0.415, 0.06, 0xfafafa, SURF.plastic, { seg: 16, sz: 1.25 });
    return { geo: k.build(), nonflam: 'ceramic', label: 'Toilettes', mass: 30 };
  },
  sinkCabinet(w = 0.8) {
    const k = new Kit();
    k.box(w, 0.75, 0.46, 0, 0.42, 0, 0xe8e0d2, SURF.lacq);
    k.box(w, 0.06, 0.5, 0, 0.82, 0, 0xf6f6f4, SURF.ceramic);
    k.box(w - 0.02, 0.66, 0.02, 0, 0.42, 0.235, 0xdcd3c3, SURF.lacq);
    k.cyl(0.015, 0.015, 0.2, 0, 0.95, -0.18, C.steel, SURF.metal);
    k.box(w - 0.1, 0.7, 0.02, 0, 1.4, -0.22, 0xaab6bf, SURF.ceramic);
    return { geo: k.build(), fire: 'chipboard', label: 'Meuble vasque', mass: 30 };
  },
  shower() {
    const k = new Kit();
    k.box(0.9, 0.06, 0.9, 0, 0.03, 0, 0xf4f4f2, SURF.ceramic);
    k.box(0.01, 1.9, 0.9, 0.45, 1.0, 0, 0xcfe0ea, SURF.ceramic, { jit: 0 });
    k.cyl(0.015, 0.015, 1.2, -0.4, 1.4, -0.4, C.steel, SURF.metal);
    return { geo: k.build(), nonflam: 'ceramic', label: 'Douche', mass: 40 };
  },
  bathtub() {
    const k = new Kit();
    k.box(1.7, 0.58, 0.75, 0, 0.29, 0, 0xf7f7f5, SURF.ceramic);
    k.box(1.56, 0.06, 0.6, 0, 0.56, 0, 0xdfe7ea, SURF.ceramic);
    k.cyl(0.02, 0.02, 0.25, 0.75, 0.7, -0.3, C.steel, SURF.metal);
    return { geo: k.build(), fire: 'plastic', label: 'Baignoire acrylique', mass: 35, fireOpts: { areaF: 0.4 } };
  },
  doubleBedFrame() {
    const k = new Kit();
    k.box(1.66, 0.2, 2.06, 0, 0.3, 0, C.oak, SURF.wood);
    for (const x of [-0.8, 0.8]) for (const z of [-0.99, 0.99]) k.box(0.07, 0.25, 0.07, x, 0.125, z, C.oakDark, SURF.wood);
    k.box(1.7, 0.95, 0.07, 0, 0.67, -1.04, C.oak, SURF.wood);
    k.box(1.6, 0.6, 0.02, 0, 0.75, -1.0, C.oakDark, SURF.wood);
    return { geo: k.build(), fire: 'hardwood', label: 'Lit en chêne massif', mass: 70 };
  },
  mattressDouble(col = 0xe9e4d8, duvet = 0x6d8aa6) {
    const k = new Kit();
    k.rbox(1.58, 0.22, 1.98, 0.06, 0, 0.11, 0, col, SURF.foam);
    k.rbox(1.62, 0.1, 1.5, 0.05, 0, 0.26, 0.24, duvet, SURF.fabric);
    k.rbox(0.62, 0.14, 0.38, 0.07, -0.38, 0.29, -0.72, 0xf2efe9, SURF.foam);
    k.rbox(0.62, 0.14, 0.38, 0.07, 0.38, 0.29, -0.72, 0xf2efe9, SURF.foam);
    return { geo: k.build(), fire: 'foam', label: 'Matelas, couette et oreillers', mass: 30 };
  },
  singleBedFrame() {
    const k = new Kit();
    k.box(0.96, 0.18, 1.96, 0, 0.28, 0, C.pine, SURF.wood);
    for (const x of [-0.45, 0.45]) for (const z of [-0.94, 0.94]) k.box(0.06, 0.25, 0.06, x, 0.125, z, C.pine, SURF.wood);
    k.box(1.0, 0.75, 0.05, 0, 0.55, -1.0, C.pine, SURF.wood);
    return { geo: k.build(), fire: 'softwood', label: 'Lit en pin', mass: 30 };
  },
  mattressSingle(duvet = 0xe07a5f) {
    const k = new Kit();
    k.rbox(0.9, 0.18, 1.9, 0.05, 0, 0.09, 0, 0xeeeae0, SURF.foam);
    k.rbox(0.94, 0.08, 1.4, 0.04, 0, 0.21, 0.24, duvet, SURF.fabric);
    k.rbox(0.6, 0.12, 0.36, 0.06, 0, 0.23, -0.72, 0xf2efe9, SURF.foam);
    return { geo: k.build(), fire: 'foam', label: 'Matelas et couette', mass: 15 };
  },
  nightstand() {
    const k = new Kit();
    k.box(0.45, 0.5, 0.38, 0, 0.3, 0, C.oak, SURF.wood);
    for (const x of [-0.2, 0.2]) for (const z of [-0.16, 0.16]) k.box(0.04, 0.06, 0.04, x, 0.03, z, C.oakDark, SURF.wood);
    k.box(0.4, 0.16, 0.02, 0, 0.44, 0.19, C.oakDark, SURF.wood);
    return { geo: k.build(), fire: 'hardwood', label: 'Table de chevet en chêne', mass: 12 };
  },
  lamp() {
    const k = new Kit();
    k.cyl(0.07, 0.08, 0.22, 0, 0.11, 0, 0xcfb79a, SURF.ceramic, { seg: 14 });
    k.cyl(0.09, 0.14, 0.18, 0, 0.32, 0, 0xf4ead6, SURF.fabric, { open: true, seg: 16 });
    return { geo: k.build(), fire: 'fabric', label: 'Lampe de chevet', mass: 1.5, collide: false, fireOpts: { areaF: 0.4 } };
  },
  wardrobe() {
    const k = new Kit();
    k.box(1.4, 2.1, 0.6, 0, 1.1, 0, C.oak, SURF.wood);
    k.box(1.46, 0.08, 0.64, 0, 2.18, 0, C.oakDark, SURF.wood);
    k.box(1.4, 0.06, 0.58, 0, 0.03, 0, C.oakDark, SURF.wood);
    for (const x of [-0.35, 0.35]) { k.box(0.66, 1.9, 0.03, x, 1.1, 0.3, C.oak, SURF.wood); k.box(0.55, 1.6, 0.01, x, 1.1, 0.318, C.oakDark, SURF.wood); }
    for (const x of [-0.04, 0.04]) k.box(0.02, 0.2, 0.03, x, 1.15, 0.33, 0xb08d57, SURF.metal);
    return { geo: k.build(), fire: 'hardwood', label: 'Armoire en chêne massif', mass: 120 };
  },
  dresser() {
    const k = new Kit();
    k.box(1.0, 0.85, 0.48, 0, 0.45, 0, 0xe7ddce, SURF.lacq);
    for (let i = 0; i < 3; i++) { k.box(0.96, 0.24, 0.02, 0, 0.18 + i * 0.27, 0.245, 0xefe6d8, SURF.lacq); k.box(0.16, 0.02, 0.02, 0, 0.24 + i * 0.27, 0.262, C.steel, SURF.metal); }
    return { geo: k.build(), fire: 'chipboard', label: 'Commode en aggloméré', mass: 40 };
  },
  desk() {
    const k = new Kit();
    k.box(1.6, 0.05, 0.8, 0, 0.75, 0, C.oak, SURF.wood);
    k.box(0.45, 0.7, 0.75, 0.55, 0.36, 0, C.oak, SURF.wood);
    for (let i = 0; i < 3; i++) { k.box(0.42, 0.2, 0.02, 0.55, 0.15 + i * 0.22, 0.38, C.oakDark, SURF.wood); k.box(0.1, 0.015, 0.02, 0.55, 0.2 + i * 0.22, 0.395, 0xb08d57, SURF.metal); }
    k.box(0.06, 0.72, 0.7, -0.75, 0.36, 0, C.oak, SURF.wood);
    k.box(1.0, 0.4, 0.02, -0.2, 0.5, -0.35, C.oakDark, SURF.wood);
    return { geo: k.build(), fire: 'hardwood', label: 'Bureau en chêne massif', mass: 75 };
  },
  officeChair() {
    const k = new Kit();
    for (let i = 0; i < 5; i++) { const a = i * 1.2566; k.box(0.32, 0.03, 0.05, Math.cos(a) * 0.16, 0.06, Math.sin(a) * 0.16, C.black, SURF.plastic, { ry: -a }); }
    k.cyl(0.025, 0.025, 0.35, 0, 0.25, 0, C.steel, SURF.metal);
    k.rbox(0.5, 0.08, 0.5, 0.03, 0, 0.47, 0, 0x2f3236, SURF.fabric);
    k.rbox(0.46, 0.55, 0.06, 0.03, 0, 0.82, -0.24, 0x2f3236, SURF.fabric);
    return { geo: k.build(), fire: 'plastic', label: 'Fauteuil de bureau', mass: 12 };
  },
  laptop() {
    const k = new Kit();
    k.box(0.34, 0.02, 0.24, 0, 0.01, 0, 0x9da2a8, SURF.metal);
    k.box(0.34, 0.22, 0.012, 0, 0.12, -0.12, 0x9da2a8, SURF.metal, { rx: -0.25 });
    k.box(0.31, 0.19, 0.002, 0, 0.12, -0.112, 0x0b0e14, SURF.lacq, { rx: -0.25, jit: 0 });
    return { geo: k.build(), fire: 'plastic', label: 'Ordinateur portable', mass: 1.8, collide: false, fireOpts: { areaF: 0.5 } };
  },
  bin() {
    const k = new Kit();
    k.cyl(0.14, 0.12, 0.32, 0, 0.16, 0, 0x2a2a2a, SURF.plastic, { open: true, seg: 14 });
    k.sph(0.1, 0, 0.28, 0, 0xeeeae0, SURF.paper, { seg: 8 });
    k.sph(0.08, 0.04, 0.33, 0.03, 0xe0d6c0, SURF.paper, { seg: 8 });
    return { geo: k.build(), fire: 'paper', label: 'Corbeille de papiers', mass: 1.5, collide: false, fireOpts: { fuelF: 8 } };
  },
  cardboardBox(w = 0.5, h = 0.4, d = 0.4) {
    const k = new Kit();
    k.box(w, h, d, 0, h / 2, 0, 0xb68a55, SURF.paper);
    k.box(w + 0.002, 0.05, 0.004, 0, h - 0.06, d / 2, 0xc9a56f, SURF.plastic, { jit: 0 });
    return { geo: k.build(), fire: 'cardboard', label: 'Carton de rangement', mass: 6 };
  },
  toyChest() {
    const k = new Kit();
    k.box(0.8, 0.45, 0.45, 0, 0.225, 0, 0x7fb0d0, SURF.lacq);
    k.box(0.84, 0.05, 0.49, 0, 0.47, 0, 0xf0c05a, SURF.lacq);
    return { geo: k.build(), fire: 'softwood', label: 'Coffre à jouets en pin', mass: 12 };
  },
  beanbag() {
    const k = new Kit();
    k.sph(0.42, 0, 0.3, 0, 0x2e7d6b, SURF.fabric, { sy: 0.75, seg: 14, seg2: 10 });
    return { geo: k.build(), fire: 'foam', label: 'Pouf en billes de polystyrène', mass: 4 };
  },
  kidDesk() {
    const k = new Kit();
    k.box(1.0, 0.03, 0.55, 0, 0.64, 0, 0xf3efe6, SURF.lacq);
    for (const x of [-0.46, 0.46]) for (const z of [-0.24, 0.24]) k.box(0.04, 0.63, 0.04, x, 0.315, z, C.pine, SURF.wood);
    return { geo: k.build(), fire: 'softwood', label: 'Petit bureau en pin', mass: 12 };
  },
  drawings() {
    const k = new Kit();
    const cols = [0xfff6e6, 0xfbe3e8, 0xe6f2ff];
    for (let i = 0; i < 3; i++) k.box(0.21, 0.002, 0.297, (i - 1) * 0.08, 0.001 + i * 0.002, (i - 1) * 0.03, cols[i], SURF.paper, { ry: (i - 1) * 0.35, jit: 0 });
    return { geo: k.build(), fire: 'paper', label: 'Dessins d\u2019enfant', mass: 0.02, collide: false, shadow: false };
  },
  plush() {
    const k = new Kit();
    k.sph(0.12, 0, 0.12, 0, 0xb07d4f, SURF.fabric, { seg: 10 });
    k.sph(0.08, 0, 0.29, 0.02, 0xb07d4f, SURF.fabric, { seg: 10 });
    k.sph(0.03, -0.06, 0.36, 0, 0x8a5c36, SURF.fabric, { seg: 6 }); k.sph(0.03, 0.06, 0.36, 0, 0x8a5c36, SURF.fabric, { seg: 6 });
    return { geo: k.build(), fire: 'foam', label: 'Peluche', mass: 0.3, collide: false, fireOpts: { areaF: 0.6 } };
  },
  trunk() {
    const k = new Kit();
    k.box(1.0, 0.5, 0.55, 0, 0.25, 0, 0x6a4628, SURF.wood);
    k.cyl(0.275, 0.275, 1.0, 0, 0.5, 0, 0x6a4628, SURF.wood, { rz: Math.PI / 2, sz: 1, seg: 12 });
    for (const x of [-0.38, 0.38]) k.box(0.04, 0.55, 0.57, x, 0.3, 0, 0x2b2b2b, SURF.metal);
    return { geo: k.build(), fire: 'hardwood', label: 'Malle ancienne en chêne', mass: 30 };
  },
  newspapers() {
    const k = new Kit();
    for (let i = 0; i < 6; i++) k.box(0.42, 0.06, 0.3, (Math.random() - 0.5) * 0.04, 0.03 + i * 0.06, (Math.random() - 0.5) * 0.04, 0xd9d4c4, SURF.paper, { ry: (Math.random() - 0.5) * 0.2 });
    return { geo: k.build(), fire: 'paper', label: 'Pile de vieux journaux', mass: 15, fireOpts: { fuelF: 25 } };
  },
  oldMattress() {
    const k = new Kit();
    k.rbox(1.4, 0.2, 1.9, 0.06, 0, 0.1, 0, 0xcbbfa3, SURF.foam);
    return { geo: k.build(), fire: 'foam', label: 'Vieux matelas', mass: 18 };
  },
  rolledCarpet() {
    const k = new Kit();
    k.cyl(0.16, 0.16, 1.8, 0, 0.16, 0, 0x7a3b2e, SURF.fabric, { rz: Math.PI / 2, seg: 14 });
    return { geo: k.build(), fire: 'fabric', label: 'Tapis roulé', mass: 12 };
  },
  crate() {
    const k = new Kit();
    for (let i = 0; i < 4; i++) { k.box(0.6, 0.08, 0.02, 0, 0.06 + i * 0.1, 0.2, C.pine, SURF.wood); k.box(0.6, 0.08, 0.02, 0, 0.06 + i * 0.1, -0.2, C.pine, SURF.wood); k.box(0.02, 0.08, 0.4, 0.3, 0.06 + i * 0.1, 0, C.pine, SURF.wood); k.box(0.02, 0.08, 0.4, -0.3, 0.06 + i * 0.1, 0, C.pine, SURF.wood); }
    k.box(0.6, 0.02, 0.4, 0, 0.01, 0, C.pine, SURF.wood);
    k.box(0.5, 0.15, 0.3, 0, 0.1, 0, 0xd9d4c4, SURF.paper);
    return { geo: k.build(), fire: 'softwood', label: 'Cagette en bois', mass: 6 };
  },
  coatRack() {
    const k = new Kit();
    k.box(1.0, 0.08, 0.03, 0, 1.7, 0, C.oak, SURF.wood);
    for (let i = 0; i < 3; i++) k.rbox(0.42, 0.95, 0.16, 0.05, -0.32 + i * 0.32, 1.22, 0.1, [0x2c3a4f, 0x7a5c3e, 0x5e2b2b][i], SURF.fabric);
    return { geo: k.build(), fire: 'fabric', label: 'Portemanteau et manteaux', mass: 6, mount: 'wall', collide: false };
  },
  shoeCabinet() {
    const k = new Kit();
    k.box(0.9, 0.9, 0.3, 0, 0.45, 0, 0xe8e2d6, SURF.lacq);
    k.box(0.86, 0.4, 0.02, 0, 0.66, 0.15, 0xdcd4c4, SURF.lacq);
    k.box(0.86, 0.4, 0.02, 0, 0.23, 0.15, 0xdcd4c4, SURF.lacq);
    return { geo: k.build(), fire: 'chipboard', label: 'Meuble à chaussures', mass: 18 };
  },
  doormat() {
    const k = new Kit();
    k.box(0.8, 0.015, 0.5, 0, 0.0075, 0, 0x6b5a3e, SURF.fabric);
    return { geo: k.build(), fire: 'fabric', label: 'Paillasson en coco', mass: 2, collide: false, shadow: false };
  },
  frame(w = 0.6, h = 0.45, col = 0x5d7f9e) {
    const k = new Kit();
    k.box(w, h, 0.025, 0, 0, 0, 0x3b2a1c, SURF.wood);
    k.box(w - 0.08, h - 0.08, 0.005, 0, 0, 0.014, col, SURF.paper);
    k.box(w - 0.08, (h - 0.08) * 0.35, 0.006, 0, -(h - 0.08) * 0.32, 0.015, 0x3f6b3a, SURF.paper);
    return { geo: k.build(), fire: 'softwood', label: 'Cadre (bois et papier)', mass: 1.5, mount: 'wall', collide: false, shadow: false, fireOpts: { areaF: 0.5 } };
  },
  radiator(w = 1.0) {
    const k = new Kit();
    const n = Math.round(w / 0.06);
    for (let i = 0; i < n; i++) k.box(0.045, 0.55, 0.08, -w / 2 + 0.03 + i * (w / n), 0.42, 0, 0xf1f1ee, SURF.metal);
    k.box(w, 0.04, 0.03, 0, 0.16, 0, 0xf1f1ee, SURF.metal);
    return { geo: k.build(), nonflam: 'metal', label: 'Radiateur en fonte', mass: 40, mount: 'floor', collide: false };
  },
  ceilingLamp() {
    const k = new Kit();
    k.cyl(0.01, 0.01, 0.3, 0, -0.15, 0, 0x222222, SURF.plastic, { seg: 5 });
    k.sph(0.16, 0, -0.38, 0, 0xfaf5e8, SURF.ceramic, { sy: 0.6, seg: 14 });
    return { geo: k.build(), nonflam: 'glass', label: 'Plafonnier en verre', mass: 1, collide: false, mount: 'ceiling', shadow: false };
  },
  railing(len, h = 0.95) {
    const k = new Kit();
    k.box(len, 0.06, 0.07, 0, h, 0, C.oak, SURF.wood);
    k.box(len, 0.04, 0.05, 0, 0.06, 0, C.oak, SURF.wood);
    const n = Math.max(2, Math.round(len / 0.12));
    for (let i = 0; i <= n; i++) k.box(0.035, h - 0.06, 0.035, -len / 2 + i * len / n, h / 2, 0, C.pine, SURF.wood);
    return { geo: k.build(), fire: 'softwood', label: 'Rambarde en bois', mass: 15 * len / 3, collide: true };
  },
  doorLeaf(w = 0.83, h = 2.04, col = 0xf1ede6, front = false) {
    const k = new Kit();
    k.box(w, h, front ? 0.06 : 0.04, w / 2, h / 2, 0, col, front ? SURF.wood : SURF.lacq);
    if (front) { for (const y of [0.55, 1.45]) k.box(w - 0.2, 0.62, 0.02, w / 2, y, 0.035, col, SURF.wood); k.box(0.12, 0.3, 0.03, w / 2, 1.65, 0.04, 0x9fc3d6, SURF.ceramic); }
    else { for (const y of [0.55, 1.45]) k.box(w - 0.2, 0.68, 0.01, w / 2, y, 0.024, 0xe4dfd6, SURF.lacq); }
    for (const z of [-0.06, 0.06]) k.box(0.12, 0.02, 0.02, w - 0.1, 1.0, z * (front ? 1.2 : 1), 0xc9c2b2, SURF.metal);
    return { geo: k.build(), fire: front ? 'hardwood' : 'door', label: front ? 'Porte d\u2019entrée en chêne' : 'Porte intérieure (bois alvéolé)', mass: front ? 45 : 15 };
  },
};
