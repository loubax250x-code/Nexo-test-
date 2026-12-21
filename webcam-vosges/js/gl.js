// Rendu WebGL2 : G-buffer (une fois), horizons (une fois), puis éclairage + sprites à chaque image.
import { VS, GBUF_FS, HORIZON_FS, SHADE_FS, SPRITE_VS, SPRITE_FS } from './shaders.js';
import { CAM, ROAD, CHALET, FARM, camBasis } from './scene.js';

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    const lines = src.split('\n').map((l, i) => `${i + 1}: ${l}`);
    const m = /ERROR: \d+:(\d+)/.exec(log || '');
    const ctx = m ? lines.slice(Math.max(0, +m[1] - 4), +m[1] + 2).join('\n') : '';
    throw new Error('Shader : ' + log + '\n' + ctx);
  }
  return s;
}
function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Link : ' + gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    const name = info.name.replace(/\[0\]$/, '');
    u[name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}
function tex(gl, w, h, filter = gl.NEAREST) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
function fbo(gl, texs) {
  const f = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, f);
  texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
  gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('FBO incomplet ' + st);
  return f;
}

export class Renderer {
  constructor(canvas, W, H) {
    this.W = W; this.H = H;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 indisponible');
    this.gl = gl;
    canvas.width = W; canvas.height = H;
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.pG = program(gl, VS, GBUF_FS);
    this.pH = program(gl, VS, HORIZON_FS);
    this.pS = program(gl, VS, SHADE_FS);
    this.pSp = program(gl, SPRITE_VS, SPRITE_FS);
    this.g = [tex(gl, W, H), tex(gl, W, H), tex(gl, W, H)];
    this.gF = fbo(gl, this.g);
    this.hz = [tex(gl, W / 2, H / 2), tex(gl, W / 2, H / 2)];
    this.hF = fbo(gl, this.hz);
    this.B = camBasis();
    this.sprites = new Map();
    this.ready = false;
  }
  _cam(u) {
    const gl = this.gl, B = this.B;
    gl.uniform3fv(u.uCamF, B.f); gl.uniform3fv(u.uCamR, B.r); gl.uniform3fv(u.uCamU, B.u);
    gl.uniform1f(u.uTanH, B.tanH); gl.uniform1f(u.uTanV, B.tanV);
    if (u.uHeading) gl.uniform1f(u.uHeading, CAM.heading);
  }
  // pré-calcul progressif (par bandes) pour ne pas bloquer le GPU
  *precompute() {
    const gl = this.gl, W = this.W, H = this.H;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gF);
    gl.viewport(0, 0, W, H);
    gl.useProgram(this.pG.p);
    const u = this.pG.u;
    gl.uniform2f(u.uRes, W, H);
    this._cam(u);
    gl.uniform4fv(u.uRoad, new Float32Array(ROAD.flat()));
    gl.uniform4f(u.uCh1, CHALET.x, CHALET.z, CHALET.y, 0); gl.uniform4f(u.uCh1b, CHALET.hx, CHALET.hz, CHALET.wall, CHALET.ridge);
    gl.uniform4f(u.uCh2, FARM.x, FARM.z, FARM.y, 0); gl.uniform4f(u.uCh2b, FARM.hx, FARM.hz, FARM.wall, FARM.ridge);
    gl.enable(gl.SCISSOR_TEST);
    const strip = Math.max(8, Math.round(H / 24));
    for (let y = 0; y < H; y += strip) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.gF);
      gl.useProgram(this.pG.p);
      gl.scissor(0, y, W, strip);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.finish();
      yield 0.75 * Math.min(1, (y + strip) / H);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hF);
    gl.viewport(0, 0, W / 2, H / 2);
    gl.useProgram(this.pH.p);
    const uh = this.pH.u;
    gl.uniform2f(uh.uRes, W, H);
    this._cam(uh);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.g[0]); gl.uniform1i(uh.uG0, 0);
    const hs = Math.max(8, Math.round(H / 2 / 12));
    for (let y = 0; y < H / 2; y += hs) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.hF);
      gl.useProgram(this.pH.p);
      gl.scissor(0, y, W / 2, hs);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.finish();
      yield 0.75 + 0.25 * Math.min(1, (y + hs) / (H / 2));
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.ready = true;
  }
  // lecture de la distance de la scène en un pixel (pour masquer les éléments 2D derrière le relief)
  readDepths() {
    const gl = this.gl, W = this.W, H = this.H;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gF);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    const px = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const d = new Float32Array(W * H);
    const L = Math.log(1e5);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = ((H - 1 - y) * W + x) * 4;
      const u = (px[i] * 256 + px[i + 1]) / 65535;
      d[y * W + x] = u > 0.999 ? 1e6 : 0.5 * Math.exp(u * L);
    }
    this.depth = d;
    return d;
  }
  shade(U) {
    const gl = this.gl, u = this.pS.u;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.W, this.H);
    gl.disable(gl.BLEND);
    gl.useProgram(this.pS.p);
    gl.uniform2f(u.uRes, this.W, this.H);
    this._cam(u);
    const units = ['uG0', 'uG1', 'uG2', 'uHz0', 'uHz1'];
    const texs = [...this.g, ...this.hz];
    units.forEach((n, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, texs[i]); gl.uniform1i(u[n], i); });
    for (const k in U) {
      const v = U[k], loc = u[k];
      if (loc === undefined || loc === null) continue;
      if (typeof v === 'number') gl.uniform1f(loc, v);
      else if (v.arr) gl.uniform1fv(loc, v.arr);
      else if (v.length === 2) gl.uniform2fv(loc, v);
      else if (v.length === 3) gl.uniform3fv(loc, v);
      else if (v.length === 4) gl.uniform4fv(loc, v);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  // texture de sprite (couleur + masque de neige)
  addSprite(key, colorCanvas, snowCanvas) {
    const gl = this.gl;
    const mk = c => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.sprites.set(key, { c: mk(colorCanvas), s: snowCanvas ? mk(snowCanvas) : null, w: colorCanvas.width, h: colorCanvas.height });
  }
  drawSprites(list, common) {
    const gl = this.gl, u = this.pSp.u;
    gl.useProgram(this.pSp.p);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform2f(u.uRes, 1280, 720); // coordonnées logiques des sprites (indépendantes de la résolution GL)
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.g[0]); gl.uniform1i(u.uG0, 2);
    gl.uniform1f(u.uExpo, common.expo);
    gl.uniform3fv(u.uFogCol, common.fogCol);
    gl.uniform3fv(u.uSnowCol, common.snowCol);
    for (const s of list) {
      const sp = this.sprites.get(s.key);
      if (!sp) continue;
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, sp.c); gl.uniform1i(u.uTex, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, sp.s || sp.c); gl.uniform1i(u.uSnowTex, 1);
      gl.uniform1f(u.uNoSnow, sp.s ? 0 : 1);
      gl.uniform4f(u.uRect, s.x, s.y, s.w, s.h);
      const flip = s.flip;
      gl.uniform4f(u.uUV, flip ? 1 : 0, 0, flip ? 0 : 1, 1);
      gl.uniform1f(u.uSway, s.sway || 0);
      gl.uniform1f(u.uDist, s.dist);
      gl.uniform1f(u.uLoad, s.load || 0);
      gl.uniform1f(u.uFog, s.fog || 0);
      gl.uniform1f(u.uEmis, s.emis || 0);
      gl.uniform3fv(u.uLight, s.light);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.BLEND);
  }
}
