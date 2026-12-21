// Matériaux "simulation" : placage de texture en coordonnées locales, carbonisation progressive
// depuis le point d'ignition, braises incandescentes. Basés sur les matériaux standard de three.js.
import * as THREE from 'three';

export const simGlobals = {
  uTime: { value: 0 },
  uCharTex: { value: null },
  uHC: { value: new THREE.Vector2(0, 0) },
};

// Modes : 0 générique, 1 mur extérieur, 2 plancher, 3 tuiles, 4 mobilier (canaux par surface), 5 cloison
export function makeSimMaterial(o = {}) {
  const mode = o.mode ?? 0;
  const instanced = !!o.instanced;
  const standard = o.standard !== false;
  const Base = standard ? THREE.MeshStandardMaterial : THREE.MeshLambertMaterial;
  const p = { color: 0xffffff, vertexColors: !!o.vertexColors };
  if (standard) { p.roughness = o.roughness ?? 0.85; p.metalness = o.metalness ?? 0; }
  if (o.side !== undefined) p.side = o.side;
  const mat = new Base(p);
  const u = {
    uMapA: { value: o.mapA || null }, uMapB: { value: o.mapB || null }, uMapC: { value: o.mapC || null }, uMapD: { value: o.mapD || null },
    uScale: { value: new THREE.Vector4(1 / (o.sA || 1), 1 / (o.sB || 1), 1 / (o.sC || 1), 1 / (o.sD || 1)) },
    uChar: { value: 0 }, uBurn: { value: 0 }, uIgn: { value: new THREE.Vector4(0, 0, 0, -1) },
    uTint: { value: new THREE.Color(1, 1, 1) }, uSeed: { value: Math.random() * 7 },
    uExtCol: { value: new THREE.Color(o.extColor ?? 0xffffff) },
  };
  mat.userData.u = u;
  mat.defines = { SIM_MODE: mode };
  if (instanced) mat.defines.SIM_INST = '';
  if (standard) mat.defines.SIM_STD = '';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u, simGlobals);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
varying vec3 vSimLP; varying vec3 vSimLN; varying vec3 vSimW; varying vec3 vSimWN;
varying vec4 vSimSt; varying vec4 vSimIgn; varying vec3 vSimTint;
#ifdef SIM_INST
attribute vec3 aSize; attribute vec4 aState; attribute vec4 aIgn; attribute vec3 aTint;
#else
uniform float uChar; uniform float uBurn; uniform vec4 uIgn; uniform vec3 uTint; uniform float uSeed;
#endif
#if SIM_MODE == 4
attribute float aSurf; varying float vSimSurf;
#endif
`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
#ifdef SIM_INST
vSimLP = position * aSize; vSimSt = aState; vSimIgn = aIgn; vSimTint = aTint;
#else
vSimLP = position; vSimSt = vec4(uChar, uBurn, 0.0, uSeed); vSimIgn = uIgn; vSimTint = uTint;
#endif
vSimLN = normal;
vec4 sWp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
sWp = instanceMatrix * sWp;
#endif
sWp = modelMatrix * sWp; vSimW = sWp.xyz;
vec3 sN = normal;
#ifdef USE_INSTANCING
mat3 sIm = mat3(instanceMatrix);
sN = sIm * (sN / vec3(dot(sIm[0], sIm[0]), dot(sIm[1], sIm[1]), dot(sIm[2], sIm[2])));
#endif
vSimWN = normalize(mat3(modelMatrix) * sN);
#if SIM_MODE == 4
vSimSurf = aSurf;
#endif
`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vSimLP; varying vec3 vSimLN; varying vec3 vSimW; varying vec3 vSimWN;
varying vec4 vSimSt; varying vec4 vSimIgn; varying vec3 vSimTint;
uniform sampler2D uMapA; uniform sampler2D uMapB; uniform sampler2D uMapC; uniform sampler2D uMapD;
uniform vec4 uScale; uniform sampler2D uCharTex; uniform float uTime; uniform vec2 uHC; uniform vec3 uExtCol;
#if SIM_MODE == 4
varying float vSimSurf;
#endif
`)
      .replace('#include <color_fragment>', `#include <color_fragment>
vec3 sAN = abs(vSimLN);
vec2 sUV = (sAN.x > sAN.y && sAN.x > sAN.z) ? vSimLP.zy : ((sAN.y > sAN.z) ? vSimLP.xz : vSimLP.xy);
float sRough = -1.0; float sMetal = -1.0;
vec3 sCol = diffuseColor.rgb;
#if SIM_MODE == 0
  sCol = texture2D(uMapA, sUV * uScale.x).rgb * vSimTint;
#elif SIM_MODE == 1
  if (sAN.z > 0.5) {
    float ext = dot(vSimWN.xz, vSimW.xz - uHC);
    if (ext > 0.0 && vSimSt.z < 1.5) sCol = texture2D(uMapA, sUV * uScale.x).rgb * uExtCol;
    else if (vSimSt.z > 0.5) sCol = texture2D(uMapC, sUV * uScale.z).rgb;
    else sCol = texture2D(uMapB, sUV * uScale.y).rgb * vSimTint;
  } else {
    sCol = texture2D(uMapC, sUV * uScale.z).rgb * 0.9;
  }
#elif SIM_MODE == 2
  if (vSimLN.y > 0.5) {
    if (vSimSt.z < 0.5) sCol = texture2D(uMapA, sUV * uScale.x).rgb * vSimTint;
    else if (vSimSt.z < 1.5) { sCol = texture2D(uMapB, sUV * uScale.y).rgb * vSimTint; sRough = 0.3; }
    else sCol = texture2D(uMapC, sUV * uScale.z).rgb * vSimTint;
  } else if (vSimLN.y < -0.5) {
    sCol = (vSimSt.z > 2.5) ? texture2D(uMapC, sUV * uScale.z).rgb * 0.8 : texture2D(uMapD, sUV * uScale.w).rgb * 0.96;
  } else {
    sCol = texture2D(uMapC, sUV * uScale.z).rgb * vec3(0.8, 0.72, 0.62);
  }
#elif SIM_MODE == 3
  if (vSimLN.y > 0.5) sCol = texture2D(uMapA, sUV * uScale.x).rgb;
  else if (vSimLN.y < -0.5) sCol = texture2D(uMapB, sUV * uScale.y).rgb * vec3(0.62, 0.5, 0.38);
  else sCol = vec3(0.55, 0.26, 0.16);
#elif SIM_MODE == 4
  vec4 sDt = texture2D(uMapA, sUV * uScale.x);
  float sf = vSimSurf;
  if (sf < 0.5) { sCol *= 0.62 + 0.62 * sDt.r; sRough = 0.6; }
  else if (sf < 1.5) { sCol *= 0.72 + 0.4 * sDt.g; sRough = 0.95; }
  else if (sf < 2.5) { sCol *= 0.9 + 0.15 * sDt.b; sRough = 0.32; sMetal = 0.75; }
  else if (sf < 3.5) { sCol *= 0.94 + 0.1 * sDt.b; sRough = 0.42; }
  else if (sf < 4.5) { sCol *= 0.92 + 0.12 * sDt.a; sRough = 0.9; }
  else if (sf < 5.5) { sRough = 0.08; }
  else if (sf < 6.5) { sCol *= 0.8 + 0.3 * sDt.g; sRough = 1.0; }
  else if (sf < 7.5) { sCol *= 0.85 + 0.25 * sDt.b; sRough = 0.48; }
  else { sRough = 0.25; }
#elif SIM_MODE == 5
  sCol = texture2D(uMapA, sUV * uScale.x).rgb * (sAN.z > 0.5 ? vSimTint : vec3(0.95));
#endif
// Carbonisation : front de flamme partant du point d'ignition
float sD = length(vSimLP - vSimIgn.xyz);
float sLoc = vSimIgn.w < 0.0 ? 0.0 : clamp((vSimIgn.w - sD) / 0.3 + 0.5, 0.0, 1.0);
vec4 sCT = texture2D(uCharTex, sUV * 3.0 + vSimSt.w);
float sCrk = sCT.r;
#if SIM_MODE == 4
if ((vSimSurf > 0.5 && vSimSurf < 1.5) || (vSimSurf > 3.5 && vSimSurf < 4.5) || (vSimSurf > 5.5 && vSimSurf < 6.5)) sCrk = smoothstep(0.55, 0.95, sCT.b) * 0.6;
#endif
float sCh = clamp(vSimSt.x * sLoc * 1.2 - (sCT.g - 0.5) * 0.35, 0.0, 1.0);
sCol = mix(sCol, sCol * vec3(0.4, 0.28, 0.17), smoothstep(0.02, 0.32, sCh));
vec3 sCharC = vec3(0.03, 0.026, 0.024) * (0.55 + 0.9 * sCT.b) * (1.0 - 0.6 * sCrk);
sCol = mix(sCol, sCharC, smoothstep(0.22, 0.78, sCh));
diffuseColor.rgb = sCol;
float sEmb = vSimSt.y * sLoc * smoothstep(0.12, 0.55, sCh);
float sRing = vSimIgn.w < 0.0 ? 0.0 : exp(-pow((sD - vSimIgn.w) / 0.12, 2.0)) * vSimSt.y * step(sD, vSimIgn.w + 0.4);
if (sCh > 0.2) { sRough = 0.97; sMetal = 0.0; }
`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  float fl = 0.55 + 0.45 * sin(uTime * 2.7 + sCT.g * 31.0 + vSimSt.w * 5.0) * sin(uTime * 1.3 + sCT.b * 17.0);
  float ember = sEmb * (sCrk * fl * 1.5 + 0.08 * fl) + sRing * 1.1;
  totalEmissiveRadiance += vec3(1.0, 0.33, 0.06) * ember;
}
`);
    if (standard) {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
if (sRough >= 0.0) roughnessFactor = sRough;`)
        .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
if (sMetal >= 0.0) metalnessFactor = sMetal;`);
    }
  };
  mat.customProgramCacheKey = () => 'sim-' + mode + (instanced ? 'i' : 'm') + (standard ? 's' : 'l') + (o.vertexColors ? 'v' : '') + (o.side === THREE.DoubleSide ? 'd' : '');
  return mat;
}
