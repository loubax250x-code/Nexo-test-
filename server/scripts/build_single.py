"""Fabrique dist/server.py : UN seul fichier qui contient tout le serveur NEXO (à copier sur clé USB).

    python3 scripts/build_single.py
"""
import base64, hashlib, io, pathlib, subprocess, zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
files = [f for f in subprocess.check_output(["git", "ls-files"], cwd=ROOT, text=True).split()
         if not f.startswith(("tests/", "dist/")) and f not in ("pytest.ini", "requirements-dev.txt")]
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for f in sorted(files):
        info = zipfile.ZipInfo(f, (2026, 1, 1, 0, 0, 0))
        info.external_attr = (0o755 if f.endswith(".sh") else 0o644) << 16
        z.writestr(info, (ROOT / f).read_bytes(), zipfile.ZIP_DEFLATED)
data = buf.getvalue()
b64 = base64.b64encode(data).decode()
lines = "\n".join(b64[i:i + 100] for i in range(0, len(b64), 100))
version = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, text=True).strip()

out = f'''#!/usr/bin/env python3
"""SERVEUR NEXO 3 - tout le serveur dans un seul fichier (version {version}).

Sur le Jetson (JetPack 7, connecté à Internet pour le premier lancement) :

    sudo python3 server.py install     # installe tout (llama.cpp, Python, service systemd) puis démarre
    python3 server.py extract          # déballe seulement le code dans ./nexo-server/
    python3 server.py run              # lance le serveur à la main (dépendances déjà installées)

Les modèles (≈ 2,3 Go) se téléchargent tout seuls au premier démarrage, une seule fois.
Le guide complet est dans nexo-server/README.md une fois déballé.
"""
import base64, hashlib, io, os, pathlib, subprocess, sys, zipfile

VERSION = "{version}"
SHA256 = "{hashlib.sha256(data).hexdigest()}"
FILES = {len(files)}
HERE = pathlib.Path(__file__).resolve().parent
DEST = HERE / "nexo-server"
PAYLOAD = """
{lines}
"""


def extract() -> pathlib.Path:
    data = base64.b64decode(PAYLOAD)
    if hashlib.sha256(data).hexdigest() != SHA256:
        sys.exit("Fichier server.py abîmé (copie incomplète ?) : recopie-le depuis la clé USB.")
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for info in z.infolist():
            target = (DEST / info.filename).resolve()
            if DEST.resolve() not in target.parents:
                sys.exit("Archive invalide.")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(z.read(info))
            os.chmod(target, (info.external_attr >> 16) or 0o644)
    print(f"Serveur NEXO {{VERSION}} déballé dans {{DEST}} ({{FILES}} fichiers, empreinte vérifiée).")
    return DEST


def main() -> None:
    cmd = sys.argv[1] if len(sys.argv) > 1 else "help"
    if cmd == "extract":
        extract()
    elif cmd == "install":
        if os.geteuid() != 0:
            sys.exit("Lance : sudo python3 server.py install")
        d = extract()
        sys.exit(subprocess.call(["bash", str(d / "scripts" / "install_jetson.sh")], cwd=d))
    elif cmd == "run":
        d = DEST if (DEST / "nexo").is_dir() else extract()
        try:
            sys.exit(subprocess.call([sys.executable, "-m", "nexo"], cwd=d))
        except KeyboardInterrupt:
            pass
    else:
        print(__doc__)


if __name__ == "__main__":
    main()
'''
(ROOT / "dist").mkdir(exist_ok=True)
(ROOT / "dist" / "server.py").write_text(out, encoding="utf-8")
print(f"dist/server.py : {len(out) // 1024} Ko, {len(files)} fichiers, version {version}")
