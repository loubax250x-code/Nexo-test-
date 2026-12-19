/* Analytique NEXO : tableau de bord administrateur du serveur NEXO.
   Sécurité :
   - le jeton admin n'est jamais écrit en clair : s'il est retenu, il est chiffré (AES-GCM)
     avec ton code de verrouillage (PBKDF2, 310 000 tours) ; il n'existe en clair qu'en mémoire.
   - tout ce qui vient du serveur (pseudos, messages, signalements…) est affiché avec textContent :
     un pseudo piégé ne peut pas exécuter de script ici.
   - l'appli se verrouille après 10 minutes en arrière-plan. */
(function () {
  "use strict";

  // ------------------------------------------------------------------ outils
  const $ = id => document.getElementById(id);
  function h(tag, cls, text, parent) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    if (parent) parent.appendChild(n);
    return n;
  }
  function svgIcon(path, parent) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "2");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", path);
    s.appendChild(p);
    if (parent) parent.appendChild(s);
    return s;
  }
  function btn(label, cls, onClick, parent) {
    const b = h("button", "btn " + (cls || ""), label, parent);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }
  const nf = new Intl.NumberFormat("fr-FR");
  const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
  const MONTHS_LONG = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
  const pad = n => String(n).padStart(2, "0");
  function hm(ts) { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  function dateLong(ts) { const d = new Date(ts); return `${d.getDate()} ${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()} à ${hm(ts)}`; }
  function ago(ts) {
    const s = Math.max(0, (Date.now() - ts) / 1000);
    if (s < 45) return "à l'instant";
    if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
    const d = new Date(ts), now = new Date();
    if (d.toDateString() === now.toDateString()) return `aujourd'hui à ${hm(ts)}`;
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return `hier à ${hm(ts)}`;
    return `${d.getDate()} ${MONTHS[d.getMonth()]} à ${hm(ts)}`;
  }
  function duration(s) {
    s = Math.round(s);
    if (s < 60) return `${s} s`;
    if (s < 3600) return `${Math.round(s / 60)} min`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ${pad(Math.floor((s % 3600) / 60))}`;
    return `${Math.floor(s / 86400)} j ${Math.floor((s % 86400) / 3600)} h`;
  }
  function go(mb) { return (mb / 1024).toLocaleString("fr-FR", { maximumFractionDigits: 2, minimumFractionDigits: 1 }) + " Go"; }
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, 2600);
  }
  const MODEL_COLOR = { zephyr: "--s1", oxygene: "--s2", elisa: "--s3" };
  const MODEL_NAME = { zephyr: "ZÉPHYR", oxygene: "OXYGÈNE", elisa: "ELISA" };
  const EFFORT = { faible: "Faible", moyen: "Moyen", eleve: "Élevé" };

  // ------------------------------------------------------------------ stockage chiffré du jeton
  const STORE = "nexo_analytique_v1";
  const THEME = "nexo_analytique_theme";
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  async function keyFrom(pin, salt) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 310000, hash: "SHA-256" }, base,
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function seal(data, pin) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(pin, salt),
      new TextEncoder().encode(JSON.stringify(data)));
    return { v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct), fails: 0 };
  }
  async function unseal(blob, pin) {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(blob.iv) }, await keyFrom(pin, unb64(blob.salt)),
      unb64(blob.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  }
  function stored() { try { return JSON.parse(localStorage.getItem(STORE) || "null"); } catch (e) { return null; } }

  // ------------------------------------------------------------------ état
  const S = {
    url: "", token: "", page: "home", sub: { stats: "req", manage: "mod" },
    events: [], lastId: 0, unseenLive: 0, overview: null, statsDays: 30, sysMinutes: 60,
    liveFilter: "all", accQuery: "", accSort: "recent", timers: [], hiddenAt: 0, renderGen: 0,
  };

  // ------------------------------------------------------------------ API
  class ApiError extends Error { constructor(status, body) { super((body && (body.message || body.error)) || ("HTTP " + status)); this.status = status; this.body = body; } }
  async function api(path, method, body) {
    const opts = { method: method || "GET", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
      headers: { "Authorization": "Bearer " + S.token } };
    if (body !== undefined) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    let r;
    try {
      r = await fetch(S.url + "/admin/api" + path, opts);
    } catch (e) {
      setOnline(false, "Hors ligne");
      throw new ApiError(0, { message: "Serveur injoignable" });
    }
    let j = null;
    try { j = await r.json(); } catch (e) { j = null; }
    if (r.status === 401) { lock("Jeton refusé par le serveur."); throw new ApiError(401, j); }
    if (!r.ok) throw new ApiError(r.status, j);
    return j;
  }

  // ------------------------------------------------------------------ connexion / verrouillage
  function showLogin(mode, error) {
    $("app").hidden = true;
    $("login").hidden = false;
    const blob = stored();
    const unlock = mode !== "full" && blob;
    $("login-full").hidden = !!unlock;
    $("login-forget").hidden = !unlock;
    $("login-title").textContent = unlock ? "Déverrouiller" : "Connexion au serveur";
    $("login-sub").hidden = !!unlock;
    $("pin-label").textContent = unlock ? "Code de verrouillage" : "Code de verrouillage (6 caractères ou plus)";
    $("login-btn").textContent = unlock ? "Déverrouiller" : "Se connecter";
    $("login-error").textContent = error || "";
    $("f-pin").value = "";
    syncPinField();
    setTimeout(() => (unlock ? $("f-pin") : $("f-token")).focus(), 50);
  }
  function syncPinField() {
    const unlock = $("login-full").hidden;
    $("pin-field").hidden = !unlock && !$("f-remember").checked;
  }
  $("f-remember").addEventListener("change", syncPinField);
  $("login-forget").addEventListener("click", () => {
    localStorage.removeItem(STORE);
    showLogin("full");
  });
  $("login-form").addEventListener("submit", async ev => {
    ev.preventDefault();
    const err = $("login-error");
    err.textContent = "";
    $("login-btn").disabled = true;
    try {
      const blob = stored();
      if (!$("login-full").hidden || !blob) {
        let url = $("f-url").value.trim().replace(/\/+$/, "");
        const token = $("f-token").value.trim();
        if (!/^https:\/\/[^\s/]+(\/.*)?$/.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) {
          throw new Error("L'adresse doit commencer par https://");
        }
        if (!/^nxa_[\w-]{20,}$/.test(token)) throw new Error("Le jeton doit commencer par nxa_");
        const remember = $("f-remember").checked;
        const pin = $("f-pin").value;
        if (remember && pin.length < 6) throw new Error("Choisis un code de 6 caractères ou plus.");
        S.url = url; S.token = token;
        await api("/overview");
        if (remember) localStorage.setItem(STORE, JSON.stringify(await seal({ url, token }, pin)));
        $("f-token").value = "";
      } else {
        let data;
        try {
          data = await unseal(blob, $("f-pin").value);
        } catch (e) {
          blob.fails = (blob.fails || 0) + 1;
          if (blob.fails >= 5) {
            localStorage.removeItem(STORE);
            showLogin("full", "5 codes faux : le jeton a été effacé de ce téléphone. Reconnecte-toi.");
            return;
          }
          localStorage.setItem(STORE, JSON.stringify(blob));
          throw new Error(`Code incorrect (${5 - blob.fails} essai(s) restant(s)).`);
        }
        if (blob.fails) { blob.fails = 0; localStorage.setItem(STORE, JSON.stringify(blob)); }
        S.url = data.url; S.token = data.token;
        await api("/overview");
      }
      $("f-pin").value = "";
      startApp();
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) {
        err.textContent = e instanceof ApiError && e.status === 429 ? "Trop d'essais : le serveur bloque 15 minutes." : e.message;
      }
    } finally {
      $("login-btn").disabled = false;
    }
  });

  function lock(msg) {
    S.token = "";
    S.timers.forEach(clearInterval);
    S.timers = [];
    closeSheet();
    $("main").textContent = "";
    showLogin(msg && /refusé/.test(msg) ? "full" : "unlock", msg);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { S.hiddenAt = Date.now(); return; }
    if (S.token && S.hiddenAt && Date.now() - S.hiddenAt > 10 * 60 * 1000 && stored()) lock("Verrouillé après 10 minutes d'absence.");
    else if (S.token) refreshCurrent(true);
  });

  // ------------------------------------------------------------------ thème
  function applyTheme(t) {
    if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
    else delete document.documentElement.dataset.theme;
  }
  applyTheme(localStorage.getItem(THEME));
  $("btn-theme").addEventListener("click", () => {
    const cur = document.documentElement.dataset.theme ||
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark";
    localStorage.setItem(THEME, next);
    applyTheme(next);
    render();
  });

  // ------------------------------------------------------------------ navigation
  const TITLES = { home: "Accueil", stats: "Statistiques", live: "En direct", accounts: "Comptes", manage: "Gestion" };
  document.querySelectorAll(".nav button").forEach(b => b.addEventListener("click", () => {
    S.page = b.dataset.page;
    if (S.page === "live") { S.unseenLive = 0; updateBadges(); }
    render();
    window.scrollTo(0, 0);
  }));
  function setOnline(ok, text, tone) {
    $("srv-dot").className = "dot " + (ok ? (tone || "") : "bad");
    $("srv-text").textContent = text;
  }
  function updateBadges() {
    const bl = $("badge-live");
    bl.hidden = !S.unseenLive || S.page === "live";
    bl.textContent = S.unseenLive > 99 ? "99+" : S.unseenLive;
    const ov = S.overview;
    const n = ov ? ov.reports_open : 0;
    const bm = $("badge-manage");
    bm.hidden = !n;
    bm.textContent = n;
  }

  function startApp() {
    $("login").hidden = true;
    $("app").hidden = false;
    S.events = []; S.lastId = 0;
    S.timers.forEach(clearInterval);
    S.timers = [
      setInterval(pollEvents, 4000),
      setInterval(() => { if (!document.hidden) loadOverview(); }, 10000),
    ];
    pollEvents();
    loadOverview().then(render);
    render();
  }

  async function loadOverview() {
    try {
      S.overview = await api("/overview");
      const o = S.overview;
      if (o.maintenance) setOnline(true, "Maintenance", "warn");
      else if (o.breaker.remaining_s > 0) setOnline(true, o.breaker.reason === "memory" ? "Pause mémoire" : "Pause anti-spam", "warn");
      else setOnline(true, "En ligne");
      updateBadges();
      if (S.page === "home") renderHome(true);
    } catch (e) { /* affiché par setOnline */ }
  }

  function refreshCurrent(soft) { loadOverview(); if (S.page !== "home") render(soft); }

  function render(soft) {
    document.querySelectorAll(".nav button").forEach(b =>
      b.setAttribute("aria-current", b.dataset.page === S.page ? "page" : "false"));
    $("page-title").textContent = TITLES[S.page];
    S.renderGen++;
    ({ home: renderHome, stats: renderStats, live: renderLive, accounts: renderAccounts, manage: renderManage })[S.page](soft);
  }
  function page() {
    const main = $("main");
    main.textContent = "";
    return h("div", "page", null, main);
  }
  function card(parent, title, sub) {
    const c = h("section", "card", null, parent);
    if (title) {
      const head = h("div", "card-head", null, c);
      const d = h("div", null, null, head);
      h("h3", null, title, d);
      if (sub) h("p", null, sub, d);
      c.head = head;
    }
    return c;
  }
  function empty(parent, text) { return h("div", "empty", text, parent); }
  function failed(parent, e) { return h("div", "empty", "Erreur : " + e.message, parent); }

  // ------------------------------------------------------------------ événements
  const EV = {
    account_created: ["Nouveau compte", "good", "acc", "M12 5v14M5 12h14"],
    account_updated: ["Compte modifié", "", "acc", "M4 20h4L19 9l-4-4L4 16z"],
    account_deleted: ["Compte supprimé", "bad", "acc", "M5 7h14M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"],
    annonce: ["Annonce publiée", "", "ann", "M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zM16 8a5 5 0 0 1 0 8"],
    annonce_view: ["A vu l'annonce", "", "ann", "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"],
    report: ["Signalement", "warn", "mod", "M4 21V4h12l-2 4 2 4H4"],
    ban: ["Bannissement", "bad", "mod", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8"],
    unban: ["Ban levé", "good", "mod", "M20 6L9 17l-5-5"],
    auto_ban: ["Ban automatique", "bad", "sec", "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 9l6 6M15 9l-6 6"],
    ban_chat: ["Chat de ban", "warn", "mod", "M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z"],
    warning: ["Avertissement", "warn", "mod", "M12 3l10 18H2zM12 10v4M12 17v.5"],
    like: ["J'aime", "good", "oth", "M7 10v11H3V10zM7 10l4-7a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.4 7A2 2 0 0 1 17.6 21H7"],
    breaker: ["Disjoncteur", "bad", "sec", "M13 2L4 14h7l-1 8 9-12h-7z"],
    memory_trip: ["Mémoire dépassée", "bad", "sec", "M6 4h12v16H6zM9 8h6M9 12h6M9 16h6"],
    admin_login_failed: ["Connexion admin refusée", "bad", "sec", "M6 11V8a6 6 0 0 1 12 0v3M5 11h14v10H5z"],
    model_loaded: ["IA réveillée", "", "ia", "M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8"],
    model_unloaded: ["IA en veille", "", "ia", "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"],
    model_crash: ["IA arrêtée", "bad", "ia", "M12 3l10 18H2zM12 10v4M12 17v.5"],
    model_error: ["Erreur d'IA", "bad", "ia", "M12 3l10 18H2zM12 10v4M12 17v.5"],
    model_download: ["Téléchargement", "", "ia", "M12 3v12M7 10l5 5 5-5M4 21h16"],
    model_ready: ["IA installée", "good", "ia", "M20 6L9 17l-5-5"],
    prompt: ["Prompt modifié", "", "oth", "M4 20h4L19 9l-4-4L4 16z"],
    maintenance: ["Maintenance", "warn", "oth", "M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"],
    server_start: ["Serveur démarré", "good", "oth", "M5 12l5 5L20 7"],
  };
  const NOTIFY = new Set(["account_created", "account_deleted", "report", "ban_chat", "auto_ban", "breaker", "memory_trip",
    "admin_login_failed", "model_crash", "model_error"]);
  const GROUPS = [["all", "Tout"], ["acc", "Comptes"], ["ann", "Annonces"], ["mod", "Modération"], ["sec", "Sécurité"],
    ["ia", "IA"], ["oth", "Autres"]];
  function evMeta(e) { return EV[e.type] || [e.type, "", "oth", "M12 8v4M12 16v.5M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z"]; }
  function evRow(e, parent, isNew) {
    const [label, tone, , icon] = evMeta(e);
    const row = h("div", "ev" + (isNew ? " new" : ""), null, parent);
    const ic = h("div", "ev-icon " + (tone ? "tone-" + tone : ""), null, row);
    svgIcon(icon, ic);
    const body = h("div", "main", null, row);
    let what = e.text || "";
    let who = e.pseudo || "";
    if (who && what.toLowerCase().startsWith(who.toLowerCase() + " ")) {
      what = what.slice(who.length + 1);
      what = what.charAt(0).toUpperCase() + what.slice(1);
    }
    if (who) {
      const w = h("div", null, null, body);
      h("span", "muted small", "Pseudo ", w);
      h("span", "who", who, w);
    } else {
      h("div", "who", label, body);
    }
    h("div", "what", what, body);
    h("div", "when", (who ? label + " · " : "") + ago(e.ts), body);
    if (e.account_id) {
      row.classList.add("click");
      row.style.cursor = "pointer";
      row.addEventListener("click", () => openAccount(e.account_id));
    }
    return row;
  }
  async function pollEvents() {
    if (!S.token || document.hidden && S.lastId && !("Notification" in window)) return;
    try {
      const j = await api(`/events?after_id=${S.lastId}&limit=100`);
      const fresh = j.events;
      if (!fresh.length) return;
      const first = S.lastId === 0;
      S.lastId = Math.max(S.lastId, ...fresh.map(e => e.id));
      S.events = fresh.concat(S.events).slice(0, 400);
      if (!first) {
        if (S.page !== "live") S.unseenLive += fresh.length;
        updateBadges();
        notify(fresh.filter(e => NOTIFY.has(e.type)));
        if (S.page === "live") renderLiveList(fresh.map(e => e.id));
        if (S.page === "home") renderHomeEvents();
      }
    } catch (e) { /* réessai au prochain tour */ }
  }
  function notify(list) {
    if (!list.length) return;
    if (navigator.vibrate) { try { navigator.vibrate(120); } catch (e) { /* rien */ } }
    if (!("Notification" in window) || Notification.permission !== "granted" || !document.hidden) return;
    list.slice(0, 3).forEach(e => {
      try { new Notification("NEXO · " + evMeta(e)[0], { body: e.text, tag: "nexo-" + e.id }); } catch (err) { /* rien */ }
    });
  }

  // ------------------------------------------------------------------ ACCUEIL
  function renderHome(soft) {
    const o = S.overview;
    if (soft && S.page !== "home") return;
    const p = page();
    if (!o) { empty(p, "Chargement…"); return; }
    // bandeau d'état
    const ban = h("div", "banner", null, p);
    let tone = "ok", icon = "M20 6L9 17l-5-5", title = "Serveur en ligne", sub = `NEXO ${o.version} · allumé depuis ${duration(o.uptime_s)}`;
    if (o.maintenance) { tone = "warn"; icon = "M12 3l10 18H2zM12 10v4M12 17v.5"; title = "Maintenance en cours"; sub = "Le site reçoit « NEXO est en maintenance »."; }
    else if (o.breaker.remaining_s > 0) {
      tone = "bad"; icon = "M13 2L4 14h7l-1 8 9-12h-7z";
      title = o.breaker.reason === "memory" ? "Pause : mémoire des IA dépassée" : "Pause : trop de requêtes";
      sub = `Reprise dans ${Math.ceil(o.breaker.remaining_s)} s`;
    }
    ban.classList.add(tone);
    svgIcon(icon, ban).setAttribute("class", "icon");
    const bt = h("div", null, title, ban);
    h("small", null, sub, bt);

    // chiffres
    const hero = card(p, "Requêtes aujourd'hui");
    h("div", "hero", nf.format(o.requests.today), hero);
    h("div", "muted small", `${nf.format(o.requests.month)} ce mois-ci · ${nf.format(o.requests.total)} au total` +
      (o.requests.errors_today ? ` · ${o.requests.errors_today} en erreur aujourd'hui` : ""), hero);
    const tiles = h("div", "tiles", null, p);
    const tile = (label, value, sub2, onClick) => {
      const t = h("div", "tile", null, tiles);
      h("div", "label", label, t);
      h("div", "value", value, t);
      if (sub2) h("div", "sub", sub2, t);
      if (onClick) { t.style.cursor = "pointer"; t.addEventListener("click", onClick); }
    };
    tile("Comptes", nf.format(o.accounts.total), `+${o.accounts.today} aujourd'hui`, () => navTo("accounts"));
    tile("Actifs aujourd'hui", nf.format(o.accounts.active_today), `${nf.format(o.accounts.devices)} appareils connus`);
    tile("Signalements", nf.format(o.reports_open), "à traiter", () => navTo("manage", "mod"));
    tile("Bans actifs", nf.format(o.bans_active), `${nf.format(o.likes)} j'aime reçus`, () => navTo("manage", "mod"));

    // mémoire
    const s = o.system || {};
    const budget = 6656;
    const mem = card(p, "Mémoire des IA", "Limite : 6,5 Go. Au-delà, tout est coupé 1 minute.");
    const ai = s.ai_used || 0;
    const pct = Math.min(100, (ai / budget) * 100);
    const meter = h("div", "meter", null, mem);
    const tr = h("div", "meter-track", null, meter);
    tr.setAttribute("role", "meter");
    tr.setAttribute("aria-valuemin", "0"); tr.setAttribute("aria-valuemax", String(budget)); tr.setAttribute("aria-valuenow", String(ai));
    tr.setAttribute("aria-label", "Mémoire utilisée par les IA");
    const fill = h("div", "meter-fill" + (pct > 90 ? " bad" : pct > 70 ? " warn" : ""), null, tr);
    fill.style.width = pct.toFixed(1) + "%";
    const lg = h("div", "meter-legend", null, meter);
    h("span", null, `${go(ai)} utilisés par les IA`, lg);
    h("span", null, `${Math.round(pct)} %`, lg);
    const kv = h("dl", "kv", null, mem);
    const add = (k, v) => { h("dt", null, k, kv); h("dd", null, v, kv); };
    if (s.mem_total) add("RAM du Jetson", `${go(s.mem_used)} / ${go(s.mem_total)}`);
    if (s.cpu != null) add("Processeur", `${Math.round(s.cpu)} %`);
    if (s.gpu != null) add("GPU", `${Math.round(s.gpu)} %`);
    if (s.temp_cpu != null) add("Température", `${Math.round(s.temp_cpu)} °C` + (s.temp_gpu != null ? ` (GPU ${Math.round(s.temp_gpu)} °C)` : ""));

    // IA
    const mc = card(p, "Les IA", "Elles s'éteignent seules quand personne ne les utilise.");
    renderModels(mc, o.models);

    // derniers événements
    const ec = card(p, "Dernières activités");
    const all = btn("Tout voir", "sm ghost", () => navTo("live"), ec.head);
    all.style.marginLeft = "auto";
    h("div", "list", null, ec).id = "home-events";
    renderHomeEvents();
  }
  function renderHomeEvents() {
    const box = $("home-events");
    if (!box) return;
    box.textContent = "";
    const list = S.events.slice(0, 6);
    if (!list.length) empty(box, "Rien pour l'instant.");
    list.forEach(e => evRow(e, box));
  }
  function navTo(pageName, sub) {
    S.page = pageName;
    if (sub) S.sub[pageName] = sub;
    if (pageName === "live") { S.unseenLive = 0; updateBadges(); }
    render();
    window.scrollTo(0, 0);
  }

  function modelState(m) {
    const d = m.download || {};
    if (!m.enabled) return ["Désactivée", "off"];
    if (d.state && d.state !== "ready") {
      if (d.state === "error") return ["Erreur d'installation", "bad"];
      return [`Installation ${Math.round(d.pct || 0)} %`, "warn"];
    }
    if (m.in_use) return ["Au travail", ""];
    if (m.loaded) return ["Réveillée", ""];
    return ["En veille", "off"];
  }
  function renderModels(parent, models) {
    const list = h("div", "list", null, parent);
    Object.keys(models || {}).forEach(k => {
      const m = models[k];
      const row = h("div", "model", null, list);
      const sw = h("div", "swatch", null, row);
      sw.style.background = `var(${MODEL_COLOR[k] || "--axis"})`;
      const main = h("div", "main", null, row);
      h("div", "title", `${m.name} · ${m.params}`, main);
      const [label, tone] = modelState(m);
      const info = [];
      if (m.loaded) info.push(`${nf.format(m.rss_mb)} Mo`);
      if (m.loaded && m.idle_s != null && !m.in_use) info.push(`veille dans ${duration(Math.max(0, m.sleep_after_s - m.idle_s))}`);
      if (m.waiting) info.push(`${m.waiting} en attente`);
      h("div", "desc", info.join(" · ") || (m.loaded ? "" : "0 Mo · se réveille à la première demande"), main);
      const d = m.download || {};
      if (d.state && d.state !== "ready" && d.state !== "error") {
        const pr = h("div", "progress", null, main);
        h("div", null, null, pr).style.width = (d.pct || 0) + "%";
      }
      const st = h("span", "state", null, row);
      const dot = h("span", "dot " + tone, null, st);
      dot.style.display = "inline-block"; dot.style.marginRight = "6px";
      st.appendChild(document.createTextNode(label));
    });
  }

  // ------------------------------------------------------------------ STATS
  function seg(parent, items, current, onPick) {
    const s = h("div", "seg", null, parent);
    s.setAttribute("role", "tablist");
    items.forEach(([key, label]) => {
      const b = h("button", null, label, s);
      b.type = "button";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", key === current ? "true" : "false");
      b.addEventListener("click", () => onPick(key));
    });
    return s;
  }
  function chips(parent, items, current, onPick) {
    const c = h("div", "chips", null, parent);
    items.forEach(([key, label]) => {
      const b = h("button", "chip", label, c);
      b.type = "button";
      b.setAttribute("aria-pressed", key === current ? "true" : "false");
      b.addEventListener("click", () => onPick(key));
    });
    return c;
  }
  function renderStats() {
    const p = page();
    seg(p, [["req", "Requêtes"], ["sys", "Système"]], S.sub.stats, k => { S.sub.stats = k; render(); });
    if (S.sub.stats === "sys") return renderSystem(p);
    chips(p, [[7, "7 jours"], [30, "30 jours"], [90, "90 jours"]], S.statsDays, d => { S.statsDays = d; render(); });
    const gen = S.renderGen;
    const c1 = card(p, "Requêtes par jour", "Messages envoyés aux IA, par modèle");
    const b1 = h("div", null, null, c1);
    empty(b1, "Chargement…");
    const c2 = card(p, "Requêtes par mois", "12 derniers mois");
    const b2 = h("div", null, null, c2);
    const grid = h("div", "grid2", null, p);
    const c3 = card(grid, "Heures d'activité", "Toutes IA confondues, heure de Paris");
    const b3 = h("div", null, null, c3);
    const c4 = card(grid, "Nouveaux comptes par jour");
    const b4 = h("div", null, null, c4);
    const c5 = card(p, "Niveaux de réflexion", "Nombre de réponses réussies et temps moyen");
    const c6 = card(p, "Résultat des requêtes");
    api(`/stats?days=${S.statsDays}&months=12`).then(st => {
      if (gen !== S.renderGen) return;
      const series = ["zephyr", "oxygene", "elisa"].map(k => ({ name: MODEL_NAME[k], color: MODEL_COLOR[k], values: st.per_day[k] || [] }));
      const dayShort = d => { const [, m, dd] = d.split("-"); return `${+dd}/${+m}`; };
      const dayLong = d => { const [y, m, dd] = d.split("-"); return `${+dd} ${MONTHS_LONG[+m - 1]} ${y}`; };
      NexoCharts.columns(b1, { labels: st.days, series, fmtLabel: dayShort, fmtLong: dayLong, xTitle: "Jour", title: "Requêtes par jour" });
      const monthShort = mk => { const [, m] = mk.split("-"); return MONTHS[+m - 1]; };
      const monthLong = mk => { const [y, m] = mk.split("-"); return `${MONTHS_LONG[+m - 1]} ${y}`; };
      NexoCharts.columns(b2, { labels: st.months, xTitle: "Mois", title: "Requêtes par mois", fmtLabel: monthShort, fmtLong: monthLong,
        series: ["zephyr", "oxygene", "elisa"].map(k => ({ name: MODEL_NAME[k], color: MODEL_COLOR[k], values: st.per_month[k] || [] })) });
      NexoCharts.columns(b3, { labels: st.hours.map((_, i) => i), xTitle: "Heure", title: "Heures d'activité", height: 170,
        fmtLabel: v => v + " h", fmtLong: v => `${v} h – ${v + 1} h`,
        series: [{ name: "Requêtes", color: "--s1", values: st.hours }] });
      NexoCharts.columns(b4, { labels: st.days, xTitle: "Jour", title: "Nouveaux comptes", height: 170, fmtLabel: dayShort, fmtLong: dayLong,
        series: [{ name: "Comptes", color: "--s1", values: st.accounts_per_day }] });
      // niveaux de réflexion : tableau
      const t = h("table", "dtable", null, c5);
      const hr = h("tr", null, null, h("thead", null, null, t));
      ["IA", "Niveau", "Réponses", "Temps moyen"].forEach(x => h("th", null, x, hr));
      const tb = h("tbody", null, null, t);
      const order = { faible: 0, moyen: 1, eleve: 2 };
      st.by_effort.sort((a, b) => (a.model > b.model ? 1 : a.model < b.model ? -1 : order[a.effort] - order[b.effort]));
      if (!st.by_effort.length) { const r = h("tr", null, null, tb); const td = h("td", null, "Aucune donnée", r); td.colSpan = 4; }
      st.by_effort.forEach(r => {
        const row = h("tr", null, null, tb);
        h("td", null, MODEL_NAME[r.model] || r.model, row);
        h("td", null, EFFORT[r.effort] || r.effort, row);
        h("td", null, nf.format(r.n), row);
        h("td", null, r.ms ? (r.ms / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + " s" : "—", row);
      });
      const STATUS = { ok: "Réussies", error: "Erreurs", timeout: "Trop longues", unavailable: "IA indisponible", cancelled: "Annulées", refused: "Refusées (contenu)" };
      const t2 = h("table", "dtable", null, c6);
      const hr2 = h("tr", null, null, h("thead", null, null, t2));
      ["Résultat", "Nombre"].forEach(x => h("th", null, x, hr2));
      const tb2 = h("tbody", null, null, t2);
      if (!st.status.length) { const r = h("tr", null, null, tb2); const td = h("td", null, "Aucune donnée", r); td.colSpan = 2; }
      st.status.sort((a, b) => b.n - a.n).forEach(r => {
        const row = h("tr", null, null, tb2);
        h("td", null, STATUS[r.status] || r.status, row);
        h("td", null, nf.format(r.n), row);
      });
    }).catch(e => { if (gen === S.renderGen) { b1.textContent = ""; failed(b1, e); } });
  }

  function renderSystem(p) {
    chips(p, [[60, "1 heure"], [360, "6 heures"], [1440, "24 heures"], [10080, "7 jours"]], S.sysMinutes, m => { S.sysMinutes = m; render(); });
    const gen = S.renderGen;
    const c1 = card(p, "RAM partagée du Jetson", "Mémoire utilisée par tout le Jetson et par les IA seules (Go)");
    const b1 = h("div", null, null, c1);
    empty(b1, "Chargement…");
    const c2 = card(p, "Processeur et GPU", "Utilisation en %");
    const b2 = h("div", null, null, c2);
    const c3 = card(p, "Températures", "°C");
    const b3 = h("div", null, null, c3);
    api(`/system?minutes=${S.sysMinutes}`).then(sy => {
      if (gen !== S.renderGen) return;
      const rows = sy.rows;
      const xs = rows.map(r => r.ts);
      const long = S.sysMinutes > 1440;
      const fmtX = t => { const d = new Date(t); return long ? `${d.getDate()}/${d.getMonth() + 1}` : hm(t); };
      const fmtLong = t => dateLong(t);
      const gb = v => v == null ? null : Math.round((v / 1024) * 100) / 100;
      const total = rows.length ? gb(rows[rows.length - 1].mem_total) : 8;
      NexoCharts.lines(b1, { xs, fmtX, fmtLong, title: "RAM partagée", yMax: total, xTitle: "Heure",
        fmtY: v => v.toLocaleString("fr-FR") + " Go", fmtV: v => v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " Go",
        ref: { value: sy.budget_mb / 1024, label: "Limite IA 6,5 Go" },
        series: [{ name: "Jetson (total utilisé)", color: "--s1", values: rows.map(r => gb(r.mem_used)) },
                 { name: "IA", color: "--s2", values: rows.map(r => gb(r.ai_used)) }] });
      const hasGpu = rows.some(r => r.gpu != null);
      NexoCharts.lines(b2, { xs, fmtX, fmtLong, title: "Processeur et GPU", yMax: 100, xTitle: "Heure",
        fmtY: v => v + " %", fmtV: v => Math.round(v) + " %",
        series: [{ name: "Processeur", color: "--s1", values: rows.map(r => r.cpu) }].concat(
          hasGpu ? [{ name: "GPU", color: "--s2", values: rows.map(r => r.gpu) }] : []) });
      const hasT = rows.some(r => r.temp_cpu != null || r.temp_gpu != null);
      if (!hasT) { empty(b3, "Pas de capteur de température sur cette machine (il y en a sur le Jetson)."); return; }
      NexoCharts.lines(b3, { xs, fmtX, fmtLong, title: "Températures", yMax: 60, xTitle: "Heure",
        fmtY: v => v + " °C", fmtV: v => Math.round(v) + " °C",
        series: [{ name: "Processeur", color: "--s1", values: rows.map(r => r.temp_cpu) },
                 { name: "GPU", color: "--s2", values: rows.map(r => r.temp_gpu) }] });
    }).catch(e => { if (gen === S.renderGen) { b1.textContent = ""; failed(b1, e); } });
  }

  // ------------------------------------------------------------------ DIRECT
  function renderLive() {
    const p = page();
    chips(p, GROUPS, S.liveFilter, k => { S.liveFilter = k; render(); });
    if ("Notification" in window && Notification.permission === "default") {
      const nc = h("div", "banner", null, p);
      svgIcon("M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21h4", nc).setAttribute("class", "icon");
      const t = h("div", null, "Notifications", nc);
      t.style.flex = "1";
      h("small", null, "Reçois une alerte pour les comptes, signalements et incidents.", t);
      btn("Activer", "sm primary", () => Notification.requestPermission().then(() => render()), nc);
    }
    const c = card(p);
    const list = h("div", "list", null, c);
    list.id = "live-list";
    const more = btn("Voir plus ancien", "full", loadOlder, c);
    more.id = "live-more";
    renderLiveList();
  }
  function filtered() { return S.events.filter(e => S.liveFilter === "all" || evMeta(e)[2] === S.liveFilter); }
  function renderLiveList(newIds) {
    const list = $("live-list");
    if (!list) return;
    const fresh = new Set(newIds || []);
    list.textContent = "";
    const ev = filtered();
    if (!ev.length) empty(list, "Aucun événement.");
    ev.slice(0, 200).forEach(e => evRow(e, list, fresh.has(e.id)));
  }
  async function loadOlder() {
    const oldest = S.events.length ? S.events[S.events.length - 1].id : 0;
    if (!oldest) return;
    try {
      const j = await api(`/events?before_id=${oldest}&limit=100`);
      if (!j.events.length) { toast("Plus rien avant."); return; }
      S.events = S.events.concat(j.events).slice(0, 1000);
      renderLiveList();
    } catch (e) { toast(e.message); }
  }

  // ------------------------------------------------------------------ COMPTES
  function renderAccounts() {
    const p = page();
    const tb = h("div", "toolbar", null, p);
    const q = h("input", "input", null, tb);
    q.type = "search"; q.placeholder = "Rechercher un pseudo"; q.value = S.accQuery; q.setAttribute("aria-label", "Rechercher un pseudo");
    const sort = h("select", "input", null, tb);
    sort.style.flex = "0 0 auto";
    sort.setAttribute("aria-label", "Trier");
    [["recent", "Plus récents"], ["active", "Actifs récemment"], ["messages", "Plus de messages"], ["name", "Par nom"]].forEach(([v, l]) => {
      const o = h("option", null, l, sort); o.value = v; if (v === S.accSort) o.selected = true;
    });
    const c = card(p);
    const info = h("div", "muted small", "", c);
    const list = h("div", "list", null, c);
    const more = btn("Voir plus", "full", () => load(true), c);
    more.hidden = true;
    let offset = 0, timer = 0;
    const gen = S.renderGen;
    async function load(append) {
      if (!append) { offset = 0; list.textContent = ""; }
      try {
        const j = await api(`/accounts?q=${encodeURIComponent(S.accQuery)}&sort=${S.accSort}&offset=${offset}&limit=50`);
        if (gen !== S.renderGen) return;
        info.textContent = `${nf.format(j.total)} compte(s)`;
        if (!j.accounts.length && !append) empty(list, S.accQuery ? "Aucun pseudo ne correspond." : "Aucun compte pour l'instant.");
        j.accounts.forEach(a => accRow(a, list));
        offset += j.accounts.length;
        more.hidden = offset >= j.total;
      } catch (e) { failed(list, e); }
    }
    q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { S.accQuery = q.value.trim(); load(false); }, 300); });
    sort.addEventListener("change", () => { S.accSort = sort.value; load(false); });
    load(false);
  }
  function initials(name) { return (name || "?").trim().charAt(0).toUpperCase() || "?"; }
  function accRow(a, list) {
    const row = h("div", "row click", null, list);
    row.tabIndex = 0;
    h("div", "avatar", initials(a.username), row);
    const main = h("div", "main", null, row);
    h("div", "title", a.username, main);
    h("div", "desc", `${nf.format(a.messages)} message(s) · vu ${ago(a.last_seen)}`, main);
    const side = h("div", "side", null, row);
    if (a.banned_until && a.banned_until > Date.now()) {
      const b = h("span", "state tone-bad", "Banni", side);
      b.title = "jusqu'au " + dateLong(a.banned_until);
    } else {
      h("span", null, "créé " + ago(a.created_at), side);
    }
    const open = () => openAccount(a.id);
    row.addEventListener("click", open);
    row.addEventListener("keydown", e => { if (e.key === "Enter") open(); });
  }

  // ------------------------------------------------------------------ fenêtres
  function openSheet(build) {
    closeSheet();
    const bg = h("div", "sheet-bg", null, $("sheet-root"));
    const sh = h("div", "sheet", null, bg);
    sh.setAttribute("role", "dialog");
    sh.setAttribute("aria-modal", "true");
    h("div", "grip", null, sh);
    bg.addEventListener("click", e => { if (e.target === bg) closeSheet(); });
    document.addEventListener("keydown", escClose);
    build(sh);
    return sh;
  }
  function escClose(e) { if (e.key === "Escape") closeSheet(); }
  function closeSheet() {
    $("sheet-root").textContent = "";
    document.removeEventListener("keydown", escClose);
  }

  async function openAccount(id) {
    let a;
    try { a = await api(`/accounts/${encodeURIComponent(id)}`); } catch (e) { toast(e.status === 404 ? "Ce compte n'existe plus." : e.message); return; }
    openSheet(sh => {
      const top = h("div", "row", null, sh);
      top.style.borderTop = "0";
      const av = h("div", "avatar", null, top);
      av.style.width = av.style.height = "56px";
      if (a.avatar && /^data:image\/(png|jpeg|webp);base64,/.test(a.avatar)) {
        const img = h("img", null, null, av); img.src = a.avatar; img.alt = "";
      } else av.textContent = initials(a.username);
      const tm = h("div", "main", null, top);
      h("h3", null, a.username, tm);
      h("div", "desc", `Compte n° ${a.id} · appareil ${a.device || "?"} · réseau ${a.network || "?"}`, tm);
      const kv = h("dl", "kv", null, sh);
      const add = (k, v) => { h("dt", null, k, kv); h("dd", null, v, kv); };
      add("Créé", dateLong(a.created_at));
      add("Dernière visite", ago(a.last_seen));
      add("Messages", nf.format(a.messages));
      add("Mot de passe", a.has_password ? "Oui (chiffré, illisible même pour toi)" : "Non");
      if (a.user_info) add("Infos perso", a.user_info);
      if (a.devices_on_network > 1) add("Même réseau", `${a.devices_on_network} appareils`);
      if (a.requests && a.requests.length) add("Utilisation", a.requests.map(r => `${MODEL_NAME[r.model] || r.model} ${r.n}`).join(" · "));
      const activeBan = (a.bans || []).find(b => !b.lifted_at && b.ends_at > Date.now());
      if (activeBan) add("Banni", `jusqu'au ${activeBan.ends_at - Date.now() > 50 * 365 * 864e5 ? "… définitivement" : dateLong(activeBan.ends_at)} · ${activeBan.message || ""}`);

      const actions = h("div", "actions", null, sh);
      btn("Avertir", "", () => warnForm(a), actions);
      btn("Bannir", "danger", () => banForm({ account_id: a.id, name: a.username }), actions);
      btn("Supprimer le compte", "ghost", async () => {
        if (!confirm(`Supprimer définitivement le compte « ${a.username} » ?`)) return;
        try { await api(`/accounts/${a.id}/delete`, "POST"); toast("Compte supprimé"); closeSheet(); if (S.page === "accounts") render(); }
        catch (e) { toast(e.message); }
      }, actions).classList.add("tone-bad");

      if (a.views && a.views.length) {
        h("div", "section-title", "Annonces vues", sh);
        const l = h("div", "list", null, sh);
        a.views.forEach(v => { const r = h("div", "row", null, l); const m = h("div", "main", null, r); h("div", "title", v.title || "Annonce", m); h("div", "side", ago(v.ts), r); });
      }
      if (a.reports && a.reports.length) {
        h("div", "section-title", "Ses signalements", sh);
        const l = h("div", "list", null, sh);
        a.reports.forEach(v => { const r = h("div", "row", null, l); const m = h("div", "main", null, r); h("div", "desc", v.message, m); h("div", "side", ago(v.ts), r); });
      }
      if (a.events && a.events.length) {
        h("div", "section-title", "Historique", sh);
        const l = h("div", "list", null, sh);
        a.events.forEach(e => evRow(e, l));
      }
    });
  }

  function warnForm(a) {
    openSheet(sh => {
      h("h3", null, `Avertir ${a.username}`, sh);
      h("p", "muted small", "Le message s'affiche sur son écran à sa prochaine visite.", sh);
      const t = h("textarea", "input", null, sh);
      t.maxLength = 300; t.placeholder = "Ton message";
      const act = h("div", "actions", null, sh);
      btn("Envoyer", "primary", async () => {
        if (!t.value.trim()) return;
        try { await api(`/accounts/${a.id}/warn`, "POST", { message: t.value.trim() }); toast("Avertissement envoyé"); closeSheet(); }
        catch (e) { toast(e.message); }
      }, act);
      btn("Annuler", "ghost", closeSheet, act);
      setTimeout(() => t.focus(), 50);
    });
  }

  function banForm(target) {
    openSheet(sh => {
      h("h3", null, `Bannir ${target.name}`, sh);
      const f1 = h("div", "field", null, sh);
      h("label", null, "Durée", f1);
      const dur = h("select", "input", null, f1);
      [[10, "10 minutes"], [60, "1 heure"], [1440, "24 heures"], [10080, "7 jours"], [43200, "30 jours"], [0, "Définitif"]].forEach(([v, l]) => {
        const o = h("option", null, l, dur); o.value = String(v); if (v === 1440) o.selected = true;
      });
      const f2 = h("div", "field", null, sh);
      h("label", null, "Raison (affichée à la personne)", f2);
      const msg = h("input", "input", null, f2);
      msg.maxLength = 300; msg.placeholder = "Ex. : spam, insultes…";
      const scope = ["identity"];
      if (target.account_id) scope.push("account");
      const ipl = h("label", "check", null, sh);
      const ip = h("input", null, null, ipl); ip.type = "checkbox";
      ipl.appendChild(document.createTextNode("Bloquer aussi son réseau (tous les appareils de sa box)"));
      h("p", "muted small", target.account_id ? "Le compte et l'appareil sont bannis." : "L'appareil est banni.", sh);
      const act = h("div", "actions", null, sh);
      btn("Bannir", "danger", async () => {
        const minutes = Number(dur.value);
        const body = { minutes: minutes || null, message: msg.value.trim() || "Décision de l'équipe NEXO",
          scope: scope.concat(ip.checked ? ["ip"] : []) };
        if (target.account_id) body.account_id = target.account_id;
        if (target.report_id) body.report_id = target.report_id;
        try { await api("/bans", "POST", body); toast(`${target.name} est banni`); closeSheet(); loadOverview(); if (S.page !== "home") render(); }
        catch (e) { toast(e.message); }
      }, act);
      btn("Annuler", "ghost", closeSheet, act);
    });
  }

  // ------------------------------------------------------------------ GESTION
  function renderManage() {
    const p = page();
    seg(p, [["mod", "Modération"], ["ann", "Annonces"], ["ia", "IA"], ["sec", "Sécurité"]], S.sub.manage, k => { S.sub.manage = k; render(); });
    ({ mod: manageMod, ann: manageAnn, ia: manageIA, sec: manageSec })[S.sub.manage](p);
  }

  function manageMod(p) {
    const gen = S.renderGen;
    const c1 = card(p, "Signalements", "Envoyés depuis les paramètres du site");
    const l1 = h("div", "list", null, c1);
    const c2 = card(p, "Chats de ban", "Messages des personnes bannies");
    const l2 = h("div", "list", null, c2);
    const c3 = card(p, "Bannissements actifs");
    const l3 = h("div", "list", null, c3);
    api("/reports").then(j => {
      if (gen !== S.renderGen) return;
      if (!j.reports.length) empty(l1, "Aucun signalement à traiter.");
      j.reports.forEach(r => {
        const row = h("div", "row", null, l1);
        const m = h("div", "main", null, row);
        h("div", "title", r.pseudo || "Anonyme", m);
        h("div", "desc", r.message, m);
        h("div", "desc", ago(r.ts), m);
        const side = h("div", null, null, row);
        side.style.display = "grid"; side.style.gap = "6px";
        btn("Traité", "sm", async () => {
          try { await api(`/reports/${r.id}/resolve`, "POST"); row.remove(); loadOverview(); } catch (e) { toast(e.message); }
        }, side);
        btn("Bannir", "sm ghost", () => banForm({ report_id: r.id, account_id: r.account_id, name: r.pseudo || "l'auteur" }), side)
          .classList.add("tone-bad");
      });
    }).catch(e => failed(l1, e));
    api("/banchats").then(j => {
      if (gen !== S.renderGen) return;
      if (!j.chats.length) empty(l2, "Aucun message.");
      j.chats.forEach(cht => {
        const row = h("div", "row click", null, l2);
        h("div", "avatar", initials(cht.pseudo), row);
        const m = h("div", "main", null, row);
        h("div", "title", cht.pseudo, m);
        h("div", "desc", (cht.last && cht.last.sender === "admin" ? "Toi : " : "") + (cht.last ? cht.last.text : ""), m);
        const side = h("div", "side", ago(cht.last_ts), row);
        if (cht.last && cht.last.sender === "user") { h("br", null, null, side); h("span", "state tone-warn", "à répondre", side); }
        row.addEventListener("click", () => openChat(cht));
      });
    }).catch(e => failed(l2, e));
    api("/bans").then(j => {
      if (gen !== S.renderGen) return;
      if (!j.bans.length) empty(l3, "Personne n'est banni.");
      const TGT = { account: "compte", identity: "appareil", ip: "réseau" };
      j.bans.forEach(b => {
        const row = h("div", "row", null, l3);
        const m = h("div", "main", null, row);
        h("div", "title", b.pseudo || "Inconnu", m);
        const forever = b.ends_at - Date.now() > 50 * 365 * 864e5;
        h("div", "desc", `${b.message || ""} · ${(b.targets || [b.target_type]).map(t => TGT[t] || t).join(" + ")}`, m);
        h("div", "desc", (forever ? "Définitif" : "Jusqu'au " + dateLong(b.ends_at)) + (b.source === "auto" ? " · automatique (anti-spam)" : ""), m);
        btn("Lever", "sm", async () => {
          if (!confirm(`Lever le ban de ${b.pseudo || "cette personne"} ?`)) return;
          try { await api(`/bans/${b.id}/lift`, "POST"); row.remove(); toast("Ban levé"); loadOverview(); } catch (e) { toast(e.message); }
        }, row);
      });
    }).catch(e => failed(l3, e));
  }

  async function openChat(cht) {
    let j;
    try { j = await api(`/banchats/${encodeURIComponent(cht.key)}`); } catch (e) { toast(e.message); return; }
    openSheet(sh => {
      h("h3", null, `Chat avec ${cht.pseudo}`, sh);
      h("p", "muted small", cht.banned_until ? `Banni jusqu'au ${dateLong(cht.banned_until)} · ${cht.ban_message || ""}` : "N'est plus banni.", sh);
      const box = h("div", null, null, sh);
      j.messages.forEach(m => {
        const b = h("div", "bubble " + (m.sender === "admin" ? "admin" : "user"), m.text, box);
        h("small", null, ago(m.ts), b);
      });
      const t = h("textarea", "input", null, sh);
      t.maxLength = 500; t.placeholder = "Ta réponse"; t.style.marginTop = "10px"; t.style.minHeight = "80px";
      const act = h("div", "actions", null, sh);
      btn("Répondre", "primary", async () => {
        if (!t.value.trim()) return;
        try { await api(`/banchats/${encodeURIComponent(cht.key)}`, "POST", { message: t.value.trim() }); toast("Réponse envoyée"); closeSheet(); render(); }
        catch (e) { toast(e.message); }
      }, act);
      if (cht.account_id) btn("Voir le compte", "", () => openAccount(cht.account_id), act);
    });
  }

  function manageAnn(p) {
    const gen = S.renderGen;
    const c = card(p, "Nouvelle annonce", "S'affiche sur le site (nouveautés). Une seule annonce active à la fois.");
    const f1 = h("div", "field", null, c); h("label", null, "Titre", f1);
    const title = h("input", "input", null, f1); title.maxLength = 120; title.placeholder = "Ex. : Nouveau modèle ZÉPHYR";
    const f2 = h("div", "field", null, c); h("label", null, "Texte", f2);
    const text = h("textarea", "input", null, f2); text.maxLength = 2000;
    const f3 = h("div", "field", null, c); h("label", null, "Image (adresse https, facultatif)", f3);
    const img = h("input", "input", null, f3); img.type = "url"; img.placeholder = "https://…";
    btn("Publier", "primary full", async () => {
      if (!title.value.trim()) { toast("Il faut un titre."); return; }
      try {
        await api("/annonces", "POST", { title: title.value.trim(), text: text.value.trim(), image: img.value.trim(), active: true });
        toast("Annonce publiée"); render();
      } catch (e) { toast(e.message); }
    }, c);
    const c2 = card(p, "Annonces publiées");
    const l = h("div", "list", null, c2);
    api("/annonces").then(j => {
      if (gen !== S.renderGen) return;
      if (!j.annonces.length) empty(l, "Aucune annonce.");
      j.annonces.forEach(a => {
        const row = h("div", "row", null, l);
        const m = h("div", "main", null, row);
        h("div", "title", a.title, m);
        h("div", "desc", `${a.active ? "Active" : "Désactivée"} · ${ago(a.created_at)} · ${nf.format(a.views)} vue(s)`, m);
        const side = h("div", null, null, row);
        side.style.display = "grid"; side.style.gap = "6px";
        btn("Vues", "sm", () => openViews(a), side);
        btn(a.active ? "Désactiver" : "Activer", "sm ghost", async () => {
          try { await api(`/annonces/${encodeURIComponent(a.id)}/toggle`, "POST"); render(); } catch (e) { toast(e.message); }
        }, side);
      });
    }).catch(e => failed(l, e));
  }
  async function openViews(a) {
    let j;
    try { j = await api(`/annonces/${encodeURIComponent(a.id)}/views`); } catch (e) { toast(e.message); return; }
    openSheet(sh => {
      h("h3", null, `Vues de « ${a.title} »`, sh);
      h("p", "muted small", `${nf.format(j.views.length)} personne(s)`, sh);
      const l = h("div", "list", null, sh);
      if (!j.views.length) empty(l, "Personne ne l'a encore vue.");
      j.views.forEach(v => {
        const r = h("div", "row", null, l);
        h("div", "avatar", initials(v.pseudo), r);
        const m = h("div", "main", null, r);
        h("div", "title", v.pseudo || "Anonyme", m);
        h("div", "side", ago(v.ts), r);
      });
    });
  }

  function manageIA(p) {
    const gen = S.renderGen;
    const c = card(p, "État des IA");
    const box = h("div", null, null, c);
    const act = h("div", "actions", null, c);
    api("/models").then(j => {
      if (gen !== S.renderGen) return;
      renderModels(box, j.models);
      Object.keys(j.models).forEach(k => {
        const m = j.models[k];
        if (!m.enabled) return;
        if (m.loaded) btn(`Éteindre ${MODEL_NAME[k]}`, "sm", async () => {
          try { await api(`/models/${k}/unload`, "POST"); toast(`${MODEL_NAME[k]} éteinte`); render(); } catch (e) { toast(e.message); }
        }, act);
        else btn(`Réveiller ${MODEL_NAME[k]}`, "sm", async ev => {
          ev.target.disabled = true; ev.target.textContent = "Réveil…";
          try { await api(`/models/${k}/load`, "POST"); toast(`${MODEL_NAME[k]} réveillée`); render(); }
          catch (e) { toast(e.message); ev.target.disabled = false; }
        }, act);
      });
    }).catch(e => failed(box, e));
    const c2 = card(p, "Prompts système", "La date, l'heure et les règles de sécurité sont ajoutées automatiquement.");
    const pbox = h("div", null, null, c2);
    api("/prompts").then(j => {
      if (gen !== S.renderGen) return;
      Object.keys(j.prompts).forEach(k => {
        const pr = j.prompts[k];
        h("div", "section-title", (MODEL_NAME[k] || k) + (pr.custom ? " · modifié" : ""), pbox);
        const t = h("textarea", "input", null, pbox);
        t.value = pr.text; t.style.minHeight = "150px"; t.setAttribute("aria-label", "Prompt de " + (MODEL_NAME[k] || k));
        const a = h("div", "actions", null, pbox);
        a.style.marginTop = "8px";
        btn("Enregistrer", "sm primary", async () => {
          try { await api(`/prompts/${k}`, "PUT", { text: t.value }); toast("Prompt enregistré"); render(); } catch (e) { toast(e.message); }
        }, a);
        if (pr.custom) btn("Remettre l'original", "sm", async () => {
          try { await api(`/prompts/${k}`, "DELETE"); toast("Prompt d'origine remis"); render(); } catch (e) { toast(e.message); }
        }, a);
        const prev = btn("Voir le prompt complet", "sm ghost", () => { pre.hidden = !pre.hidden; }, a);
        prev.setAttribute("aria-expanded", "false");
        const pre = h("pre", "prompt", pr.preview, pbox);
        pre.hidden = true;
      });
    }).catch(e => failed(pbox, e));
  }

  function manageSec(p) {
    const gen = S.renderGen;
    const o = S.overview || {};
    const c0 = card(p, "Maintenance", "Le site affiche « NEXO est en maintenance » et les IA ne répondent plus.");
    const sw = h("label", "switch", null, c0.head);
    const inp = h("input", null, null, sw); inp.type = "checkbox"; inp.checked = !!o.maintenance; inp.setAttribute("aria-label", "Maintenance");
    h("span", null, null, sw);
    inp.addEventListener("change", async () => {
      try { await api("/maintenance", "POST", { on: inp.checked }); toast(inp.checked ? "Maintenance activée" : "Maintenance terminée"); loadOverview(); }
      catch (e) { toast(e.message); inp.checked = !inp.checked; }
    });
    const c1 = card(p, "Protections actives");
    const kv = h("dl", "kv", null, c1);
    const c2 = card(p, "Blocages depuis le démarrage");
    const kv2 = h("dl", "kv", null, c2);
    const c3 = card(p, "Incidents récents");
    const l3 = h("div", "list", null, c3);
    api("/security").then(j => {
      if (gen !== S.renderGen) return;
      const L = j.limits;
      const add = (k, v, box) => { h("dt", null, k, box || kv); h("dd", null, v, box || kv); };
      add("Par appareil", `${L.per_client.requests} messages / ${L.per_client.window_s} s`);
      add("Par adresse IP", `${L.per_ip.requests} messages / ${L.per_ip.window_s} s`);
      add("Par réseau", `${L.per_subnet.requests} messages / ${L.per_subnet.window_s} s`);
      add("Disjoncteur", `plus de ${L.breaker.requests} messages / ${L.breaker.window_s} s → pause ${L.breaker_cooldown_s} s`);
      add("Ban automatique", `${L.auto_ban.strikes} blocages en ${L.auto_ban.window_s / 60} min → ${L.auto_ban.ban_s / 60} min`);
      add("Mémoire des IA", `${go(L.memory_budget_mb)} → coupure ${L.memory_cooldown_s} s`);
      add("Charge actuelle", `${j.breaker.load} / ${L.breaker.requests} messages dans la dernière minute`);
      const B = { heavy: "Messages trop rapides", light: "Lectures trop rapides", action: "Actions trop rapides", flood: "Inondation (flood)",
        resume: "Reprises trop rapides", admin: "Jetons admin refusés", body: "Requêtes trop grosses" };
      const keys = Object.keys(j.blocks);
      if (!keys.length) add("Aucun", "Personne n'a été bloqué", kv2);
      keys.forEach(k => add(B[k] || k, nf.format(j.blocks[k]), kv2));
      if (!j.recent.length) empty(l3, "Aucun incident. 👍");
      j.recent.forEach(e => evRow(e, l3));
    }).catch(e => failed(kv, e));
    const c4 = card(p, "Cet appareil");
    const a = h("div", "actions", null, c4);
    if (stored()) btn("Verrouiller maintenant", "", () => lock(""), a);
    btn("Se déconnecter et oublier le jeton", "danger", () => {
      if (!confirm("Effacer le jeton de ce téléphone ?")) return;
      localStorage.removeItem(STORE);
      lock("");
      showLogin("full");
    }, a);
    h("p", "muted small", `Serveur : ${S.url}`, c4);
  }

  // ------------------------------------------------------------------ redimensionnement
  let rz = 0, lastW = window.innerWidth;
  window.addEventListener("resize", () => {
    if (Math.abs(window.innerWidth - lastW) < 40) return;
    lastW = window.innerWidth;
    clearTimeout(rz);
    rz = setTimeout(() => { if (S.token && S.page === "stats") render(); }, 250);
  });

  // ------------------------------------------------------------------ démarrage
  if (!window.crypto || !crypto.subtle) {
    document.body.textContent = "Ce navigateur ne permet pas de protéger le jeton (HTTPS obligatoire).";
    return;
  }
  showLogin(stored() ? "unlock" : "full");
})();
