  // ============================================================
  // À VENIR : interface de FRED (vidéo) et HAYWEN (photo ou texte -> modèle 3D). QUYN, elle, est déjà en service dans index.html.
  //   Ce fichier n'est PAS chargé par NEXO : il attend.
  //   Pour tout rebrancher dans index.html : python3 a-venir/brancher.py   (rien n'est modifié si un repère manque)
  //   Le code se place dans le grand script d'index.html : il utilise $id, IDB, fetch, rz… qui y existent déjà.
  // ============================================================
  document.head.insertAdjacentHTML('beforeend', `<style>
.media-row{ display:flex; flex-wrap:wrap; gap:8px; }
.media-3d{ position:relative; width:min(100%, 320px); aspect-ratio:1; border-radius:18px; overflow:hidden; background:var(--bg-2); display:grid; place-items:center; color:var(--muted); }
.media-3d img{ width:100%; height:100%; object-fit:cover; display:block; }
.media-3d > svg{ width:72px; height:72px; }
.media-3d span, .lib-3d{ position:absolute; left:10px; bottom:10px; padding:4px 10px; border-radius:99px; background:var(--card); color:var(--ink); font-size:12.5px; font-weight:600; }
.rz-bar{ height:6px; width:min(260px, 70vw); border-radius:3px; background:var(--bg-2); overflow:hidden; margin:2px 0 6px; }
.rz-bar i{ display:block; height:100%; width:0; border-radius:3px; background:var(--btn); transition:width .4s; }
/* Visionneuse 3D (HAYWEN) */
#viewer-3d .v3-stage{ flex:1; min-height:0; position:relative; margin:0 14px; border-radius:22px; overflow:hidden; background:radial-gradient(circle at 50% 40%, var(--card), var(--bg-2)); }
#viewer-3d canvas{ position:absolute; inset:0; width:100%; height:100%; display:block; touch-action:none; cursor:grab; }
#viewer-3d canvas:active{ cursor:grabbing; }
#v3-msg{ position:absolute; inset:0; display:grid; place-items:center; padding:24px; text-align:center; color:var(--ink-2); pointer-events:none; }
#viewer-3d .v3-foot{ padding:14px 14px calc(14px + env(safe-area-inset-bottom)); }
</style>`);
  $id('img-lightbox').insertAdjacentHTML('beforebegin', `
  <section class="page" id="viewer-3d" aria-label="Objet 3D" aria-hidden="true">
    <div class="page-head"><button class="round-btn" id="v3-close" type="button" aria-label="Fermer"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.75 10.88L19.75 13.12L15.45 13.12L6.17 12.57L6.33 12.22L12.89 18.56L12.02 19.52L4.25 12.55L4.25 11.45L12.02 4.48L12.89 5.44L6.33 11.78L6.17 11.43L15.45 10.88Z"/></svg></button><h2>Objet 3D</h2></div>
    <div class="v3-stage"><canvas id="v3-canvas" aria-label="Objet 3D : glisse pour le tourner, pince pour zoomer"></canvas><div id="v3-msg"></div></div>
    <div class="v3-foot"><button class="primary-btn full" id="v3-dl" type="button">Télécharger (.glb)</button></div>
  </section>`);
  const isLong = role => role === 'fred' || role === 'haywen';          // plusieurs minutes : réponse au fil de l'eau, qui reprend après une coupure

  // Suit un long travail du serveur : si la connexion se coupe (écran verrouillé, réseau…), on se rebranche en silence.
  async function followJob(url, stopUrl, sid, body, onEvent){
    let fin = null, tries = 0, restarts = 0, resume = false, progressed = false;
    while (!fin) {
      try {
        const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(resume ? {message: body.message, effort: body.effort, session_id: sid, resume: true} : Object.assign({session_id: sid, resume: false}, body)), signal: currentAbort.signal});
        if (!r.ok) { const er = await httpError(r); er.fatal = !!er.say || r.status < 500 || r.status === 501; throw er; }
        const ct = r.headers.get('content-type') || '';
        if (!ct.includes('ndjson')) {
          const d = await r.json().catch(() => ({}));
          if (d.lost && restarts < 2) { restarts++; resume = false; await sleep(800); continue; }
          if (!d.response) { const er = new Error('vide'); er.empty = true; er.fatal = true; throw er; }
          fin = d; break;
        }
        const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
        for (let ended = false; !ended;) {
          const {value, done} = await rd.read(); ended = done;
          buf += done ? dec.decode() + '\n' : dec.decode(value, {stream: true});   // la dernière ligne peut arriver sans retour à la ligne
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const ln = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (!ln) continue;
            let ev; try { ev = JSON.parse(ln); } catch (e) { continue; }
            progressed = true;
            if (ev.t === 'final') fin = ev; else onEvent(ev);
          }
        }
        if (!fin) { const er = new Error('coupée'); er.cut = true; throw er; }
      } catch (e) {
        if (stopRequested || (e && e.name === 'AbortError')) {
          try { fetch(stopUrl, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({session_id: sid}), keepalive: true}).catch(() => {}); } catch (_) {}
          throw e;
        }
        if (e && e.fatal) throw e;
        tries++;
        if (!progressed && tries >= 3) throw e;   // le serveur ne répond pas du tout : on prévient tout de suite
        if (tries > 6 && !navigator.onLine) throw e;
        if (tries > 40) throw e;
        resume = true;
        await sleepOrStop(Math.min(1000 * tries, 4000), currentAbort.signal);
      }
    }
    return fin;
  }
  function liveRow(opts){
    rz = buildReasoning(Object.assign({live: true}, opts));
    const row = reasoningRow(rz, false); row.id = 'thinking-row';
    messagesEl.appendChild(row); scrollToBottom();
    const av = row.querySelector('.ai-av');
    ballTo(av);
    return av;
  }
  // ----- FRED (vidéo) et HAYWEN (3D) : quelques minutes de travail, puis un fichier gardé sur l'appareil -----
  async function runCreation(chat, text, joints, eff, slug, name, role, neuves){
    const avEl = liveRow({label: name + ' se prépare', done: 'Créé en '}), url = API_BASE + '/ia/' + slug, t0 = Date.now();
    let fin, media = null;
    Quota.debut(role, 0, neuves);   // les images envoyées comptent dans la limite du jour ; une limite de vidéos se règle dans LIMITES
    try {
      fin = await followJob(url, url + '/stop', NEXO_SESSION_ID + ':' + chat.id + ':cr',
        {message: text, effort: eff, images: joints.length ? joints.map(a => ({name: a.name, data: a.data})) : undefined},   // jusqu'à 3 pour FRED, une pour HAYWEN
        ev => {
          if (ev.t === 'step') reasoningStep(ev.v);
          else if (ev.t === 'pct' && rz) rz.setPct(ev.v);
        });
      const path = role === 'fred' ? fin.video : fin.objet3d;
      if (path) media = await keepMedia(role === 'fred' ? 'video' : '3d', path, chat, text || (joints[0] && joints[0].name) || '');
    } finally {
      ballBack();
    }
    if (!fin.ok) { const er = new Error('création'); er.say = String(fin.response || name + " n'a pas réussi. Réessaie."); throw er; }
    Quota.fin(fin, '');
    const ms = Date.now() - t0, think = finishReasoning();
    if (avEl) avEl.classList.remove('ghost');
    const content = String(fin.response || '').trim() || 'Terminé.', b = currentChatId === chat.id ? appendBubble('ia', content) : null;
    const m = {role: 'ia', content, ms, by: name + ' · ' + EFFORTS[eff].name};
    if (media) m.media = media;
    renderExtras(b, m);
    if (b) scrollToBottom();
    if (think) m.think = think;
    chat.messages.push(m); chat.updatedAt = Date.now(); saveConversations();
    if (media) incrementSentMessageCount(text);
  }
  // Une création = { kind: 'video' | '3d', id, path }. Le fichier est rangé dans « Images » (jamais pour un chat privé).
  const mediaMem = new Map(), blobUrls = new Map();
  function blobUrl(id, blob){ if (!blobUrls.has(id)) blobUrls.set(id, URL.createObjectURL(blob)); return blobUrls.get(id); }
  async function fetchMedia(media){
    const path = /^\/creations\/[\w-]{22}\.(webp|glb)$/.test(media.path || '') ? media.path : null;
    if (!path) throw new Error('création introuvable');
    const r = await fetch(API_BASE + path); if (!r.ok) throw await httpError(r);
    return new Blob([await r.arrayBuffer()], {type: media.kind === 'video' ? 'image/webp' : 'model/gltf-binary'});
  }
  async function keepMedia(kind, path, chat, prompt){
    const media = {kind, id: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), path};
    try {
      const blob = await fetchMedia(media), it = {id: media.id, kind, blob, prompt: String(prompt).slice(0, 200), ts: Date.now()};
      if (kind === '3d') it.poster = await poster3d(blob).catch(() => '');
      mediaMem.set(media.id, it);
      if (!isPrivate(chat)) await IDB.put('images', it);
    } catch (e) { /* le lien du serveur reste : on réessaiera à l'ouverture */ }
    return media;
  }
  async function getMedia(media){
    let it = mediaMem.get(media.id) || await IDB.get('images', media.id);
    if (!it || !it.blob) it = {id: media.id, kind: media.kind, blob: await fetchMedia(media)};
    mediaMem.set(media.id, it);
    return it;
  }
  const GONE = "Cette création n'est plus sur le serveur ni sur cet appareil.";
  const NO_POSTER = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-14 -14 52 52" fill="none" stroke="#9a8f7c" stroke-width="1.4" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg>');
  function createMediaBlock(media){
    const box = document.createElement('div'); box.className = 'elisa-img-block';
    const row = document.createElement('div'); row.className = 'media-row';
    const dl = document.createElement('button'); dl.type = 'button'; dl.className = 'elisa-img-download'; dl.textContent = 'Télécharger';
    dl.addEventListener('click', async () => {
      dl.disabled = true;
      try { saveBlob((await getMedia(media)).blob, media.kind === 'video' ? 'nexo-fred-' + Date.now() + '.webp' : 'nexo-haywen-' + Date.now() + '.glb'); } catch (e) { showError(GONE); }
      dl.disabled = false;
    });
    if (media.kind === 'video') {
      const img = document.createElement('img'); img.className = 'elisa-generated-img'; img.alt = 'Vidéo créée par FRED';
      getMedia(media).then(it => { img.src = blobUrl(it.id, it.blob); img.addEventListener('click', () => openLightbox(img.src)); }).catch(() => { row.remove(); img.replaceWith(GONE); });
      box.appendChild(img);
    } else {
      const c = document.createElement('button'); c.type = 'button'; c.className = 'media-3d'; c.setAttribute('aria-label', "Ouvrir l'objet 3D");
      const img = document.createElement('img'); img.alt = ''; img.src = NO_POSTER;
      const t = document.createElement('span'); t.textContent = 'Toucher pour tourner';
      c.append(img, t);
      getMedia(media).then(it => { if (it.poster) img.src = it.poster; }).catch(() => { t.textContent = "Plus disponible"; c.disabled = true; row.remove(); });
      c.addEventListener('click', () => getMedia(media).then(openViewer3d).catch(() => showError(GONE)));
      box.appendChild(c);
    }
    row.appendChild(dl); box.appendChild(row);
    return box;
  }
  function saveBlob(blob, name){
    const u = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 5000);
  }

  // ============================================================
  // VISIONNEUSE 3D (fichiers .glb) : écrite à la main en WebGL, sans bibliothèque
  //   readGlb : fichier -> triangles, couleurs, texture ; scene3d : les dessine ; poster3d : petite image d'aperçu
  // ============================================================
  function readGlb(buf){
    const dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x46546C67 || dv.getUint32(4, true) !== 2) throw new Error('glb');
    const jl = dv.getUint32(12, true), doc = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jl)));
    const bin = 28 + jl <= buf.byteLength ? 28 + jl : buf.byteLength;
    const COMP = { 5120: ['getInt8', 1, 127], 5121: ['getUint8', 1, 255], 5122: ['getInt16', 2, 32767], 5123: ['getUint16', 2, 65535], 5125: ['getUint32', 4, 1], 5126: ['getFloat32', 4, 1] };
    const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
    const MAX = 3e6;                                                    // au-delà, un téléphone ne suit plus
    function read(i, entiers){
      const a = doc.accessors[i], [get, w, norm] = COMP[a.componentType], n = SIZE[a.type], v = doc.bufferViews[a.bufferView];
      if (!n || !(a.count >= 0 && a.count <= MAX * 3)) throw new Error('glb');
      const step = v.byteStride || w * n, start = bin + (v.byteOffset || 0) + (a.byteOffset || 0), out = entiers ? new Uint32Array(a.count * n) : new Float32Array(a.count * n);
      if (a.count && start + step * (a.count - 1) + w * n > buf.byteLength) throw new Error('glb');
      const div = !entiers && w < 4 ? norm : 1;
      for (let k = 0, o = 0; k < a.count; k++) for (let c = 0; c < n; c++) out[o++] = dv[get](start + k * step + c * w, true) / div;
      return { data: out, n, count: a.count };
    }
    const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
    function local(n){
      if (n.matrix) return n.matrix;
      const [x, y, z, w] = n.rotation || [0, 0, 0, 1], [a, b, c] = n.scale || [1, 1, 1], t = n.translation || [0, 0, 0];
      return [(1 - 2 * (y * y + z * z)) * a, 2 * (x * y + z * w) * a, 2 * (x * z - y * w) * a, 0, 2 * (x * y - z * w) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + x * w) * b, 0,
        2 * (x * z + y * w) * c, 2 * (y * z - x * w) * c, (1 - 2 * (x * x + y * y)) * c, 0, t[0], t[1], t[2], 1];
    }
    const parts = [], min = [1 / 0, 1 / 0, 1 / 0], max = [-1 / 0, -1 / 0, -1 / 0];
    function visit(i, parent, depth){
      const n = doc.nodes[i]; if (!n || depth > 32 || parts.length > 200) return;
      const m = mul(parent, local(n));
      if (n.mesh != null) doc.meshes[n.mesh].primitives.forEach(p => {
        if (p.mode != null && p.mode !== 4) return;
        const pos = read(p.attributes.POSITION); if (pos.n !== 3 || pos.count > MAX) throw new Error('glb');
        const P = pos.data;
        for (let k = 0; k < P.length; k += 3) {                          // tout est posé dans le même repère
          const x = P[k], y = P[k + 1], z = P[k + 2];
          for (let c = 0; c < 3; c++) { const v = P[k + c] = m[c] * x + m[4 + c] * y + m[8 + c] * z + m[12 + c]; if (v < min[c]) min[c] = v; if (v > max[c]) max[c] = v; }
        }
        const idx = p.indices != null ? read(p.indices, true).data : Uint32Array.from({ length: pos.count }, (_, k) => k);
        const N = new Float32Array(P.length);                            // relief : moyenne des faces autour de chaque point
        for (let k = 0; k + 2 < idx.length; k += 3) {
          const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3;
          if (a >= P.length || b >= P.length || c >= P.length) throw new Error('glb');
          const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
          for (const q of [a, b, c]) { N[q] += nx; N[q + 1] += ny; N[q + 2] += nz; }
        }
        const mat = (doc.materials || [])[p.material] || {}, pbr = mat.pbrMetallicRoughness || {}, tx = pbr.baseColorTexture && (doc.textures || [])[pbr.baseColorTexture.index];
        const src = tx && (tx.source != null ? tx.source : tx.extensions && tx.extensions.EXT_texture_webp && tx.extensions.EXT_texture_webp.source);
        const im = src != null && (doc.images || [])[src], view = im && im.bufferView != null && doc.bufferViews[im.bufferView];
        parts.push({ pos: P, nor: N, idx, col: p.attributes.COLOR_0 != null ? read(p.attributes.COLOR_0) : null, uv: view && p.attributes.TEXCOORD_0 != null ? read(p.attributes.TEXCOORD_0) : null,
          tint: (pbr.baseColorFactor || [1, 1, 1, 1]).slice(0, 3), image: view ? new Blob([new Uint8Array(buf, bin + (view.byteOffset || 0), view.byteLength)], { type: im.mimeType || 'image/png' }) : null });
      });
      (n.children || []).forEach(c => visit(c, m, depth + 1));
    }
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], sc = doc.scenes && doc.scenes[doc.scene || 0];
    (sc && sc.nodes || doc.nodes.map((_, i) => i)).forEach(i => visit(i, id, 0));
    if (!parts.length || !isFinite(min[0])) throw new Error('glb');
    const c = min.map((v, i) => (v + max[i]) / 2);
    let far = 0;                                                         // rayon réel : l'objet remplit bien l'écran
    parts.forEach(({ pos }) => { for (let k = 0; k < pos.length; k += 3) far = Math.max(far, (pos[k] - c[0]) ** 2 + (pos[k + 1] - c[1]) ** 2 + (pos[k + 2] - c[2]) ** 2); });
    return { parts, center: c, radius: Math.sqrt(far) || 1 };
  }
  async function scene3d(canvas, buf){
    const model3 = readGlb(buf), gl = canvas.getContext('webgl', { alpha: true, antialias: true, preserveDrawingBuffer: false });
    if (!gl || !gl.getExtension('OES_element_index_uint')) throw new Error('webgl');
    const sh = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); return x; };
    const pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, 'attribute vec3 p,n,c;attribute vec2 t;uniform mat4 m;uniform mat3 r;varying vec3 vn,vc;varying vec2 vt;void main(){vn=r*n;vc=c;vt=t;gl_Position=m*vec4(p,1.);}'));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, 'precision mediump float;varying vec3 vn,vc;varying vec2 vt;uniform sampler2D s;uniform vec3 k;uniform float h;void main(){vec3 n=normalize(vn);if(!gl_FrontFacing)n=-n;'
      + 'vec3 b=k*vc;if(h>.5)b*=pow(texture2D(s,vt).rgb,vec3(2.2));float d=max(dot(n,normalize(vec3(.45,.7,.75))),0.),e=max(dot(n,normalize(vec3(-.7,.1,.5))),0.);'
      + 'gl_FragColor=vec4(pow(b*(.34+.12*n.y+.78*d+.2*e),vec3(1./2.2)),1.);}'));
    gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('webgl');
    gl.useProgram(pr); gl.enable(gl.DEPTH_TEST);
    const loc = {}; ['p', 'n', 'c', 't'].forEach(k => loc[k] = gl.getAttribLocation(pr, k)); const uni = {}; ['m', 'r', 'k', 'h', 's'].forEach(k => uni[k] = gl.getUniformLocation(pr, k));
    const vbo = (data, target) => { const b = gl.createBuffer(); gl.bindBuffer(target || gl.ARRAY_BUFFER, b); gl.bufferData(target || gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; };
    const maxT = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const draws = [];
    for (const q of model3.parts) {
      const d = { p: vbo(q.pos), n: vbo(q.nor), c: q.col && q.col.n >= 3 ? vbo(q.col.data) : null, cn: q.col ? q.col.n : 0, t: q.uv ? vbo(q.uv.data) : null, i: vbo(q.idx, gl.ELEMENT_ARRAY_BUFFER), count: q.idx.length, tint: q.tint, tex: null };
      if (q.image) try {
        const im = await loadImageEl(q.image), f = Math.min(1, maxT / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(im.naturalWidth * f)); c.height = Math.max(1, Math.round(im.naturalHeight * f)); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        d.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, d.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
        [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]].forEach(x => gl.texParameteri(gl.TEXTURE_2D, x[0], x[1]));
      } catch (e) { d.tex = null; }                                      // texture illisible : l'objet reste visible, sans elle
      draws.push(d);
    }
    model3.parts.length = 0;
    function draw(yaw, pitch, zoom){
      const w = canvas.width, h = canvas.height, asp = w / h, R = model3.radius, C = model3.center, fov = 0.62, f = 1 / Math.tan(fov / 2);
      const dist = R / Math.sin(fov / 2) / Math.min(1, asp) * 1.02 / zoom, near = Math.max(dist - R * 1.5, dist * .01), far = dist + R * 1.5;
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch);
      const r = [cy, sx * sy, -cx * sy, 0, cx, sx, sy, -sx * cy, cx * cy];                            // rotation (colonnes)
      const t = [0, 1, 2].map(i => -(r[i] * C[0] + r[3 + i] * C[1] + r[6 + i] * C[2])); t[2] -= dist;
      const a = f / asp, z1 = (far + near) / (near - far), z2 = 2 * far * near / (near - far), m = new Float32Array(16);
      for (let c = 0; c < 4; c++) { const v = c < 3 ? [r[c * 3], r[c * 3 + 1], r[c * 3 + 2]] : t; m[c * 4] = a * v[0]; m[c * 4 + 1] = f * v[1]; m[c * 4 + 2] = z1 * v[2] + (c === 3 ? z2 : 0); m[c * 4 + 3] = -v[2]; }
      gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(uni.m, false, m); gl.uniformMatrix3fv(uni.r, false, new Float32Array(r)); gl.uniform1i(uni.s, 0);
      const attr = (l, b, n, def) => { if (l < 0) return; if (b) { gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 0, 0); } else { gl.disableVertexAttribArray(l); gl.vertexAttrib3f(l, def, def, def); } };
      draws.forEach(d => {
        attr(loc.p, d.p, 3); attr(loc.n, d.n, 3); attr(loc.c, d.c, d.cn, d.tex ? 1 : .8); attr(loc.t, d.t, 2, 0);
        gl.uniform3fv(uni.k, d.tint); gl.uniform1f(uni.h, d.tex && d.t ? 1 : 0); if (d.tex) gl.bindTexture(gl.TEXTURE_2D, d.tex);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, d.i); gl.drawElements(gl.TRIANGLES, d.count, gl.UNSIGNED_INT, 0);
      });
    }
    return { draw, free(){ const x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); } };
  }
  async function poster3d(blob){
    const c = document.createElement('canvas'); c.width = c.height = 480;
    const sc = await scene3d(c, await blob.arrayBuffer());
    sc.draw(.55, .3, 1);
    const o = document.createElement('canvas'); o.width = o.height = 480;
    const x = o.getContext('2d'); x.fillStyle = getComputedStyle(root).getPropertyValue('--bg-2').trim() || '#efe7d7'; x.fillRect(0, 0, 480, 480); x.drawImage(c, 0, 0);
    sc.free();
    return o.toDataURL('image/jpeg', .86);
  }
  const v3 = { page: $id('viewer-3d'), canvas: $id('v3-canvas'), msg: $id('v3-msg'), it: null, sc: null, yaw: .55, pitch: .3, zoom: 1, raf: 0, spin: false, gen: 0 };
  function v3Draw(){
    cancelAnimationFrame(v3.raf);
    v3.raf = requestAnimationFrame(() => {
      if (!v3.sc) return;
      const r = v3.canvas.getBoundingClientRect(), k = Math.min(2, window.devicePixelRatio || 1), w = Math.max(1, Math.round(r.width * k)), h = Math.max(1, Math.round(r.height * k));
      if (v3.canvas.width !== w || v3.canvas.height !== h) { v3.canvas.width = w; v3.canvas.height = h; }
      if (v3.spin) v3.yaw += .008;
      v3.sc.draw(v3.yaw, v3.pitch, v3.zoom);
      if (v3.spin) v3Draw();
    });
  }
  async function openViewer3d(it){
    closeSheet(); closeViewer3d();
    const gen = ++v3.gen;
    Object.assign(v3, { it, yaw: .55, pitch: .3, zoom: 1 });
    // un canvas ne redonne pas de contexte WebGL après l'avoir perdu : on repart d'un neuf à chaque ouverture
    const c = v3.canvas.cloneNode(false); v3.canvas.replaceWith(c); v3.canvas = c; v3Bind(c);
    v3.msg.textContent = 'Ouverture…';
    v3.page.classList.add('active'); v3.page.setAttribute('aria-hidden', 'false');
    try {
      const sc = await scene3d(c, await it.blob.arrayBuffer());
      if (gen !== v3.gen) { sc.free(); return; }
      v3.sc = sc; v3.msg.textContent = ''; v3.spin = animOn(); v3Draw();
    } catch (e) {
      if (gen === v3.gen) v3.msg.textContent = String(e.message) === 'webgl' ? "Ce navigateur ne sait pas afficher la 3D. Tu peux télécharger l'objet." : "Cet objet n'a pas pu être affiché. Tu peux le télécharger.";
    }
  }
  function closeViewer3d(){
    if (!v3.page.classList.contains('active')) return false;
    v3.gen++; cancelAnimationFrame(v3.raf); v3.spin = false;
    if (v3.sc) { v3.sc.free(); v3.sc = null; }
    v3.page.classList.remove('active'); v3.page.setAttribute('aria-hidden', 'true');
    return true;
  }
  function v3Bind(c){
    const pts = new Map(); let gap = 0;
    c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); gap = 0; v3.spin = false; });
    c.addEventListener('pointermove', e => {
      const o = pts.get(e.pointerId); if (!o) return;
      if (pts.size === 1) { v3.yaw += (e.clientX - o[0]) * .009; v3.pitch = Math.max(-1.45, Math.min(1.45, v3.pitch + (e.clientY - o[1]) * .009)); }
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 2) { const [a, b] = [...pts.values()], g = Math.hypot(a[0] - b[0], a[1] - b[1]); if (gap) v3.zoom = Math.max(.5, Math.min(6, v3.zoom * g / gap)); gap = g; }
      v3Draw();
    });
    ['pointerup', 'pointercancel'].forEach(k => c.addEventListener(k, e => { pts.delete(e.pointerId); gap = 0; }));
    c.addEventListener('wheel', e => { e.preventDefault(); v3.spin = false; v3.zoom = Math.max(.5, Math.min(6, v3.zoom * Math.exp(-e.deltaY * .0012))); v3Draw(); }, { passive: false });
  }
  window.addEventListener('resize', () => { if (v3.sc) v3Draw(); });
  $id('v3-close').addEventListener('click', closeViewer3d);
  $id('v3-dl').addEventListener('click', () => { if (v3.it) saveBlob(v3.it.blob, 'nexo-haywen-' + Date.now() + '.glb'); });
