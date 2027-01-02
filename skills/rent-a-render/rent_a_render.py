#!/usr/bin/env python3
"""Render Blender animations on rented GPUs from Vast.ai and get finished video clips back.

  rent_a_render.py --setup                              store your Vast.ai key and create the Cloudflare drop box (once)
  rent_a_render.py --check                              test the setup, show balance and current prices
  rent_a_render.py scene.blend --frames 1-250           render a .blend file to scene.mp4
  rent_a_render.py scene.blend --stills 1,120,250       render single frames as PNG
  rent_a_render.py job.json                             render a scene that is built from scripts
  rent_a_render.py --monitor                            watch all of it on a globe in your browser
  rent_a_render.py --cleanup                            delete every machine you ever rented with it
"""
import argparse, getpass, glob, hashlib, hmac, http.client, io, json, os, random, re, secrets, shlex, shutil, signal, statistics, subprocess as sp, sys, tarfile, tempfile, threading, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import monitor

if sys.version_info < (3, 11):
    sys.exit(f"Needs Python 3.11 or newer, this is {sys.version.split()[0]}. On a Mac: brew install python")
HERE = Path(__file__).resolve().parent
CONFIG = Path.home() / ".config/rent-a-render/config.json"
AVOIDED = Path.home() / ".cache/rent-a-render/hosts.json"          # hosts whose machines failed, skipped for seven days
SSH_KEY = Path.home() / ".ssh/rent_a_render"
LABEL = f"rent-a-render {getpass.getuser()}"                       # starts the name of every rented machine. --cleanup goes by it, so it leaves a teammate's machines alone
IMAGE = "vastai/base-image:stock-ubuntu24.04-py311-2026-12-18"
CARDS = {"RTX 5090": 1.1, "RTX 4090": 1.0, "RTX 5080": 1.0}         # speed relative to an RTX 4090, measured with frames of 1 to 3 seconds. There the processor sets the pace, in Blender Open Data the cards are further apart
DOWNLOAD = .5                                                      # GB that Vast.ai bills for image and packages, measured on 298 machines
AFTERWARDS = 120                                                   # seconds that Vast.ai goes on billing after a machine is deleted, median of 183 machines
START_LIMIT = 240                                                  # seconds until a rented machine must answer
WARM_UP = 180                                                      # seconds a machine may take on top for its first chunk of a pass, to build the scene and prepare the card. Of 338 machines hardly any took longer
SEAM = 40                                                          # of 255: how much the same frame may differ between two machines in its worst spot
SELF_DESTRUCT = 90                                                 # minutes without a new chunk after which a machine deletes itself, even if this computer is off
PART = 80_000_000                                                  # Cloudflare accepts at most 100 MB per upload

STARTED = time.time()
lock, renting = threading.RLock(), threading.Lock()                # renting: held while a rental request is on its way


def log(*a):
    with lock:
        try:
            print("%5d s " % (time.time() - STARTED), *a, flush=True)
        except OSError:                                # nobody reads the output any more, the machines still have to be deleted
            pass


def read(file):
    return json.loads(file.read_text()) if file.exists() else {}


def config():
    return read(CONFIG)


def save(**values):
    new = json.dumps({**config(), **values}, indent=1)
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    CONFIG.touch(mode=0o600)
    CONFIG.write_text(new)


# ---------------------------------------------------------------- Vast.ai
class BadMachine(RuntimeError):
    """The machine itself is no good. Only then its host is avoided, not after errors in the scene or in your own network."""


class BadScene(RuntimeError):
    """The scene or its commands failed. When that happens on two machines, a third one will not help."""


def api(method, path, data=None, tries=6):
    key = os.environ.get("VAST_API_KEY") or config().get("vast_api_key") or sys.exit("No Vast.ai key yet. Run --setup in a terminal, or set the environment variable VAST_API_KEY.")
    for attempt in range(tries):
        pause = 1.5 * (attempt + 1)
        request = urllib.request.Request("https://console.vast.ai/api" + path, method=method, data=None if data is None else json.dumps(data).encode(),
                                         headers={"Authorization": "Bearer " + key, "Content-Type": "application/json", "User-Agent": "rent-a-render"})
        try:
            return json.load(urllib.request.urlopen(request, timeout=20))
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500:
                return {"failed": str(e.code)}
            reason = str(e.code)
            if e.code == 429:                          # several runs share the account's limit of ten requests at a time
                pause = float(e.headers.get("Retry-After") or pause) + 2 * random.random()
        except (OSError, http.client.HTTPException, ValueError) as e:
            reason = str(e) or type(e).__name__
        if method == "PUT" and reason != "429":        # the rental may have gone through: do not repeat it, watch() finds the machine by its name
            break
        time.sleep(pause)
    return {"failed": reason}


def machines():
    """All running machines this user rented with this script as {number: details}. None if Vast.ai does not answer."""
    found, token = {}, ""
    while token is not None:                           # Vast.ai returns at most 25 per page
        answer = api("GET", "/v1/instances/" + (f"?after_token={urllib.parse.quote(token)}" if token else ""), tries=3)
        if "instances" not in answer:
            return None
        found.update({i["id"]: i for i in answer["instances"] if (i.get("label") or "").startswith(LABEL + " ")})
        token = answer.get("next_token")
    return found


def delete(number):
    return api("DELETE", f"/v0/instances/{number}/", tries=3).get("failed") in (None, "404")


def total(x, scene_gb=0):
    """What a machine costs in USD, traffic included, for the work that an average one does in ten minutes. The processor counts as much as the card."""
    speed = CARDS[x["gpu_name"]] * (min(x.get("cpu_ghz") or 4, 5.7) / 4.4) ** .6      # exponent fitted to 65 machines, some hosts report more GHz than exist
    return x["price"] * (600 / speed + AFTERWARDS) / 3600 + (DOWNLOAD + scene_gb) * (x.get("inet_down_cost") or 0) + .1 * (x.get("inet_up_cost") or 0)


def offers(interruptible, vram=0, scene_gb=0):
    """Suitable machines worldwide, cheapest for the same amount of work first, one per host."""
    answer = api("POST", "/v0/bundles/", {"gpu_name": {"in": list(CARDS)}, "num_gpus": {"eq": 1}, "verified": {"eq": True}, "rentable": {"eq": True},
        "reliability2": {"gte": .985}, "inet_down": {"gte": 400}, "inet_up": {"gte": 100}, "cpu_cores_effective": {"gte": 8}, "cpu_ram": {"gte": 24000},
        "gpu_ram": {"gte": vram * 1000}, "direct_port_count": {"gte": 1}, "type": "bid" if interruptible else "on-demand", "limit": 300, "order": [["dph_total", "asc"]]})
    if "offers" not in answer:
        sys.exit(f"Vast.ai returned no offers: {answer.get('failed')}")
    found, hosts = [], {int(h) for h, since in read(AVOIDED).items() if time.time() - since < 7 * 86400}
    for x in answer["offers"]:
        x["price"] = round(x["min_bid"] * 1.3, 3) if interruptible else x["dph_total"]
    for x in sorted(answer["offers"], key=lambda x: total(x, scene_gb)):
        # the API filter for cuda_max_good wrongly drops the newest cards, so it is checked here
        if x["host_id"] in hosts or x["cuda_max_good"] < 12.4:
            continue
        hosts.add(x["host_id"])
        found.append(x)
    return found


# ---------------------------------------------------------------- drop box at Cloudflare, code in store/
def store_url(method, name):
    """Address for one file and one hour. This is all a rented machine gets to see, never the secret."""
    c, until = config(), int(time.time()) + 3600
    return f"{c['store_url']}/{name}?until={until}&sig={hmac.new(c['store_secret'].encode(), f'{method} {name} {until}'.encode(), hashlib.sha256).hexdigest()}"


def store(method, name, data=None, tries=4):
    for attempt in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(store_url(method, name), method=method, data=data, headers={"User-Agent": "rent-a-render"}), timeout=300).read()
        except (OSError, http.client.HTTPException):
            time.sleep(2 * attempt + 1)
    return b""


def setup():
    """Asks for the Vast.ai key without showing it, then takes over the drop box of a team or creates one."""
    while not (os.environ.get("VAST_API_KEY") or config().get("vast_api_key")) or api("GET", "/v0/users/current/").get("failed") in ("401", "403", "404"):  # 404: not even the shape of a key, e.g. copied halfway
        if os.environ.get("VAST_API_KEY"):
            sys.exit("Vast.ai rejects the key in the environment variable VAST_API_KEY.")
        if config().get("vast_api_key"):
            print("Vast.ai rejects the stored key.")
        if not sys.stdin.isatty():
            sys.exit("Please run --setup yourself in a terminal: it asks for your Vast.ai key, which should not go through a chat.")
        save(vast_api_key=getpass.getpass("Vast.ai API key from https://cloud.vast.ai/manage-keys/ (input stays hidden): ").strip())
    works = store_works()
    while not works and sys.stdin.isatty():
        code = getpass.getpass("Drop box code from your team (input stays hidden, just press Enter to create your own): ").strip()
        if not code:
            break
        if re.fullmatch(r"https://[^#\s]+#\w+", code):
            url, secret = code.split("#")
            save(store_url=url, store_secret=secret)
            works = store_works()
        if not works:
            print("This code does not work.")
            save(store_url="", store_secret="")
    if works:                                          # a new secret would lock out everyone who shares the drop box
        pass
    elif shutil.which("npx"):
        try:
            setup_store()
        except SystemExit as e:
            print(f"{e}\n\nRendering works without the drop box, only fetching clips from overseas is slow. Run --setup again to add it.\n")
    else:
        print("Node.js is missing, so there is no drop box. Rendering works without it, only fetching clips from overseas is slow.\nInstall Node.js from https://nodejs.org and run --setup again to add it.")
    return check()


def setup_store():
    """Creates bucket and worker with wrangler and keeps address and secret in the config file."""
    def wrangler(*a, text=None):
        return sp.run(["npx", "-y", "wrangler@4", *a], cwd=HERE / "store", input=text, capture_output=True, text=True, env={**os.environ, "WRANGLER_HIDE_BANNER": "true"})

    def need(r, what):
        if r.returncode:
            sys.exit(f"Could not {what}:\n{(r.stdout + r.stderr).strip()[-900:]}\n\nNew to Cloudflare? Open https://dash.cloudflare.com once, switch on R2 (free up to 10 GB) and open Workers. Several accounts? Set CLOUDFLARE_ACCOUNT_ID.")
        return r.stdout
    if not re.search(r'"loggedIn":\s*true', wrangler("whoami", "--json").stdout):
        print("Signing in to Cloudflare, please confirm in the browser ...")
        sp.run(["npx", "-y", "wrangler@4", "login"], cwd=HERE / "store")
    print("Creating the drop box at Cloudflare ...")
    if '"rent-a-render"' not in json.dumps(re.findall(r"^name:\s+(\S+)", need(wrangler("r2", "bucket", "list"), "list your buckets"), re.M)):
        need(wrangler("r2", "bucket", "create", "rent-a-render"), "create the bucket")
    if "one-day" not in need(wrangler("r2", "bucket", "lifecycle", "list", "rent-a-render"), "read the expiry rules"):
        need(wrangler("r2", "bucket", "lifecycle", "add", "rent-a-render", "one-day", "--expire-days", "1", "--force"), "set the expiry of one day")
    url, secret = re.search(r"https://\S+\.workers\.dev", need(wrangler("deploy"), "deploy the worker")), secrets.token_hex(32)
    if not url:
        sys.exit("The worker is deployed, but has no workers.dev address. Switch it on in the Cloudflare dashboard and run --setup again.")
    need(wrangler("secret", "put", "SECRET", text=secret), "store the secret")
    save(store_url=url[0], store_secret=secret)
    print("Waiting until the new address answers everywhere, about a minute ...")
    good, limit = 0, time.time() + 180
    while good < 5 and time.time() < limit:            # at first only some of Cloudflare's locations know it
        good = good + 1 if store("PUT", "0" * 16, b"test", tries=1) == b"ok" else 0
        time.sleep(2)


def store_works():
    if not config().get("store_url"):
        return False
    name, data = secrets.token_hex(8), os.urandom(1_000_000)
    ok = store("PUT", name, data) == b"ok" and store("GET", name) == data
    store("DELETE", name, tries=1)
    return ok


def check_store():
    if not config().get("store_url"):
        print("Drop box: not set up, clips come directly from the machines, which is slow from overseas")
        return True
    ok = store_works()
    print("Drop box: works" if ok else "Drop box: does not answer correctly, run --setup again")
    return ok


def missing_tools():
    return [t for t in ("ffmpeg", "ffprobe", "ssh") if not shutil.which(t)]


def check():
    user = api("GET", "/v0/users/current/")
    if "failed" in user:
        sys.exit(f"Vast.ai rejects the key (error {user['failed']}).")
    print(f"Vast.ai: key works, balance {user.get('credit', 0):.2f} USD")
    for kind in (False, True):
        found = offers(kind)
        if found:
            print(f"{'Interruptible' if kind else 'Fixed'}: {len(found)} machines, best {found[0]['gpu_name']} for {found[0]['price']:.2f} USD per hour")
    print(f"Tools: {'missing: ' + ', '.join(missing_tools()) if missing_tools() else 'complete'}")
    return check_store() and not missing_tools()


# ---------------------------------------------------------------- what to render
def blend_version(path):
    """'4.5' from the header of a .blend file, None if it cannot be read."""
    head = path.open("rb").read(1 << 20)
    if head[:4] == b"\x28\xb5\x2f\xfd":                # zstd
        try:
            from compression import zstd                # Python 3.14
            head = zstd.ZstdDecompressor().decompress(head, 64)
        except ImportError:
            head = sp.run(["zstd", "-dcq"], input=head, capture_output=True).stdout if shutil.which("zstd") else b""
    m = re.match(rb"BLENDER(?:[-_][vV](\d)(\d\d)|\d\d-\d\dv(\d\d)(\d\d))", head)
    return m and "%d.%d" % tuple(int(x) for x in m.groups() if x is not None)


def blender_package(version):
    """Newest Blender on PyPI for '4.5' or exactly '4.5.3', with the Python version it needs."""
    releases = json.load(urllib.request.urlopen("https://pypi.org/pypi/bpy/json", timeout=20))["releases"]
    found = [(tuple(map(int, v.split("."))), f["filename"].split("-")[2]) for v, files in releases.items() if v == version or v.startswith(version + ".") for f in files if "x86_64" in f["filename"] and "linux" in f["filename"]]
    if not found:
        sys.exit(f"There is no Blender {version} on PyPI. Try --blender with one of: {', '.join(sorted({'.'.join(v.split('.')[:2]) for v in releases}))}")
    number, tag = max(found)
    return f"bpy=={'.'.join(map(str, number))}", f"3.{tag[3:]}"


class Job:
    def __init__(self, arg):
        path = Path(arg.job).resolve()
        self.dir = path.parent
        if path.suffix == ".blend":
            if not arg.frames and not arg.stills:
                sys.exit("Which frames? Add --frames 1-250 or --stills 1,120")
            first, last = arg.frames or (min(arg.stills), max(arg.stills))
            version = arg.blender or blend_version(path) or sys.exit("Could not read the Blender version from the file. Add it, for example --blender 4.5, or install zstd.")
            j = {"name": path.stem, "blender": version, "sources": [path.name], "render": f"python render_blend.py {shlex.quote(path.name)} {{frames}} out",
                 "frame": "out/%05d.png", "fps": "$(cat out/fps)", "processes": 2, "passes": {path.stem: [first, last + 1]}}
        else:
            j = json.loads(path.read_text())
        self.name, self.setup, self.render, self.frame = j["name"], j.get("setup", "true"), j["render"], j["frame"]
        self.after, self.background, self.fps = j.get("after", ""), j.get("background"), arg.fps or j.get("fps", 30)
        self.processes = arg.processes or j.get("processes", 3)
        self.packages, self.python = blender_package(arg.blender or j.get("blender", "4.5"))
        self.packages = shlex.join([self.packages, *j.get("pip", [])])
        self.passes = {k: tuple(v) for k, v in j["passes"].items() if not arg.only or k in arg.only}       # [first frame, last frame + 1]
        if arg.only and set(arg.only) - set(self.passes):
            sys.exit(f"Unknown pass, there are: {', '.join(j['passes'])}")
        files = {"render_blend.py": HERE / "render_blend.py"}
        for pattern in j["sources"]:
            found = [self.dir / f for f in glob.glob(glob.escape(pattern) if path.suffix == ".blend" else pattern, root_dir=self.dir)] or sys.exit(f"Source not found: {pattern}")
            for f in found:
                if files.setdefault(f.name, f) != f:
                    sys.exit(f"Two sources are called {f.name}. They land in the same folder, please rename one.")
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode="w:gz", compresslevel=1) as t:
            for name, f in sorted(files.items()):
                t.add(f, arcname=name)
        self.bundle, self.parts = buffer.getvalue(), []
        self.stills = bool(arg.stills)
        if arg.stills:
            by_pass = {}
            for f in arg.stills:
                for k in [k for k, (a, b) in self.passes.items() if a <= f < b] or sys.exit(f"Frame {f} belongs to no pass."):
                    by_pass.setdefault(k, []).append(f)
            self.chunks = list(by_pass.items())
        else:
            self.chunks = []
            for k, (a, b) in self.passes.items():
                n = max(1, round((b - a) / j.get("chunk", 90)))
                self.chunks += [(k, list(range(a + (b - a) * i // n, a + (b - a) * (i + 1) // n))) for i in range(n)]

    def upload(self):
        """Large scenes go to the drop box once, the machines fetch them from there."""
        if len(self.bundle) > 4e6 and config().get("store_url"):
            log(f"uploading the scene once, {len(self.bundle) / 1e6:.0f} MB")
            for i in range(0, len(self.bundle), PART):
                self.parts.append(secrets.token_hex(8))
                if store("PUT", self.parts[-1], self.bundle[i:i + PART]) != b"ok":
                    sys.exit("The upload to the drop box failed.")

    def seam(self, name, frames):
        """The last frame of the chunk before. It is rendered here as well, to compare the two machines."""
        return frames[0] - 1 if not self.stills and frames[0] > self.passes[name][0] else None

    def count(self, chunk):
        """How many frames a machine renders for this chunk."""
        return len(chunk[1]) + (self.seam(*chunk) is not None)

    def command(self, name, frames):
        """Renders one chunk with several processes and packs the result as /root/result, with the seam frame as a clip of its own at the end."""
        own, seam = frames, self.seam(name, frames)
        frames = own if seam is None else [seam, *own]
        shares = [frames[k::self.processes] for k in range(self.processes)]
        start = " ".join(f"({self.render.replace('{pass}', name).replace('{frames}', ','.join(map(str, s)))}) > /root/log{k}.txt 2>&1 &" for k, s in enumerate(shares) if s)
        pattern = self.frame.replace("{pass}", name)
        files = " ".join(pattern % f for f in frames)
        if self.stills:
            pack = f"tar cf /root/result {files}"
            sizes = "stat -c 'SIZE %s' /root/result"
        else:
            under = f"color=c={self.background}:r={self.fps},format=gbrp[c];[0:v]format=gbrap[v];[c][v]scale2ref[c2][v2];[c2][v2]overlay=format=gbrp:shortest=1," if self.background else "[0:v]"
            under += "crop=trunc(iw/2)*2:trunc(ih/2)*2,"      # H.264 needs even sizes
            clip = lambda first, count, file: (f"ffmpeg -y -v error -framerate {self.fps} -start_number {first} -i {pattern} -frames:v {count} -filter_complex \"{under}scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int+bicubic,"
                    f"format=yuv420p,setsar=1\" -c:v libx264 -preset slow -crf 10 -bf 2 -g 15 -color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv -f mp4 {file}")
            pack, sizes = clip(own[0], len(own), "/root/result"), "stat -c 'SIZE %s' /root/result"
            if seam is not None:
                pack += f" && {clip(seam, 1, '/root/seam')}"
                sizes = f"stat -c 'CLIP %s' /root/result && cat /root/seam >> /root/result && {sizes}"
        return (f"touch /root/alive; cd /root/job; export PROCESSES={self.processes} OPENBLAS_NUM_THREADS=2 PATH=/root/py/bin:$PATH; rm -f /root/result {files}; {start} wait; "
                f"for f in {files}; do [ -s $f ] || {{ echo MISSING $f; tail -n 5 /root/log*.txt; exit 3; }}; done; "
                f"{self.after + ' && ' if self.after else ''}{pack} && {sizes}")


# ---------------------------------------------------------------- one rented machine
class Machine:
    def __init__(self, number, x, scene_gb):
        self.number, self.price, self.since, self.until = number, x["price"], time.time(), None
        self.where, self.host, self.frames, self.speed, self.end = f"{x['gpu_name']}, {x.get('geolocation') or '?'}", x["host_id"], 0, [], ""
        self.about = {"id": x.get("machine_id"), "datacenter": x.get("hosting_type") == 1, "cards": round(1 / (x.get("gpu_frac") or 1)), "cpu": x.get("cpu_name"), "board": x.get("mobo_name"), "ram": round((x.get("cpu_ram") or 0) / 1024),
                      "down": round(x.get("inet_down") or 0), "up": round(x.get("inet_up") or 0), "reliability": x.get("reliability2")}
        self.card, self.place = x["gpu_name"], x.get("geolocation") or ""
        self.traffic, self.up_cost = (DOWNLOAD + scene_gb) * (x.get("inet_down_cost") or 0), x.get("inet_up_cost") or 0

    def cost(self):
        return self.traffic + self.price * ((self.until or time.time()) - self.since + AFTERWARDS) / 3600

    def ssh(self, command, limit, data=None, detour=False):
        host, port = self.ways[1 if detour and len(self.ways) > 1 else 0]
        return sp.run(["ssh", "-F", "/dev/null", "-i", str(SSH_KEY), *(f"-o{o}" for o in ("BatchMode=yes", "IdentitiesOnly=yes", "IdentityAgent=none", "StrictHostKeyChecking=no", "UserKnownHostsFile=/dev/null",
                       "LogLevel=ERROR", "ConnectTimeout=10", "ServerAliveInterval=15")), "-p", str(port), f"root@{host}", command], input=data or b"", capture_output=True, timeout=limit)

    def wait(self, run):
        """Until the machine answers over SSH, directly or through the Vast.ai proxy."""
        while time.time() - self.since < START_LIMIT:
            i = run.state.get(self.number) or {}
            if i.get("actual_status") == "running":
                direct = (i.get("ports") or {}).get("22/tcp")
                self.ways = ([(i["public_ipaddr"].strip(), direct[0]["HostPort"])] if direct else []) + [(i["ssh_host"], i["ssh_port"])]
                for detour in (False, True):
                    try:
                        if self.ssh("echo here", 15, detour=detour).stdout.strip() == b"here":
                            self.ways = self.ways[::-1] if detour else self.ways
                            return
                    except sp.TimeoutExpired:
                        pass
            time.sleep(4)
        raise BadMachine("does not start in time")

    def prepare(self, job):
        probe = self.ssh("curl -sL -m 8 -o /dev/null -w '%{speed_download}' https://files.pythonhosted.org/packages/source/n/numpy/numpy-1.26.4.tar.gz", 30)
        if probe.returncode != 255 and float(probe.stdout or 0) < 3e6:      # 255: your own connection is down
            raise BadMachine(f"network too slow, {float(probe.stdout or 0) / 1e6:.1f} MB/s from PyPI")
        if job.parts:
            fetch = " ".join(f"'{store_url('GET', p)}'" for p in job.parts)
            r = self.ssh(f"mkdir -p /root/job && for u in {fetch}; do curl -sSf --retry 4 \"$u\" || exit 6; done | tar xzf - -C /root/job", 600)
        else:
            r = self.ssh("mkdir -p /root/job && tar xzf - -C /root/job", 600, job.bundle)
        r.check_returncode()
        try:
            r = self.ssh(f"""export DEBIAN_FRONTEND=noninteractive
                (apt-get update -qq && apt-get install -y -qq ffmpeg libgl1 libxi6 libxext6 libsm6 libxkbcommon0 libxrender1 libxfixes3 libxrandr2 libxxf86vm1 libegl1) > /root/apt.txt 2>&1 & apt=$!
                command -v uv > /dev/null || python3 -m pip install -q --break-system-packages uv
                uv venv -q --python {job.python} /root/py && uv pip install -q --python /root/py/bin/python {job.packages} || exit 4
                wait $apt || {{ tail -n 5 /root/apt.txt; exit 4; }}""", 200)
        except sp.TimeoutExpired:
            raise BadMachine("downloading Blender takes too long") from None
        if r.returncode:
            raise RuntimeError("installing Blender failed: " + (r.stdout + r.stderr).decode()[-500:])
        r = self.ssh(f"export PATH=/root/py/bin:$PATH OPENBLAS_NUM_THREADS=4; cd /root/job && ({job.setup}) > /root/setup.txt 2>&1 || {{ tail -n 8 /root/setup.txt; exit 5; }}", 900)
        if r.returncode:
            raise (RuntimeError if r.returncode == 255 else BadScene)("setup failed: " + (r.stdout + r.stderr).decode()[-500:])

    def render(self, job, chunk, limit):
        """The finished chunk, and the seam frame if there is one."""
        t = time.time()
        r = self.ssh(job.command(*chunk), limit)
        size = re.search(rb"(?:CLIP (\d+)\n)?SIZE (\d+)\s*$", r.stdout)       # the last lines, whatever the job printed before
        if not size:
            raise (RuntimeError if r.returncode == 255 else BadScene)("rendering failed: " + (r.stdout + r.stderr).decode()[-600:])
        clip, size = int(size[1] or size[2]), int(size[2])
        self.speed.append((chunk[0], (time.time() - t) / job.count(chunk)))
        self.traffic += size / 1e9 * self.up_cost
        if config().get("store_url"):                  # the machine uploads to Cloudflare, this computer fetches it there
            names = [secrets.token_hex(8) for _ in range(0, size, PART)]
            uploads = " && ".join(f"curl -sS -f --retry 4 --retry-all-errors -T /root/part.{i:03} '{store_url('PUT', n)}'" for i, n in enumerate(names))
            try:
                self.ssh(f"rm -f /root/part.*; split -b {PART} -d -a 3 /root/result /root/part. && {uploads}", 180 * len(names)).check_returncode()
                data = b"".join(store("GET", n) for n in names)
                for n in names:
                    store("DELETE", n, tries=1)        # leftovers expire after one day
                if len(data) == size:
                    return data[:clip], data[clip:]
            except sp.SubprocessError:
                pass                                   # fetch it directly instead
        for attempt in range(4):                       # slow over long distances
            try:
                data = self.ssh("cat /root/result", 90 + size // 500_000, detour=attempt % 2 == 1).stdout
                if len(data) == size:
                    return data[:clip], data[clip:]
            except sp.TimeoutExpired:
                pass
        raise RuntimeError("could not fetch the result")


# ---------------------------------------------------------------- the whole run
class Run:
    def __init__(self, job, arg):
        self.job, self.arg, self.id = job, arg, secrets.token_hex(3)
        self.open, self.busy, self.done, self.failures = list(range(len(job.chunks))), {}, {}, 0
        self.by, self.seams = {}, {}                   # which machine rendered a chunk, and its version of the last frame of the chunk before
        self.slow, self.bad_scene, self.seats, self.stopped = set(), 0, min(arg.machines, len(job.chunks)), False
        self.rented, self.state, self.offers, self.stop = [], {}, offers(arg.interruptible, arg.min_vram, len(job.bundle) / 1e9), threading.Event()
        self.spare = None                              # the one machine that waits without a chunk, to step in when another one hangs
        self.notes = monitor.RUNS / f"{time.strftime('%Y%m%d-%H%M%S')}-{self.id}.jsonl"
        self.note(job=job.name, frames=sum(len(f) for _, f in job.chunks), chunks=len(job.chunks))

    def note(self, live=None, **event):
        """Leaves a note for the monitor. Rendering never depends on it."""
        with lock:
            try:
                self.notes.parent.mkdir(parents=True, exist_ok=True)
                if live is not None:
                    self.notes.with_suffix(".live").write_text(json.dumps(live))
                else:
                    with self.notes.open("a") as f:
                        f.write(json.dumps({"t": round(time.time(), 1), **event}) + "\n")
            except OSError:
                pass

    def arrived(self, n, data, **event):
        """Keeps a small picture from the middle of a chunk for the monitor, then notes that the chunk is here."""
        try:
            middle, file = len(self.job.chunks[n][1]) // 2, monitor.PREVIEWS / self.notes.stem / f"{n}.jpg"
            if self.job.stills:
                with tarfile.open(fileobj=io.BytesIO(data)) as t:
                    data, middle = t.extractfile(t.getmembers()[middle]).read(), 0
            with tempfile.NamedTemporaryFile() as f:
                f.write(data)
                f.flush()
                picture = sp.run(["ffmpeg", "-nostdin", "-v", "error", "-i", f.name, "-filter_complex", f"select=eq(n\\,{middle}),scale=320:320:force_original_aspect_ratio=decrease:force_divisible_by=2,format=rgba,split[v][m];"
                                  f"[m]drawbox=c={self.job.background or 'black'}:t=fill:replace=1,format=rgb24[c];[c][v]overlay", "-frames:v", "1", "-q:v", "5", "-f", "mjpeg", "-"], capture_output=True, timeout=30).stdout
            if picture:
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(picture)
        except (OSError, sp.SubprocessError, tarfile.TarError):
            pass
        self.note(**event, n=n)

    def cost(self):
        return sum(m.cost() for m in list(self.rented))

    def complete(self):
        return len(self.done) == len(self.job.chunks)

    def beat(self):
        """Tells the monitor every few seconds that this run is alive and how busy the cards are, until the very end."""
        while True:
            self.note(live={n: [i.get("gpu_util"), i.get("gpu_temp")] for n, i in self.state.items()})
            time.sleep(5)

    def watch(self):
        """Keeps the state of all machines up to date and deletes what runs under our name but is not needed."""
        while not self.stop.is_set():
            now = machines()
            if now is not None:
                self.state = now
                if renting.acquire(blocking=False):    # while a rental is on its way, its machine is not in self.rented yet
                    needed = {m.number for m in self.rented if not m.end}
                    renting.release()
                    for n in [n for n, i in now.items() if f" {self.id} " in i["label"] and n not in needed]:
                        gone = delete(n)               # rental without an answer, or a deletion that failed
                        for m in [m for m in self.rented if m.number == n]:
                            self.returned(m, gone)
            self.stop.wait(6)

    def speed(self, name=None):
        """Seconds per frame, usually, over all passes or for one. For one, the chunks in which a machine still had to get ready only count until there are others."""
        machines = [[s for k, s in m.speed if name in (None, k)] for m in list(self.rented)]
        values = [s for of in machines for s in of[1 if name else 0:]] or [s for of in machines for s in of]
        return statistics.median(values) if values else None

    def next(self, number):
        """The next chunk. When none is left, one that takes suspiciously long elsewhere is given out a second time."""
        with lock:
            if self.open:
                n = self.open.pop(0)
            else:
                s = self.speed() or 9e9
                late = [n for n, since in self.busy.items() if n not in self.done and len(since) == 1 and time.time() - min(since.values()) > 1.5 * s * self.job.count(self.job.chunks[n]) + 10]
                if not late:
                    return None
                n = late[0]
            if self.spare == number:
                self.spare = None                      # it has work again
            self.busy.setdefault(n, {})[number] = time.time()
            frames = self.job.chunks[n][1]
            self.note(task=number, n=n, frames=len(frames), first=min(frames), last=max(frames))
            return n

    def rent(self):
        while True:
            with renting:
                if self.stop.is_set() or self.complete() or not self.offers or len(self.open) <= bool(self.spare):      # the waiting machine takes the last chunk
                    return None
                x = self.offers.pop(0)
                order = {"client_id": "me", "image": IMAGE, "disk": 24 + 3 * len(self.job.bundle) // 10**9, "runtype": "ssh_direct", "target_state": "running", "cancel_unavail": True, "env": {"NVIDIA_DRIVER_CAPABILITIES": "all"},
                         "label": f"{LABEL} {self.id} {self.job.name}", "onstart": SELF_DESTRUCT_COMMAND % (max(SELF_DESTRUCT, self.arg.chunk_limit + 30) * 60)}
                if self.arg.interruptible:
                    order["price"] = x["price"]
                answer = api("PUT", f"/v0/asks/{x['id']}/", order)
                number = answer.get("new_contract")
                if number:
                    m = Machine(number, x, len(self.job.bundle) / 1e9)
                    self.rented.append(m)
                    self.note(rented=number, card=m.card, place=m.place, usd=round(m.price, 4), fee=round(m.traffic, 4), host=m.about)
            if not number:
                if not answer.get("failed", "").startswith("4"):
                    self.stop.wait(20)                 # no clear answer: give watch() time to find and delete a machine rented by it
                continue
            api("POST", f"/v0/instances/{number}/ssh/", {"ssh_key": SSH_KEY.with_suffix(".pub").read_text().strip()})
            log(f"{number} rented: {m.where}, {m.price:.2f} USD per hour")
            return m

    def seat(self):
        """Keeps one seat filled: rent, render, and take the next machine when something goes wrong."""
        while not self.stop.is_set() and not self.complete() and self.failures < 4 * self.seats:
            m = self.rent()
            if not m:
                return
            n = None
            try:
                m.wait(self)
                m.prepare(self.job)
                log(f"{m.number} ready after {time.time() - m.since:.0f} s ({m.where})")
                self.note(ready=m.number, ip=((self.state.get(m.number) or {}).get("public_ipaddr") or "").strip() or None)
                while not self.stop.is_set() and not self.complete():
                    n = self.next(m.number)
                    if n is None:
                        with lock:
                            if not self.open:
                                self.spare = self.spare or m.number
                            leave = self.spare not in (None, m.number)
                        if leave:                      # nothing left to do and somebody else is waiting already
                            m.end = "done"
                            return
                        time.sleep(2)
                        continue
                    chunk = self.job.chunks[n]
                    s, ready = self.speed(chunk[0]), chunk[0] in dict(m.speed)
                    data, seam = m.render(self.job, chunk, self.arg.chunk_limit * 60 if s is None or n in self.slow else max(120, 4 * s * self.job.count(chunk)) + (0 if ready else WARM_UP))
                    took, s = m.speed[-1][1], self.speed(chunk[0])
                    with lock:
                        new = self.done.setdefault(n, data) is data
                        if new:
                            self.by[n], self.seams[n] = m, seam
                        self.busy.pop(n, None)
                        m.frames += len(chunk[1]) if new else 0
                        total = sum(len(self.job.chunks[k][1]) for k in self.done)
                    if new:                            # on the side, so that the machine gets its next chunk at once
                        threading.Thread(target=self.arrived, args=(n, data), kwargs=dict(t=round(time.time(), 1), clip=m.number, frames=len(chunk[1]), s=round(took, 2), fee=round(m.traffic, 4)), daemon=False).start()
                    n = None
                    log(f"{m.number} {chunk[0]} {chunk[1][0]}-{chunk[1][-1]}: {took:.2f} s per frame, {len(data) / 1e6:.1f} MB, {total} frames done")
                    if ready and took > 3 * s and self.open:
                        raise BadMachine(f"too slow, {took:.1f} instead of {s:.1f} s per frame")
                m.end = "done"
            except Exception as e:
                m.end = str(e) if isinstance(e, RuntimeError) else f"{type(e).__name__}: {e}"[:300]
                if not self.stop.is_set() and not self.complete():
                    log(f"{m.number} drops out ({m.where}): {m.end}")
                    with lock:
                        self.failures += 1
                        self.bad_scene += isinstance(e, BadScene)
                        if self.bad_scene == 2:
                            log("The same kind of error on two machines, so it is most likely the scene. Stopping.")
                            self.stop.set()
                        if isinstance(e, BadMachine):
                            AVOIDED.parent.mkdir(parents=True, exist_ok=True)
                            AVOIDED.write_text(json.dumps({**read(AVOIDED), str(m.host): time.time()}))
            finally:
                if self.spare == m.number:
                    self.spare = None
                if n is not None:
                    with lock:
                        self.slow.add(n)               # perhaps its frames just take longer than the others: more time on the next try
                        self.busy.get(n, {}).pop(m.number, None)
                        if n not in self.done and not self.busy.get(n):
                            self.open.insert(0, n)
                self.returned(m, delete(m.number))

    def sweep(self):
        left = [m for m in self.rented if not m.until]
        with ThreadPoolExecutor(16) as pool:
            for m, gone in zip(left, pool.map(delete, [m.number for m in left])):
                self.returned(m, gone)

    def returned(self, m, sure):
        if sure and not m.until:
            m.until = time.time()
            self.note(gone=m.number, why="" if m.end == "done" or self.stop.is_set() or self.complete() else m.end)

    def go(self):
        seats = [threading.Thread(target=self.seat, daemon=True) for _ in range(self.seats)]
        threading.Thread(target=self.watch, daemon=True).start()
        threading.Thread(target=self.beat, daemon=True).start()
        try:
            self.job.upload()
            for s in seats:
                s.start()
            while any(s.is_alive() for s in seats) and not self.stop.is_set() and not self.complete():
                if self.cost() > self.arg.max_cost:
                    self.stop.set()
                    log(f"Cost limit of {self.arg.max_cost} USD reached, stopping.")
                time.sleep(1)
        finally:
            ignore_signals()
            self.stop.set()
            log("cleaning up")
            self.sweep()
            with renting:                              # waits for a rental that is still on its way
                self.sweep()
                self.clean = cleanup(self.id)          # goes by name, so it also finds machines whose rental answer got lost
            for m in self.rented:
                m.until = m.until or time.time()
            for part in self.job.parts:
                store("DELETE", part, tries=1)


# Runs on the rented machine and deletes it with the key that Vast.ai issues for this one machine only.
SELF_DESTRUCT_COMMAND = """touch /root/alive; (while [ $(($(date +%%s) - $(stat -c %%Y /root/alive))) -lt %d ]; do sleep 20; done; until curl -sf -m 20 -X DELETE -H "Authorization: Bearer $CONTAINER_API_KEY" https://console.vast.ai/api/v0/instances/$CONTAINER_ID/; do sleep 30; done) > /dev/null 2>&1 &"""


def ignore_signals():
    for s in (signal.SIGINT, signal.SIGTERM):
        signal.signal(s, signal.SIG_IGN)


def stopped(*_):
    """Only the first Ctrl-C or SIGTERM counts. `timeout` sends two at once, and the second one would break off the cleanup and leave machines behind."""
    ignore_signals()
    sys.exit("stopped")


def cleanup(run=""):
    """Deletes all machines of this run, or all of this user, and makes sure none is left."""
    for _ in range(10):
        now = machines()
        left = [n for n, i in (now or {}).items() if i["label"].startswith(f"{LABEL} {run}")]
        if now is not None and not left:
            log("All machines are deleted.")
            return True
        with ThreadPoolExecutor(16) as pool:
            list(pool.map(delete, left))
        time.sleep(2)
    log("ATTENTION: machines may still be running. Please delete them at https://cloud.vast.ai/instances/")
    return False


def difference(before, after, last, picture):
    """How differently two machines draw the same frame, in the worst spot of 7 x 7 pixels: 0 to 255. `before` ends with it, `after` has only this one frame."""
    with tempfile.TemporaryDirectory() as folder:
        for name, data in (("a", before), ("b", after)):
            Path(folder, name).write_bytes(data)
        both = f"[0:v]select=eq(n\\,{last}),setpts=0,format=gbrp[a];[1:v]setpts=0,format=gbrp[b];[a][b]"
        ffmpeg = lambda way, *to: sp.run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", f"{folder}/a", "-i", f"{folder}/b", "-filter_complex", both + way, "-frames:v", "1", *to], capture_output=True, check=True, timeout=120).stdout
        worst = max(ffmpeg("blend=all_mode=difference,avgblur=3,format=rgb24", "-f", "rawvideo", "-"))
        try:
            picture.unlink(missing_ok=True)            # from an earlier run
            if worst > SEAM:
                picture.parent.mkdir(parents=True, exist_ok=True)
                ffmpeg("hstack", str(picture))
        except (OSError, sp.SubprocessError) as e:     # the finding counts, also without its picture
            log(f"could not save {picture}: {e}")
    return worst


def compare(run, out):
    """Overlapping surfaces or a broken card make two machines draw the same scene differently. Counting frames does not show that, so compare them where their chunks meet."""
    chunks = run.job.chunks
    pairs = [n for n in range(1, len(chunks)) if run.seams.get(n) and n - 1 in run.done and run.by[n] is not run.by[n - 1]]

    def one(n):
        name, last = chunks[n - 1][0], chunks[n - 1][1][-1]
        try:
            return name, last, difference(run.done[n - 1], run.seams[n], len(chunks[n - 1][1]) - 1, out / "seams" / f"{name}_{last}.png"), run.by[n - 1].where, run.by[n].where
        except (sp.SubprocessError, ValueError) as e:
            log(f"could not compare the machines at {name} {last}: {e}")
    with ThreadPoolExecutor(3) as pool:
        seams = [s for s in pool.map(one, pairs) if s]
    bad = [s for s in seams if s[2] > SEAM]
    for name, last, worst, a, b in bad:
        log(f"ATTENTION: two machines draw {name} {last} differently, by {worst} of 255 in one spot ({a} and {b}). Look at {out / 'seams' / f'{name}_{last}.png'}")
    if seams and not bad:
        log(f"{len(seams)} seams between different machines compared, all alike (at most {max(s[2] for s in seams)} of 255 in one spot)")
    return [{"pass": name, "frame": last, "difference": worst, "machines": [a, b]} for name, last, worst, a, b in seams]


def assemble(run, out):
    """Writes the stills or one clip per pass and counts the frames again."""
    job, ok = run.job, True
    out.mkdir(parents=True, exist_ok=True)
    if job.stills:
        for n, data in run.done.items():
            with tarfile.open(fileobj=io.BytesIO(data)) as t:
                for m in t.getmembers():
                    (out / (f"{job.chunks[n][0]}_" * (len(job.passes) > 1) + Path(m.name).name)).write_bytes(t.extractfile(m).read())
        return run.complete()
    for name, (a, b) in job.passes.items():
        parts = [n for n, (k, _) in enumerate(job.chunks) if k == name]
        if any(n not in run.done for n in parts):
            ok = False
            for n in [n for n in parts if n in run.done]:
                frames = job.chunks[n][1]
                (out / f"{name}_{frames[0]}-{frames[-1]}.mp4").write_bytes(run.done[n])
            log(f"{name} is incomplete, {sum(n in run.done for n in parts)} of {len(parts)} chunks are saved as separate clips")
            continue
        clip = out / f"{name}.mp4"
        with tempfile.TemporaryDirectory() as folder:
            for k, n in enumerate(parts):
                Path(folder, f"{k:03}.mp4").write_bytes(run.done[n])
            Path(folder, "list.txt").write_text("".join(f"file '{k:03}.mp4'\n" for k in range(len(parts))))
            sp.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-i", f"{folder}/list.txt", "-c", "copy", "-movflags", "+faststart", str(clip)], check=True)
        count = int(sp.run(["ffprobe", "-v", "error", "-count_packets", "-select_streams", "v", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", str(clip)], capture_output=True, text=True).stdout.strip().strip(","))
        ok &= count == b - a
        log(f"{clip.name}: {count} frames, {clip.stat().st_size / 1e6:.1f} MB" + ("" if count == b - a else f", expected {b - a}"))
    return ok


def main():
    numbers = lambda s: [int(n) for n in s.split(",")]
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("job", nargs="?", help="a .blend file or a job.json")
    p.add_argument("--frames", type=lambda s: tuple(int(n) for n in s.split("-")), metavar="1-250", help="first and last frame (.blend only)")
    p.add_argument("--fps", type=int, help="frame rate of the clip (default: the one in the .blend or job.json)")
    p.add_argument("--stills", type=numbers, metavar="1,120", help="single frames as PNG instead of clips")
    p.add_argument("--only", type=lambda s: s.split(","), metavar="a,b", help="only these passes of a job.json")
    p.add_argument("--machines", type=int, default=5, help="GPUs at the same time (default 5)")
    p.add_argument("--max-cost", type=float, default=2, metavar="USD", help="stop when the run has cost this much (default 2)")
    p.add_argument("--interruptible", action="store_true", help="cheaper machines that may be taken away during the run")
    p.add_argument("--min-vram", type=int, default=0, metavar="GB", help="only cards with at least this much memory")
    p.add_argument("--processes", type=int, help="Blender processes per GPU (default 2 for .blend, 3 for job.json)")
    p.add_argument("--chunk-limit", type=int, default=15, metavar="MIN", help="longest time for the first chunk of each pass (default 15 minutes)")
    p.add_argument("--blender", metavar="4.5", help="Blender version, normally read from the file")
    p.add_argument("--out", help="folder for the result (default: render/ next to the job)")
    p.add_argument("--setup", action="store_true", help="store your Vast.ai key and create the Cloudflare drop box")
    p.add_argument("--check", action="store_true", help="test key, tools and drop box")
    p.add_argument("--monitor", action="store_true", help="watch running and past renders on a globe in your browser")
    p.add_argument("--cleanup", action="store_true", help="delete every machine you ever rented with it")
    arg = p.parse_args()
    if arg.setup or arg.check or arg.monitor or arg.cleanup:
        sys.exit(0 if (setup if arg.setup else check if arg.check else monitor.serve if arg.monitor else cleanup)() else 1)
    if not arg.job:
        p.error("which .blend file or job.json?")
    if missing_tools():
        sys.exit(f"Please install first: {', '.join(missing_tools())}")
    if not SSH_KEY.exists():
        SSH_KEY.parent.mkdir(mode=0o700, exist_ok=True)
        sp.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "rent-a-render", "-f", str(SSH_KEY)], check=True)
    signal.signal(signal.SIGTERM, stopped)
    if signal.getsignal(signal.SIGINT) != signal.SIG_IGN:      # ignored when a shell script starts the run with &, then Ctrl-C is meant for something else
        signal.signal(signal.SIGINT, stopped)
    job = Job(arg)
    run = Run(job, arg)
    log(f"{job.name}: {sum(len(f) for _, f in job.chunks)} frames in {len(job.chunks)} chunks, {job.packages.split()[0].replace('bpy==', 'Blender ')}, {len(run.offers)} suitable machines on offer" + ("" if config().get("store_url") else ". No drop box yet, fetching clips will be slower"))
    try:
        run.go()
    except SystemExit as e:
        log(f"Stopped. {e}")
        run.stopped = True
    out = Path(arg.out) if arg.out else job.dir / "render"
    ok = assemble(run, out) and run.clean
    seams = compare(run, out)
    (out / "report.json").write_text(json.dumps({"job": job.name, "complete": ok, "seconds": round(time.time() - STARTED), "usd": round(run.cost(), 3), "seams": seams,
        "machines": [{"where": m.where, "usd_per_hour": round(m.price, 3), "seconds": round(m.until - m.since), "frames": m.frames, "s_per_frame": [round(s, 2) for _, s in m.speed], "end": m.end} for m in run.rented]}, indent=1))
    run.note(end="unclean" if not run.clean else "complete" if ok else "stopped" if run.stopped else "incomplete", usd=round(run.cost(), 3))
    log(f"{'Done' if ok else 'NOT complete'}: {out}, about {run.cost():.2f} USD")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
