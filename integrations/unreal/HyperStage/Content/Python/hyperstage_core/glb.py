"""GLB / glTF reader for HyperStage exports: recovers the authored scene from `extras.HS_hyperstage`
and lists the KHR_physics_rigid_bodies data on each node (for hosts that import the meshes with
their own glTF importer and only need the physics / gameplay layer on top)."""
from __future__ import annotations

import base64
import json
import struct
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

HS_EXTRAS_KEY = "HS_hyperstage"
GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942


class GlbError(ValueError):
    pass


def parse_glb(data: bytes) -> Tuple[Dict[str, Any], bytes]:
    if len(data) < 20:
        raise GlbError("file too small to be a GLB")
    magic, version, total = struct.unpack_from("<III", data, 0)
    if magic != GLB_MAGIC:
        raise GlbError("not a GLB (bad magic)")
    if version != 2:
        raise GlbError(f"unsupported GLB version {version}")
    if total > len(data):
        raise GlbError("truncated GLB")
    offset = 12
    doc: Optional[Dict[str, Any]] = None
    binary = b""
    while offset + 8 <= total:
        length, ctype = struct.unpack_from("<II", data, offset)
        chunk = data[offset + 8 : offset + 8 + length]
        if ctype == CHUNK_JSON:
            doc = json.loads(chunk.decode("utf-8"))
        elif ctype == CHUNK_BIN and not binary:
            binary = bytes(chunk)
        offset += 8 + length
    if doc is None:
        raise GlbError("GLB has no JSON chunk")
    return doc, binary


def load_gltf(path: str) -> Dict[str, Any]:
    with open(path, "rb") as fh:
        data = fh.read()
    if data[:4] == b"glTF":
        return parse_glb(data)[0]
    return json.loads(data.decode("utf-8"))


@dataclass
class PhysicsInfo:
    """KHR_physics_rigid_bodies data of one glTF node, shapes resolved from KHR_implicit_shapes."""

    node_index: int
    name: str
    motion: Optional[Dict[str, Any]] = None
    collider_shape: Optional[Dict[str, Any]] = None
    collider_mesh_node: Optional[int] = None
    convex_hull: bool = False
    physics_material: Optional[Dict[str, Any]] = None
    trigger_shape: Optional[Dict[str, Any]] = None
    joint: Optional[Dict[str, Any]] = None
    connected_node: Optional[int] = None
    hs: Dict[str, Any] = field(default_factory=dict)


def physics_infos(doc: Dict[str, Any]) -> List[PhysicsInfo]:
    shapes = ((doc.get("extensions") or {}).get("KHR_implicit_shapes") or {}).get("shapes") or []
    phys = (doc.get("extensions") or {}).get("KHR_physics_rigid_bodies") or {}
    materials = phys.get("physicsMaterials") or []
    joints = phys.get("physicsJoints") or []
    out: List[PhysicsInfo] = []
    for i, node in enumerate(doc.get("nodes") or []):
        ext = (node.get("extensions") or {}).get("KHR_physics_rigid_bodies")
        hs = (node.get("extras") or {}).get(HS_EXTRAS_KEY) or {}
        if ext is None and not hs:
            continue
        info = PhysicsInfo(node_index=i, name=node.get("name", f"node{i}"), hs=hs)
        if ext is not None:
            info.motion = ext.get("motion")
            col = ext.get("collider")
            if col is not None:
                geom = col.get("geometry") or {}
                if "shape" in geom:
                    info.collider_shape = shapes[geom["shape"]]
                if "node" in geom:
                    info.collider_mesh_node = geom["node"]
                    info.convex_hull = bool(geom.get("convexHull", False))
                if "physicsMaterial" in col:
                    info.physics_material = materials[col["physicsMaterial"]]
            trig = ext.get("trigger")
            if trig is not None and "shape" in (trig.get("geometry") or {}):
                info.trigger_shape = shapes[trig["geometry"]["shape"]]
            j = ext.get("joint")
            if j is not None:
                info.joint = joints[j["joint"]]
                info.connected_node = j["connectedNode"]
        out.append(info)
    return out


def scene_from_gltf(doc: Dict[str, Any]) -> Dict[str, Any]:
    """Authored HyperStage scene embedded by the HyperStage glTF exporter."""
    root = (doc.get("extras") or {}).get(HS_EXTRAS_KEY)
    if not isinstance(root, dict) or root.get("format") != "hyperstage-gltf":
        raise GlbError("not a HyperStage glTF export (no extras.HS_hyperstage root)")
    meta = root.get("scene") or {}
    nodes: List[Tuple[int, Dict[str, Any]]] = []
    entities: List[Tuple[int, Dict[str, Any]]] = []
    joints: List[Tuple[int, Dict[str, Any]]] = []
    for node in doc.get("nodes") or []:
        hs = (node.get("extras") or {}).get(HS_EXTRAS_KEY)
        if not isinstance(hs, dict) or "source" not in hs:
            continue
        role = hs.get("role")
        entry = (int(hs.get("order", 0)), hs["source"])
        if role == "node":
            nodes.append(entry)
        elif role == "entity":
            entities.append(entry)
        elif role == "joint":
            joints.append(entry)
    scene: Dict[str, Any] = {
        "name": meta.get("name", "Imported"),
        "gravity": meta.get("gravity", [0, -9.81, 0]),
        "skyColor": meta.get("skyColor", "#87a8d0"),
        "nodes": [s for _, s in sorted(nodes, key=lambda e: e[0])],
    }
    present = set(root.get("present") or [])
    if joints or "joints" in present:
        scene["joints"] = [s for _, s in sorted(joints, key=lambda e: e[0])]
    if "triggers" in meta:
        scene["triggers"] = meta["triggers"]
    if "prefabs" in meta:
        scene["prefabs"] = meta["prefabs"]
    if "player" in meta:
        scene["player"] = meta["player"]
    if entities or "entities" in present:
        scene["entities"] = [s for _, s in sorted(entities, key=lambda e: e[0])]
    return scene


def b64encode(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def b64decode(text: str) -> bytes:
    return base64.b64decode(text)
