"""Builds a small demo scene, a rotating metal knot, and saves it as scene.blend."""
import math, os
import bpy

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine, scene.cycles.samples, scene.cycles.use_denoising = "CYCLES", 64, True
scene.render.resolution_x, scene.render.resolution_y, scene.render.fps = 1280, 720, 30
scene.frame_start, scene.frame_end = 1, 120


def material(name, color, metallic, roughness):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    shader = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value, shader.inputs["Metallic"].default_value, shader.inputs["Roughness"].default_value = (*color, 1), metallic, roughness
    return m


curve = bpy.data.curves.new("Knot", "CURVE")
curve.dimensions, curve.bevel_depth, curve.bevel_resolution = "3D", .34, 12
line = curve.splines.new("POLY")
line.points.add(399)
for i, point in enumerate(line.points):
    a = i / 400 * 2 * math.pi
    r = 2 + math.cos(3 * a)
    point.co = (r * math.cos(2 * a), r * math.sin(2 * a), math.sin(3 * a) * 1.2, 1)
line.use_cyclic_u = True
knot = bpy.data.objects.new("Knot", curve)
knot.rotation_euler = (math.radians(65), 0, 0)
curve.materials.append(material("Copper", (.95, .42, .22), 1, .22))
turn = bpy.data.objects.new("Turntable", None)
knot.parent = turn
for frame, angle in ((1, 0), (121, 2 * math.pi)):
    turn.rotation_euler.z = angle
    turn.keyframe_insert("rotation_euler", index=2, frame=frame)
action = turn.animation_data.action
for fcurve in getattr(action, "fcurves", None) or action.layers[0].strips[0].channelbags[0].fcurves:
    for key in fcurve.keyframe_points:
        key.interpolation = "LINEAR"
bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, -3.6))
floor = bpy.context.object
floor.data.materials.append(material("Floor", (.03, .05, .09), 0, .35))
for name, where, power, size, color in (("Key", (6, -6, 8), 1500, 5, (1, .93, .84)), ("Rim", (-7, 5, 5), 1100, 4, (.55, .75, 1))):
    lamp = bpy.data.objects.new(name, bpy.data.lights.new(name, "AREA"))
    lamp.data.energy, lamp.data.size, lamp.data.color, lamp.location = power, size, color, where
    lamp.rotation_euler = (-lamp.location).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(lamp)
camera = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
camera.location, camera.data.lens = (0, -17, 5.5), 50
camera.rotation_euler = (-camera.location).to_track_quat("-Z", "Y").to_euler()
for thing in (turn, knot, camera):
    scene.collection.objects.link(thing)
scene.camera = camera
bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath("scene.blend"))
