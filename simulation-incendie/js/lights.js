// Éclairage dynamique : un petit nombre de lumières ponctuelles réparties entre les foyers,
// les plafonniers (tant que le courant passe) et les lampadaires, selon leur importance pour la caméra.
// Le nombre de lumières reste fixe pour ne jamais recompiler les shaders.
import * as THREE from 'three';

const FIRE_COL = new THREE.Color(0xff7b2e), LAMP_COL = new THREE.Color(0xffd6a0), STREET_COL = new THREE.Color(0xffb35c);
const _v = new THREE.Vector3();

export class Lights {
  constructor(scene, n, ctx) {
    this.ctx = ctx; this.slots = [];
    for (let i = 0; i < n; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 16, 2);
      l.castShadow = false; scene.add(l);
      this.slots.push({ l, key: null, I: 0, target: 0, pos: new THREE.Vector3(), col: new THREE.Color(), flick: Math.random() * 10 });
    }
    // briquet
    this.lighter = new THREE.PointLight(0xffa24a, 0, 7, 2); scene.add(this.lighter);
    this.lighterOn = 0;
    this.acc = 1; this.cands = [];
    this.night = false;
  }
  _gather(cam) {
    const C = this.cands; C.length = 0;
    const { fire, lamps, streetLamps } = this.ctx;
    // foyers proches regroupés
    const groups = [];
    for (const n of fire.burning) {
      if (n.state !== 1 || n.Q < 1) continue;
      n.center(_v); _v.y = Math.min(n.owner.aabb.max.y + 0.25, _v.y + 0.4);
      let g = null;
      for (const h of groups) if (h.p.distanceToSquared(_v) < 2.6) { g = h; break; }
      if (g) { const w = n.Q / (g.Q + n.Q); g.p.lerp(_v, w); g.Q += n.Q; if (n.Q > g.bQ) { g.bQ = n.Q; g.key = n; } }
      else groups.push({ p: _v.clone(), Q: n.Q, bQ: n.Q, key: n });
    }
    for (const g of groups) {
      const I = Math.min(110, 2.4 * Math.sqrt(g.Q));
      C.push({ key: g.key, pos: g.p, I, col: FIRE_COL, fire: true, score: I / (1 + g.p.distanceToSquared(cam) * 0.25) * 2 });
    }
    if (this.night) {
      if (fire.power) for (const L of lamps) {
        if (L.furn.state !== 0) continue;
        C.push({ key: L, pos: L.pos, I: 7, col: LAMP_COL, score: 7 / (1 + L.pos.distanceToSquared(cam) * 0.5) * (fire.roomAt(cam) === L.room ? 3 : 1) });
      }
      for (const p of streetLamps) C.push({ key: p, pos: p, I: 70, col: STREET_COL, score: 25 / (1 + p.distanceToSquared(cam) * 0.05) });
    }
    C.sort((a, b) => b.score - a.score);
    if (C.length > this.slots.length) C.length = this.slots.length;
  }
  update(dt, cam, time) {
    this.acc += dt;
    if (this.acc > 0.2) {
      this.acc = 0;
      this._gather(cam);
      const want = new Map(this.cands.map(c => [c.key, c]));
      // garder les attributions existantes
      for (const s of this.slots) {
        const c = s.key ? want.get(s.key) : null;
        if (c) { s.target = c.I; s.pos.copy(c.pos); s.col.copy(c.col); s.fire = !!c.fire; want.delete(s.key); }
        else s.target = 0;
      }
      // nouvelles sources dans les emplacements libres (ou éteints)
      for (const c of want.values()) {
        let best = null;
        for (const s of this.slots) if (s.target === 0 && (!best || s.I < best.I)) best = s;
        if (!best) break;
        best.key = c.key; best.target = c.I; best.pos.copy(c.pos); best.col.copy(c.col); best.fire = !!c.fire;
        if (best.I < 0.05) { best.l.position.copy(c.pos); best.l.color.copy(c.col); }
      }
    }
    for (const s of this.slots) {
      const rate = s.target > s.I ? 3 : 4;
      s.I += (s.target - s.I) * Math.min(1, dt * rate);
      if (s.target === 0 && s.I < 0.02) { s.I = 0; s.key = null; }
      s.l.position.lerp(s.pos, Math.min(1, dt * 4));
      s.l.color.lerp(s.col, Math.min(1, dt * 4));
      let f = 1;
      if (s.fire) { s.flick += dt; f = 0.82 + 0.1 * Math.sin(s.flick * 13.1) + 0.08 * Math.sin(s.flick * 29.7 + 1.3) * Math.sin(s.flick * 3.1); }
      s.l.intensity = s.I * f;
      s.l.distance = s.fire ? Math.min(28, 8 + Math.sqrt(s.I) * 2.4) : 16;
    }
  }
  setLighter(on, pos, dt, time) {
    this.lighterOn += ((on ? 1 : 0) - this.lighterOn) * Math.min(1, dt * 18);
    this.lighter.position.copy(pos);
    this.lighter.intensity = this.lighterOn * (1.1 + 0.12 * Math.sin(time * 31) + 0.08 * Math.sin(time * 17.3));
  }
}
