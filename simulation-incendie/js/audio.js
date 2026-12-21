// Sons synthétisés (Web Audio) : crépitements, grondement du feu, briquet, verre, craquements, effondrements.
export class Sound {
  constructor() { this.ctx = null; this.on = false; this.listener = { x: 0, y: 0, z: 0, yaw: 0 }; this.last = {}; }
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      const c = this.ctx = new AC();
      this.master = c.createGain(); this.master.gain.value = 0.8;
      const comp = c.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4;
      this.master.connect(comp); comp.connect(c.destination);
      const mk = (sec, fn) => { const b = c.createBuffer(1, c.sampleRate * sec, c.sampleRate); const d = b.getChannelData(0); fn(d); return b; };
      this.white = mk(2, d => { for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; });
      this.brown = mk(3, d => { let l = 0; for (let i = 0; i < d.length; i++) { l = (l + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = l * 3.5; } });
      const loop = (buf, f, type, q, g0) => {
        const s = c.createBufferSource(); s.buffer = buf; s.loop = true;
        const fl = c.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
        const g = c.createGain(); g.gain.value = g0;
        s.connect(fl); fl.connect(g); g.connect(this.master); s.start();
        return { s, fl, g };
      };
      this.bed = loop(this.brown, 420, 'lowpass', 0.5, 0);
      this.roar = loop(this.white, 160, 'bandpass', 0.6, 0);
      this.hiss = loop(this.white, 3200, 'highpass', 0.7, 0);
      this.wind = loop(this.brown, 260, 'lowpass', 0.3, 0.05);
      this.on = true;
    } catch (e) { this.ctx = null; }
  }
  _spatial(p, maxD = 40) {
    if (!p) return { g: 1, pan: 0 };
    const L = this.listener;
    const dx = p.x - L.x, dy = p.y - L.y, dz = p.z - L.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const g = 1 / (1 + (d * d) / 18);
    const ang = Math.atan2(dx, dz) - Math.atan2(-Math.sin(L.yaw), -Math.cos(L.yaw));
    return { g: d > maxD ? 0 : g, pan: Math.max(-0.9, Math.min(0.9, -Math.sin(ang) * 0.9)), d };
  }
  _out(gain, pan) {
    const c = this.ctx; const g = c.createGain(); g.gain.value = gain;
    if (c.createStereoPanner) { const p = c.createStereoPanner(); p.pan.value = pan; g.connect(p); p.connect(this.master); }
    else g.connect(this.master);
    return g;
  }
  _burst(dur, type, f, q, gain, pan, attack = 0.002, offset) {
    const c = this.ctx, t = c.currentTime;
    const s = c.createBufferSource(); s.buffer = this.white;
    const fl = c.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
    const g = this._out(0, pan);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(fl); fl.connect(g); s.start(t, offset ?? Math.random() * 1.5, dur + 0.05);
    return fl;
  }
  _tone(f, dur, type, gain, pan, f2) {
    const c = this.ctx, t = c.currentTime;
    const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    const g = this._out(0, pan);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); o.start(t); o.stop(t + dur + 0.05);
    return o;
  }
  throttle(k, dt) { const t = performance.now(); if (this.last[k] && t - this.last[k] < dt) return false; this.last[k] = t; return true; }

  // ---- ambiance continue ----
  update(dt, fireNear, fireTotal, lighter, outside, crackleRate) {
    if (!this.on) return;
    const c = this.ctx, t = c.currentTime;
    if (!isFinite(fireNear)) fireNear = 0; if (!isFinite(fireTotal)) fireTotal = 0; if (!isFinite(crackleRate)) crackleRate = 0;
    const lvl = Math.min(1, fireNear);
    this.bed.g.gain.setTargetAtTime(Math.min(0.9, lvl * 0.9 + Math.min(0.15, fireTotal / 20000)), t, 0.3);
    this.roar.g.gain.setTargetAtTime(Math.max(0, lvl - 0.35) * 0.7, t, 0.4);
    this.roar.fl.frequency.setTargetAtTime(120 + lvl * 120, t, 0.5);
    this.hiss.g.gain.setTargetAtTime(lighter ? 0.05 : 0, t, 0.03);
    this.wind.g.gain.setTargetAtTime(outside ? 0.05 : 0.015, t, 1);
    // crépitements
    let n = crackleRate * dt;
    while (n > 0) {
      if (Math.random() < n) {
        const big = Math.random() < 0.15;
        this._burst(big ? 0.05 : 0.012 + Math.random() * 0.02, 'bandpass', 1200 + Math.random() * 4000, 1.2, (big ? 0.5 : 0.25) * (0.4 + Math.random() * 0.6) * Math.min(1, 0.3 + lvl), (Math.random() - 0.5) * 1.2);
      }
      n -= 1;
    }
  }
  // ---- évènements ----
  click() { if (!this.on) return; this._burst(0.03, 'highpass', 2500, 1, 0.35, 0.2); this._tone(2600, 0.02, 'square', 0.05, 0.2); }
  ignite(p, big) {
    if (!this.on || !this.throttle('ign', 200)) return; const s = this._spatial(p);
    const f = this._burst(big ? 1.2 : 0.5, 'bandpass', 300, 0.8, 0.45 * s.g, s.pan, 0.08);
    f.frequency.exponentialRampToValueAtTime(1600, this.ctx.currentTime + (big ? 1.0 : 0.4));
  }
  roarSwell(p) { if (!this.on) return; const s = this._spatial(p, 60); const f = this._burst(3.0, 'lowpass', 200, 0.5, 0.9 * Math.max(0.3, s.g), s.pan, 0.6); f.frequency.exponentialRampToValueAtTime(900, this.ctx.currentTime + 2); }
  glass(p) {
    if (!this.on) return; const s = this._spatial(p, 60); if (s.g < 0.005) return;
    this._burst(0.35, 'highpass', 3000, 0.7, 0.8 * s.g, s.pan);
    for (let i = 0; i < 7; i++) setTimeout(() => this.on && this._tone(2500 + Math.random() * 4500, 0.12 + Math.random() * 0.25, 'sine', 0.12 * s.g, s.pan), i * 25 + Math.random() * 120);
  }
  crack(p, k = 1) {
    if (!this.on || !this.throttle('crack', 70)) return; const s = this._spatial(p, 60); if (s.g < 0.004) return;
    this._burst(0.09, 'bandpass', 700 + Math.random() * 600, 2, 0.9 * s.g * k, s.pan);
    setTimeout(() => this.on && this._burst(0.05, 'bandpass', 1200, 2, 0.5 * s.g * k, s.pan), 40 + Math.random() * 60);
  }
  creak(p) {
    if (!this.on || !this.throttle('creak', 900)) return; const s = this._spatial(p, 40); if (s.g < 0.01) return;
    const c = this.ctx, t = c.currentTime, f0 = 60 + Math.random() * 70;
    const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.setValueAtTime(f0, t);
    o.frequency.linearRampToValueAtTime(f0 * (0.7 + Math.random() * 0.8), t + 1.1);
    const lf = c.createBiquadFilter(); lf.type = 'bandpass'; lf.frequency.value = 500; lf.Q.value = 3;
    const g = this._out(0, s.pan);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.18 * s.g, t + 0.2); g.gain.linearRampToValueAtTime(0.0001, t + 1.2);
    o.connect(lf); lf.connect(g); o.start(t); o.stop(t + 1.3);
  }
  impact(p, E, mat) {
    if (!this.on) return; const s = this._spatial(p, 70); if (s.g < 0.003) return;
    const k = Math.min(1, Math.log10(1 + E) / 5);
    if (!this.throttle('imp' + mat, mat === 'tile' ? 60 : 90)) return;
    if (mat === 'tile') { for (let i = 0; i < 3; i++) setTimeout(() => this.on && this._burst(0.06, 'bandpass', 1800 + Math.random() * 2500, 3, 0.35 * s.g * k, s.pan), i * 35); return; }
    this._burst(0.25 + k * 0.9, 'lowpass', mat === 'masonry' ? 500 : 900, 0.7, 1.1 * s.g * k, s.pan, 0.004);
    this._tone(mat === 'masonry' ? 45 : 70, 0.3 + k * 0.5, 'sine', 0.9 * s.g * k, s.pan, 30);
  }
  rumble(p) { if (!this.on) return; const s = this._spatial(p, 90); this._burst(2.5, 'lowpass', 220, 0.5, 1.2 * Math.max(0.25, s.g), s.pan, 0.05); this._tone(38, 2.0, 'sine', 0.8 * Math.max(0.3, s.g), s.pan, 25); }
  cough() { if (!this.on || !this.throttle('cough', 1400)) return; this._burst(0.18, 'bandpass', 380, 1.5, 0.5, 0, 0.01); setTimeout(() => this.on && this._burst(0.22, 'bandpass', 340, 1.5, 0.45, 0, 0.01), 260); }
  hurt() { if (!this.on || !this.throttle('hurt', 700)) return; this._burst(0.15, 'bandpass', 260, 1, 0.3, 0, 0.01); }
  heart() { if (!this.on || !this.throttle('heart', 850)) return; this._tone(55, 0.12, 'sine', 0.6, 0); setTimeout(() => this.on && this._tone(50, 0.14, 'sine', 0.45, 0), 180); }
  door() { if (!this.on) return; this._tone(180, 0.25, 'triangle', 0.08, 0, 120); this._burst(0.08, 'lowpass', 600, 1, 0.2, 0); }
}
