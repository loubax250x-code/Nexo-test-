// Physique des corps rigides (cannon-es) : débris, poutres, tuiles, pans de murs, meubles qui tombent.
// Les éléments immobiles ne deviennent des corps statiques que lorsqu'un débris s'en approche.
import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { SpatialGrid } from './structure.js';

const _b = new THREE.Box3();

export class Physics {
  constructor(S, opts = {}) {
    this.S = S;
    const w = this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.81, 0) });
    w.broadphase = new CANNON.SAPBroadphase(w);
    w.allowSleep = true;
    w.solver.iterations = opts.iter || 8;
    w.solver.tolerance = 0.001;
    w.defaultContactMaterial.friction = 0.6;
    w.defaultContactMaterial.restitution = 0.06;
    w.defaultContactMaterial.contactEquationStiffness = 5e6;
    w.defaultContactMaterial.contactEquationRelaxation = 4;
    const g = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Plane() });
    g.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    g.owner = null; w.addBody(g);
    this.fixedBodies = [];
    this.dyn = [];
    this.rubble = new SpatialGrid(2);
    this.extraGrids = [];
    this.activeStatics = new Set();
    this.maxDyn = opts.maxDyn || 160;
    this.time = 0; this.gcT = 0;
    this.onImpact = null; this.onRemoved = null;
    this._onCollide = (ev) => {
      const v = Math.abs(ev.contact.getImpactVelocityAlongNormal());
      if (v < 1.2) return;
      const a = ev.target, o = ev.body;
      const m = a.mass, om = o.mass;
      const red = om > 0 ? (m * om) / (m + om) : m;
      const E = 0.5 * red * v * v;
      const c = ev.contact;
      const p = new THREE.Vector3(c.bi.position.x + c.ri.x, c.bi.position.y + c.ri.y, c.bi.position.z + c.ri.z);
      // traité après le pas de simulation (on ne modifie pas le monde pendant le calcul)
      if (this.impacts.length < 64) this.impacts.push([a.owner, o.owner, E, v, p]);
    };
    this.impacts = [];
  }
  addFixedBox(center, half, quat) {
    const b = new CANNON.Body({ type: CANNON.Body.STATIC });
    b.addShape(new CANNON.Box(new CANNON.Vec3(half.x, half.y, half.z)));
    b.position.set(center.x, center.y, center.z);
    if (quat) b.quaternion.set(quat.x, quat.y, quat.z, quat.w);
    this.world.addBody(b); this.fixedBodies.push(b); return b;
  }
  _shapes(owner, shrink) {
    const d = owner.physInit(shrink);
    return d;
  }
  // Corps statique créé à la demande
  ensureStatic(o) {
    if (o.sbody) { o.slast = this.time; return; }
    const d = o.physInit(false);
    const b = new CANNON.Body({ type: CANNON.Body.STATIC });
    for (const s of d.shapes) b.addShape(new CANNON.Box(new CANNON.Vec3(s.half.x, s.half.y, s.half.z)), new CANNON.Vec3(s.off.x, s.off.y, s.off.z));
    b.position.set(d.pos.x, d.pos.y, d.pos.z);
    b.quaternion.set(d.quat.x, d.quat.y, d.quat.z, d.quat.w);
    b.owner = o; o.sbody = b; o.slast = this.time;
    this.world.addBody(b); this.activeStatics.add(o);
  }
  dropStatic(o) {
    if (!o.sbody) return;
    this.world.removeBody(o.sbody); o.sbody = null; this.activeStatics.delete(o);
  }
  makeDynamic(o, vel, ang) {
    this.dropStatic(o);
    if (o.rubble) { this.rubble.remove(o); o.rubble = false; }
    const d = o.physInit(true);
    const b = new CANNON.Body({ mass: Math.max(1, d.mass), linearDamping: 0.03, angularDamping: 0.08, allowSleep: true, sleepSpeedLimit: 0.18, sleepTimeLimit: 0.8 });
    for (const s of d.shapes) b.addShape(new CANNON.Box(new CANNON.Vec3(s.half.x, s.half.y, s.half.z)), new CANNON.Vec3(s.off.x, s.off.y, s.off.z));
    b.position.set(d.pos.x, d.pos.y, d.pos.z);
    b.quaternion.set(d.quat.x, d.quat.y, d.quat.z, d.quat.w);
    if (vel) b.velocity.set(vel.x, vel.y, vel.z);
    if (ang) b.angularVelocity.set(ang.x, ang.y, ang.z);
    else b.angularVelocity.set((Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.2, (Math.random() - 0.5) * 0.4);
    b.owner = o; o.body = b; o.state = 1; o.slow = 0; o.born = this.time;
    b.addEventListener('collide', this._onCollide);
    this.world.addBody(b);
    this.dyn.push(o);
    if (this.S.dyn && !this.S.dyn.includes(o) && o.isElement) this.S.dyn.push(o);
    // les corps statiques voisins doivent exister immédiatement
    this._wake(o);
    // les gravats posés dessus retombent
    this.releaseAbove(o.aabb);
    while (this.dyn.length > this.maxDyn) this.freeze(this._oldestSlow());
  }
  releaseAbove(box) {
    _b.copy(box); _b.min.x -= 0.1; _b.min.z -= 0.1; _b.max.x += 0.1; _b.max.z += 0.1; _b.max.y += 0.6; _b.min.y = box.max.y - 0.25;
    const list = this.rubble.query(_b, []);
    for (const r of list) if (r.state === 2 && r.aabb.min.y > box.min.y + 0.05) { this._rel = (this._rel || 0) + 1; if (this._rel < 40) this.makeDynamic(r, null, null); this._rel--; }
  }
  _oldestSlow() {
    // le plus lent (et le plus ancien) : évite de figer un débris en pleine chute
    let best = this.dyn[0], bs = -1;
    for (const o of this.dyn) {
      const b = o.body;
      const v = b.velocity.length() + b.angularVelocity.length() * 0.3;
      const s = (0.5 + Math.min(10, this.time - o.born)) / (0.05 + v * v);
      if (s > bs) { bs = s; best = o; }
    }
    return best;
  }
  _wake(o) {
    const b = o.body;
    _b.copy(o.aabb);
    const vx = b.velocity.x * 0.15, vy = b.velocity.y * 0.15, vz = b.velocity.z * 0.15;
    _b.min.x += Math.min(0, vx) - 0.35; _b.max.x += Math.max(0, vx) + 0.35;
    _b.min.y += Math.min(0, vy) - 0.5; _b.max.y += Math.max(0, vy) + 0.35;
    _b.min.z += Math.min(0, vz) - 0.35; _b.max.z += Math.max(0, vz) + 0.35;
    for (const e of this.S.grid.query(_b, [])) if (e.state === 0 && !e.fixed) this.ensureStatic(e);
    for (const r of this.rubble.query(_b, [])) this.ensureStatic(r);
    for (const g of this.extraGrids) for (const f of g.query(_b, [])) if (f.state === 0) this.ensureStatic(f);
  }
  // Passage en gravats immobiles (corps retiré, reste collisionnable à la demande)
  freeze(o) {
    const i = this.dyn.indexOf(o); if (i < 0) return;
    this.dyn.splice(i, 1);
    this.world.removeBody(o.body); o.body = null;
    o.state = 2; o.rubble = true;
    o.updateAabb && o.updateAabb();
    this.rubble.insert(o);
    if (o.onFrozen) o.onFrozen();
  }
  remove(o) {
    const i = this.dyn.indexOf(o); if (i >= 0) this.dyn.splice(i, 1);
    if (o.body) { this.world.removeBody(o.body); o.body = null; }
    this.dropStatic(o);
    if (o.rubble) { this.rubble.remove(o); o.rubble = false; }
    o.state = 3;
    if (this.onRemoved) this.onRemoved(o);
  }
  step(dt) {
    this.time += dt;
    for (const o of this.dyn) if (o.body.sleepState !== CANNON.Body.SLEEPING) { o.updateAabb && o.updateAabb(); this._wake(o); }
    this.world.step(1 / 60, dt, 3);
    if (this.impacts.length) {
      const list = this.impacts; this.impacts = [];
      for (const [a, b, E, v, p] of list) if (this.onImpact && a && a.state === 1) this.onImpact(a, b, E, v, p);
    }
    for (let i = this.dyn.length - 1; i >= 0; i--) {
      const o = this.dyn[i], b = o.body;
      o.physSync(b.position, b.quaternion);
      const sp = b.velocity.lengthSquared() + b.angularVelocity.lengthSquared() * 0.3;
      if (b.sleepState === CANNON.Body.SLEEPING || sp < 0.01) o.slow += dt; else o.slow = 0;
      if (o.slow > 1.2 && this.time - o.born > 1.5) this.freeze(o);
      else if (b.position.y < -6 || Math.abs(b.position.x) > 80 || Math.abs(b.position.z) > 80) this.remove(o);
    }
    this.gcT += dt;
    if (this.gcT > 1) {
      this.gcT = 0;
      for (const o of [...this.activeStatics]) if (this.time - o.slast > 2.5) this.dropStatic(o);
    }
  }
  get count() { return this.dyn.length; }
}
