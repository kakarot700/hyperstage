"""HyperStage PBR materials <-> Blender Principled BSDF materials."""
from __future__ import annotations

import json
from typing import Any, Dict, Optional

import bpy

from .hyperstage_core.materials import hex_to_linear, linear_to_hex


def _key(m: Dict[str, Any]) -> str:
    return json.dumps({k: m[k] for k in sorted(m) if k != "transparent"}, sort_keys=True)


def _principled(mat: bpy.types.Material):
    if mat.node_tree is None:
        return None
    for node in mat.node_tree.nodes:
        if node.type == "BSDF_PRINCIPLED":
            return node
    return None


def _input(node, *names: str):
    for name in names:
        if name in node.inputs:
            return node.inputs[name]
    return None


def get_or_create(resolved: Dict[str, Any]) -> bpy.types.Material:
    key = _key(resolved)
    for mat in bpy.data.materials:
        if mat.get("hs_material_key") == key:
            return mat
    label = resolved["name"] if resolved["name"] != "custom" else f"custom-{resolved['color'][1:]}"
    mat = bpy.data.materials.new(f"HS_{label}")
    mat["hs_material_key"] = key
    mat.use_nodes = True
    bsdf = _principled(mat)
    r, g, b = hex_to_linear(resolved["color"])
    bsdf.inputs["Base Color"].default_value = (r, g, b, 1.0)
    bsdf.inputs["Metallic"].default_value = resolved["metalness"]
    bsdf.inputs["Roughness"].default_value = resolved["roughness"]
    bsdf.inputs["Alpha"].default_value = resolved["opacity"]
    emission = _input(bsdf, "Emission Color", "Emission")
    strength = _input(bsdf, "Emission Strength")
    if resolved["emissiveIntensity"] > 0 and resolved["emissive"] != "#000000":
        er, eg, eb = hex_to_linear(resolved["emissive"])
        if emission is not None:
            emission.default_value = (er, eg, eb, 1.0)
        if strength is not None:
            strength.default_value = resolved["emissiveIntensity"]
    elif strength is not None:
        strength.default_value = 0.0
    if resolved["transparent"]:
        if hasattr(mat, "surface_render_method"):
            mat.surface_render_method = "BLENDED"
        else:
            mat.blend_method = "BLEND"
    mat.diffuse_color = (r, g, b, resolved["opacity"])
    mat.metallic = resolved["metalness"]
    mat.roughness = resolved["roughness"]
    return mat


def read(mat: Optional[bpy.types.Material]) -> Optional[Dict[str, Any]]:
    """Resolved HyperStage material from a Blender material (None when it has no Principled BSDF)."""
    if mat is None:
        return None
    bsdf = _principled(mat)
    if bsdf is None:
        return None
    base = bsdf.inputs["Base Color"].default_value
    emission = _input(bsdf, "Emission Color", "Emission")
    strength = _input(bsdf, "Emission Strength")
    intensity = float(strength.default_value) if strength is not None else 0.0
    emissive = "#000000"
    if emission is not None and intensity > 0:
        e = emission.default_value
        emissive = linear_to_hex((e[0], e[1], e[2]))
        if emissive == "#000000":
            intensity = 0.0
    else:
        intensity = 0.0
    opacity = float(bsdf.inputs["Alpha"].default_value)
    return {
        "name": "custom",
        "color": linear_to_hex((base[0], base[1], base[2])),
        "metalness": round(float(bsdf.inputs["Metallic"].default_value), 6),
        "roughness": round(float(bsdf.inputs["Roughness"].default_value), 6),
        "opacity": round(opacity, 6),
        "emissive": emissive,
        "emissiveIntensity": round(intensity, 6),
        "transparent": opacity < 1,
    }
