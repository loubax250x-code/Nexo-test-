/* Petits graphiques SVG faits main (aucune bibliothèque externe).
   Règles : barres fines (≤ 24 px) arrondies en haut, lignes de 2 px, grille discrète,
   info-bulle au survol / au doigt / au clavier, et un tableau pour chaque graphique.
   Tout texte venant du serveur passe par textContent (jamais innerHTML). */
(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";

  function el(tag, attrs, parent) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs || {}) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function h(tag, cls, text, parent) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  }
  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
  }
  const nf = new Intl.NumberFormat("fr-FR");
  function compact(v) {
    if (Math.abs(v) >= 1e6) return nf.format(Math.round(v / 1e5) / 10) + " M";
    if (Math.abs(v) >= 1e4) return nf.format(Math.round(v / 100) / 10) + " k";
    return nf.format(Math.round(v * 10) / 10);
  }
  function niceMax(v, ticks) {
    if (!(v > 0)) return { max: ticks, step: 1 };
    const raw = v / ticks;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const m = raw / p;
    const step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
    return { max: Math.ceil(v / step) * step, step };
  }
  function topRounded(x, y, w, hgt, r) {
    r = Math.min(r, w / 2, hgt);
    if (hgt <= 0) return "";
    return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
  }

  function frame(container, opts) {
    container.textContent = "";
    container.classList.add("chart-box");
    const series = opts.series.filter(s => !s.hidden);
    if (series.length >= 2) {
      const lg = h("div", "legend", null, container);
      series.forEach(s => {
        const sp = h("span", null, null, lg);
        const i = h("i", opts.kind === "line" ? "line" : null, null, sp);
        i.style.background = css(s.color);
        sp.appendChild(document.createTextNode(s.name));
      });
    }
    const box = h("div", "chart", null, container);
    const tip = h("div", "tip", null, box);
    tip.hidden = true;
    return { box, tip, series };
  }

  function tableView(container, opts, rows) {
    const btn = h("button", "table-toggle", "Voir le tableau", container);
    btn.type = "button";
    const wrap = h("div", "table-wrap", null, container);
    wrap.hidden = true;
    btn.addEventListener("click", () => {
      wrap.hidden = !wrap.hidden;
      btn.textContent = wrap.hidden ? "Voir le tableau" : "Masquer le tableau";
      if (!wrap.hidden && !wrap.firstChild) {
        const t = h("table", "dtable", null, wrap);
        const hr = h("tr", null, null, h("thead", null, null, t));
        h("th", null, opts.xTitle || "", hr);
        opts.series.forEach(s => h("th", null, s.name, hr));
        const tb = h("tbody", null, null, t);
        rows.forEach(r => {
          const tr = h("tr", null, null, tb);
          r.forEach(c => h("td", null, c, tr));
        });
      }
    });
  }

  function placeTip(box, tip, px, py) {
    const bw = box.clientWidth;
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = px + 14;
    if (left + tw > bw) left = px - tw - 14;
    tip.style.left = Math.max(0, left) + "px";
    tip.style.top = Math.max(0, py - th - 8) + "px";
  }

  function fillTip(tip, head, rows) {
    tip.textContent = "";
    h("div", "t-head", head, tip);
    rows.forEach(r => {
      const d = h("div", "t-row", null, tip);
      const k = h("span", "key", null, d);
      k.style.background = css(r.color);
      h("b", null, r.value, d);
      h("span", "muted", r.name, d);
    });
  }

  /* ------------------------------------------------------------ colonnes */
  function columns(container, opts) {
    const { box, tip, series } = frame(container, opts);
    const W = Math.max(280, box.clientWidth || container.clientWidth || 320);
    const H = opts.height || 190;
    const m = { l: 34, r: 6, t: 8, b: 22 };
    const n = opts.labels.length;
    const totals = opts.labels.map((_, i) => series.reduce((a, s) => a + (s.values[i] || 0), 0));
    const { max, step } = niceMax(Math.max(...totals, 0), 4);
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.title || "graphique" }, box);
    for (let v = 0; v <= max + 1e-9; v += step) {
      const y = m.t + ph - (v / max) * ph;
      if (v > 0) el("line", { x1: m.l, x2: W - m.r, y1: y, y2: y, class: "gridline" }, svg);
      const t = el("text", { x: m.l - 6, y: y + 4, "text-anchor": "end" }, svg);
      t.textContent = compact(v);
    }
    el("line", { x1: m.l, x2: W - m.r, y1: m.t + ph, y2: m.t + ph, class: "baseline" }, svg);
    const band = pw / n;
    const bw = Math.max(2, Math.min(24, band * 0.62));
    const every = Math.max(1, Math.ceil(n / Math.floor(pw / 46)));
    const groups = [];
    for (let i = 0; i < n; i++) {
      const x = m.l + band * i + (band - bw) / 2;
      const g = el("g", { class: "bar" }, svg);
      let acc = 0;
      const segs = series.map(s => ({ s, v: s.values[i] || 0 })).filter(o => o.v > 0);
      segs.forEach((o, j) => {
        const y0 = m.t + ph - (acc / max) * ph;
        acc += o.v;
        const y1 = m.t + ph - (acc / max) * ph;
        const top = j === segs.length - 1;
        const gap = j > 0 ? 2 : 0;                    // 2 px d'espace entre segments empilés
        const hh = Math.max(0, y0 - y1 - gap);
        if (hh <= 0) return;
        if (top) el("path", { d: topRounded(x, y1, bw, hh, 4), fill: css(o.s.color) }, g);
        else el("rect", { x, y: y1, width: bw, height: hh, fill: css(o.s.color) }, g);
      });
      if (i % every === 0 || i === n - 1) {
        if (i === n - 1 && i % every !== 0 && (i % every) < every * 0.6) { /* évite deux étiquettes collées */ }
        else {
          const t = el("text", { x: x + bw / 2, y: H - 6, "text-anchor": "middle" }, svg);
          t.textContent = opts.fmtLabel ? opts.fmtLabel(opts.labels[i], i) : opts.labels[i];
        }
      }
      const hit = el("rect", { x: m.l + band * i, y: m.t, width: band, height: ph, class: "hit", tabindex: "0",
        "aria-label": `${opts.fmtLong ? opts.fmtLong(opts.labels[i]) : opts.labels[i]} : ${totals[i]}` }, svg);
      groups.push(g);
      const show = (ev) => {
        groups.forEach((gg, k) => gg.classList.toggle("dim", k !== i));
        const rows = series.map(s => ({ color: s.color, name: s.name, value: nf.format(s.values[i] || 0) }));
        if (series.length > 1) rows.push({ color: "--text-2", name: "total", value: nf.format(totals[i]) });
        fillTip(tip, opts.fmtLong ? opts.fmtLong(opts.labels[i]) : opts.labels[i], rows);
        const r = box.getBoundingClientRect();
        const px = ev && ev.clientX != null ? ev.clientX - r.left : (x + bw / 2) * (r.width / W);
        const py = ev && ev.clientY != null ? ev.clientY - r.top : (m.t + 20) * (r.height / H);
        placeTip(box, tip, px, py);
      };
      hit.addEventListener("pointermove", show);
      hit.addEventListener("pointerdown", show);
      hit.addEventListener("focus", () => show(null));
    }
    const hide = () => { tip.hidden = true; groups.forEach(g => g.classList.remove("dim")); };
    svg.addEventListener("pointerleave", hide);
    svg.addEventListener("focusout", hide);
    tableView(container, opts, opts.labels.map((l, i) =>
      [opts.fmtLong ? opts.fmtLong(l) : l].concat(opts.series.map(s => nf.format(s.values[i] || 0)))));
  }

  /* ------------------------------------------------------------ lignes */
  function lines(container, opts) {
    const { box, tip, series } = frame(container, Object.assign({ kind: "line" }, opts));
    const W = Math.max(280, box.clientWidth || container.clientWidth || 320);
    const H = opts.height || 190;
    const m = { l: 38, r: 8, t: 14, b: 22 };
    const xs = opts.xs;
    const n = xs.length;
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.title || "graphique" }, box);
    if (!n) {
      const t = el("text", { x: W / 2, y: H / 2, "text-anchor": "middle" }, svg);
      t.textContent = "Pas encore de mesures";
      return;
    }
    let vmax = opts.yMax || 0;
    series.forEach(s => s.values.forEach(v => { if (v != null && v > vmax) vmax = v; }));
    if (opts.ref && opts.ref.value > vmax) vmax = opts.ref.value;
    const { max, step } = niceMax(vmax * 1.05, 4);
    const x0 = xs[0], x1 = xs[n - 1] === x0 ? x0 + 1 : xs[n - 1];
    const X = t => m.l + ((t - x0) / (x1 - x0)) * pw;
    const Y = v => m.t + ph - (v / max) * ph;
    for (let v = 0; v <= max + 1e-9; v += step) {
      if (v > 0) el("line", { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), class: "gridline" }, svg);
      const t = el("text", { x: m.l - 6, y: Y(v) + 4, "text-anchor": "end" }, svg);
      t.textContent = opts.fmtY ? opts.fmtY(v) : compact(v);
    }
    el("line", { x1: m.l, x2: W - m.r, y1: m.t + ph, y2: m.t + ph, class: "baseline" }, svg);
    const ticks = Math.max(2, Math.min(5, Math.floor(pw / 80)));
    for (let k = 0; k < ticks; k++) {
      const t = x0 + ((x1 - x0) * k) / (ticks - 1);
      const tx = el("text", { x: X(t), y: H - 6, "text-anchor": k === 0 ? "start" : k === ticks - 1 ? "end" : "middle" }, svg);
      tx.textContent = opts.fmtX(t);
    }
    if (opts.ref) {
      const y = Y(opts.ref.value);
      el("line", { x1: m.l, x2: W - m.r, y1: y, y2: y, class: "ref" }, svg);
      const t = el("text", { x: W - m.r, y: y - 5, "text-anchor": "end", class: "ref-label" }, svg);
      t.textContent = opts.ref.label;
    }
    series.forEach(s => {
      let d = "", pen = false;
      for (let i = 0; i < n; i++) {
        const v = s.values[i];
        if (v == null) { pen = false; continue; }
        d += (pen ? "L" : "M") + X(xs[i]).toFixed(1) + "," + Y(v).toFixed(1);
        pen = true;
      }
      if (d) el("path", { d, fill: "none", stroke: css(s.color), "stroke-width": 2, "stroke-linejoin": "round",
        "stroke-linecap": "round" }, svg);
    });
    const cross = el("line", { y1: m.t, y2: m.t + ph, class: "cross", visibility: "hidden" }, svg);
    const dots = series.map(s => el("circle", { r: 4, fill: css(s.color), class: "dotmark", visibility: "hidden" }, svg));
    const hit = el("rect", { x: m.l, y: m.t, width: pw, height: ph, class: "hit", tabindex: "0",
      "aria-label": (opts.title || "graphique") + " : utilise les flèches" }, svg);
    let cur = n - 1;
    const showAt = (i, px, py) => {
      cur = Math.max(0, Math.min(n - 1, i));
      const cx = X(xs[cur]);
      cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
      series.forEach((s, k) => {
        const v = s.values[cur];
        if (v == null) { dots[k].setAttribute("visibility", "hidden"); return; }
        dots[k].setAttribute("cx", cx); dots[k].setAttribute("cy", Y(v)); dots[k].setAttribute("visibility", "visible");
      });
      fillTip(tip, opts.fmtLong ? opts.fmtLong(xs[cur]) : opts.fmtX(xs[cur]),
        series.map(s => ({ color: s.color, name: s.name, value: s.values[cur] == null ? "—" : (opts.fmtV ? opts.fmtV(s.values[cur]) : compact(s.values[cur])) })));
      const r = box.getBoundingClientRect();
      placeTip(box, tip, px != null ? px : cx * (r.width / W), py != null ? py : (m.t + 30) * (r.height / H));
    };
    const nearest = (clientX) => {
      const r = svg.getBoundingClientRect();
      const t = x0 + ((((clientX - r.left) * (W / r.width)) - m.l) / pw) * (x1 - x0);
      let best = 0, bd = Infinity;
      for (let i = 0; i < n; i++) { const d = Math.abs(xs[i] - t); if (d < bd) { bd = d; best = i; } }
      return best;
    };
    const onMove = ev => {
      const r = box.getBoundingClientRect();
      showAt(nearest(ev.clientX), ev.clientX - r.left, ev.clientY - r.top);
    };
    hit.addEventListener("pointermove", onMove);
    hit.addEventListener("pointerdown", onMove);
    hit.addEventListener("focus", () => showAt(cur));
    hit.addEventListener("keydown", ev => {
      if (ev.key === "ArrowLeft") { showAt(cur - 1); ev.preventDefault(); }
      if (ev.key === "ArrowRight") { showAt(cur + 1); ev.preventDefault(); }
    });
    const hide = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); dots.forEach(d => d.setAttribute("visibility", "hidden")); };
    hit.addEventListener("pointerleave", hide);
    hit.addEventListener("blur", hide);
    const step2 = Math.max(1, Math.ceil(n / 60));
    const rows = [];
    for (let i = n - 1; i >= 0; i -= step2) {
      rows.push([opts.fmtLong ? opts.fmtLong(xs[i]) : opts.fmtX(xs[i])].concat(
        opts.series.map(s => s.values[i] == null ? "—" : (opts.fmtV ? opts.fmtV(s.values[i]) : compact(s.values[i])))));
    }
    tableView(container, opts, rows);
  }

  window.NexoCharts = { columns, lines, compact };
})();
