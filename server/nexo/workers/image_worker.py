"""Processus isolé qui fait tourner ELISA (AuroraIMG2-100M) en Q8.

Ce processus n'ouvre AUCUN port réseau : il lit des demandes JSON sur son entrée
standard et répond sur sa sortie standard, une ligne par message. Le serveur
principal le lance quand une image est demandée et le tue quand il ne sert plus.

    python -m nexo.workers.image_worker --convert <dossier>   # conversion Q8 (une fois)
    python -m nexo.workers.image_worker --serve <dossier>     # mode service
"""
from __future__ import annotations

import argparse
import sys as _sys
_sys.dont_write_bytecode = True
import base64
import hashlib
import importlib.util
import io
import json
import os
import sys
import time
from pathlib import Path

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("DIFFUSERS_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _verified_import(mdir: Path, rel: str, modname: str):
    """Importe un fichier .py du modèle SEULEMENT si son empreinte est celle épinglée dans le registre."""
    from nexo.models.registry import ELISA
    expected = {f.path: f.sha256 for f in ELISA.files}
    path = mdir / rel
    if expected.get(rel) != _sha(path):
        raise RuntimeError(f"{rel} : empreinte inattendue, code refusé")
    spec = importlib.util.spec_from_file_location(modname, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[modname] = mod
    spec.loader.exec_module(mod)
    return mod


def _classes(mdir: Path):
    tmod = _verified_import(mdir, "transformer/modeling_auroraimg2.py", "nexo_aurora_transformer")
    emod = _verified_import(mdir, "text_encoder/modeling_auroraimg2_text.py", "nexo_aurora_text")
    pmod = _verified_import(mdir, "pipeline.py", "nexo_aurora_pipeline")
    return tmod.AuroraTransformer2DModel, emod.AuroraTextEncoder, pmod.AuroraIMG2Pipeline


def convert(mdir: Path) -> None:
    import torch
    from diffusers import AutoencoderKLFlux2
    from safetensors.torch import save_file

    from nexo.workers.q8 import quantize_module

    Transformer, TextEnc, _ = _classes(mdir)
    out = mdir / "q8"
    out.mkdir(exist_ok=True)
    manifest = {"format": "nexo-q8-v1", "files": {}}

    def save(model, name: str):
        sd = {k: v.detach().contiguous().cpu() for k, v in model.state_dict().items()}
        p = out / f"{name}.safetensors"
        save_file(sd, str(p))
        manifest["files"][name] = {"sha256": _sha(p), "size": p.stat().st_size}
        return p

    with torch.no_grad():
        tr = Transformer.from_pretrained(str(mdir / "transformer"), torch_dtype=torch.float32)
        n1 = quantize_module(tr)
        save(tr, "transformer")
        del tr
        te = TextEnc.from_pretrained(str(mdir / "text_encoder"), torch_dtype=torch.float32)
        n2 = quantize_module(te)
        save(te, "text_encoder")
        del te
        vae = AutoencoderKLFlux2.from_pretrained(str(mdir / "vae"), torch_dtype=torch.float32)
        # seul le décodeur sert (latents -> image) : on jette l'encodeur, et on stocke en float16
        sd = {k: v.half() if v.is_floating_point() and not k.startswith("bn.") else v
              for k, v in vae.state_dict().items() if not k.startswith(("encoder.", "quant_conv."))}
        p = out / "vae.safetensors"
        save_file({k: t.contiguous() for k, t in sd.items()}, str(p))
        manifest["files"]["vae"] = {"sha256": _sha(p), "size": p.stat().st_size}
    manifest["q8_layers"] = n1 + n2
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2))
    print(json.dumps({"ok": True, "q8_layers": n1 + n2}))


def load_pipeline(mdir: Path, device: str):
    import torch
    from diffusers import AutoencoderKLFlux2
    from safetensors.torch import load_file
    from tokenizers import Tokenizer

    from nexo.workers.q8 import make_q8_skeleton

    Transformer, TextEnc, Pipeline = _classes(mdir)
    q8 = mdir / "q8"
    manifest = json.loads((q8 / "manifest.json").read_text())
    for name, meta in manifest["files"].items():
        if _sha(q8 / f"{name}.safetensors") != meta["sha256"]:
            raise RuntimeError(f"{name}.safetensors corrompu (empreinte)")

    def build(cls, sub: str, name: str, q8_layers: bool):
        cfg = cls.load_config(str(mdir / sub))
        with torch.device("meta"):
            m = cls.from_config(cfg)
        if q8_layers:
            make_q8_skeleton(m)
        sd = load_file(str(q8 / f"{name}.safetensors"))
        missing, unexpected = m.load_state_dict(sd, strict=False, assign=True)
        return m, missing, unexpected

    tr, miss, _ = build(Transformer, "transformer", "transformer", True)
    if miss:
        raise RuntimeError(f"poids manquants (transformer) : {miss[:5]}")
    te, miss, _ = build(TextEnc, "text_encoder", "text_encoder", True)
    if miss:
        raise RuntimeError(f"poids manquants (text_encoder) : {miss[:5]}")
    vae_dtype = torch.float32 if device == "cpu" else torch.bfloat16
    vae, miss, _ = build(AutoencoderKLFlux2, "vae", "vae", False)
    vae.encoder = None
    vae.quant_conv = None
    miss = [k for k in miss if not k.startswith(("encoder.", "quant_conv."))]
    if miss:
        raise RuntimeError(f"poids manquants (vae) : {miss[:5]}")
    vae = vae.to(dtype=vae_dtype)
    vae.bn.float()

    class _Tok:  # le pipeline n'utilise que .backend_tokenizer
        def __init__(self, path):
            self.backend_tokenizer = Tokenizer.from_file(str(path))

    pipe = Pipeline(transformer=tr.eval(), text_encoder=te.eval(), tokenizer=_Tok(mdir / "tokenizer" / "tokenizer.json"),
                    vae=vae.eval())
    pipe.to(device)
    pipe.set_progress_bar_config(disable=True)
    return pipe


def serve(mdir: Path, device_pref: str, threads: int) -> None:
    import torch
    torch.set_num_threads(max(1, threads))
    device = device_pref
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    out = sys.stdout
    sys.stdout = sys.stderr      # tout print parasite part dans les logs, jamais dans le protocole

    def send(obj):
        out.write(json.dumps(obj) + "\n")
        out.flush()

    t0 = time.time()
    try:
        pipe = load_pipeline(mdir, device)
    except Exception as e:  # noqa: BLE001
        send({"ready": False, "error": str(e)[:500]})
        return
    send({"ready": True, "device": device, "load_ms": int((time.time() - t0) * 1000)})
    from PIL import Image  # noqa: F401  (vérifie que Pillow est là)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            rid = str(req.get("id", ""))[:64]
            prompt = str(req.get("prompt", ""))[:1000]
            steps = int(req.get("steps", 30))
            steps = max(1, min(80, steps))
            guidance = float(req.get("guidance", 4.0))
            guidance = max(1.0, min(10.0, guidance))
            seed = int(req.get("seed", 0)) & 0x7FFFFFFF
            quality = max(50, min(95, int(req.get("quality", 92))))
        except Exception as e:  # noqa: BLE001
            send({"ok": False, "error": f"demande invalide : {e}"[:200]})
            continue
        try:
            t1 = time.time()
            gen = torch.Generator(device=device).manual_seed(seed)
            with torch.inference_mode():
                img = pipe(prompt=prompt, num_inference_steps=steps, guidance_scale=guidance, generator=gen).images[0]
            buf = io.BytesIO()
            img.convert("RGB").save(buf, format="JPEG", quality=quality, optimize=True)
            send({"id": rid, "ok": True, "image": base64.b64encode(buf.getvalue()).decode(),
                  "ms": int((time.time() - t1) * 1000), "steps": steps})
        except Exception as e:  # noqa: BLE001
            send({"id": rid, "ok": False, "error": str(e)[:300]})
        finally:
            if device == "cuda":
                torch.cuda.empty_cache()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--convert", metavar="DIR")
    ap.add_argument("--serve", metavar="DIR")
    ap.add_argument("--device", default="auto")
    ap.add_argument("--threads", type=int, default=4)
    a = ap.parse_args()
    if a.convert:
        convert(Path(a.convert))
    elif a.serve:
        serve(Path(a.serve), a.device, a.threads)
    else:
        ap.error("--convert ou --serve")


if __name__ == "__main__":
    main()
