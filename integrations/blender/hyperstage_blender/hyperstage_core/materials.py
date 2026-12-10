"""PBR material presets and resolution, identical to @hyperstage/core materials.ts."""
from __future__ import annotations

import re
from typing import Any, Dict, Optional, Tuple

PRESET_NAMES = (
    "brushed-metal",
    "anodized-dark",
    "frosted-glass",
    "matte-concrete",
    "warm-oak",
    "emissive-cyan",
    "emissive-amber",
    "ceramic-white",
)

PRESETS: Dict[str, Dict[str, Any]] = {
    "brushed-metal": {"color": "#b8bcc4", "metalness": 1.0, "roughness": 0.35, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0},
    "anodized-dark": {"color": "#2b2e36", "metalness": 0.85, "roughness": 0.4, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0},
    "frosted-glass": {"color": "#dfe8f0", "metalness": 0.0, "roughness": 0.15, "opacity": 0.45, "emissive": "#000000", "emissiveIntensity": 0.0},
    "matte-concrete": {"color": "#8d8a84", "metalness": 0.0, "roughness": 0.95, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0},
    "warm-oak": {"color": "#a0703f", "metalness": 0.0, "roughness": 0.65, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0},
    "emissive-cyan": {"color": "#0e3b44", "metalness": 0.1, "roughness": 0.4, "opacity": 1.0, "emissive": "#22d3ee", "emissiveIntensity": 2.5},
    "emissive-amber": {"color": "#4a2a06", "metalness": 0.1, "roughness": 0.4, "opacity": 1.0, "emissive": "#f59e0b", "emissiveIntensity": 2.5},
    "ceramic-white": {"color": "#f2f0eb", "metalness": 0.0, "roughness": 0.25, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0},
}

DEFAULT_MATERIAL: Dict[str, Any] = {
    "name": "default",
    "color": "#8a8f98",
    "metalness": 0.1,
    "roughness": 0.8,
    "opacity": 1.0,
    "emissive": "#000000",
    "emissiveIntensity": 0.0,
    "transparent": False,
}

_HEX = re.compile(r"^[0-9a-fA-F]{6}$")


def normalize_hex(hex_color: str) -> str:
    body = hex_color[1:] if hex_color.startswith("#") else hex_color
    full = "".join(c + c for c in body) if len(body) == 3 else body
    if not _HEX.match(full):
        raise ValueError(f'invalid hex colour "{hex_color}"')
    return "#" + full.lower()


def hex_to_rgb(hex_color: str) -> Tuple[float, float, float]:
    value = int(normalize_hex(hex_color)[1:], 16)
    return (((value >> 16) & 255) / 255.0, ((value >> 8) & 255) / 255.0, (value & 255) / 255.0)


def srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def linear_to_srgb(c: float) -> float:
    v = min(1.0, max(0.0, c))
    return v * 12.92 if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055


def hex_to_linear(hex_color: str) -> Tuple[float, float, float]:
    r, g, b = hex_to_rgb(hex_color)
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b))


def rgb_to_hex(rgb: Tuple[float, float, float]) -> str:
    """0..1 sRGB channels to #rrggbb."""
    return "#" + "".join(f"{int(min(255, max(0, round(c * 255)))):02x}" for c in rgb[:3])


def linear_to_hex(rgb: Tuple[float, float, float]) -> str:
    return rgb_to_hex((linear_to_srgb(rgb[0]), linear_to_srgb(rgb[1]), linear_to_srgb(rgb[2])))


def resolve_material(material: Optional[Any]) -> Dict[str, Any]:
    """Preset name, custom object, or None -> fully populated PBR material."""
    if material is None:
        return dict(DEFAULT_MATERIAL)
    if isinstance(material, str):
        if material not in PRESETS:
            raise ValueError(f'unknown material preset "{material}" (expected one of {", ".join(PRESET_NAMES)})')
        preset = PRESETS[material]
        out = {"name": material, **preset}
        out["transparent"] = preset["opacity"] < 1
        return out
    opacity = float(material.get("opacity", DEFAULT_MATERIAL["opacity"]))
    emissive = normalize_hex(material["emissive"]) if "emissive" in material else DEFAULT_MATERIAL["emissive"]
    return {
        "name": "custom",
        "color": normalize_hex(material["color"]),
        "metalness": float(material.get("metalness", DEFAULT_MATERIAL["metalness"])),
        "roughness": float(material.get("roughness", DEFAULT_MATERIAL["roughness"])),
        "opacity": opacity,
        "emissive": emissive,
        "emissiveIntensity": float(material.get("emissiveIntensity", 1.0 if "emissive" in material else 0.0)),
        "transparent": opacity < 1,
    }


def material_input_from_resolved(resolved: Dict[str, Any]) -> Any:
    """Inverse of resolve_material: a preset name when the values match one, else a custom object."""
    for name, preset in PRESETS.items():
        if all(_close(resolved.get(k), v) for k, v in preset.items()):
            return name
    out: Dict[str, Any] = {"color": resolved["color"]}
    if not _close(resolved["metalness"], DEFAULT_MATERIAL["metalness"]):
        out["metalness"] = round(resolved["metalness"], 4)
    if not _close(resolved["roughness"], DEFAULT_MATERIAL["roughness"]):
        out["roughness"] = round(resolved["roughness"], 4)
    if resolved["opacity"] < 1 - 1e-6:
        out["opacity"] = round(resolved["opacity"], 4)
    if resolved.get("emissiveIntensity", 0) > 0 and resolved.get("emissive", "#000000") != "#000000":
        out["emissive"] = resolved["emissive"]
        out["emissiveIntensity"] = round(resolved["emissiveIntensity"], 4)
    return out


def _close(a: Any, b: Any) -> bool:
    if isinstance(a, str) or isinstance(b, str):
        return isinstance(a, str) and isinstance(b, str) and a.lower() == b.lower()
    if a is None or b is None:
        return False
    return abs(float(a) - float(b)) < 1e-3
