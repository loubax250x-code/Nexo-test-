// Brasier : assemblage du jeu (menu, rendu, boucle, briquet, évènements de la simulation).
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { buildTextures } from './textures.js';
import { simGlobals } from './materials.js';
import { buildWorld, TIMES } from './world.js';
import { buildHouse } from './house.js';
import { FireSystem, Decals, MATS } from './fire.js';
import { Physics } from './physics.js';
import { Particles } from './particles.js';
import { Player } from './player.js';
import { Input } from './input.js';
import { Sound } from './audio.js';
import { Hud } from './hud.js';
import { Lights } from './lights.js';

const $ = (id) => document.getElementById(id);
const touch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
const PRESETS = {
  low: { maxPR: 1.1, shadows: false, std: false, aa: false, lights: 3, maxDyn: 90, iter: 6 },
  med: { maxPR: 1.5, shadows: true, smap: 1024, std: true, aa: !touch, lights: 4, maxDyn: 140, iter: 8 },
  high: { maxPR: 2, shadows: true, smap: 2048, std: true, aa: !touch, lights: 6, maxDyn: 200, iter: 10 },
};

// ---------- Réglages ----------
let saved = {};
try { saved = JSON.parse(localStorage.getItem('brasier-opts') || '{}'); } catch (_) {}
const opts = { q: saved.q || (touch ? 'low' : 'med'), t: saved.t || 'dusk', s: saved.s || '1', sens: saved.sens || '1' };
function saveOpts() { try { localStorage.setItem('brasier-opts', JSON.stringify(opts)); } catch (_) {} }
function seg(id, key, onChange) {
  const el = $(id);
  const sync = () => { for (const b of el.children) b.classList.toggle('on', b.dataset.v === String(opts[key])); };
  el.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; opts[key] = b.dataset.v; saveOpts(); syncAll(); onChange && onChange(b.dataset.v); });
  return sync;
}
const syncs = [];
function syncAll() { for (const s of syncs) s(); }
syncs.push(seg('optQ', 'q'), seg('optT', 't', (v) => G && applyTime(v)), seg('optS', 's'));
syncs.push(seg('pS', 's'), seg('pT', 't', (v) => G && applyTime(v)), seg('pL', 'sens', (v) => { if (G) G.input.sens = +v; }));
syncAll();

// ---------- Chargement des textures dès l'ouverture ----------
const playBtn = $('playBtn'), loadbar = $('loadbar').firstElementChild, loadtxt = $('loadtxt');
const tick = () => new Promise(r => setTimeout(r, 0));
let T = null, G = null;
function setLoad(p, txt) { loadbar.style.width = (p * 100).toFixed(0) + '%'; if (txt) loadtxt.textContent = txt; }
(async () => {
  try {
    await tick();
    setLoad(0.05, 'Fabrication des matériaux…');
    await tick();
    T = buildTextures((p) => setLoad(0.05 + p * 0.35));
    simGlobals.uCharTex.value = T.char;
    setLoad(0.4, 'Prêt.');
    playBtn.disabled = false; playBtn.textContent = 'Entrer dans la rue';
    if (sessionStorage.getItem('brasier-autostart')) { sessionStorage.removeItem('brasier-autostart'); start(); }
  } catch (e) { showError(e); }
})();
function showError(e) {
  console.error(e);
  loadtxt.textContent = 'Erreur : ' + (e && e.message ? e.message : e);
  playBtn.disabled = true;
}
playBtn.addEventListener('click', () => start());

let starting = false;
async function start() {
  if (starting || !T) return; starting = true;
  playBtn.disabled = true; playBtn.textContent = 'Construction…';
  const sound = new Sound(); sound.init();
  try {
    await build(sound);
  } catch (e) { showError(e); starting = false; return; }
  $('menu').classList.add('hid');
  G.hud.show(touch);
  G.input.enabled = true; G.input.requestLock();
  G.running = true; G.paused = false;
  G.hud.toast(touch ? 'Maintenez le bouton flamme face à un objet pour l\u2019allumer' : 'Maintenez le clic gauche face à un objet pour l\u2019allumer');
  setTimeout(() => G && G.hud.toast('La maison est devant vous : la porte d\u2019entrée s\u2019ouvre avec ' + (touch ? 'le bouton Ouvrir' : 'la touche E')), 2500);
}

// ---------- Construction de la scène ----------
async function build(sound) {
  const P = PRESETS[opts.q] || PRESETS.med;
  const canvas = $('c');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: P.aa, powerPreference: 'high-performance', stencil: false });
  const pr = Math.max(0.6, Math.min(window.devicePixelRatio || 1, P.maxPR));
  renderer.setPixelRatio(pr);
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = !!P.shadows;
  renderer.shadowMap.type = opts.q === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.autoClear = false;
  const aniso = Math.min(opts.q === 'low' ? 2 : 8, renderer.capabilities.getMaxAnisotropy());
  for (const k of ['parquet', 'tiles', 'boards', 'roof', 'asphalt', 'paving', 'grass']) if (T[k]) { T[k].anisotropy = aniso; T[k].needsUpdate = true; }

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x000000, 0.01);
  const camera = new THREE.PerspectiveCamera(72, innerWidth / innerHeight, 0.05, 320);
  camera.rotation.order = 'YXZ';
  setLoad(0.45, 'Rue et voisinage…'); await tick();
  const W = buildWorld(scene, T, P.std);
  setLoad(0.55, 'Murs, planchers et charpente…'); await tick();
  const H = buildHouse(scene, T, { standard: P.std });
  const { S, F, rooms, windows, doors, conns, lamps } = H;
  rooms.forEach((r, i) => {
    r.id = i;
    r.area = (r.x1 - r.x0) * (r.z1 - r.z0);
    r.vol = r.area * (r.y1 - r.y0);
    r.perim = 2 * ((r.x1 - r.x0) + (r.z1 - r.z0));
  });
  setLoad(0.7, 'Mise en place du feu…'); await tick();
  // fuites d'air : la fumée des combles filtre entre les tuiles, le long du faîtage
  for (const x of [-4, 0, 4]) conns.push({ kind: 'static', a: 9, b: -1, area: 0.12, yb: 7.6, yt: 8.4, vw: 3.6, pos: new THREE.Vector3(x, 9.9, 0), normal: new THREE.Vector3(0, 1, 0) });
  const fire = new FireSystem(rooms);
  fire.S = S; S.fire = fire;
  fire.conns = conns; fire.windows = windows; fire.doors = doors;
  for (const e of S.list) if (e.fireMat) {
    const n = fire.addNode(e, e.fireMat, e.fireOpts);
    // charpente hors des limites de la pièce « combles » : rattachée aux combles
    if (n && n.room < 0 && !e.sep && e.pos.y > 5.5) n.rooms = [9];
  }
  F.finalize(S, fire);
  const decals = new Decals(scene, T.scorch);
  fire.decals = decals;
  for (const e of S.list) if (e.node) e.writeFire();
  // fenêtres liées aux blocs de mur qui les entourent
  const winOf = new Map();
  for (const w of windows) for (const e of w.chunks) { if (!winOf.has(e)) winOf.set(e, []); winOf.get(e).push(w); }

  setLoad(0.78, 'Physique…'); await tick();
  const physics = new Physics(S, { iter: P.iter, maxDyn: P.maxDyn });
  S.physics = physics; F.physics = physics;
  physics.extraGrids.push(F.grid);
  for (const e of S.list) if (e.fixed && e.collide) {
    const d = e.physInit(false);
    for (const s of d.shapes) {
      const c = new THREE.Vector3(s.off.x, s.off.y, s.off.z).applyQuaternion(d.quat).add(d.pos);
      physics.addFixedBox(c, s.half, d.quat);
    }
  }
  // décor extérieur solide (haies, maisons voisines, voiture…)
  for (const b of W.colliders) {
    const c = b.getCenter(new THREE.Vector3()), h = b.getSize(new THREE.Vector3()).multiplyScalar(0.5);
    physics.addFixedBox(c, h);
  }

  // Particules, lumières, joueur
  const floorAt = (x, y, z) => {
    let g = 0;
    const q = new THREE.Box3(new THREE.Vector3(x - 0.02, y - 12, z - 0.02), new THREE.Vector3(x + 0.02, y, z + 0.02));
    for (const e of S.query(q, [])) {
      if (e.state !== 0 || !e.collide) continue;
      if (x < e.aabb.min.x || x > e.aabb.max.x || z < e.aabb.min.z || z > e.aabb.max.z) continue;
      const top = e.kind === 'tile' ? e.aabb.max.y : e.aabb.max.y;
      if (top <= y + 0.05 && top > g) g = top;
    }
    return g;
  };
  const particles = new Particles(scene, T, opts.q, { rooms, fire, S, floorAt });
  const lights = new Lights(scene, P.lights, { fire, lamps, streetLamps: W.streetLamps });
  const input = new Input(canvas);
  input.sens = +opts.sens;
  const ctx = { S, F, world: W, doors, windows, fire, physics, time: 0 };
  const player = new Player(camera, ctx);
  const hud = new Hud();

  // Soleil, ciel, ambiance
  const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  const amb = new THREE.AmbientLight(0xffffff, 0.2);
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.castShadow = !!P.shadows;
  if (P.shadows) {
    sun.shadow.mapSize.set(P.smap, P.smap);
    const sc = sun.shadow.camera; sc.left = -17; sc.right = 17; sc.top = 17; sc.bottom = -17; sc.near = 1; sc.far = 90;
    sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.035;
  }
  sun.target.position.set(0, 0, 3);
  scene.add(hemi, amb, sun, sun.target);

  // Briquet en vue subjective (scène séparée, dessinée par-dessus)
  const vScene = new THREE.Scene();
  const vCam = new THREE.PerspectiveCamera(camera.fov, camera.aspect, 0.01, 5);
  const vHemi = new THREE.HemisphereLight(0xffffff, 0x333333, 1);
  const vFlameL = new THREE.PointLight(0xffa040, 0, 0.6, 2);
  vScene.add(vHemi, vFlameL);
  const lighterVM = new THREE.Group();
  {
    const M = (o) => { if (!P.std) { delete o.roughness; delete o.metalness; } return P.std ? new THREE.MeshStandardMaterial(o) : new THREE.MeshLambertMaterial(o); };
    const body = new THREE.Mesh(new RoundedBoxGeometry(0.026, 0.07, 0.013, 2, 0.004), M({ color: 0xc8342a, roughness: 0.35 }));
    const hood = new THREE.Mesh(new THREE.BoxGeometry(0.0265, 0.018, 0.0135), M({ color: 0xb9bcc0, roughness: 0.3, metalness: 0.9 }));
    hood.position.y = 0.043;
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0055, 0.008, 14), M({ color: 0x55585c, roughness: 0.5, metalness: 0.8 }));
    wheel.rotation.z = Math.PI / 2; wheel.position.set(0.004, 0.053, 0);
    const btn = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.005, 0.01), M({ color: 0x222222, roughness: 0.6 }));
    btn.position.set(-0.006, 0.0375, 0);
    const thumb = new THREE.Mesh(new RoundedBoxGeometry(0.022, 0.045, 0.02, 2, 0.008), M({ color: 0xc89878, roughness: 0.7 }));
    thumb.position.set(0.003, 0.03, 0.016); thumb.rotation.z = 0.35;
    const hand = new THREE.Mesh(new RoundedBoxGeometry(0.06, 0.08, 0.05, 2, 0.02), M({ color: 0xc89878, roughness: 0.7 }));
    hand.position.set(0.016, -0.03, 0.01);
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.16, 12), M({ color: 0x2d3440, roughness: 0.9 }));
    sleeve.position.set(0.03, -0.12, 0.03); sleeve.rotation.x = 0.35;
    lighterVM.add(body, hood, wheel, btn, thumb, hand, sleeve);
  }
  const flameMat = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uOn: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec2 vUv; uniform float uT; uniform float uOn;
      void main(){
        float y = vUv.y;
        float sway = sin(uT*9.0 + y*3.0)*0.10*y*y + sin(uT*23.0)*0.035*y + sin(uT*41.0)*0.02*y;
        float x = (vUv.x - 0.5) * 2.0 - sway;
        float w = y < 0.28 ? 0.5 * sqrt(max(y, 0.0) / 0.28) : 0.5 * pow(max(0.0, 1.0 - (y - 0.28) / 0.72), 0.85);
        w *= 0.9 + 0.1 * sin(uT * 17.0);
        float d = abs(x) / max(w, 0.001);
        float a = smoothstep(1.0, 0.45, d) * smoothstep(1.0, 0.8, y);
        float core = smoothstep(0.7, 0.0, d) * smoothstep(0.6, 0.12, y);
        vec3 col = mix(vec3(1.0, 0.42, 0.07), vec3(1.0, 0.9, 0.55), core);
        float blue = smoothstep(0.2, 0.02, y) * smoothstep(1.0, 0.2, d);
        col = mix(col, vec3(0.2, 0.4, 1.0), blue * 0.75);
        gl_FragColor = vec4(col * a * 1.5 * uOn, 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const flame = new THREE.Mesh(new THREE.PlaneGeometry(0.024, 0.06), flameMat);
  flame.position.set(0.0, 0.082, 0);
  lighterVM.add(flame);
  vFlameL.position.set(0, 0.075, 0.02);
  lighterVM.add(vFlameL);
  vScene.add(lighterVM);

  // ---------- Évènements de la simulation ----------
  const tmpV = new THREE.Vector3();
  const roomName = (i) => (i >= 0 && rooms[i]) ? rooms[i].name : 'l\u2019extérieur';
  const ownerName = (o) => (o.label || 'objet').replace(/\s*\(.*\)$/, '');
  let lastFailT = 0, failCount = 0;
  const events = {
    ignited(n, why) {
      n.center(tmpV);
      sound.ignite(tmpV, n.mat.Tign < 300);
      if (why === 'lighter') hud.toast(ownerName(n.owner) + ' prend feu', false, 'ign' + n.owner.id, 20);
      else if (n.room >= 0 && !rooms[n.room].fireN) hud.toast('Le feu gagne ' + roomName(n.room), true, 'room' + n.room, 40);
    },
    burntOut(n) { if (n.owner.isElement && n.owner.kind === 'partition') particles.embers(n.center(tmpV), 10); },
    flashover(r) {
      hud.toast('Embrasement généralisé dans ' + r.name + ' !', true, 'fo' + r.id, 60);
      sound.roarSwell(tmpV.set((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, (r.z0 + r.z1) / 2));
    },
    windowBroken(w, quiet) {
      w.glass.visible = false; if (w.collider) w.collider = null;
      if (!quiet) { particles.glass(w); sound.glass(w.pos); hud.toast('Une vitre éclate sous la chaleur', false, 'glass', 12); }
      shadowsDirty = true;
    },
    powerCut() { hud.toast('Court-circuit : l\u2019électricité est coupée', true, 'power', 999); },
    failed(e, why) {
      failCount++;
      const p = e.pos;
      if (e.smat === 'masonry' || e.smat === 'stone') { particles.dust(p, 1.6, 0.62); sound.crack(p, 0.6); }
      else if (e.kind === 'tile') particles.dust(p, 0.6, 0.5);
      else { sound.crack(p, 1.2); particles.embers(p, e.node && e.node.state === 1 ? 18 : 4); particles.dust(p, 0.7, 0.3); }
      const ws = winOf.get(e);
      if (ws) for (const w of ws) { if (!w.broken) fire.breakWindow(w); w.group.visible = false; w.collider = null; }
      if (e.kind === 'partition') {
        for (const d of doors) if (d.state === 0 && d.aabb.intersectsBox(e.aabb)) { d.gone = true; F.fall(d); }
      }
      const now = performance.now() / 1000;
      const near = p.distanceTo(camera.position) < 25;
      if (near && now - lastFailT > 1.5) {
        let msg = null;
        if (e.kind === 'beam') msg = 'La poutre maîtresse cède !';
        else if (['principal', 'purlin', 'ridge', 'collar', 'king', 'plate'].includes(e.kind)) msg = 'La charpente s\u2019effondre !';
        else if (e.kind === 'floor') msg = 'Un plancher s\u2019effondre !';
        else if (e.kind === 'stair') msg = 'L\u2019escalier s\u2019écroule';
        else if (e.kind === 'wall' && e.gable) msg = 'Le pignon s\u2019écroule !';
        if (msg) { hud.toast(msg, true, msg, 8); lastFailT = now; }
      }
      shadowsDirty = true;
    },
    creak(e) { sound.creak(e.pos); },
    tileSlip(e) {
      if (e.state !== 0) return;
      e.slip = (e.slip || 0) + 1;
      const dz = e.pos.z > 0 ? 1 : -1;
      tmpV.copy(e.pos).add(new THREE.Vector3((Math.random() - 0.5) * e.size.x * 0.8, 0.2, 0));
      particles.tileBurst(tmpV, 2 + (Math.random() * 3 | 0), new THREE.Vector3(0, -0.5, dz * 2.2));
      sound.impact(tmpV, 30, 'tile');
      if (e.slip > 5 + Math.random() * 4) S.fail(e, 'glissement', { vel: new THREE.Vector3(0, -0.4, dz * 1.4) });
    },
    panelWarn(p) {
      const c = p.pivot;
      sound.creak(c);
      if (c.distanceTo(camera.position) < 30) hud.toast('Un pan de mur se fissure et penche…', true, 'warn' + p.pivot.x.toFixed(1) + p.pivot.z.toFixed(1), 30);
    },
    panelFall(p) {
      sound.rumble(p.pivot);
      particles.dust(p.pivot.clone().add(new THREE.Vector3(0, 2, 0)), 4, 0.62);
      const d = p.pivot.distanceTo(camera.position);
      player.shake = Math.min(1.6, player.shake + 6 / (1 + d * 0.3));
      if (d < 40) hud.toast(p.rooms && p.rooms.includes(9) ? 'Le pignon s\u2019effondre !' : 'Un pan de mur s\u2019effondre !', true, 'pf', 5);
      shadowsDirty = true;
    },
    furnFell(f) {
      if (f.kind === 'door') f.gone = true;
      sound.impact(f.aabb.getCenter(tmpV), 40 * f.mass, 'wood');
    },
  };
  fire.events = events; S.events = events; F.events = events;

  physics.onImpact = (a, b, E, v, p) => {
    if (!a) return;
    const mat = a.isElement ? (a.smat === 'tile' ? 'tile' : (a.smat === 'masonry' || a.smat === 'stone') ? 'masonry' : 'wood') : 'wood';
    if (E > 25) sound.impact(p, E, mat);
    // les tuiles se brisent
    if (a.isElement && a.kind === 'tile' && a.state === 1 && (E > 120 || v > 4.5)) {
      const dir = a.body ? new THREE.Vector3(a.body.velocity.x * 0.3, 0, a.body.velocity.z * 0.3) : null;
      particles.tileBurst(p, Math.min(26, 8 + Math.round(a.size.x * a.size.z * 4)), dir);
      particles.dust(p, 0.6, 0.5);
      physics.remove(a);
      a.writeMatrix();
      return;
    }
    if (E > 1500) particles.dust(p, Math.min(4, E / 6000), mat === 'masonry' ? 0.62 : 0.42);
    if (mat === 'masonry' && E > 3500 && v > 4) particles.blockBurst(p, 2 + (Math.random() * 3 | 0));
    if (a.isElement && a.node && a.node.state === 1 && E > 300) particles.embers(p, Math.min(40, 6 + E / 400));
    // dégâts sur ce qui est percuté
    if (b && b.isElement && b.state === 0 && !b.fixed && E > 150) {
      const ch = b.node ? b.node.char : 0;
      const sf = (b.smat === 'masonry' || b.smat === 'stone') ? 1 : Math.pow(Math.max(0.05, 1 - 0.94 * ch), 2.3);
      b.damage += E / (b.toughness * sf);
      if (b.damage >= 1) S.fail(b, 'impact', { vel: a.body ? new THREE.Vector3(a.body.velocity.x * 0.3, Math.min(0, a.body.velocity.y * 0.3), a.body.velocity.z * 0.3) : null });
    } else if (b && !b.isElement && b.state === 0 && b.kind !== 'door' && E > 60 * b.mass) F.fall(b);
    const d = p.distanceTo(camera.position);
    if (E > 400) player.shake = Math.min(1.6, player.shake + E / (40000 * (1 + d * d * 0.15)));
  };

  // ---------- Heure du jour ----------
  function applyTime(k) {
    const t = TIMES[k] || TIMES.dusk;
    const u = W.sky.material.uniforms;
    u.uTop.value.setHex(t.top); u.uHor.value.setHex(t.hor); u.uBot.value.setHex(t.bot);
    u.uSun.value.fromArray(t.sun).normalize(); u.uSunCol.value.setHex(t.sunCol); u.uStars.value = t.stars;
    sun.color.setHex(t.sunCol); sun.intensity = t.sunI;
    sun.position.copy(sun.target.position).addScaledVector(new THREE.Vector3().fromArray(t.sun).normalize(), 45);
    hemi.color.setHex(t.hemiSky); hemi.groundColor.setHex(t.hemiGnd); hemi.intensity = t.hemiI;
    amb.intensity = t.amb;
    G.base = { fog: new THREE.Color(t.fog), fogD: t.fogD, exp: t.exp, hemiI: t.hemiI };
    lights.night = !!t.lamps;
    W.winMat.emissiveIntensity = t.winGlow;
    W.lampMat.color.setHex(t.lamps ? 0xffe6b8 : 0x55575a);
    vHemi.color.setHex(t.hemiSky); vHemi.groundColor.setHex(t.hemiGnd);
    shadowsDirty = true;
  }

  // ---------- État global ----------
  let shadowsDirty = true;
  G = {
    renderer, scene, camera, vScene, vCam, W, H, S, F, fire, physics, particles, lights, input, player, hud, sound, decals,
    rooms, windows, doors, lamps, lighterVM, flameMat, vFlameL, vHemi, hemi, sun, amb, ctx,
    simTime: 0, running: false, paused: false, speed: +opts.s, base: null, pr, prMax: Math.min(window.devicePixelRatio || 1, P.maxPR),
    vm: { x: 0.15, y: -0.2, z: -0.4, raise: 0, swayX: 0, swayY: 0 }, aim: null, lighterT: 0, loadT: 0, frameAvg: 16, adaptT: 0,
    get shadowsDirty() { return shadowsDirty; }, set shadowsDirty(v) { shadowsDirty = v; },
  };
  window.applyTime = applyTime;
  applyTime(opts.t);
  input.onPause = () => pause(true);

  setLoad(0.9, 'Compilation des shaders…'); await tick();
  camera.position.set(0, 1.7, 12.6);
  scene.updateMatrixWorld(true);
  try { if (renderer.compileAsync) await renderer.compileAsync(scene, camera); else renderer.compile(scene, camera); } catch (_) {}
  try { renderer.compile(vScene, vCam); } catch (_) {}
  setLoad(1, 'C\u2019est parti.');
  window.addEventListener('resize', onResize);
  onResize();
  requestAnimationFrame(loop);
  window.__game = debugApi();
}

function applyTime(k) { if (window.applyTime) window.applyTime(k); }

function onResize() {
  if (!G) return;
  const { renderer, camera, vCam } = G;
  renderer.setSize(innerWidth, innerHeight, false);
  const asp = innerWidth / innerHeight;
  camera.aspect = asp;
  // champ de vision horizontal minimal en portrait
  camera.fov = asp < 1 ? Math.min(95, 2 * Math.atan(Math.tan(72 * Math.PI / 360) / asp * 0.75) * 180 / Math.PI) : 72;
  camera.updateProjectionMatrix();
  vCam.aspect = asp; vCam.fov = camera.fov; vCam.updateProjectionMatrix();
}

// ---------- Pause / mort ----------
function pause(on) {
  if (!G || !G.running) return;
  if (on && !G.player.alive) return;
  G.paused = on;
  $('pause').classList.toggle('hid', !on);
  G.input.enabled = !on; G.input.reset();
  if (on) { syncAll(); if (document.pointerLockElement) document.exitPointerLock(); }
  else { G.speed = +opts.s; G.input.requestLock(); }
}
$('pauseBtn').addEventListener('click', (e) => { e.stopPropagation(); pause(true); });
$('resume').addEventListener('click', () => pause(false));
$('respawn').addEventListener('click', () => { G.player.respawn(); pause(false); });
$('reset').addEventListener('click', () => { saveOpts(); sessionStorage.setItem('brasier-autostart', '1'); location.reload(); });
$('revive').addEventListener('click', () => {
  G.player.respawn(); G.hud.dead(false); G.input.enabled = true; G.input.reset(); G.input.requestLock();
});
document.addEventListener('visibilitychange', () => { if (document.hidden && G && G.running && !G.paused && G.player.alive) pause(true); });

// ---------- Boucle ----------
const _ray = new THREE.Ray(), _fw = new THREE.Vector3(), _v = new THREE.Vector3(), _c = new THREE.Color(), _c2 = new THREE.Color();
let last = performance.now();
const REACH = 1.4;

function pick(maxD) {
  const { S, F, doors, camera } = G;
  camera.getWorldDirection(_fw);
  _ray.origin.copy(camera.position); _ray.direction.copy(_fw);
  let best = null;
  const hs = S.raycast(camera.position, _fw, maxD);
  if (hs) best = { t: hs.t, hit: hs, owner: hs.elem };
  const hf = F.raycast(_ray, maxD);
  if (hf && (!best || hf.t < best.t)) best = { t: hf.t, hit: hf, owner: hf.furn };
  for (const d of doors) {
    if (d.state === 3 || !_ray.intersectsBox(d.aabb)) continue;
    const h = d.raycast(_ray, maxD);
    if (h && (!best || h.t < best.t)) best = { t: h.t, hit: h, owner: d };
  }
  return best;
}

function loop(now) {
  requestAnimationFrame(loop);
  const rdt = Math.min(0.05, Math.max(0.001, (now - last) / 1000)); last = now;
  if (!G || !G.running) return;
  const g = G;
  const { renderer, scene, camera, vScene, vCam, S, F, fire, physics, particles, lights, input, player, hud, sound, decals } = g;
  g.frameAvg += ((now - (g.lastNow || now)) - g.frameAvg) * 0.05; g.lastNow = now;
  if (g.paused) { render(); return; }
  input.poll();
  const speed = g.speed, sdt = rdt * speed;
  g.simTime += sdt; g.ctx.time = g.simTime;
  simGlobals.uTime.value = now / 1000;

  // joueur
  if (player.alive) player.update(rdt, input);
  else { input.look.dx = input.look.dy = 0; }

  // visée et briquet
  const firing = input.fire && player.alive;
  const tgt = player.alive ? pick(2.2) : null;
  let info = null, act = null, flameOnSurface = false;
  if (tgt && tgt.owner.kind === 'door' && tgt.owner.state === 0 && tgt.t < 2.2) {
    act = tgt.owner.open ? 'Fermer' : 'Ouvrir';
    if (input.actEdge) { tgt.owner.toggle(); sound.door(); }
  }
  if (tgt && tgt.t <= REACH) {
    const o = tgt.owner, n = o.node;
    if (firing) {
      const hit = tgt.hit;
      const res = fire.lighter(o, hit, rdt);
      info = { name: o.label, mat: 'Matériau : ' + res.label, progress: res.burning ? 1 : res.progress, status: res.status };
      flameOnSurface = true;
      g.lighterT += rdt;
      if (res.progress > 0.3 && !res.burning && Math.random() < rdt * 10 * res.progress) particles.lighterSmoke(hit.point);
    } else {
      const ml = n ? n.mat.label : (o.nonflam ? ({ metal: 'métal', ceramic: 'céramique', glass: 'verre', stone: 'pierre', tile: 'terre cuite', masonry: 'parpaing enduit' }[o.nonflam] || 'ininflammable') : (o.smat === 'masonry' ? 'parpaing enduit' : o.smat === 'tile' ? 'terre cuite' : 'ininflammable'));
      let st = '';
      if (n) st = n.state === 1 ? 'En feu' : n.state === 2 ? 'Calciné' : n.charVis > 0.05 ? 'Roussi par la chaleur' : (n.mat.Tign > 700 ? 'Résiste à la flamme du briquet' : n.mat.inert > 3 ? 'Bois massif : il faudra insister longtemps' : n.mat.inert < 0.5 ? 'S\u2019enflamme très vite' : '');
      else st = 'Ne brûle pas';
      info = { name: o.label, mat: 'Matériau : ' + ml, progress: null, status: st };
    }
  } else if (act && !touch) info = { name: tgt.owner.label, mat: '', progress: null, status: '' };
  if (info && act && !touch && !firing) info.status = 'Touche E : ' + act.toLowerCase();
  hud.target(info);
  hud.action(touch ? act : null);
  if (firing && !g.wasFiring) sound.click();
  g.wasFiring = firing;

  // portes
  for (const d of g.doors) {
    d.tick(rdt);
    if (!d.gone && d.node && d.node.char > 0.6) d.gone = true;
  }

  // simulation
  fire.update(sdt);
  fire.updateHotspots(rdt);
  S.update(sdt, rdt);
  F.update(sdt);
  g.loadT += sdt;
  if (g.loadT > 0.5) { g.loadT = 0; rubbleLoads(); }
  physics.step(rdt);
  S.flush();
  decals.sync();
  if (player.alive) {
    player.env(rdt);
    if (!player.alive) die();
    else {
      if (player.cough > 0.4) sound.cough();
      if (player.dmgFlash > 0.25) sound.hurt();
      if (player.hp < 30) sound.heart();
    }
  }

  // brouillard et fumée autour de la tête
  const b = g.base;
  const e = player.exp;
  let fogD = b.fogD, smokeK = 0;
  _c.copy(b.fog);
  const r = e.room >= 0 ? g.rooms[e.room] : null;
  if (r) {
    // à l'intérieur, le brouillard prend la couleur de la fumée (et la lueur du feu)
    const inLayer = camera.position.y > fire.interfaceY(r);
    const k = Math.min(1, r.conc * (inLayer ? 1.4 : 0.1));
    fogD = b.fogD * 0.5 + k * (inLayer ? 0.85 : 0.1);
    const dark = 0.035 + 0.06 * (1 - k);
    const glow = Math.min(0.3, Math.max(0, r.T - 200) / 1400);
    _c.setRGB(dark + glow, dark * 0.95 + glow * 0.35, dark * 0.9 + glow * 0.08);
    smokeK = inLayer ? k * 0.75 : k * 0.25;
    if (inLayer && k > 0.35 && player.alive) hud.toast('Fumées épaisses et brûlantes : ' + (touch ? 'baissez-vous (bouton Baisser)' : 'baissez-vous (touche C)') + ' ou sortez', true, 'crouch', 45);
  }
  g.fogD = (g.fogD ?? fogD) + (fogD - (g.fogD ?? fogD)) * Math.min(1, rdt * 3);
  scene.fog.density = g.fogD;
  scene.fog.color.lerp(_c, Math.min(1, rdt * 3));
  hud.smoke(smokeK + Math.min(0.5, player.tox * 0.4));
  const inside = e.room >= 0;
  g.hemi.intensity += ((b.hemiI * (inside ? 0.62 : 1)) - g.hemi.intensity) * Math.min(1, rdt * 2);
  renderer.toneMappingExposure = b.exp * (inside ? 1.12 : 1);

  // briquet (vue subjective)
  const vm = g.vm;
  const raiseT = firing ? 1 : 0;
  vm.raise += (raiseT - vm.raise) * Math.min(1, rdt * 9);
  vm.swayX += (-input.look.dx * 0.6 - vm.swayX) * Math.min(1, rdt * 8);
  vm.swayY += (input.look.dy * 0.6 - vm.swayY) * Math.min(1, rdt * 8);
  const bob = Math.sin(player.bob) * 0.006, bob2 = Math.abs(Math.cos(player.bob)) * 0.005;
  const reachZ = flameOnSurface && tgt ? -Math.max(0.3, Math.min(0.55, tgt.t * 0.6)) : -0.36;
  const tx = 0.15 - 0.06 * vm.raise, ty = -0.21 + 0.085 * vm.raise, tz = -0.4 + (reachZ + 0.4) * vm.raise;
  g.lighterVM.position.set(tx + bob + vm.swayX * 0.05, ty - bob2 + vm.swayY * 0.05, tz);
  g.lighterVM.rotation.set(0.1 - 0.15 * vm.raise, -0.35 + 0.2 * vm.raise, -0.12 + 0.1 * vm.raise);
  const flameOn = firing ? 1 : 0;
  g.flameMat.uniforms.uOn.value += (flameOn - g.flameMat.uniforms.uOn.value) * Math.min(1, rdt * 25);
  g.flameMat.uniforms.uT.value = now / 1000;
  g.vFlameL.intensity = g.flameMat.uniforms.uOn.value * 0.08;
  g.vHemi.intensity = g.hemi.intensity * 0.9 + 0.15 + lightNear() * 0.6;
  // lumière du briquet dans le monde
  _v.set(g.lighterVM.position.x, g.lighterVM.position.y + 0.09, g.lighterVM.position.z);
  camera.localToWorld(_v);
  lights.setLighter(firing, _v, rdt, now / 1000);
  lights.update(rdt, camera.position, now / 1000);

  // particules
  particles.update(rdt, camera.position, scene.fog.color, scene.fog.density, now / 1000);
  g.W.sky.position.copy(camera.position);

  // son
  let near = 0, crackle = 0;
  for (const n of fire.burning) {
    if (n.state !== 1) continue;
    const d2 = n.owner.aabb.distanceToPoint(camera.position);
    near += n.Q / (60 * (1 + d2 * d2));
    crackle += Math.sqrt(n.Q) / (1 + d2 * 0.8);
  }
  sound.listener.x = camera.position.x; sound.listener.y = camera.position.y; sound.listener.z = camera.position.z; sound.listener.yaw = player.yaw;
  sound.update(rdt, near, fire.totalQ, firing, !inside, Math.min(45, crackle * 0.5));

  // interface
  hud.stats(player);
  hud.clock(g.simTime, speed);

  // ombres : seulement quand quelque chose bouge
  g.shadowT = (g.shadowT || 0) + rdt;
  if (renderer.shadowMap.enabled && (g.shadowsDirty || (physics.dyn.length && g.shadowT > 0.12) || g.shadowT > 1.5)) {
    renderer.shadowMap.needsUpdate = true; g.shadowsDirty = false; g.shadowT = 0;
  }
  adaptResolution(rdt);
  render();
  input.endFrame();
}

function lightNear() {
  // éclairage ambiant ajouté par les foyers proches (pour le briquet en main)
  let s = 0;
  for (const sl of G.lights.slots) { const d = sl.l.position.distanceToSquared(G.camera.position); s += sl.l.intensity / (1 + d) * (sl.fire ? 1 : 0.5); }
  return Math.min(2.5, s * 0.25);
}

function render() {
  const { renderer, scene, camera, vScene, vCam } = G;
  renderer.clear();
  renderer.render(scene, camera);
  if (G.player.alive && !G.paused) {
    renderer.clearDepth();
    renderer.render(vScene, vCam);
  }
}

// Gravats posés sur les planchers : surcharge
function rubbleLoads() {
  const { S, F } = G;
  for (const e of S.list) if (e.xLoad) e.xLoad = 0;
  const q = new THREE.Box3();
  const add = (o, m) => {
    const a = o.aabb;
    if (a.min.y < 0.3) return;
    q.min.set(a.min.x, a.min.y - 0.35, a.min.z); q.max.set(a.max.x, a.min.y + 0.12, a.max.z);
    const sup = [];
    for (const e of S.query(q, [])) if (e.state === 0 && (e.kind === 'floor' || e.kind === 'beam' || e.kind === 'stair') && e.aabb.max.y <= a.min.y + 0.15) sup.push(e);
    if (!sup.length) return;
    const l = m * 9.81e-3 / sup.length;
    for (const e of sup) e.xLoad = (e.xLoad || 0) + l;
  };
  for (const e of S.list) if (e.state === 2) add(e, e.mass);
  for (const f of F.list) if (f.state === 2) add(f, f.mass);
}

// Résolution adaptative (mobile)
function adaptResolution(dt) {
  const g = G;
  g.adaptT += dt;
  if (g.adaptT < 2.5) return;
  g.adaptT = 0;
  const ft = g.frameAvg;
  let pr = g.pr;
  if (ft > 40 && pr > 0.6) pr = Math.max(0.6, pr - 0.15);
  else if (ft < 20 && pr < g.prMax) pr = Math.min(g.prMax, pr + 0.1);
  if (pr !== g.pr) { g.pr = pr; g.renderer.setPixelRatio(pr); g.renderer.setSize(innerWidth, innerHeight, false); }
}

function die() {
  const p = G.player;
  G.input.enabled = false; G.input.reset();
  if (document.pointerLockElement) document.exitPointerLock();
  G.hud.target(null); G.hud.action(null);
  const why = { 'Brûlures': 'Vous êtes resté dans les flammes.', 'Gaz brûlants': 'Les gaz brûlants sous le plafond vous ont brûlé les voies respiratoires.', 'Chaleur rayonnante': 'La chaleur rayonnée par le brasier était insoutenable.', 'Intoxication par les fumées': 'Les fumées (monoxyde de carbone, cyanure) vous ont fait perdre connaissance.', 'Écrasé par des débris': 'Des débris de la maison vous sont tombés dessus.', 'Chute': 'La chute a été trop lourde.' }[p.cause] || 'La chaleur et les fumées ont eu raison de vous.';
  setTimeout(() => G.hud.dead(true, why), 600);
}

// Outils de test (console)
function debugApi() {
  const g = G;
  return {
    g,
    find(s) { s = s.toLowerCase(); return [...g.F.list, ...g.S.list].filter(o => (o.label || '').toLowerCase().includes(s)); },
    ignite(s) {
      const o = this.find(s).find(o => o.node && o.node.state === 0);
      if (!o) return null;
      g.fire.ignite(o.node, new THREE.Vector3(0, 0, 0), 'lighter');
      return o.label;
    },
    // applique le briquet sur l'objet visé pendant 'sec' secondes ; renvoie le temps d'allumage
    heat(sec) {
      const t = pick(REACH); if (!t) return 'rien';
      let r = null;
      for (let s = 0; s < sec; s += 0.05) { r = g.fire.lighter(t.owner, t.hit, 0.05); g.fire.updateHotspots(0.05); if (r.burning) return { label: t.owner.label, t: +s.toFixed(2), r }; }
      return { label: t.owner.label, t: null, r };
    },
    tp(x, y, z, yaw = 0, pitch = 0) { g.player.pos.set(x, y, z); g.player.vel.set(0, 0, 0); g.player.yaw = yaw; g.player.pitch = pitch; g.player.eyeY = y + 1.62; },
    prof: { fire: 0, S: 0, F: 0, phys: 0 },
    run(sec, dt = 0.1) { // avance la simulation sans rendu
      const P = this.prof, now = () => performance.now();
      for (let t = 0; t < sec; t += dt) {
        let t0 = now(); g.fire.update(dt); g.fire.updateHotspots(dt); P.fire += now() - t0;
        t0 = now(); g.S.update(dt, dt); P.S += now() - t0;
        t0 = now(); g.F.update(dt); P.F += now() - t0;
        t0 = now(); g.physics.step(Math.min(dt, 0.05)); P.phys += now() - t0;
        g.simTime += dt;
        t0 = now(); g.loadT += dt; if (g.loadT > 0.5) { g.loadT = 0; rubbleLoads(); } P.rub = (P.rub || 0) + now() - t0;
      }
      g.S.flush(); g.decals.sync();
    },
    stats() {
      const st = { burning: g.fire.burning.length, totalQ: Math.round(g.fire.totalQ), dyn: g.physics.dyn.length, failed: g.S.list.filter(e => e.state !== 0).length, elems: g.S.list.length, nodes: g.fire.nodes.length, rooms: g.rooms.map(r => r.name + ' ' + r.T.toFixed(0) + '°C H' + r.H.toFixed(2) + ' O2 ' + (r.O2 * 100).toFixed(1)) };
      return st;
    },
    MATS,
  };
}
