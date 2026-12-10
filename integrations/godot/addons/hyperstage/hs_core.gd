## HyperStage scene resolution for Godot: material presets, prefab expansion, snapTo resolution,
## terrain heightfields and the import plan. A port of @hyperstage/core + interop model.ts (the same
## algorithm as integrations/python/hyperstage_core), checked against the golden fixtures.
class_name HSCore
extends RefCounted

const M := preload("res://addons/hyperstage/hs_math.gd")

const GEOMETRY_KINDS := ["box", "sphere", "cylinder", "ramp", "capsule", "torus", "gltf", "csg", "terrain"]
const FACE_AXIS := {"top": [1, 1], "bottom": [1, -1], "north": [2, -1], "south": [2, 1], "east": [0, 1], "west": [0, -1]}
const PRESETS := {
	"brushed-metal": {"color": "#b8bcc4", "metalness": 1.0, "roughness": 0.35, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0},
	"anodized-dark": {"color": "#2b2e36", "metalness": 0.85, "roughness": 0.4, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0},
	"frosted-glass": {"color": "#dfe8f0", "metalness": 0.0, "roughness": 0.15, "opacity": 0.45, "emissive": "#000000", "emissiveIntensity": 0.0},
	"matte-concrete": {"color": "#8d8a84", "metalness": 0.0, "roughness": 0.95, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0},
	"warm-oak": {"color": "#a0703f", "metalness": 0.0, "roughness": 0.65, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0},
	"emissive-cyan": {"color": "#0e3b44", "metalness": 0.1, "roughness": 0.4, "opacity": 1.0, "emissive": "#22d3ee", "emissiveIntensity": 2.5},
	"emissive-amber": {"color": "#4a2a06", "metalness": 0.1, "roughness": 0.4, "opacity": 1.0, "emissive": "#f59e0b", "emissiveIntensity": 2.5},
	"ceramic-white": {"color": "#f2f0eb", "metalness": 0.0, "roughness": 0.25, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0},
}
const DEFAULT_MATERIAL := {"name": "default", "color": "#8a8f98", "metalness": 0.1, "roughness": 0.8, "opacity": 1.0, "emissive": "#000000", "emissiveIntensity": 0.0, "transparent": false}
const DEFAULT_PICKUP_RADIUS := 0.6
const TERRAIN_BASE_FRACTION := 0.08
const MASK32 := 0xFFFFFFFF


# ------------------------------------------------------------------------------------------ errors

static var last_error := ""


static func fail(message: String) -> Variant:
	last_error = message
	push_error("HyperStage: " + message)
	return null


# ---------------------------------------------------------------------------------------- materials

static func normalize_hex(hex: String) -> String:
	var body := hex.substr(1) if hex.begins_with("#") else hex
	if body.length() == 3:
		body = body[0] + body[0] + body[1] + body[1] + body[2] + body[2]
	return "#" + body.to_lower()


static func resolve_material(input: Variant) -> Dictionary:
	if input == null:
		return DEFAULT_MATERIAL.duplicate()
	if input is String:
		var preset: Dictionary = PRESETS.get(input, {})
		if preset.is_empty():
			fail("unknown material preset \"%s\"" % input)
			return DEFAULT_MATERIAL.duplicate()
		var out := preset.duplicate()
		out["name"] = input
		out["transparent"] = float(preset["opacity"]) < 1.0
		return out
	var m: Dictionary = input
	var opacity := float(m.get("opacity", 1.0))
	return {
		"name": "custom",
		"color": normalize_hex(m["color"]),
		"metalness": float(m.get("metalness", 0.1)),
		"roughness": float(m.get("roughness", 0.8)),
		"opacity": opacity,
		"emissive": normalize_hex(m["emissive"]) if m.has("emissive") else "#000000",
		"emissiveIntensity": float(m.get("emissiveIntensity", 1.0 if m.has("emissive") else 0.0)),
		"transparent": opacity < 1.0,
	}


# ------------------------------------------------------------------------------------------- shapes

static func is_geometry(node: Dictionary) -> bool:
	return GEOMETRY_KINDS.has(node.get("kind", ""))


static func body_kind(node: Dictionary) -> String:
	var p: Dictionary = node.get("physics", {})
	return p.get("body", "static")


static func vec(v: Variant, fallback: Array = [0.0, 0.0, 0.0]) -> Array:
	if v == null:
		return fallback.duplicate()
	return [float(v[0]), float(v[1]), float(v[2])]


static func shape_quaternion(spec: Dictionary) -> Array:
	var base: Array = M.quat_from_euler_deg(vec(spec["rotationDeg"])) if spec.has("rotationDeg") else [0.0, 0.0, 0.0, 1.0]
	if spec.get("kind") == "ramp" and spec.has("angleDeg"):
		return M.qmul(base, M.quat_from_euler_deg([0.0, 0.0, float(spec["angleDeg"])]))
	return base


static func gltf_size(spec: Dictionary) -> Array:
	var s := vec(spec.get("scale"), [1.0, 1.0, 1.0])
	var f := vec(spec["fallbackSize"])
	return [f[0] * s[0], f[1] * s[1], f[2] * s[2]]


static func _sym(h: Array) -> Array:
	return [[-h[0], -h[1], -h[2]], [h[0], h[1], h[2]]]


static func transform_aabb(box: Array, q: Array, t: Array) -> Array:
	var mn: Array = [INF, INF, INF]
	var mx: Array = [-INF, -INF, -INF]
	for i in 8:
		var corner: Array = [box[1][0] if i & 1 else box[0][0], box[1][1] if i & 2 else box[0][1], box[1][2] if i & 4 else box[0][2]]
		var p := M.rotate(q, corner)
		for a in 3:
			var v: float = p[a] + t[a]
			mn[a] = minf(mn[a], v)
			mx[a] = maxf(mx[a], v)
	return [mn, mx]


static func shape_local_bounds(spec: Dictionary) -> Array:
	var kind: String = spec["kind"]
	match kind:
		"box", "ramp", "terrain":
			var s := vec(spec["size"])
			return _sym([s[0] / 2.0, s[1] / 2.0, s[2] / 2.0])
		"sphere":
			var r := float(spec["radius"])
			return _sym([r, r, r])
		"cylinder":
			var r := maxf(float(spec["radiusTop"]), float(spec["radiusBottom"]))
			return _sym([r, float(spec["height"]) / 2.0, r])
		"capsule":
			return _sym([float(spec["radius"]), float(spec["height"]) / 2.0, float(spec["radius"])])
		"torus":
			var r := float(spec["radius"]) + float(spec["tube"])
			return _sym([r, float(spec["tube"]), r])
		"gltf":
			var g := gltf_size(spec)
			return _sym([absf(g[0]) / 2.0, absf(g[1]) / 2.0, absf(g[2]) / 2.0])
		"csg":
			var a := placed_bounds(spec["base"])
			var b := placed_bounds(spec["tool"])
			var op: String = spec["operation"]
			if op == "subtract":
				return a
			if op == "union":
				return [[minf(a[0][0], b[0][0]), minf(a[0][1], b[0][1]), minf(a[0][2], b[0][2])], [maxf(a[1][0], b[1][0]), maxf(a[1][1], b[1][1]), maxf(a[1][2], b[1][2])]]
			var mn: Array = [maxf(a[0][0], b[0][0]), maxf(a[0][1], b[0][1]), maxf(a[0][2], b[0][2])]
			var mx: Array = [minf(a[1][0], b[1][0]), minf(a[1][1], b[1][1]), minf(a[1][2], b[1][2])]
			for i in 3:
				if mn[i] > mx[i]:
					return [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]
			return [mn, mx]
	fail("unknown shape kind \"%s\"" % kind)
	return _sym([0.0, 0.0, 0.0])


static func placed_bounds(spec: Dictionary) -> Array:
	var p := vec(spec.get("position"))
	if spec["kind"] == "sphere":
		var r := float(spec["radius"])
		return [[p[0] - r, p[1] - r, p[2] - r], [p[0] + r, p[1] + r, p[2] + r]]
	return transform_aabb(shape_local_bounds(spec), shape_quaternion(spec), p)


static func shape_half_size(spec: Dictionary) -> Array:
	var b := shape_local_bounds(spec)
	return [maxf(absf(b[0][0]), absf(b[1][0])), maxf(absf(b[0][1]), absf(b[1][1])), maxf(absf(b[0][2]), absf(b[1][2]))]


static func local_half_size(node: Dictionary) -> Array:
	match node["kind"]:
		"box", "ramp":
			var s := vec(node["size"])
			return [s[0] / 2.0, s[1] / 2.0, s[2] / 2.0]
		"sphere":
			var r := float(node["radius"])
			return [r, r, r]
		"cylinder":
			var r := maxf(float(node["radiusTop"]), float(node["radiusBottom"]))
			return [r, float(node["height"]) / 2.0, r]
	return shape_half_size(node)


static func world_half(node: Dictionary) -> Array:
	var local := shape_half_size(node)
	if node["kind"] == "sphere":
		return local
	return M.oriented_half(shape_quaternion(node), local)


# ------------------------------------------------------------------------------------------ prefabs

static func _compose_rotation(q: Array, child: Variant, has_rotation: bool) -> Variant:
	if not has_rotation:
		return vec(child) if child != null else null
	var combined: Array = q if child == null else M.qmul(q, M.quat_from_euler_deg(vec(child)))
	return M.round_vec(M.euler_deg_from_quat(combined))


static func _expand_instance(instance: Dictionary, children: Array, followers: Array) -> Array:
	var prefix: String = instance["id"] + "."
	var origin := vec(instance.get("position"))
	var rot: Variant = instance.get("rotationDeg")
	var has_rotation := false
	if rot != null:
		for v in rot:
			if float(v) != 0.0:
				has_rotation = true
	var q: Array = M.quat_from_euler_deg(vec(rot)) if has_rotation else [0.0, 0.0, 0.0, 1.0]
	var local_ids := {}
	for c in children:
		local_ids[c["id"]] = true
	var root: Variant = null
	for c in children:
		if is_geometry(c) and not c.has("snapTo"):
			root = c
			break
	var snap: Variant = instance.get("snapTo")
	if snap != null and root == null:
		fail("instance \"%s\" uses snapTo but its prefab has no unsnapped geometry node" % instance["id"])
		return []
	var root_local := vec(root.get("position")) if root != null else [0.0, 0.0, 0.0]
	var root_id: String = prefix + root["id"] if root != null else ""
	var root_half: Array = [0.0, 0.0, 0.0]
	var placed := {}
	var ordered: Array = []
	if root != null:
		ordered.append(root)
	for c in children:
		if c != root:
			ordered.append(c)
	var overrides: Dictionary = instance.get("overrides", {})
	for child in ordered:
		var cid: String = prefix + child["id"]
		if is_geometry(child):
			var override: Dictionary = overrides.get(child["id"], {})
			var rotation: Variant = _compose_rotation(q, child.get("rotationDeg"), has_rotation)
			var base: Dictionary = child.duplicate(true)
			base["id"] = cid
			if rotation == null:
				base.erase("rotationDeg")
			else:
				base["rotationDeg"] = rotation
			if override.has("material"):
				base["material"] = override["material"]
			if override.has("physics"):
				base["physics"] = override["physics"]
			var csnap: Variant = child.get("snapTo")
			if csnap != null and local_ids.has(csnap["target"]):
				var ns: Dictionary = csnap.duplicate(true)
				ns["target"] = prefix + csnap["target"]
				if csnap.has("offset"):
					ns["offset"] = M.round_vec(M.rotate(q, vec(csnap["offset"])))
				base["snapTo"] = ns
				base.erase("position")
			elif snap != null and child == root:
				base["snapTo"] = snap.duplicate(true)
				base.erase("position")
				root_half = world_half(base)
			elif snap != null:
				var rel := M.rotate(q, M.vsub(vec(child.get("position")), root_local))
				var half := world_half(base)
				base["snapTo"] = {"target": root_id, "face": "top", "offset": M.round_vec([rel[0], rel[1] - root_half[1] - half[1], rel[2]])}
				base.erase("position")
			else:
				base["position"] = M.round_vec(M.vadd(origin, M.rotate(q, vec(child.get("position")))))
			placed[child["id"]] = base
		elif child.get("kind") == "light":
			var light: Dictionary = child.duplicate(true)
			light["id"] = cid
			if snap != null:
				followers.append({"node": cid, "anchor": root_id, "offset": M.round_vec(M.rotate(q, M.vsub(vec(child["position"]), root_local)))})
			else:
				light["position"] = M.round_vec(M.vadd(origin, M.rotate(q, vec(child["position"]))))
			placed[child["id"]] = light
		else:
			fail("prefab child \"%s\" is a %s node; prefabs may only contain geometry and light nodes" % [child["id"], child.get("kind")])
	var out: Array = []
	for c in children:
		if placed.has(c["id"]):
			out.append(placed[c["id"]])
	return out


static func expand_prefabs(scene: Dictionary) -> Dictionary:
	var instances := {}
	var followers: Array = []
	var has_instances := false
	for n in scene["nodes"]:
		if n.get("kind") == "instance":
			has_instances = true
	if not has_instances and not scene.has("prefabs"):
		return {"scene": scene, "followers": followers, "instances": instances}
	var prefabs: Dictionary = scene.get("prefabs", {})
	var nodes: Array = []
	for node in scene["nodes"]:
		if node.get("kind") != "instance":
			nodes.append(node)
			continue
		if not prefabs.has(node["prefab"]):
			fail("instance \"%s\" references unknown prefab \"%s\"" % [node["id"], node["prefab"]])
			continue
		var expanded := _expand_instance(node, prefabs[node["prefab"]], followers)
		var ids: Array = []
		for e in expanded:
			ids.append(e["id"])
		instances[node["id"]] = ids
		nodes.append_array(expanded)
	var flat := scene.duplicate()
	flat.erase("prefabs")
	flat["nodes"] = nodes
	return {"scene": flat, "followers": followers, "instances": instances}


# ----------------------------------------------------------------------------------------- resolver

static func snap_center(rule: Dictionary, tc: Array, th: Array, ch: Array) -> Array:
	var fa: Array = FACE_AXIS[rule["face"]]
	var axis: int = fa[0]
	var sign: int = fa[1]
	var align: String = rule.get("align", "center")
	var center: Array = tc.duplicate()
	center[axis] = tc[axis] + sign * (th[axis] + ch[axis])
	for o in 3:
		if o == axis:
			continue
		if align == "min":
			center[o] = tc[o] - th[o] + ch[o]
		elif align == "max":
			center[o] = tc[o] + th[o] - ch[o]
		else:
			center[o] = tc[o]
	if rule.has("offset"):
		center = M.vadd(center, vec(rule["offset"]))
	return center


## Returns {scene (flat), instances, by_id: {id: {center, q, half}}} or {} on error (see last_error).
static func resolve_scene(source: Dictionary) -> Dictionary:
	last_error = ""
	var expansion := expand_prefabs(source)
	if last_error != "":
		return {}
	var scene: Dictionary = expansion["scene"]
	var nodes: Array = scene["nodes"]
	var by_node := {}
	var indegree := {}
	var children := {}
	for n in nodes:
		by_node[n["id"]] = n
		indegree[n["id"]] = 0
	for n in nodes:
		if not is_geometry(n) or not n.has("snapTo"):
			continue
		var target: Variant = by_node.get(n["snapTo"]["target"])
		if target == null or not is_geometry(target):
			fail("node \"%s\" snaps to unknown or non-geometry target \"%s\"" % [n["id"], n["snapTo"]["target"]])
			return {}
		if not children.has(target["id"]):
			children[target["id"]] = []
		children[target["id"]].append(n["id"])
		indegree[n["id"]] += 1
	var queue: Array = []
	for n in nodes:
		if indegree[n["id"]] == 0:
			queue.append(n["id"])
	var head := 0
	var order: Array = []
	while head < queue.size():
		var nid: String = queue[head]
		head += 1
		order.append(nid)
		for c in children.get(nid, []):
			indegree[c] -= 1
			if indegree[c] == 0:
				queue.append(c)
	if order.size() < nodes.size():
		fail("snapTo anchor cycle detected")
		return {}
	var by_id := {}
	for nid in order:
		var node: Dictionary = by_node[nid]
		if not is_geometry(node):
			continue
		var q := shape_quaternion(node)
		var local := local_half_size(node)
		var half: Array = local if node["kind"] == "sphere" else M.oriented_half(q, local)
		var center := vec(node.get("position"))
		if node.has("snapTo"):
			var t: Dictionary = by_id[node["snapTo"]["target"]]
			center = snap_center(node["snapTo"], t["center"], t["half"], half)
		by_id[nid] = {"center": M.round_vec(center), "q": q, "half": half}
	if not expansion["followers"].is_empty():
		var positions := {}
		for f in expansion["followers"]:
			if by_id.has(f["anchor"]):
				positions[f["node"]] = M.round_vec(M.vadd(by_id[f["anchor"]]["center"], f["offset"]))
		var new_nodes: Array = []
		for n in nodes:
			if positions.has(n["id"]) and n.get("kind") == "light":
				var copy: Dictionary = n.duplicate()
				copy["position"] = positions[n["id"]]
				new_nodes.append(copy)
			else:
				new_nodes.append(n)
		scene = scene.duplicate()
		scene["nodes"] = new_nodes
	return {"scene": scene, "instances": expansion["instances"], "by_id": by_id}


# ------------------------------------------------------------------------------------------- terrain

static func _imul(a: int, b: int) -> int:
	a &= MASK32
	b &= MASK32
	var lo := (a & 0xFFFF) * b
	var hi := (((a >> 16) * b) & 0xFFFF) << 16
	return (lo + hi) & MASK32


static func _hash3(ix: int, iz: int, seed: int) -> float:
	var h := (_imul(ix, 374761393) ^ _imul(iz, 668265263) ^ _imul(seed, 2246822519)) & MASK32
	h = _imul(h ^ (h >> 13), 1274126177)
	h ^= h >> 16
	return float(h & MASK32) / 4294967295.0


static func _smooth(t: float) -> float:
	return t * t * (3.0 - 2.0 * t)


static func _value_noise(x: float, z: float, seed: int) -> float:
	var x0 := int(floorf(x))
	var z0 := int(floorf(z))
	var fx := _smooth(x - x0)
	var fz := _smooth(z - z0)
	var a := _hash3(x0, z0, seed)
	var b := _hash3(x0 + 1, z0, seed)
	var c := _hash3(x0, z0 + 1, seed)
	var d := _hash3(x0 + 1, z0 + 1, seed)
	var top := a + (b - a) * fx
	var bottom := c + (d - c) * fx
	return top + (bottom - top) * fz


static func terrain_resolution(spec: Dictionary) -> int:
	return clampi(int(floorf(float(spec.get("resolution", 32)) + 0.5)), 4, 128)


## Heights (row-major by Z then X, (res+1)^2 samples) in the terrain's local frame.
static func terrain_heights(spec: Dictionary) -> PackedFloat64Array:
	var res := terrain_resolution(spec)
	var size := vec(spec["size"])
	var max_height: float = size[1]
	var seed := int(spec["seed"])
	var roughness := clampf(float(spec["roughness"]), 0.0, 1.0)
	var persistence := 0.25 + 0.5 * roughness
	var n := res + 1
	var out := PackedFloat64Array()
	out.resize(n * n)
	var floor_y := -max_height / 2.0
	for iz in n:
		for ix in n:
			var u := float(ix) / res
			var v := float(iz) / res
			var amplitude := 1.0
			var frequency := 3.0
			var total := 0.0
			var norm := 0.0
			for octave in 5:
				total += amplitude * _value_noise(u * frequency, v * frequency, seed + octave * 1013)
				norm += amplitude
				amplitude *= persistence
				frequency *= 2.0
			var shaped := clampf((total / norm - 0.5) * 1.6 + 0.5, 0.0, 1.0)
			var fraction := TERRAIN_BASE_FRACTION + (1.0 - TERRAIN_BASE_FRACTION) * shaped
			out[iz * n + ix] = M.round6(floor_y + fraction * max_height)
	return out


# ---------------------------------------------------------------------------------------------- plan

static func collider_of(node: Dictionary) -> Dictionary:
	var moving := body_kind(node) != "static"
	match node["kind"]:
		"box", "ramp":
			return {"shape": {"type": "box", "size": vec(node["size"])}, "convexHull": false}
		"sphere":
			return {"shape": {"type": "sphere", "radius": float(node["radius"])}, "convexHull": false}
		"cylinder":
			return {"shape": {"type": "cylinder", "height": float(node["height"]), "radiusTop": float(node["radiusTop"]), "radiusBottom": float(node["radiusBottom"])}, "convexHull": false}
		"capsule":
			var r := float(node["radius"])
			return {"shape": {"type": "capsule", "height": maxf(0.0, float(node["height"]) - 2.0 * r), "radiusTop": r, "radiusBottom": r}, "convexHull": false}
		"gltf":
			return {"shape": {"type": "box", "size": gltf_size(node)}, "convexHull": false}
	return {"shape": "mesh", "convexHull": moving}


static func body_of(node: Dictionary) -> Dictionary:
	var p: Dictionary = node.get("physics", {})
	var body := {"body": p.get("body", "static")}
	for key in ["mass", "friction", "restitution", "allowTip"]:
		if p.has(key):
			body[key] = p[key]
	return body


static func _plan_add(nodes: Array, entry: Dictionary) -> int:
	var parent: int = entry["parent"]
	if parent >= 0:
		var p: Dictionary = nodes[parent]
		var rel := M.relative_pose(p["t"], p["r"], entry["t"], entry["r"])
		entry["local_t"] = rel[0]
		entry["local_r"] = rel[1]
		p["children"].append(nodes.size())
	else:
		entry["local_t"] = entry["t"]
		entry["local_r"] = entry["r"]
	entry["children"] = []
	nodes.append(entry)
	return nodes.size() - 1


## Import plan: Array of entries {id, role, kind, parent, t, r, local_t, local_r, node, source,
## material, collider, body, trigger, connected, prefab_child, children}. Empty on error.
static func build_plan(source: Dictionary) -> Array:
	var problems := validate_scene(source)
	if not problems.is_empty():
		fail("invalid scene: " + "; ".join(problems.slice(0, 6)))
		return []
	var resolved := resolve_scene(source)
	if resolved.is_empty():
		return []
	var flat_by_id := {}
	for n in resolved["scene"]["nodes"]:
		flat_by_id[n["id"]] = n
	var by_id: Dictionary = resolved["by_id"]
	var nodes: Array = []
	var index := {}
	var order := 0
	for node in source["nodes"]:
		if node["kind"] != "instance":
			var flat: Dictionary = flat_by_id.get(node["id"], node)
			index[node["id"]] = _plan_add(nodes, _flat_entry(flat, "node", -1, order, node, by_id, ""))
			order += 1
			continue
		var r: Array = M.quat_from_euler_deg(vec(node["rotationDeg"])) if node.has("rotationDeg") else [0.0, 0.0, 0.0, 1.0]
		var origin := vec(node.get("position"))
		if node.has("snapTo"):
			var prefab: Array = source.get("prefabs", {}).get(node["prefab"], [])
			for c in prefab:
				if is_geometry(c) and not c.has("snapTo"):
					var rr: Variant = by_id.get(node["id"] + "." + c["id"])
					if rr != null:
						var rel := M.rotate(r, vec(c.get("position")))
						origin = M.vsub(rr["center"], rel)
					break
		var parent := _plan_add(nodes, {"id": node["id"], "role": "node", "kind": "instance", "parent": -1, "t": origin, "r": r, "order": order, "source": node})
		index[node["id"]] = parent
		var child_order := 0
		for cid in resolved["instances"].get(node["id"], []):
			if flat_by_id.has(cid):
				index[cid] = _plan_add(nodes, _flat_entry(flat_by_id[cid], "instanceChild", parent, child_order, null, by_id, cid.substr(String(node["id"]).length() + 1)))
			child_order += 1
		order += 1
	var e_order := 0
	for entity in source.get("entities", []):
		var kind: String = entity["kind"]
		if kind == "door":
			var host: int = index.get(entity["nodeId"], -1)
			var ht: Array = nodes[host]["t"] if host >= 0 else [0.0, 0.0, 0.0]
			var hr: Array = nodes[host]["r"] if host >= 0 else [0.0, 0.0, 0.0, 1.0]
			_plan_add(nodes, {"id": entity["id"], "role": "entity", "kind": kind, "parent": host, "t": ht, "r": hr, "order": e_order, "source": entity})
		else:
			var trigger: Variant = null
			if kind == "checkpoint":
				trigger = {"type": "sphere", "radius": float(entity["radius"])}
			elif kind == "pickup":
				trigger = {"type": "sphere", "radius": float(entity.get("radius", DEFAULT_PICKUP_RADIUS))}
			elif kind == "hazard":
				trigger = {"type": "box", "size": vec(entity["size"])}
			var e := {"id": entity["id"], "role": "entity", "kind": kind, "parent": -1, "t": vec(entity["position"]), "r": [0.0, 0.0, 0.0, 1.0], "order": e_order, "source": entity}
			if trigger != null:
				e["trigger"] = trigger
			_plan_add(nodes, e)
		e_order += 1
	var j_order := 0
	for joint in source.get("joints", []):
		var a: int = index.get(joint["bodyA"], -1)
		var b: int = index.get(joint["bodyB"], -1)
		if a < 0 or b < 0:
			fail("joint \"%s\" references a missing body" % joint["id"])
			return []
		var na: Dictionary = nodes[a]
		var nb: Dictionary = nodes[b]
		var axis_frame: Array = M.quat_from_to([1.0, 0.0, 0.0], vec(joint["axis"])) if joint["type"] in ["revolute", "prismatic"] else [0.0, 0.0, 0.0, 1.0]
		var frame := M.qnorm(M.qmul(na["r"], axis_frame))
		var pa := M.rotate(na["r"], vec(joint["anchorA"]))
		var pb := M.rotate(nb["r"], vec(joint["anchorB"]))
		var ji := _plan_add(nodes, {"id": joint["id"], "role": "joint", "kind": "joint", "parent": a, "t": M.vadd(na["t"], pa), "r": frame, "order": j_order, "source": joint})
		var ai := _plan_add(nodes, {"id": joint["id"] + ":anchorB", "role": "jointAnchor", "kind": "joint", "parent": b, "t": M.vadd(nb["t"], pb), "r": frame, "order": j_order})
		nodes[ji]["connected"] = ai
		j_order += 1
	return nodes


static func _flat_entry(flat: Dictionary, role: String, parent: int, order: int, src: Variant, by_id: Dictionary, prefab_child: String) -> Dictionary:
	var kind: String = flat["kind"]
	var e := {"id": flat["id"], "role": role, "kind": kind, "parent": parent, "t": [0.0, 0.0, 0.0], "r": [0.0, 0.0, 0.0, 1.0], "order": order, "node": flat}
	if src != null:
		e["source"] = src
	if prefab_child != "":
		e["prefab_child"] = prefab_child
	match kind:
		"camera":
			e["t"] = vec(flat["position"])
			e["r"] = M.look_rotation(vec(flat["position"]), vec(flat["target"]))
		"light", "spawn":
			e["t"] = vec(flat["position"])
		"goal":
			e["t"] = vec(flat["position"])
			e["trigger"] = {"type": "sphere", "radius": float(flat["radius"])}
		_:
			if is_geometry(flat):
				if by_id.has(flat["id"]):
					e["t"] = by_id[flat["id"]]["center"]
					e["r"] = by_id[flat["id"]]["q"]
				e["material"] = resolve_material(flat.get("material"))
				e["collider"] = collider_of(flat)
				e["body"] = body_of(flat)
	return e


# ------------------------------------------------------------------------------------------ checking

## Structural checks (required fields, ids, references). Returns a list of problems.
static func validate_scene(scene: Variant) -> Array:
	var out: Array = []
	if typeof(scene) != TYPE_DICTIONARY:
		return ["scene must be a JSON object"]
	for key in ["name", "gravity", "skyColor", "nodes"]:
		if not scene.has(key):
			out.append("%s is required" % key)
	if not out.is_empty():
		return out
	var ids := {}
	var geometry := {}
	var prefabs: Dictionary = scene.get("prefabs", {})
	var i := 0
	for n in scene["nodes"]:
		var kind: String = n.get("kind", "")
		if not (GEOMETRY_KINDS.has(kind) or kind in ["camera", "light", "spawn", "goal", "instance"]):
			out.append("nodes.%d.kind: unknown node kind \"%s\"" % [i, kind])
		if not n.has("id"):
			out.append("nodes.%d.id is required" % i)
		elif ids.has(n["id"]):
			out.append("nodes.%d.id: duplicate id \"%s\"" % [i, n["id"]])
		else:
			ids[n["id"]] = kind
			if GEOMETRY_KINDS.has(kind):
				geometry[n["id"]] = true
		if kind == "instance":
			if not prefabs.has(n.get("prefab", "")):
				out.append("nodes.%d.prefab: unknown prefab \"%s\"" % [i, n.get("prefab", "")])
			else:
				for c in prefabs[n["prefab"]]:
					if GEOMETRY_KINDS.has(c.get("kind", "")):
						geometry[n["id"] + "." + c["id"]] = true
		i += 1
	i = 0
	for n in scene["nodes"]:
		if n.has("snapTo") and not geometry.has(n["snapTo"].get("target", "")):
			out.append("nodes.%d.snapTo.target: \"%s\" does not exist" % [i, n["snapTo"].get("target", "")])
		i += 1
	i = 0
	for j in scene.get("joints", []):
		for key in ["bodyA", "bodyB"]:
			if not geometry.has(j.get(key, "")):
				out.append("joints.%d.%s: \"%s\" is not a geometry node" % [i, key, j.get(key, "")])
		i += 1
	return out
