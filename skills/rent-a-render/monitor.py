"""The page behind rent_a_render.py --monitor. It only reads the notes and small pictures that every run leaves in RUNS, needs no key and shows no IP addresses."""
import http.client, json, os, queue, threading, time, urllib.parse, urllib.request, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PAGE = Path(__file__).resolve().parent / "monitor"
RUNS = Path(os.environ.get("RENT_A_RENDER_RUNS") or Path.home() / ".cache/rent-a-render/runs")
PREVIEWS = RUNS / "previews"                           # one picture per finished chunk: previews/<run>/<chunk>.jpg
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".ttf": "font/ttf", ".bin": "application/octet-stream"}
SILENT = 60                                            # seconds without a sign of life, after which a run without an end counts as broken off
REASONS = ("does not start in time", "network too slow", "too slow", "takes too long", "setup failed", "rendering failed", "could not fetch")      # the page gets only these, never the message itself, which may contain addresses
known, cities, waiting = {}, {}, queue.SimpleQueue()    # file: (state on disk, run), folder: {IP address: place}, and addresses still to be looked up


def city(ip, folder):
    """Rough place and provider of an IP address, None until ipwho.is has answered. Asked once, one after the other, in the background."""
    if not cities:
        threading.Thread(target=look_up, daemon=True).start()
    if folder not in cities:
        try:
            cities[folder] = json.loads((folder / "cities.json").read_text())
        except (OSError, ValueError):
            cities[folder] = {}
    if ip not in cities[folder]:
        cities[folder][ip] = None
        waiting.put((ip, folder))
    return cities[folder][ip]


def look_up():
    while True:
        ip, folder = waiting.get()
        try:
            with urllib.request.urlopen(urllib.request.Request(f"https://ipwho.is/{urllib.parse.quote(ip)}", headers={"User-Agent": "rent-a-render"}), timeout=10) as a:
                x = json.load(a)
            cities[folder][ip] = {"city": x["city"], "region": x["region"], "country": x["country_code"], "lat": x["latitude"], "lon": x["longitude"], "tz": x["timezone"]["id"], "isp": x["connection"]["isp"]}
            new = folder / f"cities.{os.getpid()}"
            new.write_text(json.dumps({k: v for k, v in list(cities[folder].items()) if v}, ensure_ascii=False))
            new.replace(folder / "cities.json")
        except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
            pass                                       # asked again after the next start
        time.sleep(.3)


def spot(m, folder):
    """Where the machine stands. The city counts only if it lies where Vast.ai says the machine is, otherwise just the provider is known."""
    x, place = m["ip"] and city(m["ip"], folder), [p.strip() for p in m["place"].split(",")]
    if x and (x["country"] != place[-1] or len(place) > 1 and place[0] and x["country"] in ("US", "CA") and x["region"] != place[0]):
        return {"isp": x["isp"]}
    return x and {k: x[k] for k in ("city", "lat", "lon", "tz", "isp")}


def read(file):
    """One run from its notes, one JSON object per line."""
    run, machines = {"id": file.stem, "job": "?", "frames": 0, "chunks": 1, "start": 0, "end": None, "result": None, "usd": None}, {}
    for line in file.read_text().splitlines():
        try:
            x = json.loads(line)
        except ValueError:                             # a line that is being written right now
            continue
        t, m = x["t"], machines.get(next((x[k] for k in ("ready", "task", "clip", "gone") if k in x), None))
        run["last"] = t
        if "job" in x:
            run.update(job=x["job"], frames=x["frames"], chunks=x["chunks"], start=t)
        elif "rented" in x:
            machines[x["rented"]] = {"id": f"{file.stem}:{x['rented']}", "card": x["card"], "place": x["place"], "usd": x["usd"], "rented": t, "ready": None, "left": None, "why": "", "tasks": [], "done": [], "fee": x.get("fee") or 0, "host": x.get("host"), "ip": x.get("ip")}
        elif "end" in x:
            run.update(end=t, result=x["end"], usd=x["usd"])
        elif m and "ready" in x:
            m.update(ready=t, ip=x.get("ip") or m["ip"])
        elif m and "task" in x:
            m["tasks"].append([t, x["n"], x["frames"], x["first"], x["last"]])
        elif m and "clip" in x:
            m["done"].append([t, x["frames"], x["s"], x.get("fee") or 0, x.get("n")])
        elif m:
            m.update(left=t, why=next((r for r in REASONS if r in x["why"]), "error") if x.get("why") else "")
    return {**run, "machines": machines}


def state(folder=RUNS):
    """All runs as the page wants them."""
    now, runs, computers = time.time(), [], {}
    for file in sorted(folder.glob("*.jsonl")):
        s = file.stat()
        if known.get(file, (None,))[0] != (s.st_mtime_ns, s.st_size):
            try:
                known[file] = ((s.st_mtime_ns, s.st_size), read(file))
            except (KeyError, TypeError, AttributeError):      # not written by rent-a-render
                continue
        run = known[file][1]
        live, load = file.with_suffix(".live"), {}
        try:
            heard = max(live.stat().st_mtime, s.st_mtime)
            load = json.loads(live.read_text())
        except (OSError, ValueError):
            heard = s.st_mtime
        if not run["start"]:
            continue
        end = {} if run["end"] or now - heard < SILENT else {"end": max(run["last"], heard), "result": "lost"}
        machines = []
        for n, m in run["machines"].items():
            busy, host = load.get(str(n)) or [None, None], m["host"] and {**m["host"]}
            if not busy[1]:                            # right after the start Vast.ai reports 0 °C
                busy = [None, None]
            if host:                                   # the same number for the same computer, but not the one from Vast.ai
                host["id"] = computers.setdefault(host.get("id"), len(computers))
            machines.append({**{k: v for k, v in m.items() if k != "ip"}, "host": host, "at": spot(m, folder), "load": busy[0], "temp": busy[1]})
        runs.append({**{k: v for k, v in run.items() if k != "last"}, **end, "machines": machines})
    return {"now": now, "runs": runs}


def serve(port=8788, answer=state, folders=(PAGE,), browser=True):
    class Page(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_GET(self):
            if self.headers.get("Host", "").rsplit(":", 1)[0] not in ("127.0.0.1", "localhost"):      # other websites must not read this page through a rebound name
                return self.send(403, b"", "text/plain")
            path = urllib.parse.unquote(self.path.split("?")[0]).lstrip("/") or "index.html"
            if path == "state.json":
                return self.send(200, json.dumps(answer(), ensure_ascii=False).encode(), TYPES[".json"])
            places, path = ((PREVIEWS,), path[9:]) if path.startswith("previews/") else (folders, path)
            for folder in places:
                file = (folder / path).resolve()
                if file.is_relative_to(folder.resolve()) and file.suffix in TYPES and file.is_file():
                    return self.send(200, file.read_bytes(), TYPES[file.suffix])
            self.send(404, b"Not found", "text/plain")

        def send(self, code, data, kind):
            try:
                self.send_response(code)
                for k, v in (("Content-Type", kind), ("Content-Length", str(len(data))), ("Cache-Control", "no-cache")):
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(data)
            except OSError:                            # the page was closed in the meantime
                pass

        def log_message(self, *a):
            pass

    class Server(ThreadingHTTPServer):
        daemon_threads, request_queue_size = True, 64  # a browser opens more than the usual five connections at once
    try:
        server = Server(("127.0.0.1", port), Page)
    except OSError:
        server = None if running(port) else Server(("127.0.0.1", 0), Page)      # it is running already, or another program has the port
    address = f"http://127.0.0.1:{server.server_port if server else port}"
    print(f"Monitor: {address}" + ("" if server else " (already running)"), flush=True)
    if browser:
        webbrowser.open(address)
    if server:
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
    return True


def running(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/state.json", timeout=5) as a:
            return "runs" in json.load(a)
    except (OSError, ValueError, http.client.HTTPException):
        return False
