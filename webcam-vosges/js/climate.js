// Climatologie fournie (valeurs au 1er de chaque mois), interpolée jour après jour.
// Températures moyennes (°C) et précipitations (mm/mois) à 1100 m et 700 m.
export const T1100 = [1.30, 1.30, 3.30, 5.65, 8.15, 15.00, 19.35, 19.15, 12.55, 6.30, 4.20, 3.00];
export const T700 = [3.50, 4.25, 7.05, 9.80, 13.60, 19.15, 21.50, 21.85, 16.80, 9.75, 6.65, 4.80];
export const P1100 = [238, 174, 166, 130, 171, 148, 142, 166, 130, 182, 175, 248];
export const P700 = [207, 151, 144, 113, 149, 129, 123, 144, 113, 158, 152, 214];
export const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export const MONTHS_SHORT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

export const LAT = 48.05, LON = 6.95;      // Hautes-Vosges
export const ALT_CAM = 1080;               // altitude du balcon
export const BANDS = [700, 750, 800, 850, 900, 950, 1000, 1050, 1100, 1150];

// Corrections de calibration (°C, mm) obtenues avec tools/calibrate.js :
// elles compensent les effets non linéaires du simulateur (nuits froides sur neige,
// inversions...) pour que les moyennes simulées collent aux normales fournies.
export const CAL = {
  t1080: [1.81, 1.56, 1.55, 1.07, 0.72, 0.02, 0.14, -0.19, 0.22, 0.43, 0.53, 1.2],
  t700: [2.56, 2.3, 2.2, 2.41, 1.74, 0.08, -0.07, 0.43, -0.76, 1.74, 1.53, 2.33],
  p: [0.815, 0.896, 0.77, 0.976, 1.007, 0.999, 0.977, 1.05, 0.91, 1.104, 0.854, 1.045],
};

const DAY = 86400000;
export const daysInMonth = (y, m) => (Date.UTC(y, m + 1, 1) - Date.UTC(y, m, 1)) / DAY;

// position dans le mois : m (0-11) et fraction f écoulée depuis le 1er
export function monthFrac(ms) {
  const d = new Date(ms), y = d.getUTCFullYear(), m = d.getUTCMonth();
  const start = Date.UTC(y, m, 1), end = Date.UTC(y, m + 1, 1);
  return { y, m, f: (ms - start) / (end - start) };
}
const lerpMonth = (arr, m, f) => arr[m] + (arr[(m + 1) % 12] - arr[m]) * f;

// température normale (°C) le jour donné à l'altitude z, interpolée entre le 1er du mois et le 1er du mois suivant
export function climT(ms, z) {
  const { m, f } = monthFrac(ms);
  const t11 = lerpMonth(T1100, m, f), t7 = lerpMonth(T700, m, f);
  return t7 + (t11 - t7) * (z - 700) / 400;
}
// correction de calibration interpolée
export function calT(ms, z) {
  const { m, f } = monthFrac(ms);
  const a = lerpMonth(CAL.t1080, m, f), b = lerpMonth(CAL.t700, m, f);
  return b + (a - b) * (z - 700) / 380;
}
export function calP(ms) { const { m, f } = monthFrac(ms); return lerpMonth(CAL.p, m, f); }

// précipitation normale (mm/jour) à l'altitude z
export function climP(ms, z) {
  const { y, m, f } = monthFrac(ms);
  const n = (m + 1) % 12, yn = m === 11 ? y + 1 : y;
  const r11 = P1100[m] / daysInMonth(y, m) + (P1100[n] / daysInMonth(yn, n) - P1100[m] / daysInMonth(y, m)) * f;
  const r7 = P700[m] / daysInMonth(y, m) + (P700[n] / daysInMonth(yn, n) - P700[m] / daysInMonth(y, m)) * f;
  return r7 + (r11 - r7) * (z - 700) / 400;
}
// 1 en plein hiver (mi-janvier), 0 en plein été (mi-juillet)
export function winterness(ms) {
  const d = new Date(ms), y = d.getUTCFullYear();
  const doy = (ms - Date.UTC(y, 0, 1)) / DAY;
  return 0.5 + 0.5 * Math.cos(2 * Math.PI * (doy - 18) / 365.25);
}
export function dayOfYear(ms) { const y = new Date(ms).getUTCFullYear(); return (ms - Date.UTC(y, 0, 1)) / DAY; }

// heure légale française (CET / CEST)
function lastSunday(y, m) { const d = new Date(Date.UTC(y, m + 1, 0)); return Date.UTC(y, m, d.getUTCDate() - d.getUTCDay(), 1); }
export function legalOffsetH(ms) {
  const y = new Date(ms).getUTCFullYear();
  return ms >= lastSunday(y, 2) && ms < lastSunday(y, 9) ? 2 : 1;
}
export function legalDate(ms) { return new Date(ms + legalOffsetH(ms) * 3600000); } // à lire avec getUTC*
