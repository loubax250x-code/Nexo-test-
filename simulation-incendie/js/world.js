// Environnement : terrain, rue, trottoirs, maisons voisines, lampadaires, arbres, voiture, ciel.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

function colored(g, hex, k = 1) {
  g = g.index ? g.toNonIndexed() : g;
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r * k; a[i * 3 + 1] = c.g * k; a[i * 3 + 2] = c.b * k; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function boxAt(w, h, d, x, y, z, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z); return g;
}
// Prisme de toit à deux pans (faîtage selon x)
function roofPrism(w, d, h, over = 0.4) {
  const hw = w / 2 + over, hd = d / 2 + over;
  const s = new THREE.Shape(); s.moveTo(-hd, 0); s.lineTo(hd, 0); s.lineTo(0, h); s.lineTo(-hd, 0);
  const g = new THREE.ExtrudeGeometry(s, { depth: hw * 2, bevelEnabled: false });
  g.translate(0, 0, -hw); g.rotateY(Math.PI / 2);
  return g;
}

export function buildWorld(scene, T, std) {
  const W = { colliders: [], streetLamps: [], mats: [] };
  const M = (o) => { if (!std) { delete o.roughness; delete o.metalness; } const m = std ? new THREE.MeshStandardMaterial(o) : new THREE.MeshLambertMaterial(o); W.mats.push(m); return m; };
  const rep = (t, x, y) => { const c = t.clone(); c.repeat.set(x, y); c.needsUpdate = true; return c; };

  // Terrain
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), M({ map: rep(T.grass, 110, 110), roughness: 1 }));
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  // Route
  const road = new THREE.Mesh(new THREE.PlaneGeometry(260, 7), M({ map: rep(T.asphalt, 110, 3), roughness: 0.95 }));
  road.rotation.x = -Math.PI / 2; road.position.set(0, 0.005, 17.5); road.receiveShadow = true; scene.add(road);
  const lines = [];
  for (let x = -128; x < 128; x += 6) lines.push(boxAt(3, 0.01, 0.15, x, 0.012, 17.5));
  lines.push(boxAt(260, 0.01, 0.12, 0, 0.012, 14.35), boxAt(260, 0.01, 0.12, 0, 0.012, 20.65));
  const lm = new THREE.Mesh(mergeGeometries(lines), M({ color: 0xe8e6df, roughness: 0.8 }));
  lm.receiveShadow = true; scene.add(lm);
  // Trottoirs et bordures
  const side = [];
  side.push(boxAt(260, 0.12, 2.6, 0, 0.06, 12.7), boxAt(260, 0.12, 2.6, 0, 0.06, 22.3));
  const sw = new THREE.Mesh(mergeGeometries(side), M({ map: rep(T.paving, 1, 1), roughness: 0.9 }));
  sw.material.map.repeat.set(1, 1);
  // UV en coordonnées monde pour les dalles
  const uv = sw.geometry.attributes.uv, pos = sw.geometry.attributes.position, nor = sw.geometry.attributes.normal;
  for (let i = 0; i < uv.count; i++) { const ny = Math.abs(nor.getY(i)); uv.setXY(i, ny > 0.5 ? pos.getX(i) : pos.getX(i) + pos.getZ(i), ny > 0.5 ? pos.getZ(i) : pos.getY(i)); }
  sw.receiveShadow = true; scene.add(sw);
  W.walk = [new THREE.Box3(new THREE.Vector3(-130, 0, 11.4), new THREE.Vector3(130, 0.12, 14.0)), new THREE.Box3(new THREE.Vector3(-130, 0, 21.0), new THREE.Vector3(130, 0.12, 23.6))];
  W.colliders.push(...W.walk);
  // Allée du jardin
  const path = new THREE.Mesh(boxAt(1.3, 0.03, 6.4, 0, 0.015, 8.2), M({ map: rep(T.paving, 0.8, 4), roughness: 0.9 }));
  path.receiveShadow = true; scene.add(path);
  // Haies et clôture
  const hedge = [];
  const hb = (w, h, d, x, y, z) => { hedge.push(boxAt(w, h, d, x, y, z)); W.colliders.push(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x, y, z), new THREE.Vector3(w, h, d))); };
  hb(0.7, 1.1, 22.5, -10.5, 0.55, 0.0); hb(0.7, 1.1, 22.5, 10.5, 0.55, 0.0); hb(21.7, 1.6, 0.7, 0, 0.8, -11.2);
  hb(9.0, 0.8, 0.5, -5.85, 0.4, 11.0); hb(9.0, 0.8, 0.5, 5.85, 0.4, 11.0);
  const hm = new THREE.Mesh(mergeGeometries(hedge), M({ map: rep(T.grass, 4, 4), color: 0x5d7a45, roughness: 1 }));
  hm.castShadow = true; hm.receiveShadow = true; scene.add(hm);
  // Maisons voisines
  const bodies = [], roofs = [], wins = [], doorsG = [];
  const neigh = [
    [-22, -1, 10, 8.5, 0xe8dcc6, 0], [22, -1, 10, 8.5, 0xd9c7a8, 0], [-38, 0, 11, 9, 0xe9e3d6, 0], [38, 0, 9, 8, 0xe3cfb4, 0],
    [-16, 31, 11, 9, 0xdcd3c0, Math.PI], [0, 31, 10, 8.5, 0xefe6d3, Math.PI], [16, 31, 11, 9, 0xd8c3a5, Math.PI], [32, 31, 10, 8, 0xe7dbc3, Math.PI], [-32, 31, 10, 8, 0xe2d8c8, Math.PI],
  ];
  for (const [x, z, w, d, col, ry] of neigh) {
    const h = 5.6;
    bodies.push(colored(boxAt(w, h, d, x, h / 2, z), col));
    const r = roofPrism(w, d, 3.4, 0.45); r.translate(x, h, z); roofs.push(colored(r, 0xffffff));
    W.colliders.push(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x, h / 2, z), new THREE.Vector3(w, h, d)));
    const fz = ry ? z - d / 2 - 0.02 : z + d / 2 + 0.02;
    for (const fx of [-w / 3, 0, w / 3]) for (const fy of [1.6, 4.2]) {
      if (fx === 0 && fy === 1.6) { doorsG.push(boxAt(1.0, 2.1, 0.06, x, 1.05, fz)); continue; }
      wins.push(boxAt(1.3, 1.3, 0.06, x + fx, fy, fz));
    }
    for (const fz2 of [-d / 4, d / 4]) for (const sx of [-1, 1]) wins.push(boxAt(0.06, 1.2, 1.0, x + sx * (w / 2 + 0.02), 4.2, z + fz2));
  }
  const bm = new THREE.Mesh(mergeGeometries(bodies), M({ map: rep(T.crepi, 0.6, 0.6), vertexColors: true, roughness: 0.95 }));
  // UV monde pour le crépi
  { const g = bm.geometry, p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv;
    for (let i = 0; i < u.count; i++) { const ax = Math.abs(n.getX(i)) > 0.5; u.setXY(i, (ax ? p.getZ(i) : p.getX(i)) / 1.5, p.getY(i) / 1.5); } }
  bm.material.map.repeat.set(1, 1);
  bm.castShadow = true; bm.receiveShadow = true; scene.add(bm);
  const rm = new THREE.Mesh(mergeGeometries(roofs), M({ map: T.roof, color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide }));
  { const g = rm.geometry, p = g.attributes.position, u = g.attributes.uv;
    for (let i = 0; i < u.count; i++) u.setXY(i, p.getX(i) / 2, (p.getY(i) * 1.3 + Math.abs(p.getZ(i) % 40)) / 2); }
  rm.castShadow = true; scene.add(rm);
  W.winMat = std ? new THREE.MeshStandardMaterial({ color: 0x1d2933, roughness: 0.15, metalness: 0.2, emissive: 0xffc27a, emissiveIntensity: 0 }) : new THREE.MeshLambertMaterial({ color: 0x1d2933, emissive: 0xffc27a, emissiveIntensity: 0 });
  scene.add(new THREE.Mesh(mergeGeometries(wins), W.winMat));
  scene.add(new THREE.Mesh(mergeGeometries(doorsG), M({ color: 0x4a3426, roughness: 0.7 })));
  // Lampadaires
  const poles = [], heads = [];
  for (const x of [-24, -8, 8, 24]) for (const zz of [13.6, 21.4]) {
    const zx = zz < 17 ? 1 : -1;
    poles.push(new THREE.CylinderGeometry(0.06, 0.09, 5.2, 8).translate(x, 2.6, zz));
    poles.push(boxAt(0.08, 0.08, 1.0, x, 5.15, zz + 0.45 * zx));
    heads.push(boxAt(0.5, 0.12, 0.3, x, 5.1, zz + 0.9 * zx));
    W.streetLamps.push(new THREE.Vector3(x, 4.95, zz + 0.9 * zx));
    W.colliders.push(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x, 2.6, zz), new THREE.Vector3(0.2, 5.2, 0.2)));
  }
  const pm = new THREE.Mesh(mergeGeometries(poles.map(g => g.index ? g.toNonIndexed() : g)), M({ color: 0x2c3034, roughness: 0.6, metalness: 0.5 }));
  pm.castShadow = true; scene.add(pm);
  W.lampMat = new THREE.MeshBasicMaterial({ color: 0x555555 });
  scene.add(new THREE.Mesh(mergeGeometries(heads), W.lampMat));
  // Arbres
  const trunks = [], leaves = [];
  const trees = [[-8, -8], [7.5, -8.5], [-8.5, 8.5], [-18, 13.2], [14, 23.5], [-4, 23.6], [30, 13.0], [8.2, 7.2]];
  for (const [x, z] of trees) {
    const h = 2.4 + Math.random() * 1.2;
    trunks.push(new THREE.CylinderGeometry(0.12, 0.2, h, 7).translate(x, h / 2, z));
    for (let i = 0; i < 4; i++) {
      const g = new THREE.IcosahedronGeometry(1.3 + Math.random() * 0.6, 1);
      const p = g.attributes.position;
      for (let k = 0; k < p.count; k++) { const f = 0.85 + Math.random() * 0.3; p.setXYZ(k, p.getX(k) * f, p.getY(k) * f, p.getZ(k) * f); }
      g.translate(x + (Math.random() - 0.5) * 1.4, h + 0.6 + Math.random() * 1.4, z + (Math.random() - 0.5) * 1.4);
      leaves.push(colored(g, [0x3f6a2f, 0x4b7a35, 0x355d29][i % 3], 0.9 + Math.random() * 0.2));
    }
    W.colliders.push(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x, h / 2, z), new THREE.Vector3(0.4, h, 0.4)));
  }
  const tm = new THREE.Mesh(mergeGeometries(trunks.map(g => g.toNonIndexed())), M({ color: 0x4b3a2a, roughness: 1 }));
  tm.castShadow = true; scene.add(tm);
  const lv = new THREE.Mesh(mergeGeometries(leaves), M({ vertexColors: true, roughness: 1, flatShading: true }));
  lv.castShadow = true; lv.receiveShadow = true; scene.add(lv);
  // Voiture garée
  const car = [];
  car.push(colored(boxAt(4.2, 0.7, 1.75, 0, 0.6, 0), 0x8c1c1c), colored(boxAt(2.3, 0.6, 1.6, -0.2, 1.22, 0), 0x8c1c1c));
  car.push(colored(boxAt(2.2, 0.5, 1.62, -0.2, 1.24, 0), 0x1b232b, 0.9));
  for (const wx of [-1.35, 1.35]) for (const wz of [-0.82, 0.82]) car.push(colored(new THREE.CylinderGeometry(0.34, 0.34, 0.24, 14).rotateX(Math.PI / 2).translate(wx, 0.34, wz).toNonIndexed(), 0x151515));
  const carG = mergeGeometries(car); carG.translate(5.5, 0, 15.6);
  const cm = new THREE.Mesh(carG, M({ vertexColors: true, roughness: 0.4, metalness: 0.3 }));
  cm.castShadow = true; cm.receiveShadow = true; scene.add(cm);
  W.colliders.push(new THREE.Box3(new THREE.Vector3(3.4, 0, 14.7), new THREE.Vector3(7.6, 1.55, 16.5)));
  // Boîte aux lettres
  const mb = new THREE.Mesh(mergeGeometries([boxAt(0.08, 1.0, 0.08, 1.4, 0.5, 10.9), boxAt(0.4, 0.32, 0.3, 1.4, 1.1, 10.9)]), M({ color: 0x31503f, roughness: 0.6 }));
  mb.castShadow = true; scene.add(mb);

  // Ciel
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { uTop: { value: new THREE.Color() }, uHor: { value: new THREE.Color() }, uBot: { value: new THREE.Color() }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() }, uStars: { value: 0 } },
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); vec4 p = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * p; gl_Position.z = gl_Position.w; }',
    fragmentShader: `uniform vec3 uTop; uniform vec3 uHor; uniform vec3 uBot; uniform vec3 uSun; uniform vec3 uSunCol; uniform float uStars; varying vec3 vD;
      float h(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,45.164))) * 43758.5453); }
      void main(){ float y = vD.y; vec3 c = y > 0.0 ? mix(uHor, uTop, pow(clamp(y,0.0,1.0), 0.55)) : mix(uHor, uBot, clamp(-y*4.0,0.0,1.0));
        float s = max(0.0, dot(vD, normalize(uSun)));
        c += uSunCol * (pow(s, 900.0) * 6.0 + pow(s, 18.0) * 0.35);
        if (uStars > 0.0 && y > 0.05) { vec3 q = floor(vD * 420.0); float st = step(0.9975, h(q)); c += vec3(st) * uStars * (0.5 + 0.5*h(q+1.0)); }
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  W.sky = new THREE.Mesh(new THREE.SphereGeometry(400, 32, 16), skyMat);
  W.sky.frustumCulled = false; W.sky.renderOrder = -10;
  scene.add(W.sky);
  return W;
}

export const TIMES = {
  day: { top: 0x3f7fd0, hor: 0xbcd6ee, bot: 0x6a7a5a, sun: [0.55, 0.62, 0.35], sunCol: 0xfff1d6, sunI: 3.0, hemiSky: 0xcfe3ff, hemiGnd: 0x6b5d4a, hemiI: 1.15, amb: 0.25, fog: 0xbcd6ee, fogD: 0.0065, exp: 1.0, stars: 0, lamps: false, winGlow: 0 },
  dusk: { top: 0x2b3a6b, hor: 0xf09a5a, bot: 0x3a2e2a, sun: [0.9, 0.12, -0.2], sunCol: 0xffa060, sunI: 1.6, hemiSky: 0x7f86b8, hemiGnd: 0x4a3426, hemiI: 0.6, amb: 0.12, fog: 0xc48a6a, fogD: 0.009, exp: 1.15, stars: 0.15, lamps: true, winGlow: 0.5 },
  night: { top: 0x02040b, hor: 0x111a2c, bot: 0x050506, sun: [-0.3, 0.6, -0.5], sunCol: 0x9fb4ff, sunI: 0.22, hemiSky: 0x29365a, hemiGnd: 0x0d0c0b, hemiI: 0.22, amb: 0.05, fog: 0x0b1018, fogD: 0.012, exp: 1.35, stars: 1, lamps: true, winGlow: 1.2 },
};
