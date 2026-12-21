// Simulation du feu : matériaux, échauffement, ignition, propagation, fumées par pièce (modèle de zones),
// oxygène, rupture des vitres, exposition du joueur, briquet et traces de brûlure.
import * as THREE from 'three';
import { SpatialGrid } from './structure.js';

// inert : inertie thermique (kJ/m².K) -> temps d'allumage au briquet ; hrr : kW/m² ; burn : durée (s) à plein régime ; spread : m/s
export const MATS = {
  paper:     { label: 'papier', Tign: 230, inert: 0.19, hrr: 140, burn: 7, spread: 0.3, soot: 0.25 },
  cardboard: { label: 'carton', Tign: 260, inert: 0.35, hrr: 120, burn: 55, spread: 0.07, soot: 0.45 },
  fabric:    { label: 'tissu', Tign: 250, inert: 0.3, hrr: 150, burn: 40, spread: 0.12, soot: 0.7 },
  foam:      { label: 'mousse polyuréthane et tissu', Tign: 280, inert: 0.45, hrr: 210, burn: 150, spread: 0.014, soot: 1.0 },
  plastic:   { label: 'plastique', Tign: 350, inert: 1.2, hrr: 180, burn: 150, spread: 0.022, soot: 1.0 },
  softwood:  { label: 'pin', Tign: 340, inert: 1.3, hrr: 115, burn: 220, spread: 0.028, soot: 0.35 },
  chipboard: { label: 'aggloméré', Tign: 330, inert: 1.9, hrr: 120, burn: 280, spread: 0.022, soot: 0.45 },
  hardwood:  { label: 'chêne massif', Tign: 360, inert: 4.0, hrr: 100, burn: 360, spread: 0.012, soot: 0.35 },
  timber:    { label: 'sapin massif de charpente', Tign: 350, inert: 4.5, hrr: 105, burn: 360, spread: 0.018, soot: 0.35 },
  floorwood: { label: 'solives et lames de bois, plafond plâtre', Tign: 380, inert: 7, hrr: 85, burn: 330, spread: 0.016, soot: 0.35 },
  plasterboard: { label: 'plaque de plâtre sur ossature bois', Tign: 760, inert: 6, hrr: 45, burn: 300, spread: 0.01, soot: 0.3 },
  door:      { label: 'bois', Tign: 340, inert: 1.6, hrr: 110, burn: 240, spread: 0.025, soot: 0.35 },
  books:     { label: 'livres et étagère en pin', Tign: 300, inert: 1.0, hrr: 120, burn: 300, spread: 0.02, soot: 0.4 },
};
const NONFLAM = { masonry: 'parpaing enduit', tile: 'terre cuite', metal: 'métal', ceramic: 'céramique', glass: 'verre', stone: 'pierre', concrete: 'béton' };
const SIGMA = 5.67e-11, HL = 0.0857, QL = 60;
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _b = new THREE.Box3();

export class FireNode {
  constructor(owner, key, o) {
    o = o || {};
    this.owner = owner; this.key = key; this.mat = MATS[key];
    this.T = 20; this.state = 0; this.Q = 0; this.front = -1; this.char = 0; this.charVis = 0; this.glow = 0;
    this.ign = new THREE.Vector3(); this.qIn = 0; this.qExt = 0; this.src = new THREE.Vector3(); this.srcQ = 0;
    const lb = owner.localBox();
    this.lmin = lb.min.clone(); this.lmax = lb.max.clone();
    const s = _v.subVectors(this.lmax, this.lmin);
    const area = 2 * (s.x * s.y + s.y * s.z + s.x * s.z) - s.x * s.z;
    this.area = Math.max(0.02, area * (o.areaF ?? 1));
    this.Qpeak = this.mat.hrr * this.area;
    this.fuel0 = this.Qpeak * this.mat.burn * (o.fuelF ?? 1); this.fuel = this.fuel0;
    this.maxR = s.length();
    this.room = -1; this.hot = null; this.ignAt = 0; this.burnT = 0; this.cool = 0;
    this.tall = s.y > 1.4 * Math.max(s.x, s.z);
  }
  center(out) { return out.copy(this.owner.aabb.min).add(this.owner.aabb.max).multiplyScalar(0.5); }
  // point local aléatoire dans la zone en feu
  samplePoint(out) {
    const lm = this.lmin, lx = this.lmax;
    out.set(lm.x + Math.random() * (lx.x - lm.x), lm.y + Math.pow(Math.random(), 0.5) * (lx.y - lm.y), lm.z + Math.random() * (lx.z - lm.z));
    const d = out.distanceTo(this.ign);
    if (d > this.front) out.sub(this.ign).multiplyScalar(this.front / d).add(this.ign);
    return out;
  }
}

export class FireSystem {
  constructor(rooms, opts = {}) {
    this.rooms = rooms; this.nodes = []; this.burning = []; this.conns = []; this.windows = []; this.doors = [];
    this.grid = new SpatialGrid(2); this.acc = 0; this.time = 0; this.events = null; this.S = null;
    this.vents = []; this.decals = null; this.power = true; this.totalQ = 0;
    for (const r of rooms) Object.assign(r, { T: 20, Vs: 0, Eh: 0, Sm: 0, O2: 0.21, Q: 0, H: 0, conc: 0, flash: false, fireN: 0 });
  }
  addNode(owner, key, o) {
    if (!MATS[key]) return null;
    const n = new FireNode(owner, key, o); owner.node = n; this.nodes.push(n);
    n.aabb = owner.aabb; this.grid.insert(n);
    n.room = this.roomAt(n.center(_v));
    if (n.room < 0 && owner.below !== undefined && owner.below >= 0) n.room = owner.below;
    else if (n.room < 0 && owner.sep) n.room = owner.sep[0];
    return n;
  }
  splitNode(e, e2, dirL, half) {
    const a = e.node; if (!a) return;
    const n = this.addNode(e2, a.key);
    n.T = a.T; n.state = a.state; n.char = a.char; n.charVis = a.charVis; n.glow = a.glow;
    n.fuel0 = a.fuel0 / 2; n.fuel = a.fuel / 2; n.Qpeak = a.Qpeak / 2; n.front = a.front > 0 ? n.maxR : -1; n.ign.set(0, 0, 0);
    if (n.state === 1) this.burning.push(n);
    a.fuel0 /= 2; a.fuel /= 2; a.Qpeak /= 2; a.lmin.copy(e.localBox().min); a.lmax.copy(e.localBox().max);
    if (a.front > 0) { a.front = a.maxR; a.ign.set(0, 0, 0); }
    e.writeFire(); e2.writeFire();
  }
  roomAt(p) {
    for (const r of this.rooms) {
      if (p.x >= r.x0 && p.x <= r.x1 && p.z >= r.z0 && p.z <= r.z1 && p.y >= r.y0 - 0.05 && p.y <= r.y1 + 0.05) return r.id;
    }
    return -1;
  }
  interfaceY(r) { return r.y1 - r.H; }
  _rooms(n, src) {
    const o = n.owner;
    // un plancher brûle par dessous : il ne rayonne vers la pièce du dessus qu'une fois percé
    if (src && o.state === 0 && o.below !== undefined && n.char < 0.5) { if (!n._rb) n._rb = [o.below]; return n._rb; }
    if (o.state === 0 && o.sep) return o.sep;
    if (o.state === 0 && n.rooms) return n.rooms;
    if (!n._r1) n._r1 = [0];
    n._r1[0] = n.room; return n._r1;
  }
  // facteur de visibilité entre pièces (indice + 1 ; 0 = extérieur)
  _visibility() {
    const N = this.rooms.length + 1;
    if (!this._vis) this._vis = Array.from({ length: N }, () => new Float32Array(N));
    const V = this._vis;
    for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) V[a][b] = a === b ? 1 : 0.04;
    const set = (a, b, k) => { if (V[a + 1][b + 1] < k) { V[a + 1][b + 1] = k; V[b + 1][a + 1] = k; } };
    for (const c of this.conns) {
      if (c.kind === 'door') { if (c.door.open || c.door.gone) set(c.a, c.b, 0.35); }
      else if (c.kind === 'window') { if (c.win.broken) set(c.a, -1, 0.35); }
      else if (!(c.area < 0.2)) set(c.a, c.b, c.vertical ? 0.3 : 0.4);
    }
    if (this.S) for (const e of this.S.list) if (e.sep && e.state !== 0 && e.sepArea) set(e.sep[0], e.sep[1], 0.7);
    return V;
  }

  ignite(n, local, why) {
    if (n.state !== 0) return false;
    n.state = 1; n.ign.copy(local); n.front = 0.04; n.ignAt = this.time; n.T = Math.max(n.T, n.mat.Tign + 50);
    this.burning.push(n);
    if (this.events) this.events.ignited(n, why);
    return true;
  }

  // ---- Briquet ----
  lighter(target, hit, dt) {
    const n = target.node;
    const key = target.nonflam || (n ? null : 'masonry');
    if (!n) {
      const hs = this._hotspot(target, hit, null);
      hs.heat = true; hs.T = Math.min(500, hs.T + dt * 40);
      hs.scorch = Math.min(0.35, hs.scorch + dt * 0.03);
      this.decals && this.decals.update(hs);
      return { status: 'Ininflammable', progress: 0, label: NONFLAM[key] || 'ininflammable', burning: false };
    }
    if (n.state === 1) return { status: 'En feu', progress: 1, label: n.mat.label, burning: true };
    if (n.state === 2) return { status: 'Déjà calciné', progress: 1, label: n.mat.label, burning: false };
    const hs = this._hotspot(target, hit, n);
    hs.heat = true;
    hs.T += (QL - HL * (hs.T - 20)) / n.mat.inert * dt;
    const p = Math.max(0, Math.min(1, (hs.T - 20) / (n.mat.Tign - 20)));
    if (hs.T >= n.mat.Tign) { this.ignite(n, hs.lp, 'lighter'); return { status: 'Il prend feu !', progress: 1, label: n.mat.label, burning: true }; }
    const tmax = 20 + QL / HL;
    const st = n.mat.Tign > tmax ? 'Noircit sans s\u2019enflammer' : p < 0.35 ? 'Chauffe…' : p < 0.75 ? 'Noircit, fume…' : 'Presque…';
    return { status: st, progress: n.mat.Tign > tmax ? Math.min(0.99, p) : p, label: n.mat.label, burning: false };
  }
  _hotspot(target, hit, n) {
    const holder = n || target;
    if (!holder.hot) holder.hot = [];
    let best = null, bd = 0.07;
    for (const h of holder.hot) { const d = h.lp.distanceTo(hit.local); if (d < bd) { bd = d; best = h; } }
    if (!best) {
      if (holder.hot.length >= 6) holder.hot.shift();
      best = { lp: hit.local.clone(), ln: hit.lnormal ? hit.lnormal.clone() : null, wp: hit.point.clone(), wn: hit.normal.clone(), T: 20, scorch: 0, owner: target, decal: null, heat: false, node: n };
      holder.hot.push(best);
      if (!this.hotList) this.hotList = new Set();
      this.hotList.add(best);
    }
    return best;
  }
  updateHotspots(dt) {
    if (!this.hotList) return;
    for (const h of this.hotList) {
      const n = h.node;
      if (!h.heat) {
        const inert = n ? n.mat.inert : 1;
        h.T += (-HL * (h.T - 20)) / inert * dt;
      }
      if (n) {
        // suie et brunissement dès que la flamme lèche la surface
        const span = Math.max(60, n.mat.Tign - 50);
        if (h.T > 50) h.scorch = Math.min(1.2, h.scorch + dt * (h.T - 50) / span * (h.heat ? 0.6 : 0.25));
        if (n.state === 0 && h.T >= n.mat.Tign) this.ignite(n, h.lp, 'lighter');
      }
      if (this.decals) this.decals.update(h);
      h.heat = false;
      if (h.T < 22 && h.scorch < 0.02) this.hotList.delete(h);
    }
  }

  // ---- Boucle principale (pas fixe 0,1 s) ----
  update(dt) {
    this.acc += dt;
    while (this.acc >= 0.1) { this.acc -= 0.1; this.tick(0.1); }
  }
  tick(dt) {
    this.time += dt;
    const N = this.nodes, rooms = this.rooms;
    // grille des noeuds (certains bougent)
    // grille des noeuds : seuls ceux qui bougent sont réindexés
    for (const n of N) {
      if (n.owner.state === 3) { if (n._gk) this.grid.remove(n); continue; }
      if (n.owner.state === 1 || n.owner.kind === 'door') this.grid.update(n);
      n.qIn = 0; n.qExt = 0; n.srcQ = 0;
    }
    for (const r of rooms) { r.Q = 0; r.fireN = 0; }
    // 1) flux émis par les foyers
    this.totalQ = 0;
    const vis = this._visibility();
    // beaucoup de foyers : chacun n'émet qu'un pas sur K (flux multiplié par K)
    const nb = this.burning.length;
    const K = nb > 160 ? 3 : nb > 60 ? 2 : 1;
    this.rr = ((this.rr || 0) + 1) % K;
    for (let i = this.burning.length - 1; i >= 0; i--) {
      const s = this.burning[i];
      if (s.state !== 1 || s.owner.state === 3) { this.burning.splice(i, 1); continue; }
      if (s.owner.state !== 0) s.room = this.roomAt(s.center(_v));
      const Q = s.Q; this.totalQ += Q;
      if (s.room >= 0) { rooms[s.room].Q += Q; rooms[s.room].fireN++; }
      if (Q < 0.3) continue;
      if (K > 1 && (i % K) !== this.rr) continue;
      const a = s.owner.aabb;
      const R = 0.8 + Math.sqrt(Q) / 4;
      _b.copy(a).expandByScalar(R);
      const sx = (a.min.x + a.max.x) / 2, sz = (a.min.z + a.max.z) / 2;
      const base = a.min.y + 0.05;
      const fr = Math.max(0.08, 0.5 * Math.min(a.max.x - a.min.x, a.max.z - a.min.z) * Math.min(1, s.front / Math.max(0.1, s.maxR) + 0.3));
      const Lf = Math.max(0.15, 0.235 * Math.pow(Q, 0.4) - 1.02 * fr * 2);
      // plafond réel au-dessus du foyer (recalculé de temps en temps)
      if (!(s.ceilT > this.time - 1) && this.S) { s.ceilY = this.S.ceilingAbove(sx, a.max.y - 0.05, sz, 9); s.ceilT = this.time; }
      const ceil = s.ceilY ?? Infinity;
      const H = Math.max(0.3, ceil - base);
      const Qc23 = Math.pow(0.7 * Q, 2 / 3);
      const sRooms = this._rooms(s, true);
      for (const j of this.grid.query(_b, [])) {
        if (j === s || j.state !== 0) continue;
        const b = j.owner.aabb;
        const gx = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x);
        const gy = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y);
        const gz = Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z);
        const d = Math.sqrt(gx * gx + gy * gy + gz * gz);
        // visibilité entre les pièces (murs, planchers, portes)
        let v = 0.04;
        const jr = this._rooms(j);
        for (const ra of sRooms) for (const rb of jr) { const k = vis[ra + 1][rb + 1]; if (k > v) v = k; }
        const contact = d < 0.04;
        // ligne de vue entre pièces différentes (cache de 3 s)
        if (!contact && v < 1 && v >= 0.3 && this.S && d < 4) {
          if (!s.los) s.los = new Map();
          let c = s.los.get(j);
          if (!c || this.time - c.t > 3) {
            const pa = s.center(_v), pb = j.center(_v3);
            c = { t: this.time, b: this.S.blocked(pa, pb, s.owner.isElement ? s.owner : null, j.owner.isElement ? j.owner : null) };
            s.los.set(j, c);
          }
          if (c.b) v = 0.04;
        }
        if (contact) v = 1;
        let q = v * 0.3 * Q / (12.566 * (d + 0.3) * (d + 0.3));
        if (v >= 0.3 && b.min.y <= ceil + 0.06) {
          // distance horizontale au centre du foyer
          const hx = Math.max(b.min.x - sx, 0, sx - b.max.x), hz = Math.max(b.min.z - sz, 0, sz - b.max.z);
          const h = Math.sqrt(hx * hx + hz * hz);
          // panache au-dessus des flammes (Heskestad)
          const zt = b.min.y - base;
          if (zt > 0.25) {
            const dT0 = zt < Lf ? 800 : Math.min(800, 25 * Qc23 * Math.pow(zt, -5 / 3));
            const bw = fr + 0.15 * zt;
            if (h < bw * 2.5) q += 0.035 * dT0 * Math.exp(-(h / bw) * (h / bw));
          }
          // jet sous plafond (Alpert)
          if (b.max.y > ceil - 0.45 && ceil < Infinity) {
            const r = Math.max(h, 0.05);
            const dTj = r / H <= 0.18 ? 16.9 * Math.pow(Q, 2 / 3) / Math.pow(H, 5 / 3) : 5.38 * Math.pow(Q / r, 2 / 3) / H;
            q += 0.03 * Math.min(800, dTj);
          }
        }
        if (contact) {
          let k = 10 * Math.min(1, s.front / 0.5);
          if (s.owner.below !== undefined && b.min.y >= a.max.y - 0.03) k *= Math.min(1, s.char * 1.6);
          q += k;
        }
        q *= K;
        j.qIn += q;
        if (q > j.srcQ) { j.srcQ = q; j.src.set(sx, Math.min(a.max.y, b.max.y), sz); }
      }
    }
    // 2) zones : couches chaudes, fumée, oxygène
    this.updateRooms(dt);
    // 3) bilan thermique et combustion de chaque noeud
    for (const n of N) {
      if (n.owner.state === 3) continue;
      const m = n.mat;
      if (n.owner.state !== 0 && n.state !== 1) n.room = this.roomAt(n.center(_v));
      const r = n.room >= 0 ? rooms[n.room] : null;
      let Tamb = 20, qL = 0;
      if (r && n.owner.aabb.max.y > this.interfaceY(r)) {
        const Tg = r.T + 273, Tn = n.T + 273;
        qL = Math.max(0, 0.9 * SIGMA * (Tg * Tg * Tg * Tg - Tn * Tn * Tn * Tn) + 0.015 * (r.T - n.T));
        Tamb = r.T;
        if (qL > n.srcQ) { n.srcQ = qL; n.src.set((n.owner.aabb.min.x + n.owner.aabb.max.x) / 2, n.owner.aabb.max.y + 0.3, (n.owner.aabb.min.z + n.owner.aabb.max.z) / 2); }
      }
      n.qExt = n.qIn + qL;
      if (n.state === 0) {
        n.T += (n.qExt - 0.025 * (n.T - Tamb)) / m.inert * dt;
        if (n.T < Tamb) n.T += (Tamb - n.T) * 0.02;
        const brown = Math.max(0, Math.min(1, (n.T - 140) / Math.max(60, m.Tign - 140)));
        n.charVis = Math.max(n.charVis, brown * 0.22);
        if (brown > 0 && n.front < 0) { n.front = 99; n.ign.set(0, 0, 0); }
        if (n.T >= m.Tign) {
          n.owner.worldToLocal(n.src, _v2);
          _v2.clamp(n.lmin, n.lmax);
          n.charVis = 0.25;
          n.front = -1;
          this.ignite(n, _v2, 'heat');
          n.front = 0.06;
        }
      } else if (n.state === 1) {
        const o2 = r ? Math.max(0.04, Math.min(1, (r.O2 - 0.11) / 0.1)) : 1;
        const spreadMul = (1 + n.qExt / 9) * (n.tall ? 2.2 : 1) * (0.4 + 0.6 * o2);
        n.front = Math.min(n.maxR + 0.4, n.front + m.spread * spreadMul * dt);
        const frac = Math.min(1, Math.pow(Math.max(0, n.front) / n.maxR, 1.5) + 0.02);
        const fuelF = Math.min(1, (n.fuel / n.fuel0) / 0.22);
        n.Q = n.Qpeak * frac * fuelF * o2 * (1 + Math.min(0.6, n.qExt / 50));
        n.fuel -= n.Q * dt;
        n.char = Math.min(1, 1 - n.fuel / n.fuel0);
        n.charVis = Math.min(1, 0.45 + n.char * 1.3);
        n.glow = Math.min(1, 0.35 + 0.65 * frac) * (0.5 + 0.5 * o2);
        n.T = m.Tign + 300 * frac;
        n.burnT += dt;
        if (n.fuel <= n.fuel0 * 0.015) {
          n.state = 2; n.Q = 0; n.front = n.maxR + 1; n.char = 1; n.charVis = 1; n.cool = 0;
          if (this.events) this.events.burntOut(n);
        }
      } else {
        n.cool += dt;
        n.glow = Math.max(0, 0.6 * Math.exp(-n.cool / 40));
        n.T = 20 + (n.T - 20) * Math.exp(-dt / 120);
      }
      if (n.owner.writeFire) n.owner.writeFire();
    }
    // 4) vitres
    for (const w of this.windows) {
      if (w.broken) continue;
      const r = rooms[w.room];
      let heat = 0;
      if (r && this.interfaceY(r) < w.yt) heat = Math.max(0, r.T - 80) * 0.9;
      _b.setFromCenterAndSize(w.pos, _v.set(1.6, 1.6, 1.6));
      for (const n of this.grid.query(_b, [])) if (n.state === 1 && n.Q > 15) heat += n.Q * 0.35 / (1 + n.owner.aabb.distanceToPoint(w.pos) * 4);
      w.heat = Math.max(0, w.heat + (heat - 40) * dt);
      if (w.heat > w.limit) this.breakWindow(w);
    }
    // 5) électricité
    if (this.power) {
      let mx = 0; for (const r of rooms) mx = Math.max(mx, r.T);
      if (mx > 320) { this.power = false; if (this.events) this.events.powerCut(); }
    }
  }
  breakWindow(w, quiet) {
    if (w.broken) return;
    w.broken = true;
    if (this.events) this.events.windowBroken(w, quiet);
  }

  updateRooms(dt) {
    const rooms = this.rooms;
    // surfaces d'ouverture dynamiques (éléments effondrés)
    const dyn = new Map();
    if (this.S) for (const e of this.S.list) {
      if (!e.sep || e.state === 0) continue;
      const k = e.sep[0] + ':' + e.sep[1];
      dyn.set(k, (dyn.get(k) || 0) + (e.sepArea || 0));
    }
    const flows = [];
    for (const c of this.conns) {
      let A = 0;
      if (c.kind === 'door') A = (c.door.open || c.door.gone) ? c.w * (c.yt - c.yb) : 0.02;
      else if (c.kind === 'window') A = c.win.broken ? c.w * (c.yt - c.yb) : 0.004;
      else A = c.area;
      flows.push([c, A]);
    }
    for (const [k, A] of dyn) {
      const [a, b] = k.split(':').map(Number);
      const ra = a >= 0 ? rooms[a] : null, rb = b >= 0 ? rooms[b] : null;
      const vertical = ra && rb ? Math.abs(ra.y0 - rb.y0) > 1 : (!rb && ra && k.includes('roof'));
      const yb = ra ? ra.y0 : 0, yt = ra ? ra.y1 : 3;
      flows.push([{ a, b, vertical: ra && rb && Math.abs(ra.y0 - rb.y0) > 1, yb, yt, w: Math.sqrt(A), dynamic: true }, A]);
    }
    this.vents.length = 0;
    // production
    for (const r of rooms) {
      const Q = r.Q;
      const z = r.y1 - r.y0;
      const zi = Math.max(0.6, Math.min(z, z - r.H + 0.3));
      const prod = Q > 0.2 ? 0.08 * Math.pow(Q, 1 / 3) * Math.pow(zi, 5 / 3) : 0;
      let soot = 0;
      if (Q > 0) {
        // suie pondérée par les matériaux qui brûlent
        let w = 0, s = 0; for (const n of this.burning) if (n.room === r.id) { w += n.Q; s += n.Q * n.mat.soot; }
        soot = w > 0 ? s / w : 0.4;
      }
      const dV = prod * dt;
      r.Vs = Math.min(r.vol, r.Vs + dV);
      r.Eh += 0.7 * Q / 1.2 * dt;
      r.Sm += Q * soot * 0.0022 * dt;
      // pertes aux parois
      const Tl = r.Vs > 0.01 ? 20 + r.Eh / r.Vs : 20;
      const Hl = r.Vs / r.area;
      const Aw = r.area + r.perim * Hl;
      const Tk = Tl + 273;
      const loss = Aw * (0.009 * (Tl - 20) + 0.85 * SIGMA * (Tk * Tk * Tk * Tk - 293 ** 4) * 0.3);
      r.Eh = Math.max(0, r.Eh - loss / 1.2 * dt);
      r.O2 = Math.max(0.02, r.O2 - Q * 5.8e-5 * dt / Math.max(10, r.vol));
      r.Sm *= (1 - 0.0015 * dt);
    }
    // échanges entre pièces
    for (const [c, A] of flows) {
      if (A <= 0.0005) continue;
      const ra = rooms[c.a], rb = c.b >= 0 ? rooms[c.b] : null;
      if (!ra) continue;
      const Ta = this._T(ra), Tb = rb ? this._T(rb) : 20;
      if (c.vertical) {
        // ra en bas, rb au-dessus : la fumée monte
        const lo = ra.y0 < rb.y0 ? ra : rb, hi = lo === ra ? rb : ra;
        const Tl = this._T(lo), Th = this._T(hi);
        if (lo.Vs > 0.05) {
          const q = 0.6 * A * Math.sqrt(2 * 9.81 * 1.2 * Math.max(0.03, (Tl - Th) / (Tl + 273))) * dt;
          this._move(lo, hi, Math.min(q, lo.Vs * 0.4));
        }
        const ex = Math.min(1, A * 0.04 * dt);
        const o = (lo.O2 - hi.O2) * ex; lo.O2 -= o; hi.O2 += o;
        continue;
      }
      const yIa = this.interfaceY(ra), yIb = rb ? this.interfaceY(rb) : 99;
      const h = c.yt - c.yb, wd = A / Math.max(0.1, h);
      const dA = Math.max(0, Math.min(h, c.yt - Math.max(c.yb, yIa)));
      const dB = rb ? Math.max(0, Math.min(h, c.yt - Math.max(c.yb, yIb))) : 0;
      if (dA > 0.01) {
        const q = 0.6 * wd * dA * Math.sqrt(2 * 9.81 * dA * Math.max(0.04, (Ta - Tb) / (Ta + 273))) * dt;
        const mv = Math.min(q, ra.Vs * 0.3);
        if (rb) this._move(ra, rb, mv);
        else {
          const conc = ra.Vs > 0.01 ? ra.Sm / ra.Vs : 0;
          this._move(ra, null, mv);
          if (c.pos) this.vents.push({ pos: c.pos, n: c.normal, rate: mv / dt, conc, T: Ta, w: c.vw || wd, yt: c.yt });
        }
      }
      if (rb && dB > 0.01) {
        const q = 0.6 * wd * dB * Math.sqrt(2 * 9.81 * dB * Math.max(0.04, (Tb - Ta) / (Tb + 273))) * dt;
        this._move(rb, ra, Math.min(q, rb.Vs * 0.3));
      }
      // air frais
      const ex = Math.min(1, A * 0.06 * dt);
      const ob = rb ? rb.O2 : 0.21;
      const o = (ra.O2 - ob) * ex;
      ra.O2 -= o; if (rb) rb.O2 += o;
      if (!rb) { // l'air extérieur dilue un peu la couche
        ra.Sm *= 1 - Math.min(0.3, A * 0.004 * dt);
      }
    }
    for (const r of rooms) {
      r.T = this._T(r);
      r.H = Math.min(r.y1 - r.y0, r.Vs / r.area);
      r.conc = r.Vs > 0.02 ? Math.min(1.5, r.Sm / r.Vs) : 0;
      r.O2 = Math.min(0.21, r.O2);
      if (!r.flash && r.T > 520) { r.flash = true; if (this.events) this.events.flashover(r); }
    }
  }
  _T(r) { return r.Vs > 0.01 ? 20 + r.Eh / r.Vs : 20; }
  _move(a, b, V) {
    if (V <= 0 || a.Vs <= 0) return;
    const f = Math.min(1, V / a.Vs);
    const e = a.Eh * f, s = a.Sm * f;
    a.Vs -= V; a.Eh -= e; a.Sm -= s;
    if (b) {
      const room = b.vol - b.Vs;
      const v2 = Math.min(V, Math.max(0, room));
      b.Vs += v2; b.Eh += e * (v2 / V) * 0.9; b.Sm += s * (v2 / V);
    }
  }

  // Exposition du joueur (tête en p)
  exposure(p, feetY) {
    const res = { q: 0, T: 20, conc: 0, flame: false, room: this.roomAt(p) };
    _b.setFromCenterAndSize(p, _v.set(14, 10, 14));
    for (const n of this.grid.query(_b, [])) {
      if (n.state !== 1 || n.Q < 0.5) continue;
      const a = n.owner.aabb;
      const gx = Math.max(0, a.min.x - p.x, p.x - a.max.x), gz = Math.max(0, a.min.z - p.z, p.z - a.max.z);
      const flameTop = a.max.y + Math.max(0.15, 0.235 * Math.pow(n.Q, 0.4) - 0.6);
      const gy = Math.max(0, a.min.y - p.y, p.y - flameTop, feetY !== undefined ? a.min.y - p.y : 0);
      const d = Math.sqrt(gx * gx + gy * gy + gz * gz);
      res.q += 0.3 * n.Q / (12.566 * (d + 0.35) * (d + 0.35));
      const inside = gx < 0.05 && gz < 0.05 && p.y < flameTop + 0.1 && (feetY === undefined ? p.y : feetY) < flameTop && p.y > a.min.y - 1.7;
      if (inside && n.Q > 8) res.flame = true;
    }
    if (res.room >= 0) {
      const r = this.rooms[res.room];
      const inLayer = p.y > this.interfaceY(r);
      if (inLayer) {
        const Tg = r.T + 273;
        res.q += Math.max(0, 0.9 * SIGMA * (Tg ** 4 - 310 ** 4));
        res.T = r.T; res.conc = r.conc;
      } else {
        res.T = 20 + (r.T - 20) * 0.15;
        res.conc = r.conc * 0.08 * Math.max(0, 1 - (this.interfaceY(r) - p.y) / 1.2);
        // rayonnement de la couche chaude vers le bas
        const Tg = r.T + 273;
        res.q += Math.max(0, 0.5 * SIGMA * (Tg ** 4 - 310 ** 4) * 0.45);
      }
    }
    return res;
  }
}

// Traces de brûlure (décalques) laissées par le briquet
export class Decals {
  constructor(scene, tex) {
    this.scene = scene; this.list = [];
    this.geo = new THREE.PlaneGeometry(1, 1);
    this.tex = tex;
  }
  update(h) {
    if (h.scorch < 0.03) return;
    if (!h.decal) {
      const mat = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, color: 0xffffff, opacity: 0 });
      const m = new THREE.Mesh(this.geo, mat);
      m.renderOrder = 2;
      const o = h.owner;
      const holder = o.object3d || null;
      if (holder) {
        holder.add(m);
        const lp = holder.worldToLocal(h.wp.clone().addScaledVector(h.wn, 0.004));
        m.position.copy(lp);
        const q = holder.getWorldQuaternion(new THREE.Quaternion()).invert();
        const ln = h.wn.clone().applyQuaternion(q);
        m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), ln);
      } else {
        this.scene.add(m);
        m.userData.elem = o; m.userData.lp = o.worldToLocal(h.wp.clone().addScaledVector(h.wn, 0.004)); m.userData.ln = h.wn.clone().applyQuaternion(o.quat.clone().invert());
        this._place(m);
      }
      m.rotateZ(Math.random() * 6.28);
      h.decal = m; this.list.push(h);
      if (this.list.length > 50) { const old = this.list.shift(); if (old.decal) { old.decal.removeFromParent(); old.decal.material.dispose(); old.decal = null; } }
    }
    const s = 0.03 + 0.09 * Math.min(1, h.scorch);
    h.decal.scale.set(s, s, s);
    h.decal.material.opacity = Math.min(0.95, h.scorch * 1.3);
  }
  _place(m) {
    const e = m.userData.elem;
    e.localToWorld(m.userData.lp, m.position);
    const wn = m.userData.ln.clone().applyQuaternion(e.quat);
    const rz = m.userData.rz ?? (m.userData.rz = Math.random() * 6.28);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), wn);
    m.rotateZ(rz);
    m.visible = e.state !== 3;
  }
  sync() {
    for (const h of this.list) { const m = h.decal; if (m && m.userData.elem && m.userData.elem.state === 1) this._place(m); }
  }
}
