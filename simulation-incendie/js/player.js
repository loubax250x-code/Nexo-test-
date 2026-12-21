// Joueur à la première personne : déplacements, collisions (cylindre contre boîtes), marches, chute, dégâts.
import * as THREE from 'three';

const _b = new THREE.Box3(), _v = new THREE.Vector3(), _q = new THREE.Quaternion();
export const SPAWN = { pos: new THREE.Vector3(0, 0.12, 12.6), yaw: 0 };

export class Player {
  constructor(camera, ctx) {
    this.cam = camera; this.ctx = ctx;
    this.pos = SPAWN.pos.clone(); this.vel = new THREE.Vector3();
    this.yaw = SPAWN.yaw; this.pitch = -0.05;
    this.r = 0.28; this.h = 1.75; this.crouchK = 0; this.eyeY = this.pos.y + 1.62;
    this.onGround = true; this.hp = 100; this.tox = 0; this.alive = true; this.lastHurt = 0; this.cause = '';
    this.bob = 0; this.shake = 0; this.hitCd = new WeakMap(); this.fallV = 0;
    this.boxes = [];
    this.exp = { q: 0, T: 20, conc: 0, flame: false, room: -1 };
    this.dmgFlash = 0; this.cough = 0;
  }
  respawn() {
    this.pos.copy(SPAWN.pos); this.vel.set(0, 0, 0); this.yaw = SPAWN.yaw; this.pitch = -0.05;
    this.hp = 100; this.tox = 0; this.alive = true; this.eyeY = this.pos.y + 1.62; this.crouchK = 0;
  }
  gather() {
    const B = this.boxes; B.length = 0;
    _b.min.set(this.pos.x - 1.6, this.pos.y - 1.5, this.pos.z - 1.6); _b.max.set(this.pos.x + 1.6, this.pos.y + 2.6, this.pos.z + 1.6);
    const { S, F, world, doors, windows } = this.ctx;
    for (const e of S.query(_b, [])) if (e.state === 0 && e.collide && e.axis) B.push(e.aabb);
    for (const f of F.grid.query(_b, [])) if (f.state === 0 && f.collide && f.kind !== 'door') B.push(f.aabb);
    for (const d of doors) if (d.state === 0 && d.aabb.intersectsBox(_b)) B.push(d.aabb);
    for (const w of windows) if (w.collider && !w.broken && w.collider.intersectsBox(_b)) B.push(w.collider);
    for (const c of world.colliders) if (c.intersectsBox(_b)) B.push(c);
  }
  groundAt(x, z, feet, r, step) {
    let g = 0;
    for (const b of this.boxes) {
      if (b.max.y > feet + step || b.max.y < g) continue;
      const cx = Math.max(b.min.x, Math.min(x, b.max.x)), cz = Math.max(b.min.z, Math.min(z, b.max.z));
      const dx = x - cx, dz = z - cz;
      if (dx * dx + dz * dz < r * r * 0.55) g = b.max.y;
    }
    return g;
  }
  update(dt, inp) {
    if (!this.alive) return;
    // regard
    this.yaw -= inp.look.dx; this.pitch -= inp.look.dy;
    this.pitch = Math.max(-1.5, Math.min(1.45, this.pitch));
    // accroupi
    const wantC = inp.crouch ? 1 : 0;
    let tc = wantC;
    if (!wantC && this.crouchK > 0) { // ne pas se relever sous un obstacle
      for (const b of this.boxes) if (b.min.y > this.pos.y + 1.0 && b.min.y < this.pos.y + 1.8 && this._overlapXZ(b, this.pos.x, this.pos.z, this.r * 0.9)) { tc = 1; break; }
    }
    this.crouchK += (tc - this.crouchK) * Math.min(1, dt * 10);
    this.h = 1.75 - 0.62 * this.crouchK;
    // déplacement voulu
    const sp = (inp.run && this.crouchK < 0.5 ? 4.6 : 2.6) * (1 - 0.45 * this.crouchK) * (this.hp < 25 ? 0.75 : 1);
    const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
    const wx = (fx * inp.move.y + rx * inp.move.x) * sp, wz = (fz * inp.move.y + rz * inp.move.x) * sp;
    const acc = this.onGround ? 14 : 3;
    this.vel.x += (wx - this.vel.x) * Math.min(1, acc * dt);
    this.vel.z += (wz - this.vel.z) * Math.min(1, acc * dt);
    if (inp.jumpEdge && this.onGround && this.crouchK < 0.5) { this.vel.y = 3.9; this.onGround = false; }
    this.vel.y -= 9.81 * dt;
    this.gather();
    // horizontal (sous-pas pour éviter de traverser)
    const steps = Math.max(1, Math.ceil(Math.hypot(this.vel.x, this.vel.z) * dt / 0.12));
    const STEP = 0.42;
    for (let s = 0; s < steps; s++) {
      this.pos.x += this.vel.x * dt / steps; this.pos.z += this.vel.z * dt / steps;
      for (let it = 0; it < 3; it++) {
        let moved = false;
        for (const b of this.boxes) {
          if (b.max.y <= this.pos.y + STEP || b.min.y >= this.pos.y + this.h) continue;
          const cx = Math.max(b.min.x, Math.min(this.pos.x, b.max.x)), cz = Math.max(b.min.z, Math.min(this.pos.z, b.max.z));
          let dx = this.pos.x - cx, dz = this.pos.z - cz; const d2 = dx * dx + dz * dz;
          if (d2 >= this.r * this.r) continue;
          if (d2 < 1e-8) { // centre dans la boîte : sortie par le côté le plus proche
            const ox = Math.min(this.pos.x - b.min.x, b.max.x - this.pos.x), oz = Math.min(this.pos.z - b.min.z, b.max.z - this.pos.z);
            if (ox < oz) this.pos.x = (this.pos.x - b.min.x < b.max.x - this.pos.x) ? b.min.x - this.r : b.max.x + this.r;
            else this.pos.z = (this.pos.z - b.min.z < b.max.z - this.pos.z) ? b.min.z - this.r : b.max.z + this.r;
          } else {
            const d = Math.sqrt(d2), k = (this.r - d) / d;
            this.pos.x += dx * k; this.pos.z += dz * k;
          }
          moved = true;
        }
        if (!moved) break;
      }
    }
    // vertical
    const feetPrev = this.pos.y;
    this.pos.y += this.vel.y * dt;
    const g = this.groundAt(this.pos.x, this.pos.z, Math.max(feetPrev, this.pos.y), this.r, STEP);
    if (this.pos.y <= g + 0.002 && this.vel.y <= 0.01) {
      if (!this.onGround && this.vel.y < -7.5) this.hurt((-this.vel.y - 7.5) * 14, 'Chute');
      if (g - this.pos.y > 0.01) this.eyeY -= 0; // marche : le lissage de la caméra s'en charge
      this.pos.y = g; this.vel.y = 0; this.onGround = true;
    } else {
      this.onGround = this.pos.y - g < 0.05 && this.vel.y <= 0;
      if (this.onGround) { this.pos.y = g; this.vel.y = 0; }
    }
    // plafond
    if (this.vel.y > 0) for (const b of this.boxes) if (b.min.y > feetPrev + 0.5 && b.min.y < this.pos.y + this.h && this._overlapXZ(b, this.pos.x, this.pos.z, this.r * 0.8)) { this.vel.y = 0; this.pos.y = Math.min(this.pos.y, b.min.y - this.h); break; }
    if (this.pos.y < -5) { this.pos.copy(SPAWN.pos); this.vel.set(0, 0, 0); }
    // caméra
    const moving = Math.hypot(this.vel.x, this.vel.z);
    if (this.onGround) this.bob += dt * moving * 2.4;
    const eye = this.pos.y + this.h - 0.12;
    this.eyeY += (eye - this.eyeY) * Math.min(1, dt * (Math.abs(eye - this.eyeY) > 0.6 ? 30 : 14));
    const bobY = Math.sin(this.bob * 2) * 0.035 * Math.min(1, moving / 2.6), bobX = Math.cos(this.bob) * 0.02 * Math.min(1, moving / 2.6);
    this.shake = Math.max(0, this.shake - dt * 2.5);
    const sh = this.shake * this.shake * 0.12, cg = this.cough > 0 ? Math.sin(this.cough * 40) * 0.015 : 0;
    this.cough = Math.max(0, this.cough - dt);
    this.cam.position.set(this.pos.x + rx * bobX + (Math.random() - 0.5) * sh, this.eyeY + bobY + (Math.random() - 0.5) * sh + cg, this.pos.z + rz * bobX + (Math.random() - 0.5) * sh);
    this.cam.rotation.set(this.pitch + cg * 2, this.yaw, (Math.random() - 0.5) * sh * 0.3, 'YXZ');
  }
  _overlapXZ(b, x, z, r) {
    const cx = Math.max(b.min.x, Math.min(x, b.max.x)), cz = Math.max(b.min.z, Math.min(z, b.max.z));
    return (x - cx) ** 2 + (z - cz) ** 2 < r * r;
  }
  hurt(v, cause) {
    if (!this.alive || v <= 0) return;
    this.hp -= v; this.lastHurt = 0; this.cause = cause;
    this.dmgFlash = Math.min(1, this.dmgFlash + v / 25);
    if (this.hp <= 0) { this.hp = 0; this.alive = false; }
  }
  // Exposition au feu et aux fumées, coups de débris
  env(dt, simDt) {
    if (!this.alive) return;
    const fire = this.ctx.fire;
    const head = _v.set(this.pos.x, this.eyeY, this.pos.z);
    const e = fire.exposure(head, this.pos.y);
    this.exp = e;
    let dmg = 0;
    if (e.q > 2.2) dmg += (e.q - 2.2) * 2.6;
    if (e.T > 65) dmg += (e.T - 65) / 18;
    if (e.flame) dmg += 38;
    if (dmg > 0) this.hurt(dmg * dt, e.flame ? 'Brûlures' : e.T > 120 ? 'Gaz brûlants' : 'Chaleur rayonnante');
    // fumées toxiques (CO, HCN) : s'accumulent, se dissipent à l'air libre
    const c = e.conc;
    if (c > 0.02) { this.tox = Math.min(1.2, this.tox + c * 0.075 * dt); if (Math.random() < dt * c * 2.5) this.cough = 0.45; }
    else this.tox = Math.max(0, this.tox - 0.035 * dt);
    if (this.tox > 0.45) this.hurt((this.tox - 0.45) * 22 * dt, 'Intoxication par les fumées');
    // régénération lente au calme
    this.lastHurt += dt;
    if (this.lastHurt > 6 && this.hp < 100) this.hp = Math.min(100, this.hp + dt * 2.5);
    this.dmgFlash = Math.max(0, this.dmgFlash - dt * 1.5);
    // débris
    const px = this.pos.x, py = this.pos.y + this.h * 0.5, pz = this.pos.z;
    for (const o of this.ctx.physics.dyn) {
      const b = o.body; if (!b) continue;
      const v = b.velocity.length(); if (v < 2.5) continue;
      if (o.aabb.distanceToPoint(_v.set(px, py, pz)) > 0.6) continue;
      const last = this.hitCd.get(o) || -9; if (this.ctx.time - last < 0.6) continue;
      // test précis dans le repère de l'objet
      _q.set(b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w).invert();
      _v.set(px - b.position.x, py - b.position.y, pz - b.position.z).applyQuaternion(_q);
      const s = b.shapes[0].halfExtents;
      const dx = Math.max(0, Math.abs(_v.x) - s.x), dy = Math.max(0, Math.abs(_v.y) - s.y - this.h * 0.4), dz = Math.max(0, Math.abs(_v.z) - s.z);
      if (dx * dx + dy * dy + dz * dz > 0.38 * 0.38) continue;
      this.hitCd.set(o, this.ctx.time);
      const dm = Math.min(120, b.mass * v * 0.012);
      if (dm > 2) { this.hurt(dm, 'Écrasé par des débris'); this.shake = Math.min(1.5, this.shake + dm / 30); }
    }
  }
}
