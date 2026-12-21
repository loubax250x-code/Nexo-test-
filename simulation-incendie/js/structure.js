// Structure de la maison : éléments porteurs (murs, planchers, charpente, tuiles),
// graphe d'appuis, descente de charges, rupture, basculement des pans de murs et des pignons.
import * as THREE from 'three';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _s = new THREE.Vector3();
export const GROUND = { state: 0, isGround: true };

// Grille spatiale (plan XZ) pour les requêtes de proximité
export class SpatialGrid {
  constructor(cell = 2) { this.cell = cell; this.map = new Map(); this.stamp = 0; }
  _keys(b, out) {
    const c = this.cell;
    const x0 = Math.floor(b.min.x / c), x1 = Math.floor(b.max.x / c), z0 = Math.floor(b.min.z / c), z1 = Math.floor(b.max.z / c);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) out.push(x * 4096 + z);
    return out;
  }
  insert(item) {
    item._gk = this._keys(item.aabb, []);
    for (const k of item._gk) { let a = this.map.get(k); if (!a) this.map.set(k, a = []); a.push(item); }
  }
  remove(item) {
    if (!item._gk) return;
    for (const k of item._gk) { const a = this.map.get(k); if (a) { const i = a.indexOf(item); if (i >= 0) a.splice(i, 1); } }
    item._gk = null;
  }
  update(item) { this.remove(item); this.insert(item); }
  query(b, out = []) {
    const st = ++this.stamp; const ks = this._keys(b, []);
    for (const k of ks) { const a = this.map.get(k); if (!a) continue; for (const it of a) { if (it._qs === st) continue; it._qs = st; out.push(it); } }
    return out;
  }
}

export class InstGroup {
  constructor(name, geom, mat, cap) {
    this.name = name; this.cap = cap; this.n = 0;
    const g = geom.clone();
    const mk = (n) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * n), n); a.setUsage(THREE.DynamicDrawUsage); return a; };
    this.aSize = mk(3); this.aState = mk(4); this.aIgn = mk(4); this.aTint = mk(3);
    g.setAttribute('aSize', this.aSize); g.setAttribute('aState', this.aState); g.setAttribute('aIgn', this.aIgn); g.setAttribute('aTint', this.aTint);
    for (let i = 0; i < cap; i++) { this.aIgn.array[i * 4 + 3] = -1; this.aTint.array[i * 3] = this.aTint.array[i * 3 + 1] = this.aTint.array[i * 3 + 2] = 1; }
    this.mesh = new THREE.InstancedMesh(g, mat, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false; this.mesh.castShadow = true; this.mesh.receiveShadow = true;
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < cap; i++) this.mesh.setMatrixAt(i, _m);
    this.mesh.name = name;
    this.dirtyM = true; this.dirtyA = true;
  }
  alloc() { return this.n < this.cap ? this.n++ : -1; }
}

// Géométrie "coin" (prisme triangulaire) pour les rampants des pignons : plein du côté -x, hypoténuse x+y=0
export function wedgeGeometry() {
  const P = [], N = [];
  const A = [-0.5, -0.5], B = [0.5, -0.5], C = [-0.5, 0.5];
  const tri = (a, b, c, n) => { P.push(...a, ...b, ...c); N.push(...n, ...n, ...n); };
  const quad = (a, b, c, d, n) => { tri(a, b, c, n); tri(a, c, d, n); };
  const f = 0.5, k = Math.SQRT1_2;
  tri([A[0], A[1], f], [B[0], B[1], f], [C[0], C[1], f], [0, 0, 1]);
  tri([A[0], A[1], -f], [C[0], C[1], -f], [B[0], B[1], -f], [0, 0, -1]);
  quad([A[0], A[1], -f], [B[0], B[1], -f], [B[0], B[1], f], [A[0], A[1], f], [0, -1, 0]);
  quad([A[0], A[1], f], [C[0], C[1], f], [C[0], C[1], -f], [A[0], A[1], -f], [-1, 0, 0]);
  quad([B[0], B[1], f], [B[0], B[1], -f], [C[0], C[1], -f], [C[0], C[1], f], [k, k, 0]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  return g;
}

let EID = 0;
export class Element {
  constructor(S, o) {
    this.id = EID++;
    this.kind = o.kind; this.label = o.label || o.kind;
    this.group = S.groups[o.group]; this.gname = o.group;
    this.idx = this.group.alloc();
    if (this.idx < 0) throw new Error('Plus de place dans le groupe ' + o.group);
    this.pos = new THREE.Vector3().fromArray(o.pos);
    this.quat = o.quat ? o.quat.clone() : new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), o.rotY || 0);
    this.size = new THREE.Vector3().fromArray(o.size);
    this.wedge = !!o.wedge;
    this.smat = o.smat || 'wood';
    const dens = o.density ?? ({ masonry: 1500, wood: 520, floor: 420, tile: 650, plaster: 320, stone: 2200 }[this.smat] || 500);
    this.mass = o.mass ?? Math.max(5, this.size.x * this.size.y * this.size.z * dens * (this.wedge ? 0.5 : 1));
    this.fireMat = o.fire || null;
    this.fixed = !!o.fixed;
    this.collide = o.collide !== false;
    this.axis = o.axisAligned ?? ((Math.abs(this.quat.y) < 1e-4 || Math.abs(Math.abs(this.quat.y) - Math.SQRT1_2) < 1e-4 || Math.abs(Math.abs(this.quat.w) - 1) < 1e-4 || Math.abs(Math.abs(this.quat.y) - 1) < 1e-4) && Math.abs(this.quat.x) < 1e-4 && Math.abs(this.quat.z) < 1e-4);
    this.span = o.span || null; this.needFrac = o.needFrac ?? 0;
    this.autoSup = o.supports === undefined;
    this.supports = o.supports || []; this.sides = o.sides || [];
    this.archL = null; this.archR = null;
    this.dependents = [];
    this.state = 0; // 0 statique, 1 dynamique, 2 gravats, 3 disparu
    this.damage = 0; this.load = 0; this.inLoad = 0; this.capacity = 1e9; this.sfac = o.sf || 0;
    this.tint = new THREE.Color(o.tint ?? 0xffffff); this.variant = o.variant || 0;
    this.node = null; this.sep = o.sep || null; this.panel = null;
    this.body = null; this.collider = null;
    this.room = o.room ?? -1;
    this.tilt = 0; this.tiltPivot = null; this.tiltAxis = null;
    this.toughness = o.toughness ?? ({ masonry: 70000, wood: 14000, floor: 22000, tile: 500, plaster: 2500, stone: 1e6 }[this.smat] || 8000);
    this.isElement = true;
    this.nonflam = o.nonflam || null; this.shrinkV = o.shrink || null;
    this.aabb = new THREE.Box3();
    this.updateAabb();
    this.writeAll();
  }
  updateAabb() {
    const h = _v.copy(this.size).multiplyScalar(0.5);
    _m.makeRotationFromQuaternion(this.quat);
    const e = _m.elements;
    const ex = Math.abs(e[0]) * h.x + Math.abs(e[4]) * h.y + Math.abs(e[8]) * h.z;
    const ey = Math.abs(e[1]) * h.x + Math.abs(e[5]) * h.y + Math.abs(e[9]) * h.z;
    const ez = Math.abs(e[2]) * h.x + Math.abs(e[6]) * h.y + Math.abs(e[10]) * h.z;
    this.aabb.min.set(this.pos.x - ex, this.pos.y - ey, this.pos.z - ez);
    this.aabb.max.set(this.pos.x + ex, this.pos.y + ey, this.pos.z + ez);
  }
  writeMatrix() {
    const G = this.group;
    if (this.state === 3) _m.makeScale(0, 0, 0);
    else if (this.tilt && this.tiltPivot) {
      _q2.setFromAxisAngle(this.tiltAxis, this.tilt);
      _v.copy(this.pos).sub(this.tiltPivot).applyQuaternion(_q2).add(this.tiltPivot);
      _q.copy(_q2).multiply(this.quat);
      _m.compose(_v, _q, this.size);
    } else _m.compose(this.pos, this.quat, this.size);
    G.mesh.setMatrixAt(this.idx, _m); G.dirtyM = true;
  }
  writeAll() {
    const G = this.group, i = this.idx;
    G.aSize.array.set([this.size.x, this.size.y, this.size.z], i * 3);
    G.aTint.array.set([this.tint.r, this.tint.g, this.tint.b], i * 3);
    G.aState.array[i * 4 + 2] = this.variant; G.aState.array[i * 4 + 3] = (this.id * 0.6180339) % 1 * 7;
    G.dirtyA = true;
    this.writeMatrix();
  }
  writeFire() {
    const n = this.node; if (!n) return;
    const G = this.group, i = this.idx;
    G.aState.array[i * 4] = n.charVis; G.aState.array[i * 4 + 1] = n.glow;
    G.aIgn.array[i * 4] = n.ign.x; G.aIgn.array[i * 4 + 1] = n.ign.y; G.aIgn.array[i * 4 + 2] = n.ign.z; G.aIgn.array[i * 4 + 3] = n.front;
    G.dirtyA = true;
  }
  get alive() { return this.state === 0; }
  physInit(dyn) {
    const sx = this.size.x / 2, sy = this.size.y / 2, sz = this.size.z / 2;
    const k = dyn ? 0.045 : 0;
    const sh = dyn && this.shrinkV ? this.shrinkV : [k, k * 0.5, k];
    const shapes = [];
    if (this.wedge) {
      shapes.push({ half: { x: Math.max(0.03, sx * 0.62 - k), y: Math.max(0.03, sy * 0.62 - k), z: Math.max(0.03, sz - k) }, off: { x: -sx / 3, y: -sy / 3, z: 0 } });
    } else {
      shapes.push({ half: { x: Math.max(0.02, sx - sh[0]), y: Math.max(0.015, sy - sh[1]), z: Math.max(0.02, sz - sh[2]) }, off: { x: 0, y: 0, z: 0 } });
    }
    return { pos: this.pos, quat: this.quat, shapes, mass: this.mass };
  }
  physSync(p, q) {
    this.pos.set(p.x, p.y, p.z); this.quat.set(q.x, q.y, q.z, q.w);
    this.updateAabb(); this.writeMatrix();
  }
  // Test rayon / boîte orientée (et coin)
  raycast(o, d, maxD) {
    _q.copy(this.quat).invert();
    const lo = _v.copy(o).sub(this.pos).applyQuaternion(_q), ld = _v2.copy(d).applyQuaternion(_q);
    const hx = this.size.x / 2, hy = this.size.y / 2, hz = this.size.z / 2;
    let tmin = -Infinity, tmax = Infinity, axis = -1, sign = 1;
    const ax = [[lo.x, ld.x, hx], [lo.y, ld.y, hy], [lo.z, ld.z, hz]];
    for (let k = 0; k < 3; k++) {
      const [oo, dd, hh] = ax[k];
      if (Math.abs(dd) < 1e-9) { if (oo < -hh || oo > hh) return null; continue; }
      let t1 = (-hh - oo) / dd, t2 = (hh - oo) / dd, s = -1;
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; s = 1; }
      if (t1 > tmin) { tmin = t1; axis = k; sign = s; }
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return null;
    }
    if (tmax < 0 || tmin > maxD) return null;
    let t = Math.max(0, tmin);
    const n = new THREE.Vector3(); if (axis >= 0) n.setComponent(axis, sign);
    if (this.wedge) {
      const px = (lo.x + ld.x * t) / this.size.x, py = (lo.y + ld.y * t) / this.size.y;
      if (px + py > 1e-4) {
        const ux = lo.x / this.size.x, uy = lo.y / this.size.y, dx = ld.x / this.size.x, dy = ld.y / this.size.y;
        const den = dx + dy; if (Math.abs(den) < 1e-9) return null;
        const tp = -(ux + uy) / den;
        if (tp < t || tp > tmax || tp > maxD) return null;
        t = tp; n.set(1 / this.size.x, 1 / this.size.y, 0).normalize();
      }
    }
    if (t > maxD) return null;
    const lp = new THREE.Vector3().copy(lo).addScaledVector(ld, t);
    return { t, local: lp, normal: n.applyQuaternion(this.quat), point: new THREE.Vector3().copy(o).addScaledVector(d, t) };
  }
  localBox() { if (!this._lb) this._lb = new THREE.Box3(); this._lb.min.copy(this.size).multiplyScalar(-0.5); this._lb.max.copy(this.size).multiplyScalar(0.5); return this._lb; }
  worldToLocal(p, out = new THREE.Vector3()) { _q.copy(this.quat).invert(); return out.copy(p).sub(this.pos).applyQuaternion(_q); }
  localToWorld(p, out = new THREE.Vector3()) { return out.copy(p).applyQuaternion(this.quat).add(this.pos); }
}

export class Structure {
  constructor(scene, groups) {
    this.scene = scene; this.groups = groups; this.list = [];
    for (const g of Object.values(groups)) scene.add(g.mesh);
    this.grid = new SpatialGrid(2);
    this.panels = []; this.pending = []; this.t = 0; this.acc = 0;
    this.colliderVersion = 0; this.events = null; this.fire = null; this.physics = null; this.rooms = null;
    this.order = []; this.dyn = [];
  }
  add(o) { const e = new Element(this, o); this.list.push(e); return e; }
  addPanel(p) { p.instab = 0; p.done = false; p.tiesInit = p.ties.reduce((a, t) => a + (t.w || 1), 0); for (const e of p.elems) e.panel = p; this.panels.push(p); return p; }

  finalize() {
    const L = this.list;
    for (const e of L) this.grid.insert(e);
    // Appuis automatiques : éléments dont le dessus touche notre dessous
    for (const e of L) {
      if (!e.autoSup || e.fixed) continue;
      const b = e.aabb;
      if (b.min.y <= 0.21) { e.supports = [GROUND]; e.sides = [0]; continue; }
      const cand = this.grid.query(new THREE.Box3(new THREE.Vector3(b.min.x - 0.05, b.min.y - 0.4, b.min.z - 0.05), new THREE.Vector3(b.max.x + 0.05, b.min.y + 0.05, b.max.z + 0.05)));
      for (const s of cand) {
        if (s === e || !s.axis || s.kind === 'tile') continue;
        if (Math.abs(s.aabb.max.y - b.min.y) > 0.04) continue;
        const ox = Math.min(b.max.x, s.aabb.max.x) - Math.max(b.min.x, s.aabb.min.x);
        const oz = Math.min(b.max.z, s.aabb.max.z) - Math.max(b.min.z, s.aabb.min.z);
        if (ox <= 0.02 || oz <= 0.02) continue;
        e.supports.push(s);
        let side = 0;
        if (e.span) {
          const ax = e.span === 'x' ? 'x' : 'z';
          const len = b.max[ax] - b.min[ax];
          const oc = (Math.min(b.max[ax], s.aabb.max[ax]) + Math.max(b.min[ax], s.aabb.min[ax])) / 2;
          const off = oc - (b.max[ax] + b.min[ax]) / 2;
          side = off < -0.22 * len ? -1 : off > 0.22 * len ? 1 : 0;
        }
        e.sides.push(side);
      }
      if (e.supports.length === 0 && (e.archL || e.archR)) {
        e.supports = [e.archL, e.archR].filter(Boolean); e.sides = e.supports.map((_, i) => i === 0 ? -1 : 1);
        e.span = 'arch';
      }
    }
    for (const e of L) for (const s of e.supports) if (s !== GROUND) s.dependents.push(e);
    // Ordre topologique (du haut vers le bas)
    const lvl = new Map();
    const level = (e, depth = 0) => {
      if (e === GROUND) return 0;
      if (lvl.has(e)) return lvl.get(e);
      if (depth > 60) return 1;
      lvl.set(e, 1);
      let m = 0; for (const s of e.supports) m = Math.max(m, level(s, depth + 1));
      lvl.set(e, m + 1); return m + 1;
    };
    for (const e of L) level(e);
    this.order = L.slice().sort((a, b) => lvl.get(b) - lvl.get(a));
    this.computeLoads();
    for (const e of L) {
      const sf = e.sfac || ({ masonry: 30, wood: 2.4 + Math.random() * 0.9, floor: 2.6 + Math.random() * 0.8, tile: 4, plaster: 3, stone: 50 }[e.smat] || 3);
      e.capacity = Math.max(e.load * sf, e.mass * 9.81e-3 * 3.2);
    }
    this.colliderVersion++;
  }

  computeLoads() {
    for (const e of this.list) e.inLoad = 0;
    for (const e of this.order) {
      if (e.state !== 0) continue;
      e.load = e.mass * 9.81e-3 + e.inLoad + (e.xLoad || 0);
      let n = 0; for (const s of e.supports) if (s.state === 0) n++;
      if (!n) continue;
      const sh = e.load / n;
      for (const s of e.supports) if (s.state === 0 && s !== GROUND) s.inLoad += sh;
    }
  }

  supported(e) {
    if (e.fixed || !e.supports.length) return true;
    let alive = 0, a = 0, b = 0;
    for (let i = 0; i < e.supports.length; i++) {
      const s = e.supports[i];
      if (s.state !== 0) continue;
      alive++; const sd = e.sides[i] || 0;
      if (sd <= 0) a++; if (sd >= 0) b++;
    }
    if (alive === 0) {
      // effet de voûte : un bloc de maçonnerie tient si ses deux voisins tiennent
      if (e.smat === 'masonry' && e.archL && e.archR && e.archL.state === 0 && e.archR.state === 0 && e.span !== 'arch') { e.archHold = (e.archHold || 0) + 1; return e.archHold < 400; }
      return false;
    }
    if (e.needFrac && alive / e.supports.length < e.needFrac) return false;
    if (e.span && (a === 0 || b === 0)) return false;
    return true;
  }

  strengthFactor(e) {
    const n = e.node;
    if (e.smat === 'masonry' || e.smat === 'stone') return Math.max(0, 1 - e.damage);
    let ch = n ? n.char : 0;
    let f = Math.pow(Math.max(0.02, 1 - 0.94 * ch), 2.3);
    if (n && n.state === 1) f *= 0.92;
    return f * Math.max(0, 1 - e.damage);
  }

  update(dt, realDt) {
    this.t += dt; this.acc += dt;
    // ruptures différées (cascade décalée de quelques dixièmes de seconde)
    if (this.pending.length) {
      for (let i = this.pending.length - 1; i >= 0; i--) {
        const p = this.pending[i]; p.t -= realDt;
        if (p.t <= 0) { this.pending.splice(i, 1); if (p.e.state === 0) this.fail(p.e, p.why, p.opt); }
      }
    }
    if (this.acc < 0.2) return;
    const step = this.acc; this.acc = 0;
    this.computeLoads();
    const rooms = this.rooms;
    for (const e of this.list) {
      if (e.state !== 0 || e.fixed || e._pend) continue;
      if (!this.supported(e)) { this.schedule(e, 'appui', 0.05 + Math.random() * 0.35); continue; }
      const sf = this.strengthFactor(e);
      const ratio = e.load / (e.capacity * sf + 1e-6);
      if (e.smat !== 'masonry' && e.node && e.node.char > 0.05) {
        if (ratio > 0.8 && Math.random() < step * 0.25 && this.events) this.events.creak(e);
      }
      if (ratio > 1) { this.schedule(e, 'charge', Math.random() * 0.25, { split: true }); continue; }
      if (e.kind === 'partition' && e.node && e.node.char > 0.82) { this.schedule(e, 'brûlé', Math.random() * 0.6); continue; }
      if ((e.kind === 'door') && e.node && e.node.char > 0.75) { this.schedule(e, 'brûlé', Math.random() * 0.6); continue; }
      // maçonnerie : écaillage sous forte chaleur prolongée
      if (e.smat === 'masonry' && rooms && e.sep) {
        let T = 20; for (const r of e.sep) if (r >= 0) T = Math.max(T, rooms[r].T);
        if (T > 450) e.damage += step * (T - 450) / 90000;
      }
      // tuiles qui glissent quand les chevrons brûlent
      if (e.kind === 'tile' && this.events) {
        let ch = 0; for (const s of e.supports) if (s.node) ch = Math.max(ch, s.node.char);
        if (ch > 0.25 && Math.random() < step * ch * 0.5) this.events.tileSlip(e);
      }
    }
    // pans de murs et pignons : perte de contreventement -> basculement
    for (const p of this.panels) {
      if (p.done) continue;
      let w = 0; for (const t of p.ties) if (t.e.state === 0) w += t.w || 1;
      const brace = w / Math.max(1e-6, p.tiesInit);
      let heat = 0; if (rooms && p.rooms) for (const r of p.rooms) heat = Math.max(heat, (rooms[r].T - 200) / 500);
      heat = Math.max(0, heat);
      let anyAlive = false; for (const e of p.elems) if (e.state === 0) { anyAlive = true; break; }
      if (!anyAlive) { p.done = true; continue; }
      if (brace < p.thr) {
        p.instab += step * p.rate * (1 - brace / p.thr) * (0.6 + heat);
      } else p.instab = Math.max(0, p.instab - step * 0.01);
      if (p.instab > 0.6) {
        const tilt = Math.min(1, (p.instab - 0.6) / 0.4) * 0.035 * p.dir;
        for (const e of p.elems) if (e.state === 0) { e.tilt = tilt; e.tiltPivot = p.pivot; e.tiltAxis = p.axis; e.writeMatrix(); }
        if (this.events && Math.random() < step * 1.5) this.events.panelWarn(p);
      }
      if (p.instab >= 1) this.topple(p);
    }
  }

  schedule(e, why, t, opt) { e._pend = true; this.pending.push({ e, why, t, opt }); }

  topple(p) {
    p.done = true;
    const om = 0.35 + Math.random() * 0.4;
    for (const e of p.elems) {
      if (e.state !== 0) continue;
      e.tilt = 0; e.writeMatrix();
      const r = _v.copy(e.pos).sub(p.pivot);
      const w = _v2.copy(p.axis).multiplyScalar(om * p.dir);
      const lin = new THREE.Vector3().crossVectors(w, r);
      this.fail(e, 'basculement', { vel: lin, ang: w.clone(), noCascadeDelay: true });
    }
    if (this.events) this.events.panelFall(p);
  }

  // Passage d'un élément en corps dynamique
  fail(e, why, opt = {}) {
    if (e.state !== 0 || e.fixed) return;
    e._pend = false;
    if (opt.split && (e.kind === 'floor' || e.kind === 'beam') && Math.max(e.size.x, e.size.z) > 2.2 && this.groups[e.gname].n < this.groups[e.gname].cap) {
      return this.splitFail(e, why);
    }
    e.state = 1; e.tilt = 0;
    this.grid.remove(e);
    this.colliderVersion++;
    if (this.physics) this.physics.makeDynamic(e, opt.vel, opt.ang);
    for (const d of e.dependents) if (d.state === 0 && !d._pend && !this.supported(d)) this.schedule(d, 'appui', 0.08 + Math.random() * 0.3);
    if (this.events) this.events.failed(e, why);
  }

  splitFail(e, why) {
    const ax = e.size.x >= e.size.z ? 0 : 2;
    const half = e.size.getComponent(ax) / 2;
    const dirL = new THREE.Vector3().setComponent(ax, 1).applyQuaternion(e.quat);
    const o = {
      kind: e.kind, label: e.label, group: e.gname, pos: [0, 0, 0], size: e.size.toArray(), quat: e.quat, smat: e.smat,
      fire: null, tint: e.tint.getHex(), variant: e.variant, supports: [], mass: e.mass / 2, room: e.room,
    };
    o.size[ax] = half - 0.02;
    const e2 = this.add(o);
    e2.pos.copy(e.pos).addScaledVector(dirL, half / 2);
    e2.sep = e.sep; e2.below = e.below; e2.above = e.above;
    if (e.sepArea) { e2.sepArea = e.sepArea / 2; e.sepArea /= 2; }
    e2.updateAabb(); e2.writeAll();
    e.size.setComponent(ax, half - 0.02); e.mass /= 2;
    e.pos.addScaledVector(dirL, -half / 2); e.updateAabb(); e.writeAll();
    if (this.fire && e.node) this.fire.splitNode(e, e2, dirL, half);
    // charnière : les deux moitiés pivotent vers le bas au milieu
    const hinge = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dirL).normalize();
    e2.state = 0;
    this.fail(e, why, { ang: hinge.clone().multiplyScalar(-1.2), vel: new THREE.Vector3(0, -0.6, 0) });
    this.fail(e2, why, { ang: hinge.clone().multiplyScalar(1.2), vel: new THREE.Vector3(0, -0.6, 0) });
  }

  // Requêtes
  query(b, out) { return this.grid.query(b, out); }
  raycast(o, d, maxD) {
    const end = _s.copy(o).addScaledVector(d, maxD);
    const b = new THREE.Box3().setFromPoints([o, end]).expandByScalar(0.3);
    let best = null;
    for (const e of this.grid.query(b, [])) {
      if (e.state === 3) continue;
      const h = e.raycast(o, d, maxD);
      if (h && (!best || h.t < best.t)) { best = h; best.elem = e; }
    }
    for (const e of this.dyn || []) {
      if (e.state === 3) continue;
      const h = e.raycast(o, d, maxD);
      if (h && (!best || h.t < best.t)) { best = h; best.elem = e; }
    }
    return best;
  }
  // Un mur, une cloison ou un plancher intact coupe-t-il le segment a -> b ?
  blocked(a, b, skipA, skipB) {
    _s.subVectors(b, a); const L = _s.length(); if (L < 0.05) return false;
    const d = _s.multiplyScalar(1 / L).clone();
    const bb = new THREE.Box3().setFromPoints([a, b]).expandByScalar(0.1);
    for (const e of this.grid.query(bb, [])) {
      if (e === skipA || e === skipB || e.state !== 0) continue;
      if (e.kind !== 'wall' && e.kind !== 'partition' && e.kind !== 'floor') continue;
      const h = e.raycast(a, d, L - 0.08);
      if (h && h.t > 0.05) return true;
    }
    return false;
  }
  // Plafond au-dessus d'un point (pour la fumée et l'éclairage)
  ceilingAbove(x, y, z, maxUp = 6) {
    const b = new THREE.Box3(new THREE.Vector3(x - 0.01, y, z - 0.01), new THREE.Vector3(x + 0.01, y + maxUp, z + 0.01));
    let best = Infinity;
    for (const e of this.grid.query(b, [])) {
      if (e.state !== 0) continue;
      if (e.kind === 'floor') {
        if (x < e.aabb.min.x || x > e.aabb.max.x || z < e.aabb.min.z || z > e.aabb.max.z) continue;
        if (e.aabb.min.y > y - 0.05 && e.aabb.min.y < best) best = e.aabb.min.y;
      } else if (e.kind === 'tile') {
        if (x < e.aabb.min.x || x > e.aabb.max.x || z < e.aabb.min.z || z > e.aabb.max.z) continue;
        const ry = this.roofY ? this.roofY(z) : e.aabb.min.y;
        if (ry > y - 0.05 && ry < best) best = ry;
      }
    }
    return best;
  }
  flush() {
    for (const g of Object.values(this.groups)) {
      if (g.dirtyM) { g.mesh.instanceMatrix.needsUpdate = true; g.dirtyM = false; }
      if (g.dirtyA) { g.aState.needsUpdate = true; g.aIgn.needsUpdate = true; g.aSize.needsUpdate = true; g.aTint.needsUpdate = true; g.dirtyA = false; }
    }
  }
}
