"""HyperStage interchange core for Python hosts (Blender, Unreal Editor Python, tooling).

Pure Python 3.9+ with no third-party dependencies. The Blender add-on and the Unreal plugin vendor
an identical copy of this package (see integrations/tools/sync_python_core.py)."""
from .hsmath import look_rotation, quat_from_euler_deg, quat_mul, rotate
from .materials import resolve_material
from .plan import ImportPlan, PlanNode, build_plan, load_scene_file
from .resolve import SceneError, resolve_scene
from .schema import SceneValidationError, validate_scene

__version__ = "3.3.0"
BRIDGE_PROTOCOL = "hyperstage-bridge"
BRIDGE_PROTOCOL_VERSION = 1
BRIDGE_DEFAULT_PORT = 7781

__all__ = [
    "BRIDGE_DEFAULT_PORT",
    "BRIDGE_PROTOCOL",
    "BRIDGE_PROTOCOL_VERSION",
    "ImportPlan",
    "PlanNode",
    "SceneError",
    "SceneValidationError",
    "build_plan",
    "load_scene_file",
    "look_rotation",
    "quat_from_euler_deg",
    "quat_mul",
    "resolve_material",
    "resolve_scene",
    "rotate",
    "validate_scene",
]
