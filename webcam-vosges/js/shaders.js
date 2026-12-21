// Shaders GLSL ES 3.0 de la scène.
// La caméra est fixe : le relief (G-buffer) et les horizons (ombres portées) sont calculés une seule fois,
// puis chaque image est éclairée selon la météo, la neige, le soleil, la lune, le brouillard…

export const MAT = {
  SKY: 0, GRASS: 1, FIR: 2, BEECH: 3, ROCK: 4, ROAD: 5, FIELD: 6, WALL: 7, ROOF1: 8, WATER: 9, WOOD: 10,
  WINDOW: 11, FLOOR: 12, VROAD: 13, VROOF: 14, VWALL: 15, CHIMNEY: 16, ROOF2: 17, POST: 18, ROAD2: 19, SHOULDER: 20, DOOR: 21,
};
const matDefs = Object.entries(MAT).map(([k, v]) => `#define M${k} ${v}`).join('\n');

export const VS = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0., 1.); }`;

const COMMON = `
precision highp float; precision highp int;
${matDefs}
#define CAMP vec3(0., 1080., 0.)
const float CURV = 1.0/(2.0*7.4e6);
uint hu(uint x){ x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
float h2(ivec2 p){ return float(hu(uint(p.x)*1597334677u ^ hu(uint(p.y) + 0x9E3779B9u)))*2.3283064e-10; }
float h2s(ivec2 p, uint s){ return float(hu((uint(p.x)*1597334677u ^ hu(uint(p.y) + 0x9E3779B9u)) + s*0x632BE5ABu))*2.3283064e-10; }
float h3(ivec3 p){ return float(hu(uint(p.x)*1597334677u ^ hu(uint(p.y)*3812015801u ^ hu(uint(p.z) + 0x9E3779B9u))))*2.3283064e-10; }
float vn(vec2 x){
  vec2 i = floor(x), f = x - i; vec2 u = f*f*(3. - 2.*f); ivec2 I = ivec2(i);
  float a = h2(I), b = h2(I + ivec2(1, 0)), c = h2(I + ivec2(0, 1)), d = h2(I + ivec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm(vec2 p, int o){
  float s = 0., a = 0.5, n = 0.;
  for(int i = 0; i < 8; i++){ if(i >= o) break; s += a*vn(p); n += a; p = mat2(1.6, -1.2, 1.2, 1.6)*p + vec2(3.1, 1.7); a *= 0.5; }
  return s/n;
}
float sst(float a, float b, float x){ float t = clamp((x - a)/(b - a), 0., 1.); return t*t*(3. - 2.*t); }
float hillH(vec2 p){
  float u = clamp(p.y/1750., 0., 1.);
  float h = 700. + 372.*pow(1. - u, 1.3);
  float q = (p.y - 380.)/650.;
  h += 60.*sst(-150., -1100., p.x)*exp(-q*q);
  h -= 45.*sst(150., 1300., p.x)*sst(0., 600., p.y);
  return h;
}
// altitude de la crête d'en face (ballons) selon x
float crestAt(float x){
  float n1 = fbm(vec2(x*0.00035 + 7.3, 1.3), 4);
  float crest = 915. + 190.*sst(0.3, 0.7, n1);
  float bal = vn(vec2(x/1100. + 3.3, 0.7));
  return crest + 70.*bal*bal*bal;
}
float bigH(vec2 p){
  float h = hillH(p);
  float crest = crestAt(p.x);
  float zc = 4300. + 900.*vn(vec2(p.x*0.0003 + 2.1, 4.2));
  float u = clamp((p.y - 2250.)/(zc - 2250.), 0., 1.);
  float prof = u*u*(3. - 2.*u);
  float bey = clamp((p.y - zc)/3000., 0., 1.);
  float opp = 700. + (crest - 700.)*prof - 140.*bey*bey;
  float g = vn(vec2(p.x/430., p.y/2100.));
  opp -= 115.*(1. - abs(2.*g - 1.))*prof*(1. - prof)*3.;
  float g2 = vn(vec2(p.x/190. + 7., p.y/900.));
  opp -= 35.*(1. - abs(2.*g2 - 1.))*prof*(1. - prof)*3.;
  float n2 = fbm(vec2(p.x*0.00017 + 1.7, 5.1), 4);
  float crest2 = 990. + 165.*sst(0.3, 0.7, n2);
  float z2 = 9800. + 1800.*vn(vec2(p.x*0.0002, 2.7));
  float u2 = clamp((p.y - 6200.)/(z2 - 6200.), 0., 1.);
  float far = 700. + (crest2 - 700.)*u2*u2*(3. - 2.*u2);
  float flo = 700. + 2.5*vn(p/350.);
  return max(max(h, opp), max(far, flo));
}
float detAmp(vec2 p, float h){ return 70.*(0.2 + clamp((h - 700.)/250., 0., 1.))*sst(220., 650., length(p)); }
float capH(float h){ return h > 1140. ? 1140. + (h - 1140.)*0.3 : h; }
float terrainLite(vec2 p){ float h = bigH(p); h += (fbm(p*0.0021, 3) - 0.5)*detAmp(p, h); return capH(h); }
float riverZ(float x){ return 2050. + 160.*sin(x*0.0008 + 0.4); }
float vroadZ(float x){ return 1830. + 140.*sin(x*0.0011 + 1.3); }
`;

// ---------------------------------------------------------------- G-BUFFER
export const GBUF_FS = `#version 300 es
${COMMON}
uniform vec2 uRes;
uniform vec3 uCamF, uCamR, uCamU;
uniform float uTanH, uTanV;
uniform vec4 uRoad[37];
uniform vec4 uCh1, uCh1b, uCh2, uCh2b;   // x,z,y,0 / hx,hz,wall,ridge
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;

float road1(vec2 p, out float ry, out float al){
  ry = 0.; al = 0.;
  if(p.x < -330. || p.x > 390. || p.y < 20. || p.y > 225.) return 1e4;
  float best = 1e4;
  for(int i = 0; i < 36; i++){
    vec2 a = uRoad[i].xy, b = uRoad[i + 1].xy, ab = b - a;
    float h = clamp(dot(p - a, ab)/dot(ab, ab), 0., 1.);
    float d = length(p - (a + ab*h));
    if(d < abs(best)){
      float cr = ab.x*(p.y - a.y) - ab.y*(p.x - a.x);
      best = cr > 0. ? d : -d;
      ry = mix(uRoad[i].z, uRoad[i + 1].z, h); al = mix(uRoad[i].w, uRoad[i + 1].w, h);
    }
  }
  return best;
}
float plat(vec2 p, float h, vec4 c, vec4 cb){
  vec2 d = abs(p - c.xy) - cb.xy - 1.5;
  float m = 1. - sst(0., 9., max(d.x, d.y));
  return mix(h, c.z, m);
}
float platClear(vec2 p){
  vec2 d1 = abs(p - uCh1.xy) - uCh1b.xy - 6.; vec2 d2 = abs(p - uCh2.xy) - uCh2b.xy - 6.;
  return sst(0., 6., max(d1.x, d1.y))*sst(0., 6., max(d2.x, d2.y));
}
// sol : relief + micro-relief + routes + plateformes. info = (bosse, latéral route, abscisse, id route)
float terrainFull(vec2 p, out vec4 info){
  float h = bigH(p);
  h += (fbm(p*0.0021, 6) - 0.5)*detAmp(p, h);
  h = capH(h);
  float near = 1. - sst(300., 900., length(p));
  float b = 0.;
  if(near > 0.){
    b = (vn(p/3.3) - 0.5)*0.55 + (vn(p/1.4 + 17.) - 0.5)*0.2 + (vn(p/9. + 3.) - 0.5)*0.6;
    float cw = sin(p.y*1.9 + 3.*vn(p/18.));
    b += 0.09*cw*sst(0.35, 0.8, vn(p/40.));
    h += b*near;
  }
  info = vec4(clamp(b*0.9 + 0.5, 0., 1.), 1e4, 0., 0.);
  float ry, al; float lat = road1(p, ry, al);
  if(abs(lat) < 14.){
    float fl = 1. - sst(3.9, 4.7, abs(lat)), emb = 1. - sst(4.7, 13., abs(lat));
    h = mix(h, ry - 0.022*abs(lat), max(fl, emb*emb*0.9));
    info.yzw = vec3(lat, al, 1.);
  }
  if(p.x > -800. && p.x < 800. && p.y > 240. && p.y < 360.){
    float z2 = 300. + 0.06*p.x + 18.*sin(p.x/85.);
    float dz2 = 0.06 + 18./85.*cos(p.x/85.);
    float lat2 = (p.y - z2)/sqrt(1. + dz2*dz2);
    if(abs(lat2) < 12.){
      float ry2 = hillH(vec2(p.x, z2)) - 1.;
      float fl = 1. - sst(3.3, 4.1, abs(lat2)), emb = 1. - sst(4.1, 11., abs(lat2));
      h = mix(h, ry2, max(fl, emb*emb*0.85));
      if(abs(lat2) < abs(info.y)) info.yzw = vec3(lat2, p.x, 2.);
    }
  }
  h = plat(p, h, uCh1, uCh1b);
  h = plat(p, h, uCh2, uCh2b);
  // rivière
  float rz = abs(p.y - riverZ(p.x));
  if(rz < 16.) h -= 1.6*(1. - sst(5., 12., rz));
  return h;
}
float forestMask(vec2 p, float h){
  float n = fbm(p*0.0011 + vec2(11.7, 3.3), 4);
  float f = sst(0.33, 0.40, n);
  f = max(f*sst(0.36, 0.44, n), f*sst(800., 950., h));
  vec2 q = (p - vec2(-10., 240.))/vec2(330., 380.);
  f *= sst(0.85, 1.15, length(q));
  f *= sst(712., 735., h);
  f *= 1. - sst(1105., 1135., h)*sst(0.45, 0.55, vn(p*0.0012 + 5.));
  // hautes chaumes : la crête d'en face est dégagée (pâturages sommitaux, comme sur les crêtes vosgiennes),
  // lisière irrégulière, quelques arbres isolés
  if(p.y > 2600.){
    float lim = crestAt(p.x) - 115. + 80.*(fbm(p*0.0016 + vec2(3.1, 8.7), 3) - 0.5);
    float ch = sst(lim - 14., lim + 10., h);
    float lone = step(0.95, vn(p*0.03));
    f *= 1. - ch*(1. - 0.6*lone);
  }
  return f;
}
float beechFrac(float alt){ return 0.55*sst(1050., 820., alt) + 0.1; }
float canopyH(vec2 p, float fm, float dist, float galt, out float frac, out float spec, out float rnd){
  frac = 0.; spec = 0.; rnd = 0.;
  if(fm < 0.02) return 0.;
  float bf = beechFrac(galt);
  float smoothC = fm*(19. + 5.*vn(p/9.));
  if(dist > 1800.){ frac = 0.8; spec = bf; rnd = vn(p/7.); return smoothC; }
  float cell = 6.;
  ivec2 gi = ivec2(floor(p/cell));
  float best = 0.;
  for(int j = -1; j <= 1; j++) for(int i = -1; i <= 1; i++){
    ivec2 c = gi + ivec2(i, j);
    float r1 = h2s(c, 1u), r2 = h2s(c, 2u), r3 = h2s(c, 3u), r4 = h2s(c, 4u);
    if(r3 > fm*1.15) continue;
    vec2 cp = (vec2(c) + 0.15 + 0.7*vec2(r1, r2))*cell;
    bool beech = r4 < bf && dist > 700.;
    float th = beech ? 15. + 9.*r1 : 17. + 14.*r2;
    float R = beech ? th*0.36 : th*0.235;
    vec2 dv = p - cp; float d = length(dv);
    if(d > R) continue;
    float y;
    if(beech){
      float q = d/R;
      y = th*(0.42 + 0.58*sqrt(max(0., 1. - q*q)))*(0.88 + 0.24*vn(dv*0.9 + vec2(r1*50.)));
    } else {
      float ang = atan(dv.y, dv.x);
      float Rn = R*(0.8 + 0.32*vn(vec2(ang*2.3 + r1*40., r2*30.)));
      if(d > Rn) continue;
      y = th*(1. - d/Rn);
      y -= 0.9*fract(y*0.72 + r1*5.)*(0.25 + 0.75*d/Rn);
    }
    if(y > best){ best = y; frac = y/th; spec = beech ? 1. : 0.; rnd = r1; }
  }
  float lod = sst(1100., 1800., dist);
  if(lod > 0.){ best = mix(best, smoothC, lod); if(best > 0.) frac = mix(frac, 0.8, lod); }
  return best;
}
float villageH(vec2 p, out float bid){
  bid = 0.;
  if(p.y < 1600. || p.y > 2300.) return 0.;
  vec2 vc = vec2(380., 1905.);
  vec2 dq = (p - vc)/vec2(330., 150.);
  float vm = exp(-dot(dq, dq));
  float hm = 0.16*sst(0.62, 0.74, vn(p*0.002 + 9.));
  float m = max(vm, hm);
  if(m < 0.04) return 0.;
  // église
  vec2 cq = p - (vc + vec2(25., 10.));
  if(length(cq) < 3.6){ bid = 0.999; return 30. + 16.*(1. - length(cq)/3.6); }
  vec2 cell = vec2(26., 22.);
  ivec2 gi = ivec2(floor(p/cell)); vec2 f = p/cell - vec2(gi);
  float r = h2s(gi, 7u);
  if(r > m*0.8) return 0.;
  float hx = 0.2 + 0.12*h2s(gi, 8u), hz = 0.2 + 0.1*h2s(gi, 9u);
  vec2 c = vec2(0.5) + (vec2(h2s(gi, 10u), h2s(gi, 11u)) - 0.5)*0.2;
  vec2 d = abs(f - c)/vec2(hx, hz);
  if(d.x > 1. || d.y > 1.) return 0.;
  bid = r/max(m, 0.01)*0.98;
  return 6.5 + 3.*h2s(gi, 12u) + 3.6*(1. - d.y);
}
float sceneH(vec2 xz, float py, float t, out int mat, out vec4 det, out float galt, out vec4 info){
  float g = terrainFull(xz, info);
  float curv = t*t*CURV;
  galt = g; mat = MGRASS; det = vec4(info.x, 0., 1., 0.);
  float tot = g;
  if(py - (g - curv) < 45.){
    float fm = forestMask(xz, g);
    if(info.w > 0.5) fm *= sst(6., 11., abs(info.y));
    fm *= platClear(xz);
    if(fm > 0.02){
      float fr, sp, rn; float c = canopyH(xz, fm, t, g, fr, sp, rn);
      if(c > 0.3){ tot = g + c; mat = sp > 0.5 ? MBEECH : MFIR; det = vec4(fr, rn, 0.35 + 0.65*fr, sp); }
      else if(fm > 0.35){ mat = MFLOOR; det = vec4(info.x, 0., 0.55, 0.); }
    }
    float bid; float vh = villageH(xz, bid);
    if(vh > 0. && g + vh > tot){ tot = g + vh; mat = MVROOF; det = vec4(bid, 0., 1., 0.); }
  }
  return tot - curv;
}
float sdBox(vec3 p, vec3 b){ vec3 q = abs(p) - b; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.); }
float sdBuilding(vec3 p, vec4 c, vec4 cb, float over, out int part){
  vec3 q = p - vec3(c.x, c.z, c.y);
  float wall = cb.z, ridge = cb.w;
  float body = sdBox(q - vec3(0., wall*0.5 - 1., 0.), vec3(cb.x, wall*0.5 + 1., cb.y));
  vec3 r = q - vec3(0., wall, 0.);
  float hw = cb.y + over, hl = cb.x + over*0.8;
  vec2 n = normalize(vec2(ridge, hw));
  float pl = dot(vec2(abs(r.z), r.y) - vec2(0., ridge), n);
  float roof = max(abs(pl + 0.2) - 0.2, max(abs(r.x) - hl, abs(r.z) - hw));
  float gable = max(max(pl + 0.35, -r.y - 0.1), max(abs(r.x) - cb.x, abs(r.z) - cb.y));
  float chim = sdBox(q - vec3(cb.x*0.45, wall + ridge*0.75, -cb.y*0.25), vec3(0.38, ridge*0.45 + 0.6, 0.38));
  float d = min(body, gable); part = 0;
  if(roof < d){ d = roof; part = 1; }
  if(chim < d){ d = chim; part = 2; }
  return d;
}
float sdPosts(vec3 p){
  float k = clamp(floor(p.x/3.3 + 0.5), -24., 20.);
  vec2 c = vec2(k*3.3, 64. + 0.1*k*3.3 + 1.2*sin(k*0.7));
  float by = hillH(c);
  vec3 q = p - vec3(c.x, by + 0.42, c.y);
  float lean = 0.04*sin(k*1.7);
  q.x -= q.y*lean;
  return sdBox(q, vec3(0.055, 0.8, 0.055));
}
float objects(vec3 p, out int mat, out int part){
  float d = 1e4; mat = 0; part = 0;
  int pt;
  if(abs(p.x - uCh1.x) < 30. && abs(p.z - uCh1.y) < 30. && p.y < uCh1.z + 25.){
    float e = sdBuilding(p, uCh1, uCh1b, 1.1, pt); if(e < d){ d = e; mat = 1; part = pt; }
  }
  if(abs(p.x - uCh2.x) < 40. && abs(p.z - uCh2.y) < 30. && p.y < uCh2.z + 30.){
    float e = sdBuilding(p, uCh2, uCh2b, 1.3, pt); if(e < d){ d = e; mat = 2; part = pt; }
  }
  if(p.z > 50. && p.z < 80. && abs(p.x) < 85. && p.y < 1075.){
    float e = sdPosts(p); if(e < d){ d = e; mat = 3; part = 0; }
  }
  return d;
}
vec2 pack16(float v){ v = clamp(v, 0., 1.)*65535.; float hi = floor(v/256.); return vec2(hi, v - hi*256.)/255.; }

void main(){
  vec2 ndc = gl_FragCoord.xy/uRes*2. - 1.;
  vec3 rd = normalize(uCamF + uCamR*ndc.x*uTanH + uCamU*ndc.y*uTanV);
  vec3 ro = CAMP;
  float t = 2., tp = 2.;
  bool hit = false; bool objHit = false;
  int mat; vec4 det; float galt; vec4 info;
  for(int i = 0; i < 1100; i++){
    vec3 p = ro + rd*t;
    if((p.y > 1200. && rd.y >= 0.) || t > 46000.) break;
    float gap = p.y - sceneH(p.xz, p.y, t, mat, det, galt, info);
    int om, op; float od = objects(p, om, op);
    float g = min(gap, od);
    if(g < 0.0015*t + 0.004){ hit = true; objHit = od < gap; break; }
    tp = t;
    float stp = od < gap ? od*0.9 : gap*(t < 600. ? 0.28 : 0.42);
    float near = p.y - galt;
    float cap = near < 48. ? max(2.2, 0.004*t) : 1e9;
    t += clamp(stp, 0.0011*t + 0.005, cap);
  }
  if(!hit){
    o0 = vec4(1., 1., 0., 0.); o1 = vec4(0.5, 1., 0.5, 0.); o2 = vec4(0.); return;
  }
  // affinage par dichotomie
  float a = tp, b = t;
  for(int k = 0; k < 10; k++){
    float m = 0.5*(a + b); vec3 p = ro + rd*m;
    float gap = p.y - sceneH(p.xz, p.y, m, mat, det, galt, info);
    int om, op; float od = objects(p, om, op);
    if(min(gap, od) < 0.) b = m; else a = m;
  }
  t = b;
  vec3 p = ro + rd*t;
  float hgt = sceneH(p.xz, p.y, t, mat, det, galt, info);
  int om, op; float od = objects(p, om, op);
  vec3 n;
  float hashv = 0.;
  if(od < p.y - hgt + 0.02 && od < 0.5){
    // normale par gradient de la SDF
    vec2 e = vec2(0.02, 0.);
    int m1, p1;
    n = normalize(vec3(objects(p + e.xyy, m1, p1) - objects(p - e.xyy, m1, p1),
                       objects(p + e.yxy, m1, p1) - objects(p - e.yxy, m1, p1),
                       objects(p + e.yyx, m1, p1) - objects(p - e.yyx, m1, p1)));
    vec4 c = om == 1 ? uCh1 : uCh2; vec4 cb = om == 1 ? uCh1b : uCh2b;
    vec3 q = p - vec3(c.x, c.z, c.y);
    det = vec4(fract(q.x*0.5), fract(q.y*0.5), 1., 0.);
    if(om == 3){ mat = MPOST; det = vec4(0., 0., 1., 0.); }
    else if(op == 1){ mat = om == 1 ? MROOF1 : MROOF2; det = vec4(q.x/cb.x*0.5 + 0.5, abs(q.z)/(cb.y + 1.2), 1., 0.); }
    else if(op == 2) mat = MCHIMNEY;
    else {
      // façades : soubassement maçonné, étage en bois, fenêtres
      bool front = abs(n.z) > 0.7; bool side = abs(n.x) > 0.7;
      float u = front ? q.x : q.z, v = q.y;
      mat = (om == 1) ? (v < 2.7 ? MWALL : MWOOD) : (v < cb.z - 0.3 ? MWALL : MWOOD);
      if(front || side){
        float span = front ? cb.x : cb.y;
        float colw = 2.7;
        float cu = u/colw; float fu = fract(cu + 0.5) - 0.5;
        int row = (v > 0.9 && v < 2.15) ? 0 : (v > 3.5 && v < 4.75) ? 1 : (om == 2 && v > 5.6 && v < 6.6) ? 2 : -1;
        if(abs(fu)*colw < 0.55 && abs(u) < span - 1.2 && row >= 0){
          mat = MWINDOW; hashv = max(0.002, h2s(ivec2(int(floor(cu + 0.5)) + om*31, row + (front ? 0 : 7)), 5u));
        }
        if(om == 2 && front && abs(q.x - 4.) < 1.9 && v < 3.6 && n.z < 0.){ mat = MDOOR; }
      }
    }
  } else {
    // normale du champ de hauteur (sol + arbres)
    float e = max(0.03, t*0.0011);
    int m1; vec4 d1; float g1; vec4 i1;
    float hx1 = sceneH(p.xz + vec2(e, 0.), p.y, t, m1, d1, g1, i1);
    float hx0 = sceneH(p.xz - vec2(e, 0.), p.y, t, m1, d1, g1, i1);
    float hz1 = sceneH(p.xz + vec2(0., e), p.y, t, m1, d1, g1, i1);
    float hz0 = sceneH(p.xz - vec2(0., e), p.y, t, m1, d1, g1, i1);
    n = normalize(vec3(hx0 - hx1, 2.*e, hz0 - hz1));
    sceneH(p.xz, p.y, t, mat, det, galt, info);
    if(mat == MGRASS || mat == MFLOOR){
      float lat = info.y;
      if(info.w > 0.5 && info.w < 1.5 && abs(lat) < 4.6){
        mat = abs(lat) < 3.55 ? MROAD : MSHOULDER;
        det = vec4((lat + 6.)/12., fract(info.z/64.), 1., 0.25);
      } else if(info.w > 1.5 && abs(lat) < 4.1){
        mat = abs(lat) < 3.2 ? MROAD2 : MSHOULDER;
        det = vec4((lat + 6.)/12., fract(info.z/64.), 1., 0.75);
      } else if(galt < 704. && abs(p.z - riverZ(p.x)) < 7.){ mat = MWATER; }
      else if(galt < 712. && abs(p.z - vroadZ(p.x)) < 3.6){ mat = MVROAD; det = vec4(fract(p.x/46.), 0., 1., 0.); }
      else if(galt < 748. && mat == MGRASS){
        mat = MFIELD;
        vec2 fq = mat2(0.94, 0.34, -0.34, 0.94)*p.xz;
        ivec2 fc = ivec2(floor(fq/vec2(70., 40.)));
        float fx = fract(fq.x/70.), fz = fract(fq.y/40.);
        det = vec4(h2s(fc, 21u), fract(fq.y/2.2), (fx < 0.03 || fz < 0.05) ? 0.4 : 1., 0.);
      }
      else if(n.y < 0.74 && mat == MGRASS && t > 300.) mat = MROCK;
    }
    if(mat == MVROOF){
      if(n.y < 0.55) mat = MVWALL;
      hashv = det.x;
    }
  }
  float ud = log(t/0.5)/log(1e5);
  o0 = vec4(pack16(ud), pack16((galt - 600.)/800.));
  o1 = vec4(n*0.5 + 0.5, float(mat)/255.);
  o2 = vec4(clamp(det.x, 0., 1.), clamp(det.y, 0., 1.), clamp(det.z, 0., 1.), hashv > 0. ? hashv : clamp(det.w, 0., 1.));
}`;

// ---------------------------------------------------------------- HORIZONS (ombres portées du relief)
export const HORIZON_FS = `#version 300 es
${COMMON}
uniform sampler2D uG0;
uniform vec2 uRes;            // résolution du G-buffer
uniform vec3 uCamF, uCamR, uCamU;
uniform float uTanH, uTanV, uHeading;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
float unpack16(vec2 v){ return (v.x*255.*256. + v.y*255.)/65535.; }
void main(){
  ivec2 ip = ivec2(gl_FragCoord.xy)*2;
  vec4 g = texelFetch(uG0, ip, 0);
  float ud = unpack16(g.xy);
  if(ud > 0.999){ o0 = vec4(0.); o1 = vec4(0.); return; }
  float t = 0.5*exp(ud*log(1e5));
  vec2 ndc = (vec2(ip) + 0.5)/uRes*2. - 1.;
  vec3 rd = normalize(uCamF + uCamR*ndc.x*uTanH + uCamU*ndc.y*uTanV);
  vec3 p = CAMP + rd*t;
  p.y += t*t*CURV + 0.6;
  float res[8];
  for(int k = 0; k < 8; k++){
    float az = radians(float(k)*45. - uHeading);
    vec2 dir = vec2(sin(az), cos(az));
    float best = -0.25;
    float s = 3.;
    for(int i = 0; i < 64; i++){
      vec2 q = p.xz + dir*s;
      float h = terrainLite(q) - s*s*CURV;
      float sn = (h - p.y)/sqrt(s*s + (h - p.y)*(h - p.y));
      best = max(best, sn);
      s *= 1.115;
      if(s > 9000.) break;
    }
    res[k] = clamp((best + 0.25)/0.9, 0., 1.);
  }
  o0 = vec4(res[0], res[1], res[2], res[3]);
  o1 = vec4(res[4], res[5], res[6], res[7]);
}`;

// ---------------------------------------------------------------- ÉCLAIRAGE / MÉTÉO (chaque image)
export const SHADE_FS = `#version 300 es
${COMMON}
uniform sampler2D uG0, uG1, uG2, uHz0, uHz1;
uniform vec2 uRes;
uniform vec3 uCamF, uCamR, uCamU;
uniform float uTanH, uTanV, uHeading;
uniform vec3 uSunDir, uSunCol, uMoonDir, uMoonCol, uZen, uHor, uAmb;
uniform float uSunAz, uMoonIll;
uniform float uCloud, uBase, uP, uTime, uVis, uFogTop, uFogDen, uExpo, uFlash, uLst, uWet, uGrain, uSeed;
uniform vec2 uWind;
uniform float uBD[10]; uniform float uBC[10]; uniform float uBT[10];
uniform vec4 uLoc;    // neige prairie (cm), âge neige (h), toit chalet (cm), toit ferme (cm)
uniform vec4 uLoc2;   // sapins (mm), givre, balcon/piquets (cm), facteur fonte
uniform vec4 uRA;     // route : neige cm, traces, tassée, gadoue
uniform vec4 uRB;     // route : eau, glace, sel, bourrelets
uniform vec4 uSeas;   // herbe verte, feuilles hêtres, couleur automne, herbe morte
uniform vec4 uLights; // fenêtres, éclairage public, village, 0
out vec4 frag;

float unpack16(vec2 v){ return (v.x*255.*256. + v.y*255.)/65535.; }
float bandF(float alt, out int i, out int j){ float f = clamp((alt - 700.)/50., 0., 9.); i = int(floor(f)); j = min(i + 1, 9); return f - float(i); }
float bandD(float alt){ int i, j; float f = bandF(alt, i, j); return mix(uBD[i], uBD[j], f); }
float bandC(float alt){ int i, j; float f = bandF(alt, i, j); return mix(uBC[i], uBC[j], f); }
float bandT(float alt){ int i, j; float f = bandF(alt, i, j); return mix(uBT[i], uBT[j], f); }

float cloudDens(vec2 xz, int oct){
  vec2 uv = (xz + uWind)*0.00042;
  // déformation du domaine : amas cotonneux plutôt que marbrures
  vec2 w = vec2(fbm(uv*0.6 + vec2(1.7, 9.2), 3), fbm(uv*0.6 + vec2(8.3, 2.8), 3)) - 0.5;
  float n = fbm(uv + w*1.3, oct);
  n = mix(n, 1. - abs(2.*n - 1.), 0.25);   // un peu de « bourgeonnement »
  float th = mix(0.74, 0.24, uCloud);
  return sst(th, th + 0.2, n);
}
float horizonSin(){
  ivec2 hp = ivec2(gl_FragCoord.xy*0.5);
  vec4 a = texelFetch(uHz0, hp, 0), b = texelFetch(uHz1, hp, 0);
  float hz[8] = float[8](a.x, a.y, a.z, a.w, b.x, b.y, b.z, b.w);
  float f = mod(degrees(uSunAz), 360.)/45.;
  int i0 = int(floor(f)) % 8, i1 = (i0 + 1) % 8;
  float v = mix(hz[i0], hz[i1], fract(f));
  return v*0.9 - 0.25;
}
vec3 skyCol(vec3 rd){
  float mu = dot(rd, uSunDir);
  float y = max(rd.y, 0.);
  vec3 c = mix(uHor, uZen, pow(y, 0.55));
  float m = max(mu, 0.);
  c += uSunCol*(0.10*pow(m, 4.)*(1. - 0.6*y) + 0.30*pow(m, 40.) + 0.9*pow(m, 400.));
  c += uSunCol*28.*sst(0.99989, 0.99994, mu)*(1. - uCloud*0.95);
  return c;
}
vec3 stars(vec3 rd){
  float az = radians(uHeading) + atan(rd.x, rd.z);
  float el = asin(clamp(rd.y, -1., 1.));
  float lat = 0.8386;
  float dec = asin(sin(el)*sin(lat) + cos(el)*cos(lat)*cos(az));
  float ha = atan(-sin(az)*cos(el), cos(lat)*sin(el) - sin(lat)*cos(el)*cos(az));
  float ra = uLst - ha;
  vec3 v = vec3(cos(dec)*cos(ra), cos(dec)*sin(ra), sin(dec));
  vec3 g = v*150.; ivec3 gi = ivec3(floor(g)); vec3 f = fract(g);
  float h = h3(gi);
  if(h < 0.994) return vec3(0.);
  vec3 sp = vec3(h3(gi + 7), h3(gi + 13), h3(gi + 29))*0.6 + 0.2;
  float d = length(f - sp);
  float b = (h - 0.994)/0.006; b = b*b*b;
  vec3 tint = mix(vec3(1., 0.85, 0.7), vec3(0.75, 0.85, 1.), h3(gi + 3));
  return tint*(0.15 + 3.*b)*exp(-d*d*90.);
}
vec4 cloudLayer(vec3 rd){
  if(rd.y <= 0.002) return vec4(0.);
  float alt = max(uBase, 1160.) + 300.;
  float tt = (alt - 1080.)/max(rd.y, 0.012);
  vec2 xz = rd.xz*tt;
  float lod = sst(0.02, 0.15, rd.y);
  float d = cloudDens(xz, lod > 0.3 ? 6 : 4);
  vec2 toSun = uSunDir.xz/max(uSunDir.y, 0.06);
  float d2 = cloudDens(xz + normalize(toSun + 1e-4)*min(length(toSun), 8.)*90., 4);
  float lightThrough = clamp(1. - 0.85*d2, 0.2, 1.);
  float darkP = clamp(uP/4., 0., 1.);
  vec3 lit = uSunCol*lightThrough*0.62*max(sst(-0.05, 0.15, uSunDir.y), 0.) + uAmb*0.95;
  vec3 base = uAmb*(0.62 - 0.25*darkP);
  vec3 col = mix(lit, base, clamp(d*0.75 + uCloud*0.3, 0., 1.));
  float mu = max(dot(rd, uSunDir), 0.);
  col += uSunCol*pow(mu, 10.)*(1. - d)*d*1.6;
  float fade = sst(0., 0.08, rd.y);
  return vec4(col, d*fade);
}
vec3 overcast(vec3 rd, out float a){
  a = sst(0.72, 0.97, uCloud);
  if(a <= 0.) return vec3(0.);
  float tt = (max(uBase, 1120.) + 200. - 1080.)/max(rd.y, 0.02);
  vec2 xz = rd.xz*tt + uWind*0.6;
  float n = fbm(xz*0.0007, 5);
  float darkP = clamp(uP/3.5, 0., 1.);
  vec3 c = uAmb*(0.78 + 0.35*(n - 0.5) - 0.30*darkP);
  c += uSunCol*0.06*pow(max(dot(rd, uSunDir), 0.), 3.)*(1. - darkP);
  return c;
}
vec3 aces(vec3 x){ return clamp((x*(2.51*x + 0.03))/(x*(2.43*x + 0.59) + 0.14), 0., 1.); }

void main(){
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 g0 = texelFetch(uG0, ip, 0), g1 = texelFetch(uG1, ip, 0), g2 = texelFetch(uG2, ip, 0);
  vec2 ndc = gl_FragCoord.xy/uRes*2. - 1.;
  vec3 rd = normalize(uCamF + uCamR*ndc.x*uTanH + uCamU*ndc.y*uTanV);
  float ud = unpack16(g0.xy);
  bool isSky = ud > 0.999;
  float t = isSky ? 1e6 : 0.5*exp(ud*log(1e5));
  vec3 p = CAMP + rd*t;
  int mat = int(g1.w*255. + 0.5);
  vec3 n = normalize(g1.xyz*2. - 1.);
  float galt = unpack16(g0.zw)*800. + 600.;
  vec3 hazeCol = mix(uHor, uAmb*1.1, 0.45) + uSunCol*0.18*pow(max(dot(rd, uSunDir), 0.), 6.);
  vec3 col;
  if(isSky){
    col = skyCol(rd);
    float night = sst(0.05, -0.18, uSunDir.y);
    // lune
    if(uMoonDir.y > -0.02){
      float mm = dot(rd, uMoonDir);
      col += uMoonCol*(30.*sst(0.99993, 0.99996, mm)*(0.25 + 0.75*uMoonIll) + 0.25*pow(max(mm, 0.), 200.));
    }
    col += stars(rd)*night*(1. - uCloud)*sst(-0.02, 0.15, rd.y);
    // cirrus
    if(uCloud > 0.12 && uCloud < 0.85 && rd.y > 0.){
      vec2 xz = rd.xz*(7000./max(rd.y, 0.03));
      float c = fbm(vec2(xz.x*0.0002, xz.y*0.0011) + uWind*0.00002, 5);
      float a = sst(0.55, 0.8, c)*0.35*sst(0., 0.1, rd.y)*sst(0.85, 0.5, uCloud);
      col = mix(col, uAmb*1.1 + uSunCol*0.45, a);
    }
    vec4 cl = cloudLayer(rd);
    col = mix(col, cl.rgb, cl.a);
    float oa; vec3 oc = overcast(rd, oa);
    col = mix(col, oc, oa);
    // brume à l'horizon
    float hz = exp(-max(rd.y, 0.)*mix(60., 14., clamp(uP, 0., 1.)));
    col = mix(col, hazeCol, hz*0.65);
    col += uFlash*vec3(0.7, 0.75, 1.)*(0.6 + 0.4*sst(0., 0.3, rd.y));
  } else {
    // ---------- surface ----------
    vec3 sun = uSunCol;
    float sh = 1.;
    if(uSunDir.y > -0.03){
      float hs = horizonSin();
      sh = sst(hs - 0.012, hs + 0.012, uSunDir.y);
      if(uSunDir.y > 0.01){
        float tc = (max(uBase, 1160.) + 300. - p.y)/uSunDir.y;
        float cd = cloudDens(p.xz + uSunDir.xz*tc, 4);
        sh *= 1. - 0.82*cd;
      }
      sh *= 1. - 0.75*sst(0.75, 0.98, uCloud);
    } else sh = 0.;
    float d1 = g2.x, d2 = g2.y, ao = g2.z, hsh = g2.w;
    float alt = p.y;
    float T = bandT(alt);
    float nearW = 1. - sst(140., 450., t);
    float depth = mix(bandD(alt + (fbm(p.xz*0.003, 3) - 0.5)*70.), uLoc.x, nearW);
    float load = mix(bandC(alt), uLoc2.x, nearW);
    float age = uLoc.y;
    vec3 snowA = mix(vec3(0.78, 0.79, 0.82), vec3(0.93, 0.95, 0.98), exp(-age/70.));
    if(T > 0.3) snowA *= 0.94;
    float wetS = uWet*sst(-0.5, 1.5, T);
    vec3 alb = vec3(0.2);
    float snow = 0., spec = 0., rough = 1.;
    vec3 emis = vec3(0.);
    // bruit d'enneigement selon la distance (évite le crénelage)
    float nz = mix(fbm(p.xz*0.09, 3), fbm(p.xz*0.004, 3), sst(150., 900., t));
    float sa = radians(180. - uHeading);
    float south = dot(normalize(n.xz + 1e-4), vec2(sin(sa), cos(sa)))*(1. - n.y);
    float meltF = uLoc2.w;
    float effD = depth*(0.55 + 0.9*nz) - south*min(depth, 20.)*0.9*meltF;
    if(mat == MGRASS || mat == MFLOOR || mat == MSHOULDER){
      vec3 green = vec3(0.11, 0.20, 0.06), dry = vec3(0.20, 0.20, 0.11), dead = vec3(0.135, 0.135, 0.08);
      alb = mix(dry, green, uSeas.x);
      alb = mix(alb, dead, uSeas.w);
      alb *= 0.75 + 0.35*vn(p.xz*0.35) + 0.25*vn(p.xz*3.1) + (d1 - 0.5)*0.4;
      alb = mix(alb, alb*vec3(1.25, 1.1, 0.8), 0.5*vn(p.xz*0.05));
      if(mat == MFLOOR){ alb = mix(vec3(0.07, 0.06, 0.05), alb*0.6, 0.4); effD = depth*0.6*(0.6 + 0.8*nz); }
      float bumpT = (d1 - 0.5)*7.5;
      // les creux gardent plus de neige que les bosses… mais seulement s'il y a de la neige !
      float dk = sst(0.2, 2.5, depth);
      snow = sst(1.5, 5., effD - bumpT*dk + (vn(p.xz*1.7) - 0.5)*2.*dk)*dk;
      if(mat == MSHOULDER){ snow = max(snow, sst(1., 12., uRB.w)*0.95); alb = vec3(0.24, 0.23, 0.21); }
      if(t > 500.) snow = sst(1., 4.5, effD);
    } else if(mat == MFIR || mat == MBEECH){
      bool beech = mat == MBEECH;
      if(t > 1300.) beech = false;
      float up = sst(0.2, 0.85, n.y);
      float rnd = d2;
      if(beech){
        vec3 leaf = mix(vec3(0.10, 0.21, 0.05), vec3(0.50, 0.24, 0.05), uSeas.z);
        leaf = mix(leaf, vec3(0.45, 0.33, 0.12), uSeas.z*uSeas.z*0.5);
        vec3 bare = vec3(0.21, 0.17, 0.15);
        alb = mix(bare, leaf, uSeas.y)*(0.75 + 0.5*rnd);
        snow = sst(0.2, 1., load/6.*up*(0.5 + 0.6*d1) + (rnd - 0.5)*0.3)*(1. - 0.4*uSeas.y);
        float ground = sst(1.5, 6., effD)*(1. - uSeas.y)*0.55*(1. - d1);
        snow = max(snow, ground);
      } else {
        alb = mix(vec3(0.035, 0.07, 0.045), vec3(0.06, 0.10, 0.06), rnd)*(0.85 + 0.3*vn(p.xz*0.8));
        snow = sst(0.12, 0.95, load/5.5*(0.35 + 0.8*up)*(0.55 + 0.6*d1) + (vn(p.xz*1.3 + p.y) - 0.5)*0.35);
        if(t > 1300.){
          vec3 bl = mix(mix(vec3(0.20, 0.16, 0.14), mix(vec3(0.10, 0.20, 0.05), vec3(0.45, 0.22, 0.06), uSeas.z), uSeas.y), alb, 0.);
          float bm = hsh*sst(0.4, 0.9, vn(p.xz*0.004))*1.2;
          alb = mix(alb, bl, clamp(bm, 0., 0.85))*(0.8 + 0.4*vn(p.xz*0.02));
        }
      }
      float rime = sst(0., 3., uLoc2.y)*(nearW > 0.5 ? 1. : sst(uBase - 40., uBase + 40., alt))*0.75;
      snow = max(snow, rime*(0.6 + 0.4*d1));
      if(t > 1500.){ snow = sst(0.1, 1.4, load/5.)*0.8*(0.7 + 0.3*vn(p.xz*0.35)); }
      ao *= 0.9;
    } else if(mat == MROCK){
      alb = vec3(0.30, 0.29, 0.28)*(0.8 + 0.4*vn(p.xz*0.05));
      snow = sst(3., 12., effD)*sst(0.45, 0.75, n.y);
    } else if(mat == MFIELD){
      float k = d1;
      vec3 meadow = mix(vec3(0.19, 0.19, 0.11), vec3(0.11, 0.21, 0.06), uSeas.x);
      vec3 cut = mix(vec3(0.20, 0.19, 0.11), vec3(0.24, 0.27, 0.10), uSeas.x);
      // hiver : prairies rases vert olive / brun, pas de jaune
      meadow = mix(meadow, vec3(0.13, 0.14, 0.08), uSeas.w)*(0.85 + 0.3*k);
      cut = mix(cut, vec3(0.15, 0.14, 0.09), uSeas.w);
      alb = k < 0.08 ? vec3(0.18, 0.14, 0.10) : k < 0.3 ? cut : meadow;
      alb = mix(alb, vec3(0.10, 0.15, 0.06), (1. - ao)*0.8);
      snow = sst(0.8, 3.5, effD);
      ao = 1.;
    } else if(mat == MWATER){
      alb = vec3(0.03, 0.04, 0.045); spec = 0.6; rough = 0.2;
      snow = 0.;
    } else if(mat == MROAD || mat == MROAD2){
      float lat = d1*12. - 6.;
      float along = d2*64.;
      bool r2 = mat == MROAD2;
      float lane = lat > 0. ? 1. : -1.;
      float lc = lat - lane*1.65;
      float mea = (vn(vec2(along*0.25, lane*3.)) - 0.5)*0.25;
      float wheel = 1. - sst(0.17, 0.4, abs(abs(lc + mea) - 0.8));
      vec3 asph = vec3(0.13, 0.13, 0.135)*(0.85 + 0.3*vn(p.xz*2.));
      float salty = sst(0.15, 0.6, uRB.z)*sst(0.3, 0.05, uRB.x);
      asph = mix(asph, vec3(0.42, 0.41, 0.40), salty*0.6*(0.6 + 0.4*vn(p.xz*3.)));
      float wet = clamp(uRB.x/0.6 + uWet*0.8, 0., 1.);
      asph *= 1. - 0.5*wet;
      // ligne blanche (visible quand la route est dégagée)
      float lineC = (1. - sst(0.06, 0.1, abs(lat)))*step(0.45, fract(along/12.))*(r2 ? 0. : 1.);
      asph = mix(asph, vec3(0.6), lineC*0.8);
      float sd = uRA.x + (vn(vec2(along*0.35, lat*1.5)) - 0.5)*0.7;
      float sc = sst(0.15, 1.8, sd);
      float expo = wheel*uRA.y*(0.75 + 0.25*vn(vec2(along*0.6, lat*4.)));
      vec3 sn = snowA*0.95;
      vec3 packedC = vec3(0.50, 0.51, 0.53);
      vec3 slushC = vec3(0.36, 0.34, 0.31);
      alb = asph;
      float slush = sst(0.1, 2., uRA.w)*(0.5 + 0.5*wheel);
      alb = mix(alb, slushC, slush*0.85);
      alb = mix(alb, sn, sc*(1. - expo*0.92));
      alb = mix(alb, packedC, wheel*uRA.z*sc*(1. - expo*0.6)*0.8);
      // bourrelets de neige laissés par la déneigeuse
      float bank = sst(2.8, 3.6, abs(lat))*sst(1., 10., uRB.w);
      alb = mix(alb, snowA*0.9, bank);
      spec = wet*0.55 + uRB.y*0.5 + wheel*uRA.z*0.2*sc;
      rough = mix(0.6, 0.12, max(wet, uRB.y));
      snow = 0.;
      if(r2){ alb = mix(alb, snowA, sst(1., 6., effD)*0.0); }
    } else if(mat == MVROAD){
      alb = vec3(0.12)*(1. - 0.4*uWet);
      snow = sst(2., 8., effD)*0.7;
      // lampadaires
      float lamp = 1. - sst(0.0, 0.035, abs(d1 - 0.5));
      emis += vec3(1., 0.62, 0.25)*lamp*uLights.y*3.;
    } else if(mat == MWALL){
      alb = vec3(0.70, 0.67, 0.60)*(0.9 + 0.1*vn(p.xz*3. + p.y));
    } else if(mat == MWOOD || mat == MDOOR){
      alb = mat == MDOOR ? vec3(0.17, 0.10, 0.06) : vec3(0.26, 0.15, 0.08)*(0.85 + 0.15*sin(p.y*20.));
      if(n.y > 0.6) snow = sst(1., 4., uLoc2.z);
    } else if(mat == MWINDOW){
      alb = vec3(0.05, 0.06, 0.07); spec = 0.4; rough = 0.1;
      float on = step(0.45, hsh);
      emis += vec3(1., 0.72, 0.38)*on*uLights.x*2.2;
    } else if(mat == MROOF1 || mat == MROOF2){
      bool farm = mat == MROOF2;
      alb = farm ? vec3(0.36, 0.17, 0.11)*(0.85 + 0.2*step(0.5, fract(p.x*2.2))) : vec3(0.16, 0.16, 0.17)*(0.9 + 0.15*step(0.5, fract(p.x*1.3)));
      float rd_ = farm ? uLoc.w : uLoc.z;
      // fonte en bandes au-dessus des chevrons (pertes de chaleur), puis au bord
      float stripes = 0.5 + 0.5*sin(p.x*3.4);
      float eave = sst(0.75, 0.98, d2);
      float effR = rd_*(1. - 0.35*stripes*meltF - 0.4*eave*meltF) + (vn(p.xz*1.1) - 0.5)*1.5;
      snow = sst(0.4, 2.5, effR)*sst(0.2, 0.5, n.y);
    } else if(mat == MCHIMNEY){
      alb = vec3(0.45, 0.43, 0.40);
      if(n.y > 0.7) snow = sst(1., 4., uLoc.z);
    } else if(mat == MPOST){
      alb = vec3(0.30, 0.24, 0.17);
      if(n.y > 0.7) snow = sst(0.5, 3., uLoc2.z);
    } else if(mat == MVROOF || mat == MVWALL){
      bool roof = mat == MVROOF;
      float id = hsh;
      float v1 = fract(id*7.3), v2 = fract(id*13.7);
      alb = roof ? mix(vec3(0.34, 0.15, 0.10), vec3(0.20, 0.19, 0.19), step(0.65, v1))*(0.8 + 0.3*v2)
                 : mix(mix(vec3(0.50, 0.47, 0.41), vec3(0.50, 0.42, 0.31), step(0.6, v2)), vec3(0.36, 0.26, 0.18), step(0.8, v1));
      if(id > 0.995) alb = roof ? vec3(0.25, 0.25, 0.27) : vec3(0.66, 0.63, 0.58);
      if(roof) snow = sst(1., 5., bandD(700.)*0.85)*(0.75 + 0.25*v2);
      else {
        // fenêtres : à 2 km, une fenêtre fait moins d'un pixel → lumière moyenne faible et éparse
        float w = step(0.8, h2s(ivec2(floor(p.x/4.), floor(p.y/3.)), uint(id*1000.)));
        emis += vec3(1., 0.68, 0.34)*w*uLights.z*0.06;
      }
    }
    snow = clamp(snow, 0., 1.);
    alb = mix(alb, snowA*(1. - 0.12*wetS), snow);
    // éclairage
    float ndl = max(dot(n, uSunDir), 0.);
    vec3 amb = uAmb*(0.6 + 0.4*n.y)*ao;
    vec3 moon = uMoonCol*max(dot(n, uMoonDir), 0.)*sst(-0.02, 0.1, uMoonDir.y)*(1. - uCloud*0.85);
    vec3 light = sun*ndl*sh + amb + moon + uFlash*vec3(0.6, 0.65, 0.8);
    col = alb*light + emis;
    // reflets (route mouillée, eau, glace)
    if(spec > 0.){
      vec3 rr = reflect(rd, n);
      vec3 env = mix(uHor, uZen, max(rr.y, 0.))*0.9;
      float fres = 0.04 + 0.96*pow(1. - max(dot(-rd, n), 0.), 5.);
      col += env*spec*fres*1.6;
      col += sun*sh*spec*pow(max(dot(rr, uSunDir), 0.), mix(30., 400., 1. - rough))*3.;
    }
    // scintillement de la neige au soleil
    if(snow > 0.5 && t < 120.){
      float gl = step(0.9965, h2(ivec2(gl_FragCoord.xy) + ivec2(int(uSeed*0.), 0)));
      col += sun*sh*ndl*gl*1.5*snow;
    }
  }
  // ---------- brume, nuages bas et mer de nuages ----------
  float tv = min(t, 60000.);
  float fogA = 1. - exp(-tv*3./uVis);
  if(isSky){
    // le ciel se fond dans la brume quand la visibilité baisse (chute de neige, pluie forte) :
    // distance virtuelle jusqu'à la base des nuages le long du rayon
    float dSky = min(60000., max(uBase - 1080., 150.)/max(rd.y, 0.012));
    fogA = (1. - exp(-dSky*3./uVis))*sst(12000., 2500., uVis);
  }
  col = mix(col, hazeCol, fogA);
  // dans les nuages (plafond bas sur les reliefs)
  float inCl = 0.;
  if(uBase < 1080.) inCl = rd.y >= 0. ? tv : min(tv, (1080. - uBase)/(-rd.y));
  else if(!isSky && p.y > uBase) inCl = min(tv, (p.y - uBase)/max(rd.y, 0.004));
  vec3 cloudFog = uAmb*0.95 + uSunCol*0.12*max(uSunDir.y, 0.);
  col = mix(col, cloudFog, (1. - exp(-inCl/140.))*(1. - 0.95*fogA));
  // brouillard de vallée / mer de nuages
  if(uFogTop > 0.){
    if(1080. > uFogTop + 2. && rd.y < 0.){
      float tf = (1080. - uFogTop)/(-rd.y);
      if(tf < t){
        vec3 fp = CAMP + rd*tf;
        float tex = fbm(fp.xz*0.0035 + uWind*0.00025, 5);
        float tex2 = fbm(fp.xz*0.02 + uWind*0.0006, 3);
        vec3 fogLit = uAmb*0.92 + uSunCol*0.6*max(uSunDir.y + 0.08, 0.)*(0.75 + 0.5*tex);
        // relief de la surface de la mer de nuages : dômes éclairés, creux plus sombres
        fogLit *= 0.80 + 0.32*tex + 0.12*(tex2 - 0.5);
        fogLit = mix(fogLit, hazeCol, 1. - exp(-tf*3./uVis));
        float thick = uFogDen*(0.55 + 0.9*tex) + (tex2 - 0.5)*0.25;
        float a = (1. - exp(-(t - tf)*0.012*max(thick, 0.)))*sst(0.05, 0.4, thick);
        // sommet de la nappe diffus là où elle lèche la forêt ou les pentes
        a *= sst(-4., 30. + 40.*tex2, uFogTop - p.y);
        col = mix(col, fogLit, clamp(a, 0., 1.));
      }
    } else if(1080. <= uFogTop + 2.){
      vec3 fc = uAmb*0.95;
      col = mix(col, fc, 1. - exp(-tv/(110. + 400.*(1. - uFogDen))));
    }
  }
  // ---------- caméra ----------
  col *= uExpo;
  col = aces(col);
  col = pow(col, vec3(1./2.2));
  float gn = h2(ip + ivec2(int(uSeed*997.) % 4096, int(uSeed*311.) % 4096)) - 0.5;
  col += gn*uGrain;
  vec2 vq = gl_FragCoord.xy/uRes - 0.5;
  col *= 1. - 0.28*dot(vq, vq);
  frag = vec4(col, 1.);
}`;

// ---------------------------------------------------------------- SPRITES (sapins proches, véhicules)
export const SPRITE_VS = `#version 300 es
in vec2 aPos;
uniform vec4 uRect;   // x, y (haut-gauche, px), w, h
uniform vec4 uUV;     // u0, v0, u1, v1
uniform vec2 uRes;
uniform float uSway;
out vec2 vUV; out float vY;
void main(){
  vec2 q = aPos*0.5 + 0.5;               // 0..1 (bas → haut)
  vec2 px = vec2(uRect.x + q.x*uRect.z + uSway*q.y*q.y*uRect.w, uRect.y + (1. - q.y)*uRect.w);
  vUV = vec2(mix(uUV.x, uUV.z, q.x), mix(uUV.w, uUV.y, q.y));
  vY = q.y;
  gl_Position = vec4(px.x/uRes.x*2. - 1., 1. - px.y/uRes.y*2., 0., 1.);
}`;
export const SPRITE_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex, uSnowTex, uG0;
uniform float uDist, uLoad, uFog, uExpo, uWetS, uNoSnow, uEmis;
uniform vec3 uLight, uFogCol, uSnowCol;
in vec2 vUV; in float vY;
out vec4 frag;
float unpack16(vec2 v){ return (v.x*255.*256. + v.y*255.)/65535.; }
vec3 aces(vec3 x){ return clamp((x*(2.51*x + 0.03))/(x*(2.43*x + 0.59) + 0.14), 0., 1.); }
void main(){
  // test de profondeur contre la scène
  float ud = unpack16(texelFetch(uG0, ivec2(gl_FragCoord.xy), 0).xy);
  float sd = ud > 0.999 ? 1e6 : 0.5*exp(ud*log(1e5));
  if(sd < uDist - 1.2) discard;
  vec4 c = texture(uTex, vUV);
  vec4 s = uNoSnow > 0.5 ? vec4(0.) : texture(uSnowTex, vUV);
  float th = s.r;
  float sa = s.a*sst2(th - 0.04, th + 0.02, uLoad);
  // dessus des coussins de neige plus lumineux
  vec3 sc = uSnowCol*(0.85 + 0.25*s.g);
  vec3 lin = pow(c.rgb, vec3(2.2))*uLight;
  vec3 slin = sc*uLight;
  float a = max(c.a, sa);
  if(a < 0.01) discard;
  vec3 col = (lin*c.a*(1. - sa) + slin*sa)/max(a, 1e-3);
  col += pow(c.rgb, vec3(2.2))*uEmis*c.a;
  col = mix(col, uFogCol, uFog);
  col *= uExpo;
  col = pow(aces(col), vec3(1./2.2));
  frag = vec4(col*a, a);
}`.replace('float unpack16', 'float sst2(float a,float b,float x){float t=clamp((x-a)/(b-a),0.,1.);return t*t*(3.-2.*t);}\nfloat unpack16');
