# rent-a-render

Render Blender animations on rented GPUs, straight from your terminal or by asking your coding agent.

You hand over a `.blend` file. The script rents the cheapest suitable graphics cards on [Vast.ai](https://vast.ai), spreads the frames over them, fetches finished video clips and deletes the machines again.

![Demo: a rotating copper knot](docs/turntable.gif)

*The [example scene](skills/rent-a-render/examples/turntable): 120 frames, rendered in under 2 minutes for 0.04 USD, start-up included.*

```bash
python3 rent_a_render.py scene.blend --frames 1-250
```

## What it costs

Our example is a 69-second vertical film: 2,076 frames in 1080 × 1920, Cycles with 28 samples.

| | Time | Price | |
|---|---|---|---|
| **rent-a-render**, 4 × RTX 5080 and 1 × RTX 5090 | **11 minutes** | **0.32 USD** | measured, including start-up |
| Modal, 10 × L40S | about 10 to 15 minutes | about 3.80 USD | calculated from our earlier renders there |
| Runpod, 10 × L40S | about 10 to 15 minutes | about 1.20 to 1.80 USD | calculated from list prices |
| Google Colab, 1 × T4 | about 3.5 hours | part of the subscription | calculated from 600 measured frames per hour |
| MacBook Pro, M4 Pro | about 10 hours | free | calculated from one test frame, and the Mac is hardly usable meanwhile |

Prices as of December 2026. We started on Modal, moved to Colab because it was already paid for, and ended up here because a single Colab GPU took hours. The frames look the same: between Colab and Vast.ai, no pixel in nine compared frames differed by more than 1 of 255 brightness levels.

## Set up

You need Python 3.11 or newer (before 3.14 also `zstd`), `ffmpeg`, `ssh` and a [Vast.ai](https://cloud.vast.ai) account with some credit (5 USD is the minimum and lasts for a while).

**As a skill for Claude Code**

```
/plugin marketplace add pipamann/rent-a-render
/plugin install rent-a-render@rent-a-render
```

**For Codex, Cursor and other agents**

```bash
npx skills add pipamann/rent-a-render
```

**Without an agent**

```bash
git clone https://github.com/pipamann/rent-a-render
cd rent-a-render/skills/rent-a-render
```

Then run the setup once in your own terminal (with an agent, ask it for the path):

```bash
python3 rent_a_render.py --setup
```

It asks for your Vast.ai API key without showing it. If you have Node.js, it also creates a small drop box in your own Cloudflare account. The free plan is enough. If the account is new, open the [dashboard](https://dash.cloudflare.com) first and switch on R2 and Workers there. Clips from the other side of the world then reach you at full speed instead of trickling in over SSH. Without Node.js that step is skipped and rendering still works.

## Use

Ask your agent: *"Render frames 1 to 250 of scene.blend with rent-a-render, show me three stills first."* Or run it yourself:

```bash
python3 rent_a_render.py scene.blend --stills 1,120,250      # look at single frames first
python3 rent_a_render.py scene.blend --frames 1-250          # the whole animation as MP4
python3 rent_a_render.py --check                             # balance, prices, setup
python3 rent_a_render.py --cleanup                           # delete everything you ever rented with it
```

Your scene has to use Cycles, and all textures have to be packed into the file. Scenes built from Python scripts work too, see the [example](skills/rent-a-render/examples/turntable). All options are in [SKILL.md](skills/rent-a-render/SKILL.md).

## Watch it

```bash
python3 rent_a_render.py --monitor
```

![The monitor: a globe with the rented machines, their cards and a timeline](docs/monitor.jpg)

A page opens in your browser and shows which card is rendering where, how far each run is and what it costs. Orders fly out to the machines, and when a chunk of your film is done, a picture from it flies home and takes its place in the strip below the run. Scroll to zoom into the globe, down to single cities. Click a machine to see what it is: a data center, a server with eight cards or somebody's gaming PC, with its processor, network and price. The timeline plays past renders again.

It works during a render and afterwards, and it speaks English and German. To look around first, open <http://127.0.0.1:8788/?demo>, which shows invented data.

The page only reads the notes and small pictures that every run leaves in `~/.cache/rent-a-render/runs`. It needs no key, and only your own computer can open it. Two things come from the internet: the city of a machine, looked up by its IP address at [ipwho.is](https://ipwho.is), and sharper pictures from NASA when you zoom in. Sources of the images are in [CREDITS.md](skills/rent-a-render/monitor/CREDITS.md).

## As a team

Everyone uses an API key from the same Vast.ai team, so you share one balance. The drop box can be shared as well: run `--setup` once, then join the two values `store_url` and `store_secret` from `~/.config/rent-a-render/config.json` with a `#` and pass them on through a password manager. Your teammates paste that code when `--setup` asks for it and need no Cloudflare account. Every machine carries the name of the person who rented it, and `--cleanup` only deletes your own.

## How it works

- **Choosing machines.** Offers are sorted by what they cost in total for the same amount of work: the hourly price, the traffic and the speed. For frames that take a few seconds the processor decides the speed more than the card, so an RTX 5080 next to a fast processor usually wins. One machine per host, verified hosts only.
- **No idle machines.** A machine without work is deleted at once. Only one stays until the end, to take over when another one hangs.
- **Bad machines.** Machines that do not start, have a slow network or render too slowly are replaced, and their hosts are avoided for a week. A chunk that hangs is given to a second machine.
- **Comparing machines.** Counting frames does not show that one machine drew black lines where the others did not, for example where two surfaces lie exactly on top of each other. So every machine also renders the last frame of the chunk before its own, and the two versions are compared in the end. If they differ, the run says where and puts both next to each other in `seams/`.
- **Cost limit.** A run stops at 2 USD unless you set another limit with `--max-cost`. Chunks that are finished by then are kept. An error in the scene stops the run as soon as two machines report it.
- **Deleting machines.** Every run ends by deleting its machines and checking that none is left, also after an error or Ctrl-C. Each machine also deletes itself after 90 minutes without work, in case your computer is off by then.
- **Your keys stay with you.** The machines only get addresses that are signed for one file and expire after an hour. Their owners can technically see your scene, so keep private photos out of it.
- **Video quality.** Clips are H.264 at CRF 10 with correct BT.709 color tags, good enough to edit with. The frames are counted at the end.

## Thanks

[Render Broker](https://github.com/m-abdullah-codes/render-broker), [vast-render](https://github.com/aipulsedaily/vast-render) and [Vast Render](https://github.com/elliotwoods/vastai-blender) showed that Blender on rented GPUs works well.

MIT license, except for the photos of the cards ([CC BY 3.0](skills/rent-a-render/monitor/CREDITS.md)). Not affiliated with Blender, Vast.ai, NVIDIA or Cloudflare.
