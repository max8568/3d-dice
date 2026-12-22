"""產生 src/assets/dice.glb。尺寸、點數位置和顏色都讀 src/die-spec.json。

執行：blender --background --factory-startup --python blender/make_dice.py
"""
import json
import math
from pathlib import Path

import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent.parent
SPEC = json.loads((ROOT / "src" / "die-spec.json").read_text(encoding="utf-8"))
OUTPUT = ROOT / "src" / "assets" / "dice.glb"


def to_blender(v):
    """規格是 Y 朝上，Blender 是 Z 朝上；匯出 glTF 時會轉回來。"""
    return Vector((v[0], -v[2], v[1]))


def linear(hex_color):
    channels = [int(hex_color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels] + [1]


def material(name, hex_color, roughness):
    mat = bpy.data.materials.new(name)
    shader = mat.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = linear(hex_color)
    shader.inputs["Roughness"].default_value = roughness
    return mat


def apply_modifier(obj, name):
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=name)


bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()

bpy.ops.mesh.primitive_cube_add(size=SPEC["edge"])
die = bpy.context.object
die.name = "dice"
die.data.materials.append(material("body", SPEC["bodyColor"], 0.35))

bevel = die.modifiers.new("bevel", "BEVEL")
bevel.width = SPEC["cornerRadius"]
bevel.segments = 8
bevel.limit_method = "NONE"
apply_modifier(die, "bevel")

# 用一顆球切進表面，切出直徑 pipDiameter、深 pipDepth 的凹洞
half = SPEC["pipDiameter"] / 2
depth = SPEC["pipDepth"]
radius = (half**2 + depth**2) / (2 * depth)
pip_materials = {
    color: material(name, color, 0.45)
    for name, color in (("pip-red", "#D0021B"), ("pip-black", "#1A1A1A"))
}

for face in SPEC["faces"]:
    normal, u, v = (to_blender(face[k]) for k in ("normal", "u", "v"))
    for a, b in face["pips"]:
        bpy.ops.mesh.primitive_uv_sphere_add(
            segments=32,
            ring_count=40,
            radius=radius,
            location=normal * (SPEC["edge"] / 2 + radius - depth) + u * a + v * b,
            rotation=normal.to_track_quat("Z", "Y").to_euler(),
        )
        cutter = bpy.context.object
        cutter.data.materials.append(pip_materials[face["pipColor"]])
        cut = die.modifiers.new("cut", "BOOLEAN")
        cut.operation = "DIFFERENCE"
        cut.solver = "EXACT"
        cut.material_mode = "TRANSFER"
        cut.object = cutter
        apply_modifier(die, "cut")
        bpy.data.objects.remove(cutter)

bpy.ops.object.select_all(action="DESELECT")
die.select_set(True)
bpy.context.view_layer.objects.active = die
bpy.ops.object.shade_smooth_by_angle(angle=math.radians(30))
# 讓平面保持平整，不被圓角的法線影響
weighted = die.modifiers.new("weighted", "WEIGHTED_NORMAL")
weighted.keep_sharp = True

OUTPUT.parent.mkdir(exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=str(OUTPUT),
    export_format="GLB",
    use_selection=True,
    export_apply=True,
    export_texcoords=False,
    export_animations=False,
)
print("saved", OUTPUT, OUTPUT.stat().st_size, "bytes")
