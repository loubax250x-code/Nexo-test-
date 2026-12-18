"""Mesures système : RAM partagée (CPU+GPU sur le Jetson), CPU, GPU, températures.

Sur le Jetson, la mémoire est UNIFIÉE : ce que le GPU utilise est pris dans les
8 Go de RAM. La mémoire "IA" est donc mesurée de deux façons et on garde la plus
grande (prudence) :
  1) la mémoire des processus des IA (RSS)
  2) la RAM utilisée maintenant - la RAM utilisée quand aucune IA n'était chargée
"""
from __future__ import annotations

import glob
import os
from pathlib import Path
from typing import Dict, Iterable, Optional

import psutil

IS_JETSON = Path("/etc/nv_tegra_release").exists() or Path("/sys/devices/platform/gpu.0/load").exists()
_GPU_LOAD_FILES = ["/sys/devices/platform/gpu.0/load", "/sys/devices/gpu.0/load",
                   "/sys/devices/platform/17000000.gpu/load", "/sys/devices/platform/bus@0/17000000.gpu/load"]


def meminfo() -> Dict[str, int]:
    """Valeurs en Mo."""
    out: Dict[str, int] = {}
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                k, v = line.split(":", 1)
                out[k] = int(v.strip().split()[0]) // 1024
    except OSError:
        vm = psutil.virtual_memory()
        out = {"MemTotal": vm.total >> 20, "MemAvailable": vm.available >> 20, "SwapTotal": 0, "SwapFree": 0}
    return out


def used_mb() -> int:
    m = meminfo()
    return m.get("MemTotal", 0) - m.get("MemAvailable", 0)


def proc_tree_rss_mb(pids: Iterable[int]) -> int:
    total = 0
    for pid in pids:
        try:
            p = psutil.Process(pid)
            procs = [p] + p.children(recursive=True)
            for q in procs:
                try:
                    total += q.memory_info().rss
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    return total >> 20


def gpu_load() -> Optional[float]:
    for f in _GPU_LOAD_FILES:
        try:
            return round(int(Path(f).read_text().strip()) / 10.0, 1)   # 0..1000 -> %
        except (OSError, ValueError):
            continue
    return None


def temperatures() -> Dict[str, float]:
    out: Dict[str, float] = {}
    for zone in glob.glob("/sys/class/thermal/thermal_zone*"):
        try:
            name = Path(zone, "type").read_text().strip().lower()
            t = int(Path(zone, "temp").read_text().strip()) / 1000.0
        except (OSError, ValueError):
            continue
        if t <= -40 or t > 150:
            continue
        if "gpu" in name:
            out["gpu"] = max(out.get("gpu", -100), t)
        elif "cpu" in name or "soc" in name or "x86" in name or "acpitz" in name:
            out["cpu"] = max(out.get("cpu", -100), t)
        else:
            out.setdefault("other", t)
    return out


def cpu_percent() -> float:
    return psutil.cpu_percent(interval=None)


def disk_free_mb(path: str) -> int:
    try:
        st = os.statvfs(path)
        return st.f_bavail * st.f_frsize >> 20
    except OSError:
        return 0
