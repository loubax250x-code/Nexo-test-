// Commandes : tactile (joystick virtuel, glisser pour regarder, boutons) et clavier/souris.
export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.move = { x: 0, y: 0 }; this.look = { dx: 0, dy: 0 };
    this.fire = false; this.jumpEdge = false; this.actEdge = false; this.crouch = false; this.run = false;
    this.sens = 1; this.enabled = false; this.locked = false;
    this.touch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    this.keys = new Set(); this.joyId = null; this.lookId = null; this.joy0 = { x: 0, y: 0 }; this.joyV = { x: 0, y: 0 };
    this.lastLook = { x: 0, y: 0 }; this._ldx = 0; this._ldy = 0;
    this.onPause = null;
    const $ = (id) => document.getElementById(id);
    this.el = { joy: $('joy'), knob: $('joy').firstElementChild, fire: $('bFire'), jump: $('bJump'), crouch: $('bCrouch'), run: $('bRun'), act: $('bAct'), hint: $('joyhint') };
    // zone de jeu
    canvas.addEventListener('pointerdown', (e) => this._down(e));
    window.addEventListener('pointermove', (e) => this._move(e), { passive: false });
    window.addEventListener('pointerup', (e) => this._up(e));
    window.addEventListener('pointercancel', (e) => this._up(e));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    // boutons
    const hold = (el, on, off) => {
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); try { el.setPointerCapture(e.pointerId); } catch (_) {} on(); });
      const end = (e) => { e.preventDefault(); off && off(); };
      el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end); el.addEventListener('lostpointercapture', () => off && off());
    };
    hold(this.el.fire, () => { this.fire = true; this.el.fire.classList.add('on'); }, () => { this.fire = false; this.el.fire.classList.remove('on'); });
    hold(this.el.jump, () => { this.jumpEdge = true; });
    hold(this.el.crouch, () => { this.crouch = !this.crouch; this.el.crouch.classList.toggle('on', this.crouch); });
    hold(this.el.run, () => { this.run = !this.run; this.el.run.classList.toggle('on', this.run); });
    hold(this.el.act, () => { this.actEdge = true; });
    // clavier
    window.addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      this.keys.add(e.code);
      if (e.code === 'Space') { this.jumpEdge = true; e.preventDefault(); }
      if (e.code === 'KeyE') this.actEdge = true;
      if (e.code === 'KeyF') this.fire = true;
      if (e.code === 'Escape' || e.code === 'KeyP') this.onPause && this.onPause();
    });
    window.addEventListener('keyup', (e) => { this.keys.delete(e.code); if (e.code === 'KeyF') this.fire = false; });
    window.addEventListener('blur', () => { this.keys.clear(); this.fire = false; });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      if (!this.locked && this.enabled && !this.touch) { this.fire = false; this.onPause && this.onPause(); }
    });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this._ldx += e.movementX * 0.0022 * this.sens; this._ldy += e.movementY * 0.0022 * this.sens;
    });
    document.addEventListener('mousedown', (e) => { if (this.locked && e.button === 0) this.fire = true; });
    document.addEventListener('mouseup', (e) => { if (e.button === 0 && !this.touch) this.fire = false; });
  }
  requestLock() {
    if (this.touch) return;
    try { const p = this.canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (_) {}
  }
  _down(e) {
    if (!this.enabled) return;
    if (e.pointerType === 'mouse') { if (!this.locked) this.requestLock(); return; }
    e.preventDefault();
    const w = window.innerWidth;
    if (e.clientX < w * 0.42 && this.joyId === null) {
      this.joyId = e.pointerId; this.joy0 = { x: e.clientX, y: e.clientY }; this.joyV = { x: 0, y: 0 };
      const j = this.el.joy; j.style.display = 'block'; j.style.left = (e.clientX - 60) + 'px'; j.style.top = (e.clientY - 60) + 'px';
      this.el.knob.style.transform = 'translate(0,0)';
    } else if (this.lookId === null) {
      this.lookId = e.pointerId; this.lastLook = { x: e.clientX, y: e.clientY };
    }
  }
  _move(e) {
    if (!this.enabled) return;
    if (e.pointerId === this.joyId) {
      e.preventDefault();
      let dx = e.clientX - this.joy0.x, dy = e.clientY - this.joy0.y;
      const d = Math.hypot(dx, dy), R = 50;
      if (d > R) { dx *= R / d; dy *= R / d; }
      this.joyV = { x: dx / R, y: dy / R };
      this.el.knob.style.transform = `translate(${dx}px,${dy}px)`;
    } else if (e.pointerId === this.lookId) {
      e.preventDefault();
      this._ldx += (e.clientX - this.lastLook.x) * 0.0058 * this.sens;
      this._ldy += (e.clientY - this.lastLook.y) * 0.0058 * this.sens;
      this.lastLook = { x: e.clientX, y: e.clientY };
    }
  }
  _up(e) {
    if (e.pointerId === this.joyId) { this.joyId = null; this.joyV = { x: 0, y: 0 }; this.el.joy.style.display = 'none'; }
    if (e.pointerId === this.lookId) this.lookId = null;
  }
  // appelé une fois par image
  poll() {
    const k = this.keys;
    let x = 0, y = 0;
    if (k.has('KeyW') || k.has('KeyZ') || k.has('ArrowUp')) y += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) y -= 1;
    if (k.has('KeyA') || k.has('KeyQ') || k.has('ArrowLeft')) x -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) x += 1;
    if (this.joyId !== null) { x += this.joyV.x; y -= this.joyV.y; }
    const m = Math.hypot(x, y); if (m > 1) { x /= m; y /= m; }
    this.move.x = x; this.move.y = y;
    if (!this.touch) { this.crouch = k.has('KeyC') || k.has('ControlLeft'); this.run = k.has('ShiftLeft') || k.has('ShiftRight'); }
    else if (this.joyId !== null && Math.hypot(this.joyV.x, this.joyV.y) > 0.98 && this.run === false) { /* course au bouton seulement */ }
    this.look.dx = this._ldx; this.look.dy = this._ldy; this._ldx = 0; this._ldy = 0;
  }
  endFrame() { this.jumpEdge = false; this.actEdge = false; }
  reset() { this.fire = false; this.keys.clear(); this.joyId = null; this.lookId = null; this.el.joy.style.display = 'none'; this.el.fire.classList.remove('on'); }
}
