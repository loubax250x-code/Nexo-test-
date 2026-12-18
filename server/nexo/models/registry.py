"""Les trois IA de NEXO et les fichiers exacts à télécharger.

Chaque fichier est épinglé sur un commit Hugging Face précis ET vérifié par son
empreinte SHA-256 : si quelqu'un modifiait le dépôt d'origine (ou si le fichier
arrivait corrompu), le serveur refuserait de l'utiliser.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import List, Optional


@dataclass(frozen=True)
class RemoteFile:
    path: str            # chemin dans le dépôt Hugging Face
    sha256: str
    size: int
    dest: Optional[str] = None   # chemin local (défaut = path)


@dataclass(frozen=True)
class ModelSpec:
    key: str             # zephyr | oxygene | elisa
    name: str            # nom affiché
    repo: str
    revision: str        # commit épinglé
    kind: str            # "llama" ou "image"
    files: List[RemoteFile] = field(default_factory=list)
    # fichier final utilisé par le serveur (après conversion Q8)
    final: str = ""
    # conversion à faire après le téléchargement
    convert: str = ""    # "" | "quantize_q8" | "image_q8"
    params: str = ""
    template: str = "chatml"   # format de dialogue : "fyrra" | "chatml" | "qwen3"
    variant: str = "default"


ZEPHYR = ModelSpec(
    key="zephyr",
    name="ZÉPHYR 1",
    repo="FileFerry/Fyrra-Elia-1-200M",
    revision="1a6ac3331c7b34c7bec0e15a1b7c44b5b721ac5a",
    kind="llama",
    files=[RemoteFile("Fyrra-Elia-1-200M-Bilingual-F32.gguf",
                      "764ba68ce04fb1b42439fd16ee258c4ecd27f94828942a2c0db1cd9b55f057bc", 800325248,
                      dest="source-f32.gguf")],
    final="zephyr-q8_0.gguf",
    convert="quantize_q8",
    params="200 M",
    template="fyrra",
    variant="fyrra",
)

# Variante conseillée pour Zéphyr (bien meilleure en français) : config.yaml -> models: zephyr: variant: qwen3
ZEPHYR_QWEN3 = ModelSpec(
    key="zephyr",
    name="ZÉPHYR 1",
    repo="Qwen/Qwen3-0.6B-GGUF",
    revision="23749fefcc72300e3a2ad315e1317431b06b590a",
    kind="llama",
    files=[RemoteFile("Qwen3-0.6B-Q8_0.gguf",
                      "9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031", 639446688,
                      dest="zephyr-qwen3-q8_0.gguf")],
    final="zephyr-qwen3-q8_0.gguf",
    convert="",
    params="600 M",
    template="qwen3",
    variant="qwen3",
)

OXYGENE = ModelSpec(
    key="oxygene",
    name="OXYGÈNE 1",
    repo="Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF",
    revision="ebb2015119c907b064c512bf053e945850b5875f",
    kind="llama",
    files=[RemoteFile("qwen2.5-coder-0.5b-instruct-q8_0.gguf",
                      "e1a77721fa97d412f121878223eec81fb4ae6f271e18f922d746711f67b344d1", 675710848,
                      dest="oxygene-q8_0.gguf")],
    final="oxygene-q8_0.gguf",
    convert="",            # déjà en Q8_0 chez Qwen
    params="494 M",
)

_E = "AuroraAI-Research/AuroraIMG2-100M"
ELISA = ModelSpec(
    key="elisa",
    name="ELISA 1",
    repo=_E,
    revision="8a79ccc3e1c3de521f820c1a5f0544b46debdae8",
    kind="image",
    files=[
        RemoteFile("model_index.json", "f140e965a8d56afa887e773bd7ae611869ee18f46198b34d420684f68043e7ab", 368),
        RemoteFile("pipeline.py", "fd2ca0a4ef15a78dc06373993b2b3f26c19e5574fdf9686e8d42857d08b8bf31", 4711),
        RemoteFile("text_encoder/config.json", "5a964009129f5a74594e0425cc861b913e65fd799617bd2f398d96f450ede0d3", 242),
        RemoteFile("text_encoder/modeling_auroraimg2_text.py", "43babf97ff7961f61dfb0e8a7c736aad03f6f457d28cd9b296abfaea4403234b", 3658),
        RemoteFile("text_encoder/diffusion_pytorch_model.safetensors", "67304d8aca2d0b590beb673a98e9a7bcd49408962a3e779501bd21233228a48b", 179767344),
        RemoteFile("tokenizer/tokenizer.json", "0aa60445f017566dda71374080d5b88482965d45f5bfdcecce370671cde7c111", 1139445),
        RemoteFile("tokenizer/tokenizer_config.json", "eae82876707ed5b9b226935b4d810d7a98b0a812f5fdad6d11b6975394622401", 199),
        RemoteFile("tokenizer/special_tokens_map.json", "07b4169d584194587561db799aadf59148a6d0a7b05b4db37b7d1e12d44ef785", 124),
        RemoteFile("transformer/config.json", "f22abc32fcf050cf149c88edab3a5bbff0f6ad6782174ae221e939ccf9846399", 244),
        RemoteFile("transformer/modeling_auroraimg2.py", "9cf434409962064b2ad7fda459a0799e552f9500a8973904fa300ffe28cdc5de", 6928),
        RemoteFile("transformer/diffusion_pytorch_model.safetensors", "3633915839c8370b6af87d656957387f7b82bff0f3c5b36b8b59b26cef43ec7b", 402433624),
        RemoteFile("vae/config.json", "117d85b1dc543cfd8abb6eacb838eba43c2743efa0930f47315a2221683fd166", 899),
        RemoteFile("vae/diffusion_pytorch_model.safetensors", "377e8be52f1971978b0af970f2c7db9e40e4e0c9e2da0785ec5d0de461e51f04", 249521372),
    ],
    final="q8/manifest.json",
    convert="image_q8",
    params="100 M",
)

MODELS = {m.key: m for m in (ZEPHYR, OXYGENE, ELISA)}
VARIANTS = {("zephyr", "fyrra"): ZEPHYR, ("zephyr", "qwen3"): ZEPHYR_QWEN3}


def select_variants(variants: dict) -> None:
    """Applique les variantes choisies dans config.yaml (ex. {"zephyr": "qwen3"})."""
    for key, var in (variants or {}).items():
        spec = VARIANTS.get((key, var))
        if spec is None:
            raise ValueError(f"variante inconnue pour {key} : {var}")
        MODELS[key] = spec
