"""Runs on the rented machine: renders frames of a .blend with Cycles on the GPU.
Usage: python render_blend.py scene.blend 1,4,7 out"""
import os, sys
import bpy


def cores():
    """Cores this container may use. Blender only sees those of the whole host, often ten times as many."""
    try:
        quota, period = open("/sys/fs/cgroup/cpu.max").read().split()
        return int(quota) // int(period)
    except (OSError, ValueError):
        return os.cpu_count()


blend, frames, out = sys.argv[1], [int(f) for f in sys.argv[2].split(",") if f], sys.argv[3]
bpy.ops.wm.open_mainfile(filepath=os.path.abspath(blend))
scene, prefs = bpy.context.scene, bpy.context.preferences.addons["cycles"].preferences
if scene.render.engine != "CYCLES":
    sys.exit(f"This scene uses {scene.render.engine}. Only Cycles is supported, EEVEE needs a display.")
for kind in ("OPTIX", "CUDA"):
    try:
        prefs.compute_device_type = kind
        prefs.refresh_devices()
    except Exception:
        continue
    for device in prefs.devices:
        device.use = device.type == kind
    if any(device.use for device in prefs.devices):
        break
else:
    sys.exit("Blender found no usable GPU on this machine")
scene.cycles.device = "GPU"
if hasattr(scene.cycles, "denoising_use_gpu"):         # since Blender 4.1
    scene.cycles.denoising_use_gpu = True
scene.render.threads_mode, scene.render.threads = "FIXED", max(2, cores() // int(os.environ.get("PROCESSES", 1)))
settings = scene.render.image_settings
if hasattr(settings, "media_type"):
    settings.media_type = "IMAGE"
settings.file_format, settings.color_mode, settings.color_depth = "PNG", "RGBA" if scene.render.film_transparent else "RGB", "8"
scene.render.use_persistent_data = True
os.makedirs(out, exist_ok=True)
open(os.path.join(out, "fps"), "w").write(str(scene.render.fps / scene.render.fps_base))
for frame in frames:
    scene.frame_set(frame)
    scene.render.filepath = os.path.join(os.path.abspath(out), f"{frame:05}.part.png")
    bpy.ops.render.render(write_still=True)
    os.rename(scene.render.filepath, os.path.join(out, f"{frame:05}.png"))
