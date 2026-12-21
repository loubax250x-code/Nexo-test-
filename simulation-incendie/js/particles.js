// Particules : flammes, fumée, braises, poussière, éclats de verre ; nappes de fumée sous plafond ;
// morceaux de tuiles et de parpaings qui tombent et restent au sol.
import * as THREE from 'three';

const VS = `
attribute vec3 iPos; attribute vec2 iSize; attribute float iRot; attribute vec4 iCol; attribute float iFrame;
varying vec2 vUv; varying vec4 vCol; varying float vDepth;
void main(){
  vec4 mv = viewMatrix * vec4(iPos, 1.0);
  float c = cos(iRot), s = sin(iRot);
  vec2 q = vec2(position.x * iSize.x, position.y * iSize.y);
  mv.xy += vec2(c * q.x - s * q.y, s * q.x + c * q.y);
  gl_Position = projectionMatrix * mv;
  float f = floor(iFrame + 0.5);
  vUv = uv * 0.5 + vec2(mod(f, 2.0), floor(f / 2.0)) * 0.5;
  vCol = iCol; vDepth = -mv.z;
  float near = clamp((vDepth - 0.25) / 0.9, 0.0, 1.0);
  vCol.a *= near;
}`;
const FS_SMOKE = `
uniform sampler2D map; uniform vec3 fogColor; uniform float fogDensity;
varying vec2 vUv; varying vec4 vCol; varying float vDepth;
void main(){
  vec4 t = texture2D(map, vUv);
  float a = t.a * vCol.a;
  if (a < 0.004) discard;
  vec3 col = vCol.rgb * t.rgb;
  float ff = 1.0 - exp(-fogDensity * fogDensity * vDepth * vDepth);
  col = mix(col, fogColor, ff);
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
const FS_ADD = `
uniform sampler2D map; uniform float fogDensity;
varying vec2 vUv; varying vec4 vCol; varying float vDepth;
void main(){
  vec4 t = texture2D(map, vUv);
  float a = t.a * vCol.a;
  if (a < 0.003) discard;
  float ff = exp(-fogDensity * fogDensity * vDepth * vDepth);
  gl_FragColor = vec4(vCol.rgb * a * ff, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

class Pool {
  constructor(scene, cap, tex, additive, frames) {
    this.cap = cap; this.n = 0;
    this.p = new Float32Array(cap * 3); this.v = new Float32Array(cap * 3);
    this.age = new Float32Array(cap); this.life = new Float32Array(cap); this.s0 = new Float32Array(cap); this.s1 = new Float32Array(cap);
    this.rot = new Float32Array(cap); this.vr = new Float32Array(cap); this.col = new Float32Array(cap * 4); this.a0 = new Float32Array(cap);
    this.fr = new Float32Array(cap); this.type = new Uint8Array(cap); this.ceil = new Float32Array(cap); this.room = new Int8Array(cap); this.cT = new Float32Array(cap); this.str = new Float32Array(cap);
    const g = new THREE.InstancedBufferGeometry();
    const q = new THREE.PlaneGeometry(1, 1);
    g.index = q.index; g.attributes.position = q.attributes.position; g.attributes.uv = q.attributes.uv;
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2).setUsage(THREE.DynamicDrawUsage);
    this.aRot = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aFr = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iPos', this.aPos); g.setAttribute('iSize', this.aSize); g.setAttribute('iRot', this.aRot); g.setAttribute('iCol', this.aCol); g.setAttribute('iFrame', this.aFr);
    g.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, fogColor: { value: new THREE.Color() }, fogDensity: { value: 0 } },
      vertexShader: VS, fragmentShader: additive ? FS_ADD : FS_SMOKE, transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(g, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = additive ? 6 : 5;
    this.g = g; this.frames = frames;
    scene.add(this.mesh);
  }
  spawn(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a, type = 0) {
    let i;
    if (this.n < this.cap) i = this.n++;
    else { i = (Math.random() * this.cap) | 0; }
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    this.age[i] = 0; this.life[i] = life; this.s0[i] = s0; this.s1[i] = s1;
    this.rot[i] = Math.random() * 6.28; this.vr[i] = (Math.random() - 0.5) * 0.8;
    this.col[i * 4] = r; this.col[i * 4 + 1] = g; this.col[i * 4 + 2] = b; this.a0[i] = a;
    this.fr[i] = (Math.random() * this.frames) | 0; this.type[i] = type; this.ceil[i] = 1e9; this.room[i] = -1; this.cT[i] = Math.random() * 0.4; this.str[i] = 1;
    return i;
  }
  kill(i) {
    const j = --this.n;
    if (i === j) return;
    const c3 = (a) => { a[i * 3] = a[j * 3]; a[i * 3 + 1] = a[j * 3 + 1]; a[i * 3 + 2] = a[j * 3 + 2]; };
    c3(this.p); c3(this.v);
    for (const a of [this.age, this.life, this.s0, this.s1, this.rot, this.vr, this.a0, this.fr, this.type, this.ceil, this.room, this.cT, this.str]) a[i] = a[j];
    for (let k = 0; k < 4; k++) this.col[i * 4 + k] = this.col[j * 4 + k];
  }
  upload() {
    this.g.instanceCount = this.n;
    const n = Math.max(1, this.n);
    for (const [a, k] of [[this.aPos, 3], [this.aSize, 2], [this.aRot, 1], [this.aCol, 4], [this.aFr, 1]]) {
      a.clearUpdateRanges(); a.addUpdateRange(0, n * k); a.needsUpdate = true;
    }
  }
}

export class Particles {
  constructor(scene, T, q, ctx) {
    this.ctx = ctx; this.q = q;
    const k = q === 'low' ? 0.5 : q === 'med' ? 0.8 : 1.2;
    this.smoke = new Pool(scene, Math.round(1100 * k), T.smoke, false, 4);
    this.flame = new Pool(scene, Math.round(900 * k), T.flame, true, 4);
    this.spark = new Pool(scene, Math.round(380 * k), T.spark, true, 1);
    this.k = k;
    this.emitAcc = new Map();
    this.ceilT = 0; this.time = 0;
    // Nappes de fumée sous plafond (une par pièce)
    this.layers = [];
    const lm = (r) => {
      const mat = new THREE.ShaderMaterial({
        uniforms: { map: { value: T.smoke }, uT: { value: 0 }, uA: { value: 0 }, uCol: { value: new THREE.Color() }, uGlow: { value: 0 }, fogColor: { value: new THREE.Color() }, fogDensity: { value: 0 } },
        vertexShader: 'varying vec3 vW; varying float vDepth; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; vec4 mv = viewMatrix * w; vDepth = -mv.z; gl_Position = projectionMatrix * mv; }',
        fragmentShader: `uniform sampler2D map; uniform float uT; uniform float uA; uniform vec3 uCol; uniform float uGlow; uniform vec3 fogColor; uniform float fogDensity; varying vec3 vW; varying float vDepth;
          void main(){
            vec2 p = vW.xz * 0.18;
            float n = texture2D(map, fract(p + vec2(uT*0.013, uT*0.007)) * 0.5).a;
            float n2 = texture2D(map, fract(p * 1.7 - vec2(uT*0.011, -uT*0.009)) * 0.5 + 0.5).a;
            float a = uA * (0.72 + 0.28 * (n + n2) * 0.8);
            vec3 c = uCol * (0.8 + 0.4 * n2) + vec3(1.0, 0.35, 0.08) * uGlow * n;
            float ff = 1.0 - exp(-fogDensity * fogDensity * vDepth * vDepth);
            gl_FragColor = vec4(mix(c, fogColor, ff * 0.6), clamp(a, 0.0, 0.97));
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
      });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      m.rotation.x = -Math.PI / 2; m.visible = false; m.renderOrder = 4;
      scene.add(m);
      return m;
    };
    for (const r of ctx.rooms) this.layers.push(lm(r));
    // Morceaux (tuiles, parpaings, verre) : maillage instancié simple
    this.shardCap = q === 'low' ? 250 : 500;
    const sg = new THREE.BoxGeometry(1, 1, 1);
    const sm = new THREE.MeshLambertMaterial({ vertexColors: false });
    this.shards = new THREE.InstancedMesh(sg, sm, this.shardCap);
    this.shards.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.shardCap * 3), 3);
    this.shards.frustumCulled = false; this.shards.castShadow = false; this.shards.receiveShadow = true;
    this.shards.count = 0; scene.add(this.shards);
    this.sh = []; this.shN = 0;
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._e = new THREE.Euler(); this._v = new THREE.Vector3(); this._s = new THREE.Vector3();
  }

  // ---- émetteurs ----
  emitFires(dt, cam) {
    const fire = this.ctx.fire, k = this.k;
    const v = this._v;
    // budget global : le débit total reste compatible avec la taille des réserves de particules
    let want = 0, wantS = 0;
    for (const n of fire.burning) {
      if (n.state !== 1 || n.Q < 0.2) continue;
      const dist = n.owner.aabb.distanceToPoint(cam);
      n._lod = dist > 30 ? 0.25 : dist > 14 ? 0.55 : 1;
      n._rate = Math.min(110, 6 + 7 * Math.sqrt(n.Q)) * k * n._lod;
      n._srate = (1 + 1.6 * Math.sqrt(n.Q)) * (0.3 + n.mat.soot) * k * (0.5 + 0.5 * n._lod);
      want += n._rate; wantS += n._srate;
    }
    const fb = Math.min(1, this.flame.cap / 0.85 / Math.max(1, want));
    const sb = Math.min(1, this.smoke.cap / 7 / Math.max(1, wantS));
    for (const n of fire.burning) {
      if (n.state !== 1 || n.Q < 0.2) continue;
      const Q = n.Q, lod = n._lod;
      const Dm = Math.sqrt(Math.max(0.01, n.area * Math.min(1, n.front / n.maxR)));
      const Lf = Math.max(0.12, 0.235 * Math.pow(Q, 0.4) - 1.02 * Dm * 0.5);
      // la taille compense la réduction du nombre de particules
      const size = Math.min(1.6, (0.12 + 0.22 * Math.pow(Q, 0.22) * 0.6 + Dm * 0.18) * (fb < 1 ? Math.pow(1 / fb, 0.3) : 1));
      if (!(n._ceilT > this.time - 1)) { n._ceilT = this.time; const c = n.owner.aabb; n._ceil = this.ctx.S.ceilingAbove((c.min.x + c.max.x) / 2, c.max.y - 0.05, (c.min.z + c.max.z) / 2, 9); }
      const ceil = n._ceil;
      let acc = (this.emitAcc.get(n) || 0) + dt * n._rate * fb;
      while (acc >= 1) {
        acc -= 1;
        n.samplePoint(v); n.owner.localToWorld(v, v);
        const up = 1.1 + Math.random() * 1.2 + Math.min(1.6, Lf * 0.5);
        const life = Math.min(1.6, 0.25 + Lf / up * (0.7 + Math.random() * 0.5));
        const i = this.flame.spawn(v.x, v.y + 0.02, v.z, (Math.random() - 0.5) * 0.35, up, (Math.random() - 0.5) * 0.35, life, size * (0.6 + Math.random() * 0.5), size * 0.35, 1, 0.75, 0.35, 0.55, 0);
        this.flame.ceil[i] = ceil;
        if (n.key !== 'paper' && Math.random() < 0.05 * lod) {
          this.spark.spawn(v.x, v.y + Lf * 0.3, v.z, (Math.random() - 0.5) * 1.2, 1.5 + Math.random() * 2.5, (Math.random() - 0.5) * 1.2, 1 + Math.random() * 2, 0.025 + Math.random() * 0.03, 0.01, 1, 0.55, 0.18, 1, 1);
        }
      }
      this.emitAcc.set(n, acc);
      // fumée au sommet des flammes
      let sacc = (n._sacc || 0) + dt * n._srate * sb;
      const ssz = sb < 1 ? Math.pow(1 / sb, 0.35) : 1;
      while (sacc >= 1) {
        sacc -= 1;
        n.samplePoint(v); n.owner.localToWorld(v, v);
        const sy = Math.min(v.y + Lf * 0.8, ceil - 0.1);
        const dark = 0.05 + (1 - n.mat.soot) * 0.25;
        const j = this.smoke.spawn(v.x, sy, v.z, (Math.random() - 0.5) * 0.25, 0.6 + Math.random() * 0.9, (Math.random() - 0.5) * 0.25, 5 + Math.random() * 5, (0.35 + size * 0.6) * ssz, (1.6 + size * 2.0) * ssz, dark + 0.1, dark + 0.07, dark + 0.05, 0.32 + 0.28 * n.mat.soot, 0);
        this.smoke.ceil[j] = ceil; this.smoke.room[j] = n.room;
        this.smoke.str[j] = 1;
      }
      n._sacc = sacc;
    }
    // fumée qui s'échappe par les ouvertures
    for (const vt of fire.vents) {
      const rate = Math.min(40, vt.rate * 3 * (0.2 + vt.conc * 2)) * k;
      let acc = (this.emitAcc.get(vt.pos) || 0) + rate * dt;
      while (acc >= 1) {
        acc -= 1;
        const up = vt.n.y > 0.5;
        const sx = vt.pos.x + (vt.n.z !== 0 || up ? (Math.random() - 0.5) * vt.w : 0), sz = vt.pos.z + (vt.n.x !== 0 ? (Math.random() - 0.5) * vt.w : up ? (Math.random() - 0.5) * 1.2 : 0);
        const dk = Math.max(0.04, 0.28 - vt.conc * 0.35);
        const j = this.smoke.spawn(sx, vt.pos.y, sz, vt.n.x * 1.2 + (Math.random() - 0.5) * 0.3, 0.9 + Math.random() * 1.2, vt.n.z * 1.2 + (Math.random() - 0.5) * 0.3, 7 + Math.random() * 6, 0.6, 3.5 + Math.random() * 2, dk, dk * 0.95, dk * 0.9, Math.min(0.75, 0.25 + vt.conc), 0);
        this.smoke.room[j] = -1; this.smoke.ceil[j] = 1e9;
        if (vt.T > 500 && Math.random() < 0.25) {
          this.flame.spawn(sx, vt.pos.y - 0.3, sz, vt.n.x * 1.5, 1.2, vt.n.z * 1.5, 0.7, 0.8, 0.4, 1, 0.65, 0.3, 0.5, 0);
        }
      }
      this.emitAcc.set(vt.pos, acc);
    }
  }
  dust(p, amount = 1, col = 0.55) {
    const n = Math.min(40, Math.round(8 * amount * this.k));
    for (let i = 0; i < n; i++) {
      const j = this.smoke.spawn(p.x + (Math.random() - 0.5) * 0.6, p.y + Math.random() * 0.3, p.z + (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 2.5, Math.random() * 1.2, (Math.random() - 0.5) * 2.5, 2.5 + Math.random() * 3, 0.4, 1.6 + Math.random(), col, col * 0.93, col * 0.85, 0.35, 2);
      this.smoke.room[j] = -1;
    }
  }
  embers(p, n = 20) {
    for (let i = 0; i < n * this.k; i++) this.spark.spawn(p.x, p.y, p.z, (Math.random() - 0.5) * 4, Math.random() * 4, (Math.random() - 0.5) * 4, 0.8 + Math.random() * 2, 0.03, 0.01, 1, 0.5, 0.15, 1, 1);
  }
  glass(w) {
    const n = Math.round(26 * this.k);
    for (let i = 0; i < n; i++) {
      const sx = w.pos.x + (w.normal.z !== 0 ? (Math.random() - 0.5) * w.w : 0), sz = w.pos.z + (w.normal.x !== 0 ? (Math.random() - 0.5) * w.w : 0);
      const sy = w.yb + Math.random() * (w.yt - w.yb);
      this.spark.spawn(sx, sy, sz, w.normal.x * (1 + Math.random() * 2) + (Math.random() - 0.5), Math.random() * 1.5, w.normal.z * (1 + Math.random() * 2) + (Math.random() - 0.5), 0.8 + Math.random() * 0.8, 0.035, 0.03, 0.75, 0.85, 0.9, 0.9, 2);
    }
    for (let i = 0; i < 6; i++) this.addShard(new THREE.Vector3(w.pos.x, w.yb + Math.random() * (w.yt - w.yb), w.pos.z), w.normal.clone().multiplyScalar(1.5 + Math.random()), 0xbcd8e4, 0.08, 0.005, 0.1);
  }
  lighterSmoke(p) {
    const j = this.smoke.spawn(p.x, p.y + 0.05, p.z, (Math.random() - 0.5) * 0.05, 0.25 + Math.random() * 0.2, (Math.random() - 0.5) * 0.05, 2.5, 0.05, 0.4, 0.2, 0.19, 0.18, 0.18, 0);
    this.smoke.room[j] = -1;
  }
  addShard(p, v, color, sx, sy, sz) {
    let i;
    if (this.shN < this.shardCap) i = this.shN++; else i = (Math.random() * this.shardCap) | 0;
    this.sh[i] = { p: p.clone(), v: v.clone(), r: new THREE.Euler(Math.random() * 6, Math.random() * 6, Math.random() * 6), w: new THREE.Vector3((Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12), s: new THREE.Vector3(sx, sy, sz), rest: false, floor: null };
    this.shards.setColorAt(i, new THREE.Color(color).multiplyScalar(0.85 + Math.random() * 0.3));
    this.shards.instanceColor.needsUpdate = true;
    this.shards.count = this.shN;
  }
  tileBurst(p, n, dir) {
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 3, Math.random() * 2.5, (Math.random() - 0.5) * 3);
      if (dir) v.add(dir);
      this.addShard(p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.8, 0, (Math.random() - 0.5) * 0.8)), v, 0xa8502f, 0.22 + Math.random() * 0.08, 0.02, 0.14 + Math.random() * 0.12);
    }
  }
  blockBurst(p, n) {
    for (let i = 0; i < n; i++) {
      const v = new THREE.Vector3((Math.random() - 0.5) * 3, Math.random() * 2, (Math.random() - 0.5) * 3);
      const s = 0.08 + Math.random() * 0.14;
      this.addShard(p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.5, 0, (Math.random() - 0.5) * 0.5)), v, 0x8f8b82, s, s * 0.7, s);
    }
  }

  update(dt, cam, fogColor, fogDensity, time) {
    this.time = time;
    this.emitFires(dt, cam);
    const S = this.ctx.S, fire = this.ctx.fire, rooms = this.ctx.rooms;
    // flammes
    {
      const P = this.flame;
      for (let i = P.n - 1; i >= 0; i--) {
        P.age[i] += dt; const t = P.age[i] / P.life[i];
        if (t >= 1) { P.kill(i); continue; }
        const i3 = i * 3;
        P.p[i3] += P.v[i3] * dt; P.p[i3 + 1] += P.v[i3 + 1] * dt; P.p[i3 + 2] += P.v[i3 + 2] * dt;
        if (P.p[i3 + 1] > P.ceil[i] - 0.12) { // la flamme lèche le plafond et s'étale
          P.p[i3 + 1] = P.ceil[i] - 0.12;
          const sp = Math.abs(P.v[i3 + 1]) * 0.8 + 0.4; const a = P.rot[i];
          P.v[i3] += Math.cos(a) * sp; P.v[i3 + 2] += Math.sin(a) * sp; P.v[i3 + 1] = 0;
        }
        P.v[i3] *= 0.97; P.v[i3 + 2] *= 0.97;
        P.rot[i] += P.vr[i] * dt;
        const sz = P.s0[i] + (P.s1[i] - P.s0[i]) * t;
        const o2 = i * 2; P.aSize.array[o2] = sz; P.aSize.array[o2 + 1] = sz * 1.45;
        P.aPos.array[i3] = P.p[i3]; P.aPos.array[i3 + 1] = P.p[i3 + 1] + sz * 0.3; P.aPos.array[i3 + 2] = P.p[i3 + 2];
        P.aRot.array[i] = Math.sin(P.rot[i]) * 0.25;
        // jaune-blanc -> orange -> rouge sombre
        const r = 1.0, g = t < 0.3 ? 0.78 - t * 0.6 : 0.6 - (t - 0.3) * 0.65, b = t < 0.2 ? 0.42 - t * 1.2 : Math.max(0.03, 0.18 - t * 0.2);
        const a = P.a0[i] * (t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85) * 1.15;
        const c4 = i * 4; P.aCol.array[c4] = r * 1.6; P.aCol.array[c4 + 1] = g * 1.45; P.aCol.array[c4 + 2] = b * 1.2; P.aCol.array[c4 + 3] = a;
        P.aFr.array[i] = P.fr[i];
      }
      P.upload();
    }
    // fumée
    {
      const P = this.smoke;
      this.ceilT += dt;
      const doCeil = this.ceilT > 0.25; if (doCeil) this.ceilT = 0;
      for (let i = P.n - 1; i >= 0; i--) {
        P.age[i] += dt; const t = P.age[i] / P.life[i];
        if (t >= 1) { P.kill(i); continue; }
        const i3 = i * 3, ty = P.type[i];
        if (ty === 2) { P.v[i3 + 1] -= 0.3 * dt; P.v[i3] *= 0.96; P.v[i3 + 2] *= 0.96; }
        else {
          P.v[i3 + 1] = P.v[i3 + 1] * (1 - 0.25 * dt) + 0.12 * dt;
          P.v[i3] = P.v[i3] * (1 - 0.3 * dt) + 0.18 * dt; // vent léger
          P.v[i3 + 2] *= (1 - 0.3 * dt);
        }
        P.p[i3] += P.v[i3] * dt; P.p[i3 + 1] += P.v[i3 + 1] * dt; P.p[i3 + 2] += P.v[i3 + 2] * dt;
        if (doCeil && P.room[i] >= 0 && Math.random() < 0.5) {
          P.ceil[i] = S.ceilingAbove(P.p[i3], P.p[i3 + 1] - 0.2, P.p[i3 + 2], 7);
          const nr = fire.roomAt(this._v.set(P.p[i3], P.p[i3 + 1], P.p[i3 + 2]));
          if (nr >= 0) P.room[i] = nr;
        }
        if (P.p[i3 + 1] > P.ceil[i] - 0.25) {
          P.p[i3 + 1] = P.ceil[i] - 0.25;
          if (P.v[i3 + 1] > 0) { const a = P.rot[i] * 1.7; const sp = P.v[i3 + 1] * 0.7 + 0.2; P.v[i3] += Math.cos(a) * sp; P.v[i3 + 2] += Math.sin(a) * sp; P.v[i3 + 1] = 0; }
        }
        const r = P.room[i];
        if (r >= 0 && rooms[r]) {
          const R = rooms[r], m = 0.2;
          if (P.p[i3] < R.x0 + m) { P.p[i3] = R.x0 + m; P.v[i3] = Math.abs(P.v[i3]) * 0.3; }
          if (P.p[i3] > R.x1 - m) { P.p[i3] = R.x1 - m; P.v[i3] = -Math.abs(P.v[i3]) * 0.3; }
          if (P.p[i3 + 2] < R.z0 + m) { P.p[i3 + 2] = R.z0 + m; P.v[i3 + 2] = Math.abs(P.v[i3 + 2]) * 0.3; }
          if (P.p[i3 + 2] > R.z1 - m) { P.p[i3 + 2] = R.z1 - m; P.v[i3 + 2] = -Math.abs(P.v[i3 + 2]) * 0.3; }
        }
        P.rot[i] += P.vr[i] * dt * 0.4;
        const sz = P.s0[i] + (P.s1[i] - P.s0[i]) * Math.sqrt(t);
        const o2 = i * 2; P.aSize.array[o2] = sz; P.aSize.array[o2 + 1] = sz;
        P.aPos.array[i3] = P.p[i3]; P.aPos.array[i3 + 1] = P.p[i3 + 1]; P.aPos.array[i3 + 2] = P.p[i3 + 2];
        P.aRot.array[i] = P.rot[i];
        const a = P.a0[i] * (t < 0.1 ? t / 0.1 : (1 - t) * (1 - t) * 1.2);
        // la fumée prend la lueur des flammes près de sa source
        const glow = ty === 0 ? Math.max(0, 0.35 - t * 2) : 0;
        const c4 = i * 4; P.aCol.array[c4] = P.col[c4] + glow * 0.9; P.aCol.array[c4 + 1] = P.col[c4 + 1] + glow * 0.35; P.aCol.array[c4 + 2] = P.col[c4 + 2] + glow * 0.08; P.aCol.array[c4 + 3] = a;
        P.aFr.array[i] = P.fr[i];
      }
      P.upload();
    }
    // étincelles, braises, verre
    {
      const P = this.spark;
      for (let i = P.n - 1; i >= 0; i--) {
        P.age[i] += dt; const t = P.age[i] / P.life[i];
        if (t >= 1) { P.kill(i); continue; }
        const i3 = i * 3;
        if (P.type[i] === 1) { P.v[i3 + 1] += (0.6 - t * 9.0) * dt; P.v[i3] += Math.sin(time * 3 + i) * 0.8 * dt; }
        else P.v[i3 + 1] -= 9.8 * dt;
        P.p[i3] += P.v[i3] * dt; P.p[i3 + 1] += P.v[i3 + 1] * dt; P.p[i3 + 2] += P.v[i3 + 2] * dt;
        if (P.p[i3 + 1] < 0.02) { P.p[i3 + 1] = 0.02; P.v[i3 + 1] *= -0.3; P.v[i3] *= 0.5; P.v[i3 + 2] *= 0.5; }
        const sz = P.s0[i];
        P.aSize.array[i * 2] = sz; P.aSize.array[i * 2 + 1] = sz;
        P.aPos.array[i3] = P.p[i3]; P.aPos.array[i3 + 1] = P.p[i3 + 1]; P.aPos.array[i3 + 2] = P.p[i3 + 2];
        const tw = P.type[i] === 1 ? (0.6 + 0.4 * Math.sin(time * 20 + i * 3.1)) : 1;
        const c4 = i * 4; P.aCol.array[c4] = P.col[c4] * 3 * tw; P.aCol.array[c4 + 1] = P.col[c4 + 1] * 3 * tw; P.aCol.array[c4 + 2] = P.col[c4 + 2] * 3 * tw; P.aCol.array[c4 + 3] = P.a0[i] * (1 - t);
        P.aFr.array[i] = 0;
      }
      P.upload();
    }
    for (const P of [this.smoke, this.flame, this.spark]) { P.mat.uniforms.fogDensity.value = fogDensity; if (P.mat.uniforms.fogColor) P.mat.uniforms.fogColor.value.copy(fogColor); }
    // morceaux au sol
    if (this.shN) {
      const m = this._m, q = this._q;
      for (let i = 0; i < this.shN; i++) {
        const s = this.sh[i]; if (!s || s.rest) continue;
        s.v.y -= 9.81 * dt;
        s.p.addScaledVector(s.v, dt);
        s.r.x += s.w.x * dt; s.r.y += s.w.y * dt; s.r.z += s.w.z * dt;
        if (s.floor === null || Math.random() < 0.1) s.floor = this.ctx.floorAt(s.p.x, s.p.y + 0.3, s.p.z);
        if (s.p.y < s.floor + s.s.y / 2) {
          s.p.y = s.floor + s.s.y / 2;
          if (Math.abs(s.v.y) < 1.2) { s.rest = true; s.r.x = (Math.random() - 0.5) * 0.3; s.r.z = (Math.random() - 0.5) * 0.3; }
          s.v.y *= -0.25; s.v.x *= 0.5; s.v.z *= 0.5; s.w.multiplyScalar(0.4);
        }
        q.setFromEuler(s.r); m.compose(s.p, q, s.s);
        this.shards.setMatrixAt(i, m);
      }
      this.shards.instanceMatrix.needsUpdate = true;
    }
    // nappes de fumée
    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i], L = this.layers[i];
      const vis = r.H > 0.04 && r.conc > 0.02;
      L.visible = vis; if (!vis) continue;
      const y = r.y1 - r.H;
      let z0 = r.z0, z1 = r.z1;
      if (r.level === 2) { const hz = Math.max(0.3, 4.5 - (y - 6.3) / 0.8391); z0 = Math.max(z0, -hz); z1 = Math.min(z1, hz); }
      L.position.set((r.x0 + r.x1) / 2, Math.max(r.y0 + 0.05, y), (z0 + z1) / 2);
      L.scale.set(r.x1 - r.x0, z1 - z0, 1);
      const u = L.material.uniforms;
      u.uT.value = time; u.uA.value = Math.min(0.96, r.conc * 1.6 * Math.min(1, r.H / 0.25));
      const d = 0.16 - Math.min(0.12, r.conc * 0.1);
      u.uCol.value.setRGB(d, d * 0.97, d * 0.94);
      u.uGlow.value = Math.min(0.8, r.Q / 1500 + Math.max(0, (r.T - 300) / 900));
      u.fogColor.value.copy(fogColor); u.fogDensity.value = fogDensity;
    }
  }
}
