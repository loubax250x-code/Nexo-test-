"""Quantification 8 bits (Q8) maison pour les modèles PyTorch d'Elisa.

Chaque couche Linear garde ses poids en int8 (1 octet par poids) avec une
échelle par ligne de sortie (comme le Q8_0 de llama.cpp, mais par canal).
Les poids sont "dé-quantifiés" à la volée, couche par couche, pendant le calcul :
la mémoire occupée reste celle de l'int8.
"""
from __future__ import annotations

import torch
import torch.nn as nn
import torch.nn.functional as F


class Q8Linear(nn.Module):
    def __init__(self, in_features: int, out_features: int, bias: bool = True, device=None):
        super().__init__()
        self.in_features, self.out_features = in_features, out_features
        self.register_buffer("qweight", torch.empty(out_features, in_features, dtype=torch.int8, device=device))
        self.register_buffer("scale", torch.empty(out_features, 1, dtype=torch.float16, device=device))
        self.bias = nn.Parameter(torch.empty(out_features, device=device)) if bias else None

    @classmethod
    def from_linear(cls, lin: nn.Linear) -> "Q8Linear":
        w = lin.weight.detach().float()
        absmax = w.abs().amax(dim=1, keepdim=True).clamp(min=1e-8)
        scale = absmax / 127.0
        q = torch.round(w / scale).clamp(-127, 127).to(torch.int8)
        m = cls(lin.in_features, lin.out_features, lin.bias is not None, device=w.device)
        m.qweight.copy_(q)
        m.scale.copy_(scale.half())
        if lin.bias is not None:
            m.bias.data.copy_(lin.bias.detach().float())
        return m

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        dt = x.dtype
        if torch.is_autocast_enabled(x.device.type):
            dt = torch.get_autocast_dtype(x.device.type)
        w = self.qweight.to(dt) * self.scale.to(dt)
        b = self.bias.to(dt) if self.bias is not None else None
        return F.linear(x.to(dt), w, b)

    def extra_repr(self) -> str:
        return f"in={self.in_features}, out={self.out_features}, q8"


def quantize_module(module: nn.Module) -> int:
    """Remplace toutes les nn.Linear par des Q8Linear. Renvoie le nombre de couches converties."""
    n = 0
    for name, child in list(module.named_children()):
        if isinstance(child, nn.Linear):
            setattr(module, name, Q8Linear.from_linear(child))
            n += 1
        else:
            n += quantize_module(child)
    return n


def make_q8_skeleton(module: nn.Module) -> int:
    """Remplace les nn.Linear par des Q8Linear vides (pour charger un fichier déjà quantifié)."""
    n = 0
    for name, child in list(module.named_children()):
        if isinstance(child, nn.Linear):
            dev = child.weight.device
            setattr(module, name, Q8Linear(child.in_features, child.out_features, child.bias is not None, device=dev))
            n += 1
        else:
            n += make_q8_skeleton(child)
    return n
