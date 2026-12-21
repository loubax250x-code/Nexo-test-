// Interface : santé, fumées, température, objet visé, messages, voiles d'écran.
const $ = (id) => document.getElementById(id);

export class Hud {
  constructor() {
    this.el = {
      hud: $('hud'), touch: $('touch'), hpv: $('hpv'), hpb: $('hpb').firstElementChild, txv: $('txv'), txb: $('txb').firstElementChild, tpv: $('tpv'),
      cross: $('cross'), target: $('target'), toasts: $('toasts'), vig: $('vig'), smokevig: $('smokevig'), clock: $('clock'),
      dead: $('dead'), deadwhy: $('deadwhy'), act: $('bAct'),
    };
    this.tg = { nm: this.el.target.querySelector('.nm'), mt: this.el.target.querySelector('.mt'), bar: $('tgb'), bi: $('tgb').firstElementChild, ss: this.el.target.querySelector('.ss') };
    this.last = {}; this.cool = new Map(); this.shown = false; this.tgKey = '';
  }
  show(touch) { this.el.hud.classList.remove('hid'); this.el.touch.classList.toggle('hid', !touch); this.shown = true; }
  hide() { this.el.hud.classList.add('hid'); this.el.touch.classList.add('hid'); this.shown = false; }
  _set(k, el, v, prop = 'textContent') { if (this.last[k] !== v) { this.last[k] = v; if (prop === 'width') el.style.width = v; else el[prop] = v; } }
  stats(p) {
    this._set('hp', this.el.hpv, String(Math.ceil(p.hp)));
    this._set('hpw', this.el.hpb, Math.max(0, p.hp).toFixed(0) + '%', 'width');
    const tx = Math.min(100, p.tox / 0.9 * 100);
    this._set('tx', this.el.txv, tx.toFixed(0) + ' %');
    this._set('txw', this.el.txb, tx.toFixed(0) + '%', 'width');
    const T = p.exp.T;
    this._set('tp', this.el.tpv, (T < 100 ? T.toFixed(0) : (Math.round(T / 5) * 5).toFixed(0)) + ' °C');
    const dmg = Math.min(1, p.dmgFlash * 0.9 + Math.max(0, (60 - p.hp) / 80));
    const dv = dmg.toFixed(2); if (this.last.vig !== dv) { this.last.vig = dv; this.el.vig.style.opacity = dv; }
  }
  smoke(k) { const v = Math.min(0.95, k).toFixed(2); if (this.last.sv !== v) { this.last.sv = v; this.el.smokevig.style.opacity = v; } }
  clock(t, speed) {
    const s = Math.floor(t), txt = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    const key = txt + speed;
    if (this.last.clk !== key) { this.last.clk = key; this.el.clock.innerHTML = txt + '<small>simulation ×' + speed + '</small>'; }
  }
  // info : { name, mat, progress, status, near, burning } ou null
  target(info) {
    const el = this.el.target;
    if (!info) { if (this.tgKey !== '') { el.classList.add('hid'); this.el.cross.classList.remove('near'); this.tgKey = ''; } return; }
    if (this.tgKey === '') { el.classList.remove('hid'); this.el.cross.classList.add('near'); }
    this.tgKey = 'x';
    this._set('tnm', this.tg.nm, info.name);
    this._set('tmt', this.tg.mt, info.mat || '');
    const showBar = info.progress !== undefined && info.progress !== null;
    if (this.last.tbv !== showBar) { this.last.tbv = showBar; this.tg.bar.style.display = showBar ? '' : 'none'; }
    if (showBar) this._set('tbw', this.tg.bi, (Math.min(1, info.progress) * 100).toFixed(1) + '%', 'width');
    this._set('tss', this.tg.ss, info.status || '');
  }
  action(label) {
    const a = this.el.act;
    if (!label) { if (this.last.act !== '') { this.last.act = ''; a.classList.add('hid'); } return; }
    if (this.last.act !== label) { this.last.act = label; a.textContent = label; a.classList.remove('hid'); }
  }
  toast(msg, warn = false, key = null, cool = 6) {
    const now = performance.now() / 1000;
    const k = key || msg;
    if (this.cool.has(k) && now - this.cool.get(k) < cool) return;
    this.cool.set(k, now);
    const d = document.createElement('div');
    d.className = 'toast' + (warn ? ' warn' : '');
    d.textContent = msg;
    const box = this.el.toasts;
    box.appendChild(d);
    while (box.children.length > 4) box.firstElementChild.remove();
    setTimeout(() => { d.style.transition = 'opacity .5s'; d.style.opacity = '0'; setTimeout(() => d.remove(), 520); }, 3800);
  }
  dead(on, why) {
    this.el.dead.classList.toggle('hid', !on);
    if (on) this.el.deadwhy.textContent = why;
  }
}
