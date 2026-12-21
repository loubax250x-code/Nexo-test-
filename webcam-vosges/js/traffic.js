// Circulation visible : voitures et déneigeuse sur la route du col, petites voitures sur la route basse.
// Chaque passage visible applique au manteau routier le trafic accumulé (traces dans la neige).
import { ROAD, ROAD_LEN, roadPoint, project, road2Z, road2Y } from './scene.js';
import { trafficRate } from './world.js';
import { makeCar, makePlow, CAR_COLORS } from './sprites.js';
import { RNG, clamp } from './rng.js';

const W = 1280, H = 720;

export class Traffic {
  constructor(renderer) {
    this.R = renderer; this.r = new RNG(99);
    this.cars = []; this.far = [];
    this.protos = CAR_COLORS.map((c, i) => { const p = makeCar(100 + i, c); renderer.addSprite('car' + i, p.color, p.snow); return p; });
    const pl = makePlow(); renderer.addSprite('plow', pl.color, null); this.plowProto = pl;
    // portion visible de la route
    let a = null, b = null;
    for (let s = 0; s <= ROAD_LEN; s += 2) {
      const q = roadPoint(s, 0), p = project(q.x, q.y + 1, q.z);
      if (p && p.x > -60 && p.x < W + 60 && p.y < H) { if (a === null) a = s; b = s; }
    }
    this.s0 = (a ?? 150) - 25; this.s1 = (b ?? 400) + 25; this.mid = (this.s0 + this.s1) / 2;
    this.plow = null;
  }
  update(dt, world, L, overlay) {
    const r = this.r, rate = trafficRate(world.t * 3600000);
    const roadSnow = world.road.snow + world.road.slush * 0.5;
    if (r.next() < dt * (0.05 + rate * 0.013)) this._spawn(false, roadSnow);
    if (world.road.plowReq && !this.plow) this.plow = this._spawn(true, roadSnow);
    if (r.next() < dt * (0.02 + rate * 0.006)) this.far.push({ x: r.next() < 0.5 ? -330 : 330, dir: 0, v: r.uni(12, 17), proto: (r.next() * this.protos.length) | 0 });
    for (const c of this.cars) {
      c.s += c.dir * c.v * dt;
      if (!c.passed && (c.dir > 0 ? c.s > this.mid : c.s < this.mid)) {
        c.passed = true;
        if (c.plow) { world.plowPassed(); this.plow = null; } else world.carsPassed();
      }
      // projections de neige / d'eau derrière les roues
      if (overlay && (roadSnow > 0.6 || world.road.water > 0.3 || c.plow) && r.next() < dt * (c.plow ? 30 : 10)) {
        const q = roadPoint(c.s - c.dir * c.len * 0.45, c.lat), p = project(q.x, q.y + 0.3, q.z);
        if (p && p.x > 0 && p.x < W) {
          const snowy = roadSnow > 0.6 || c.plow;
          overlay.puffs.push({ x: p.x, y: p.y, vx: -c.dir * r.uni(0.5, 2) * p.s, vy: -r.uni(0.5, 1.5) * p.s, g: 9.8 * p.s * 0.4, r: r.uni(0.3, 0.8) * p.s, gr: p.s * 0.8, a: snowy ? 0.7 : 0.35, k: 2.5, t: 0, snow: snowy, d: p.d });
          if (c.plow) {
            const f = roadPoint(c.s + c.dir * c.len * 0.55, c.lat - 2.4 * c.dir), pf = project(f.x, f.y + 0.4, f.z);
            if (pf && world.road.snow > 0.3) overlay.puffs.push({ x: pf.x, y: pf.y, vx: -c.dir * 0.3 * pf.s, vy: -r.uni(1, 2) * pf.s, g: 9.8 * pf.s * 0.5, r: 0.5 * pf.s, gr: pf.s, a: 0.85, k: 2, t: 0, snow: true, d: pf.d });
          }
        }
      }
    }
    this.cars = this.cars.filter(c => c.s > this.s0 - 30 && c.s < this.s1 + 30);
    for (const c of this.far) { if (!c.dir) c.dir = c.x < 0 ? 1 : -1; c.x += c.dir * c.v * dt; }
    this.far = this.far.filter(c => Math.abs(c.x) < 360);
    // sécurité : si la déneigeuse visuelle n'a pas pu passer, le modèle s'en charge
    if (this.plow && !this.cars.includes(this.plow)) this.plow = null;
  }
  _spawn(plow, roadSnow) {
    const r = this.r, dir = r.next() < 0.5 ? 1 : -1;
    const careful = clamp(1 - roadSnow / 6, 0.45, 1);
    const c = {
      dir, s: dir > 0 ? this.s0 : this.s1, lat: dir > 0 ? 1.65 : -1.65, plow,
      v: plow ? r.uni(8, 10) : r.uni(12, 17) * careful, proto: (r.next() * this.protos.length) | 0,
      len: plow ? this.plowProto.len : 4.4, passed: false, snowRoof: roadSnow > 1 && r.next() < 0.7 ? r.uni(0.4, 1) : r.next() < 0.15 ? 0.6 : 0,
    };
    if (!plow && this.cars.some(o => o.dir === dir && Math.abs(o.s - c.s) < 25)) return null;
    this.cars.push(c);
    return c;
  }
  _rect(c) {
    const a = roadPoint(c.s - c.len / 2 * 1, c.lat), b = roadPoint(c.s + c.len / 2, c.lat);
    const pa = project(a.x, a.y, a.z), pb = project(b.x, b.y, b.z);
    if (!pa || !pb) return null;
    const proto = c.plow ? this.plowProto : this.protos[c.proto];
    const len = Math.max(Math.abs(pb.x - pa.x), proto.len * pa.s * 0.35);
    const sc = (pa.s + pb.s) / 2;
    const h = proto.hgt * sc;
    const x = Math.min(pa.x, pb.x), ybot = (pa.y + pb.y) / 2 + h * 0.1;
    return { x, y: ybot - h, w: len, h, d: (pa.d + pb.d) / 2, sc, pa, pb };
  }
  sprites(L, light, fogOf) {
    const out = [];
    for (const c of this.cars) {
      const q = this._rect(c); if (!q || q.x > W || q.x + q.w < 0) continue;
      out.push({ key: c.plow ? 'plow' : 'car' + c.proto, x: q.x, y: q.y, w: q.w, h: q.h, dist: q.d, flip: c.dir < 0, light, load: c.snowRoof, fog: fogOf(q.d) });
    }
    for (const c of this.far) {
      const z = road2Z(c.x), p = project(c.x, road2Y(c.x), z + c.dir * 1.6);
      if (!p) continue;
      const w = 4.4 * p.s, h = 2 * p.s;
      out.push({ key: 'car' + c.proto, x: p.x - w / 2, y: p.y - h, w, h, dist: p.d, flip: c.dir < 0, light, load: 0, fog: fogOf(p.d) });
    }
    return out;
  }
  drawLights(g, ov, L) {
    const lightsOn = L.darkOut > 0.3 || L.vis < 2500;
    const t = performance.now() / 1000;
    for (const c of this.cars) {
      const q = this._rect(c); if (!q) continue;
      const front = c.dir > 0 ? q.x + q.w : q.x, back = c.dir > 0 ? q.x : q.x + q.w;
      const y = q.y + q.h * 0.55;
      const att = Math.pow(ov.lightAtt({ d: q.d }, 1060, L), 0.35);
      // chaque feu est testé séparément (relief et sapins du premier plan)
      const put = (img, x, yy, s, a, w = s, h = s) => {
        if (a < 0.01 || ov.depthAt(x, yy) < q.d - 3 || ov.occluded(x, yy, q.d)) return;
        g.globalAlpha = a; g.drawImage(img, x - w / 2, yy - h / 2, w, h);
      };
      if (lightsOn) {
        const s = 3.2 * q.sc * (L.darkOut > 0.3 ? 1 : 0.6);
        put(ov.gWhite, front, y, s, 0.9 * att);
        if (L.darkOut > 0.5) put(ov.gWhite, front + (c.dir > 0 ? s : -s), y, s, 0.25 * att, s * 3, s * 1.4);
        put(ov.gRed, back, y, 1.6 * q.sc, 0.75 * att);
      }
      if (c.plow) {
        const on = Math.sin(t * 9) > 0, s3 = 2.6 * q.sc;
        put(ov.gOrange, q.x + q.w * (c.dir > 0 ? 0.68 : 0.32), q.y + q.h * 0.2, s3, (on ? 1 : 0.25) * att);
        put(ov.gOrange, q.x + q.w * (c.dir > 0 ? 0.77 : 0.23), q.y + q.h * 0.2, s3, (on ? 0.25 : 1) * att);
      }
    }
    if (L.darkOut > 0.3) for (const c of this.far) {
      const z = road2Z(c.x), p = project(c.x + c.dir * 2, road2Y(c.x) + 0.7, z + c.dir * 1.6);
      if (!p || ov.depthAt(p.x, p.y) < p.d * 0.97 || ov.occluded(p.x, p.y, p.d)) continue;
      const a2 = 0.9 * ov.lightAtt(p, road2Y(c.x), L); if (a2 < 0.02) continue;
      g.globalAlpha = a2; g.drawImage(ov.gWhite, p.x - 3, p.y - 3, 6, 6);
    }
    g.globalAlpha = 1;
  }
}
