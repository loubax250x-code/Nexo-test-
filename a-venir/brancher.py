#!/usr/bin/env python3
"""Rebranche FRED et HAYWEN dans le site NEXO, le jour voulu (QUYN est déjà en service).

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

# ---- les deux rôles dans le menu
raccord("  //   FRED et HAYWEN attendent dans le dossier « a-venir » : un rôle absent d'ici n'est pas montré.\n", "")
raccord("quyn: 'Modèle de vision, pour comprendre tes images' };",
        "quyn: 'Modèle de vision, pour comprendre tes images',\n    fred: 'Modèle de vidéo, pour créer de courtes vidéos', haywen: 'Modèle 3D, à partir de ta photo ou de ton texte' };")
raccord("const ROLE_ORDER = ['zephyr', 'elisa', 'oxygene', 'quyn'];", "const ROLE_ORDER = ['zephyr', 'elisa', 'oxygene', 'quyn', 'fred', 'haywen'];")
raccord("isQuyn() ? 'Demander à QUYN' : 'Demander à NEXO';", "isQuyn() ? 'Demander à QUYN' : { fred: 'Décris ta vidéo', haywen: 'Une photo, ou un texte' }[roleOf(model)] || 'Demander à NEXO';")
raccord("model: roleOf(model), user:", "model: { fred: 'elisa', haywen: 'elisa' }[roleOf(model)] || roleOf(model), user:")

# ---- photos : jusqu'à 3 pour la vidéo de FRED, une seule transformée en 3D par HAYWEN
raccord("quyn: 3, elisa: 1 } ", "quyn: 3, elisa: 1, fred: 3, haywen: 1 } ")

# ---- envoi
raccord("redo ? 0 : nbImages(joints)); return; }\n      showThinking();",
        "redo ? 0 : nbImages(joints)); return; }\n      if (isLong(sendRole)) { await runCreation(chat, text, joints, sendEffort, sendModel, sendName, sendRole, redo ? 0 : nbImages(joints)); return; }\n      showThinking();")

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
    print("FRED et HAYWEN sont branchés dans index.html.")
