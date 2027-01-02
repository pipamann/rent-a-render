---
name: rent-a-render
description: Render Blender (Cycles) animations or stills on rented GPUs from Vast.ai and get finished MP4 clips or PNGs back. Use when a Blender render would take too long on this computer, for a .blend file as well as for scenes built from Python scripts, and for checking or deleting the machines rented for it.
---

# rent-a-render

`rent_a_render.py` sits next to this file. It rents the cheapest suitable GPUs worldwide, spreads the frames over them, fetches finished clips and deletes the machines. It needs Python 3.11 or newer, `ffmpeg` and `ssh`, and nothing from pip. Before Python 3.14 it also needs `zstd` to read the version of compressed .blend files, or `--blender 4.5`.

## Before the first render

Run `python3 rent_a_render.py --check`. If the key is missing, ask the user to run `python3 <path to this folder>/rent_a_render.py --setup` in a terminal of their own. It asks for the Vast.ai key without showing it, and for the drop box code if a teammate has shared one (`store_url` and `store_secret` from the config file, joined by `#`). Never ask for either in the chat, and never print the config file (`~/.config/rent-a-render/config.json`).

## Render

1. Every run is paid from the user's Vast.ai credit. If they have not already asked for the render, get their OK first.
2. Look at a few frames: `python3 rent_a_render.py scene.blend --stills 1,120,250` costs about 0.02 USD. View the PNGs, then tell the user the expected cost of the whole animation: seconds per frame × frames ÷ 3600 × price per hour, plus about 0.03 USD per machine for starting up. Go on only with their OK if that is more than they expect. The limit is 2 USD unless `--max-cost` says otherwise.
3. Render: `python3 rent_a_render.py scene.blend --frames 1-250`. This takes minutes, so run it in the background and read its output.
4. The result is in `render/` next to the scene: the clips and `report.json` with time, cost and machines. Exit code 0 means every frame is there and every machine is deleted.
5. If the output says `ATTENTION: two machines draw …`, look at the pair of pictures in `seams/` inside the result folder (left: the machine before the seam, right: the one after it). Usually two surfaces of the scene lie exactly on top of each other, and rounding decides which one a ray hits. Fix that in the scene, rendering again only moves the problem. Random seeds that differ between two processes also show up here.

If the user wants to watch, start `python3 rent_a_render.py --monitor` in the background. It opens a page in their browser with a globe, all machines, a picture from every finished chunk and a timeline, for running and past renders. It reads the notes and pictures in `~/.cache/rent-a-render/runs` (or in the folder named by `RENT_A_RENDER_RUNS`) and rents nothing.

If a run was killed the hard way, run `--cleanup`. It deletes every machine this user ever rented with the script and nothing else, so machines of teammates keep running.

| Option | Meaning |
|---|---|
| `--machines 5` | GPUs at the same time. More machines finish sooner, each one costs its start-up time |
| `--fps 24` | another frame rate than the one in the file |
| `--max-cost 2` | stop when the run has cost this much in USD |
| `--interruptible` | cheaper machines that may be taken away during the run, their frames go to another one |
| `--min-vram 24` | only cards with at least this many GB, for heavy scenes |
| `--processes 1` | Blender processes per GPU, use 1 when a scene fills the card's memory |
| `--chunk-limit 15` | minutes the first chunk of 90 frames may take, raise it for slow frames |
| `--blender 4.5` | another Blender version than the one in the file |

## What a .blend file needs

- Cycles as the render engine. EEVEE needs a display and does not run there.
- Everything packed into the file (File > External Data > Pack Resources). Linked libraries and simulation caches outside the file are missing on the rented machine.
- Camera, resolution, samples and frame rate are taken from the file, the range of frames is not. Clips need even sizes, so an odd width or height loses one row of pixels.

## Scenes built from scripts

Describe them in a `job.json`, see [examples/turntable](examples/turntable/job.json). All sources land in one folder on the machine.

| Field | Meaning |
|---|---|
| `name` | shown in the log and on the machines |
| `blender` | version, `4.5` takes the newest 4.5.x |
| `sources` | files to upload, relative to the job, wildcards allowed |
| `setup` | command that runs once per machine, for example to build the scene |
| `render` | command that renders `{frames}` (such as `1,4,7`) of the pass `{pass}`. `python` there has `bpy`, and `render_blend.py` from this folder is always included |
| `frame` | where a frame ends up, such as `out/%05d.png` |
| `passes` | clip name → `[first frame, last frame + 1]` |
| `fps`, `chunk`, `processes` | frame rate (30), frames per chunk (90), Blender processes per GPU (3) |
| `pip` | extra Python packages, such as `["scipy"]` |
| `background` | color such as `0x101820` to put behind transparent frames |
| `after` | command that runs after each chunk, before encoding |

Write frames under a temporary name and rename them when they are complete, as `render_blend.py` does.

## What not to upload

The owners of the rented machines can technically read what runs on them. Never put keys, passwords or private photos into `sources` or a scene. The script itself sends no keys there, only addresses for single files that expire after an hour.
