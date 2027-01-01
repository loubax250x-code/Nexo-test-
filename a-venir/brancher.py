#!/usr/bin/env python3
"""Rebranche FRED, HAYWEN et QUYN dans le site NEXO, le jour voulu.

    python3 a-venir/brancher.py            # modifie index.html
    python3 a-venir/brancher.py --essai    # vérifie seulement que tout se placerait bien

L'interface elle-même est dans interface-fred-haywen-quyn.js. Ici, il n'y a que les petits raccords avec index.html.
Chaque repère doit se trouver une seule fois : s'il en manque un (index.html a changé), rien n'est modifié.
"""
import pathlib, sys

ICI = pathlib.Path(__file__).resolve().parent
PAGE = ICI.parent / "index.html"
s = PAGE.read_text(encoding="utf-8")


def raccord(avant: str, apres: str) -> None:
    global s
    n = s.count(avant)
    if n != 1:
        sys.exit(f"Rien n'est modifié : ce repère est présent {n} fois dans index.html au lieu d'une :\n  {avant.strip()[:160]}")
    s = s.replace(avant, apres)


if "interface de FRED (vidéo)" in s:
    sys.exit("C'est déjà branché.")

# ---- les trois rôles dans le menu
raccord("  //   FRED, HAYWEN et QUYN attendent dans le dossier « a-venir » : un rôle absent d'ici n'est pas montré.\n", "")
raccord('''elisa: "Modèle d'images, à partir de ta description" };''', '''elisa: "Modèle d'images, à partir de ta description",
    fred: 'Création de courtes vidéos', haywen: 'Une photo ou un texte devient un modèle 3D', quyn: "Inspection d'images : elle regarde, ZÉPHYR répond" };''')
raccord("const ROLE_ORDER = ['zephyr', 'elisa', 'oxygene'];", "const ROLE_ORDER = ['zephyr', 'elisa', 'oxygene', 'fred', 'haywen', 'quyn'];")
raccord("serverIa = false;     // serverIa", "serverIa = false, quynOk = false;     // serverIa")
raccord("    serverIa = Object.keys(next).length > 0;\n", "    serverIa = Object.keys(next).length > 0;\n    quynOk = !!(j && j.images);\n")
raccord("const usesStream = () => roleOf(model) === 'zephyr' && effort !== 'faible';", "const usesStream = () => ['zephyr', 'quyn'].includes(roleOf(model)) && effort !== 'faible';")
raccord("isOxy() ? 'Demander à OXYGÈNE' : 'Demander à NEXO';", "isOxy() ? 'Demander à OXYGÈNE' : { fred: 'Décris ta vidéo', haywen: 'Une photo, ou un texte', quyn: 'Ajoute une photo' }[roleOf(model)] || 'Demander à NEXO';")
raccord("model: roleOf(model), user:", "model: { fred: 'elisa', haywen: 'elisa', quyn: 'zephyr' }[roleOf(model)] || roleOf(model), user:")

# ---- photos : lues par QUYN pour ZÉPHYR et OXYGÈNE, ou transformées en 3D par HAYWEN
raccord("    images:          { zephyr: false, elisa: false, oxygene: false }   // « Appareil » et « Photos »\n",
        "    // « Appareil » et « Photos » : QUYN regarde l'image, puis ZÉPHYR ou OXYGÈNE répond.\n"
        "    // Ces boutons restent grisés tant qu'aucune QUYN n'est installée sur le serveur (HAYWEN, lui, n'en a pas besoin).\n"
        "    images:          { zephyr: true, oxygene: true, quyn: true, haywen: true, elisa: false, fred: false }\n")
raccord("const canAttach = kind => !!(kind === 'image' ? PEUT.images : PEUT.fichiers)[roleOf(model)];",
        "const canAttach = kind => { const r = roleOf(model); return kind === 'image' ? !!PEUT.images[r] && (quynOk || r === 'haywen') : !!PEUT.fichiers[r]; };")
raccord("history: resume ? undefined : history,", "history: resume ? undefined : history, attachment: !resume && att && att.kind === 'image' ? {type: 'image', name: att.name, data: att.data} : undefined,")

# ---- envoi
raccord("    if (!currentChatId) createNewChat();\n    const chat = getCurrentChat();\n    const sendModel = model, sendEffort = effort, sendRole = roleOf(model), sendName = MODELS[model].name;\n",
        "    const sendModel = model, sendEffort = effort, sendRole = roleOf(model), sendName = MODELS[model].name;\n"
        "    if (sendRole === 'quyn' && !att) { showTopNotice('Ajoute une photo avec le bouton +, puis pose ta question.', null, 3500, sendName + ' regarde les images'); return; }\n"
        "    if (!currentChatId) createNewChat();\n    const chat = getCurrentChat();\n")
raccord("att, sendEffort, sendModel, sendName); return; }\n      showThinking();",
        "att, sendEffort, sendModel, sendName); return; }\n      if (isLong(sendRole)) { await runCreation(chat, text, att, sendEffort, sendModel, sendName, sendRole); return; }\n      showThinking();")

# ---- réflexion en direct : titre choisi et barre d'avancement
raccord("label.textContent = isOxy() ? 'OXYGÈNE réfléchit' : 'Je réfléchis'; label.classList.add('live'); }", '''label.textContent = o.label || (isOxy() ? 'OXYGÈNE réfléchit' : 'Je réfléchis'); label.classList.add('live'); }
    let bar = null;
    api.setPct = v => {
      if (!bar) { bar = document.createElement('div'); bar.className = 'rz-bar'; bar.appendChild(document.createElement('i')); bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Avancement'); head.after(bar); }
      const p = Math.max(0, Math.min(100, Math.round(+v || 0)));
      bar.firstChild.style.width = p + '%'; bar.setAttribute('aria-valuenow', p);
    };''')
raccord("api.live = false; label.classList.remove('live'); label.textContent = 'Réfléchi pendant ' + fmtMs(ms);",
        "api.live = false; if (bar) bar.remove(); label.classList.remove('live'); label.textContent = (o.done || 'Réfléchi pendant ') + fmtMs(ms);")
raccord("say: m.think.say, ms: m.think.ms})", "say: m.think.say, ms: m.think.ms, done: m.media ? 'Créé en ' : ''})")

# ---- vidéos et modèles 3D : dans le message et dans « Images »
raccord("    if (m.ms) addTime(b, m.ms);\n  }\n",
        "    if (m.media) b.parentElement.insertBefore(createMediaBlock(m.media), b.parentElement.querySelector('.ia-msg-actions'));\n    if (m.ms) addTime(b, m.ms);\n  }\n")
raccord("empty: 'Les images créées avec ELISA apparaîtront ici.'", "empty: 'Tes images, vidéos et modèles 3D apparaîtront ici.'")
raccord("i.src = it.url; i.loading = 'lazy';", "i.src = it.kind === '3d' ? it.poster || NO_POSTER : it.blob ? blobUrl(it.id, it.blob) : it.url; i.loading = 'lazy';")
raccord("        i.addEventListener('error', () => el.remove());\n        el.appendChild(i);\n",
        "        i.addEventListener('error', () => el.remove());\n        el.appendChild(i);\n"
        "        if (it.kind) el.insertAdjacentHTML('beforeend', '<span class=\"lib-3d\">' + (it.kind === '3d' ? '3D' : 'Vidéo') + '</span>');\n")
raccord("if (k === 'images') openLightbox(it.url); else openFileById(it.id);",
        "if (k !== 'images') openFileById(it.id); else if (it.kind === '3d') openViewer3d(it); else openLightbox(it.blob ? blobUrl(it.id, it.blob) : it.url);")
raccord("a.download = 'nexo-elisa-' + Date.now()", "a.download = 'nexo-' + (ext === 'webp' ? 'fred-' : 'elisa-') + Date.now()")
raccord("    if ($id('codex-viewer').classList.contains('active')) { closeFile(); return; }\n",
        "    if (closeViewer3d()) return;\n    if ($id('codex-viewer').classList.contains('active')) { closeFile(); return; }\n")

# ---- l'interface
raccord("  // ---------- Compteur de messages ----------\n",
        (ICI / "interface-fred-haywen-quyn.js").read_text(encoding="utf-8") + "\n  // ---------- Compteur de messages ----------\n")

if "--essai" in sys.argv:
    print("Tout se placerait bien. Rien n'a été modifié.")
else:
    PAGE.write_text(s, encoding="utf-8")
    print("FRED, HAYWEN et QUYN sont branchés dans index.html.")
