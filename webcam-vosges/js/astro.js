// Position du Soleil et de la Lune (précision suffisante pour l'éclairage)
const R = Math.PI / 180;
const norm = a => ((a % 360) + 360) % 360;

function base(ms) {
  const d = ms / 86400000 + 2440587.5 - 2451545.0;
  const e = (23.439 - 0.00000036 * d) * R;
  const gmst = norm(280.46061837 + 360.98564736629 * d);
  return { d, e, gmst };
}
function toHoriz(ra, dec, gmst, lat, lon) {
  const ha = (gmst + lon) * R - ra;
  const la = lat * R;
  const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha) * Math.cos(dec), Math.cos(la) * Math.sin(dec) - Math.sin(la) * Math.cos(dec) * Math.cos(ha));
  return { el, az: (az + 2 * Math.PI) % (2 * Math.PI), ha };
}
export function sunPos(ms, lat, lon) {
  const { d, e, gmst } = base(ms);
  const g = norm(357.529 + 0.98560028 * d) * R;
  const q = norm(280.459 + 0.98564736 * d);
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * R;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const h = toHoriz(ra, dec, gmst, lat, lon);
  // heure solaire vraie (0-24)
  let solar = 12 + (((h.ha / R) % 360 + 540) % 360 - 180) / 15;
  const cosH0 = (Math.sin(-0.83 * R) - Math.sin(lat * R) * Math.sin(dec)) / (Math.cos(lat * R) * Math.cos(dec));
  const H0 = Math.acos(Math.max(-1, Math.min(1, cosH0))) / R;
  return { el: h.el, az: h.az, dec, lonEcl: L, solar, sunrise: 12 - H0 / 15, sunset: 12 + H0 / 15 };
}
export function moonPos(ms, lat, lon) {
  const { d, e, gmst } = base(ms);
  const Lm = norm(218.316 + 13.176396 * d), M = norm(134.963 + 13.064993 * d) * R, F = norm(93.272 + 13.229350 * d) * R;
  const lam = (Lm + 6.289 * Math.sin(M)) * R, bet = 5.128 * Math.sin(F) * R;
  const ra = Math.atan2(Math.sin(lam) * Math.cos(e) - Math.tan(bet) * Math.sin(e), Math.cos(lam));
  const dec = Math.asin(Math.sin(bet) * Math.cos(e) + Math.cos(bet) * Math.sin(e) * Math.sin(lam));
  const h = toHoriz(ra, dec, gmst, lat, lon);
  const s = sunPos(ms, lat, lon);
  const elong = lam - s.lonEcl;
  const illum = (1 - Math.cos(elong)) / 2;
  const phase = (((elong / R) % 360) + 360) % 360; // 0 nouvelle lune, 180 pleine lune
  return { el: h.el, az: h.az, illum, phase };
}
// direction (monde) : x = droite de la caméra, y = haut, z = devant. Cap caméra en degrés.
export function dirFromAzEl(az, el, headingDeg) {
  const a = az - headingDeg * R;
  return [Math.sin(a) * Math.cos(el), Math.sin(el), Math.cos(a) * Math.cos(el)];
}
