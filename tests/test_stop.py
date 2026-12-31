#!/usr/bin/env python3
"""Stops runs with SIGTERM and Ctrl-C and checks that every machine is deleted and the report is written.
Nothing is rented: Vast.ai is replaced, and the runs get an empty home folder without any key.

  python3 tests/test_stop.py
"""
import json, os, signal, subprocess as sp, sys, tempfile, time, unittest
from pathlib import Path


def run(folder, *signals):
    """One run in a process of its own. The first machine does not start, the signals arrive while the second one does."""
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/rent-a-render"))
    import rent_a_render as r
    cloud, first, later = {"rented": 0, "running": {}}, signals[0], list(signals[1:])

    def api(method, path, data=None, tries=6):
        if path == "/v0/bundles/":
            return {"offers": [{"id": n, "host_id": n, "gpu_name": "RTX 4090", "dph_total": .3, "cuda_max_good": 13} for n in range(9)]}
        if method == "PUT":
            cloud["rented"] += 1
            cloud["running"][cloud["rented"]] = {"id": cloud["rented"], "label": data["label"]}
            return {"new_contract": cloud["rented"]}
        if method == "DELETE":
            cloud["running"].pop(int(path.split("/")[3]), None)
        return {"instances": list(cloud["running"].values())} if path.startswith("/v1/instances/") else {}

    def wait(machine, _):
        if machine.number == 1:
            raise r.BadMachine("does not start in time")
        os.kill(os.getpid(), first)
        time.sleep(60)

    ignore = r.ignore_signals

    def ignore_signals():
        if sys.exc_info()[0]:                          # called by the cleanup and not by the signal handler: the worst moment for another signal
            while later:
                os.kill(os.getpid(), later.pop(0))
        ignore()

    signal.signal(signal.SIGINT, signal.default_int_handler)   # also when the test itself runs in the background
    r.api, r.Machine.wait, r.ignore_signals, r.missing_tools, r.blender_package = api, wait, ignore_signals, list, lambda version: ("bpy==4.5.0", "3.11")
    Path(folder, "job.json").write_text(json.dumps({"name": "test", "sources": ["job.json"], "render": "true", "frame": "%05d.png", "passes": {"a": [1, 9]}}))
    sys.argv = ["rent_a_render.py", f"{folder}/job.json", "--stills", "5", "--machines", "1"]
    try:
        r.main()
    finally:
        Path(folder, "cloud.json").write_text(json.dumps({**cloud, "unsent": later}))


class StopTest(unittest.TestCase):
    def check(self, *signals):
        with tempfile.TemporaryDirectory() as folder:
            env = {k: v for k, v in os.environ.items() if k not in ("VAST_API_KEY", "RENT_A_RENDER_RUNS")}
            p = sp.run([sys.executable, __file__, "--run", folder, *(str(int(s)) for s in signals)], env={**env, "HOME": folder}, capture_output=True, text=True, timeout=60)
            self.assertEqual(json.loads(Path(folder, "cloud.json").read_text()), {"rented": 2, "running": {}, "unsent": []}, p.stdout + p.stderr)
            self.assertNotIn("Traceback", p.stderr)
            self.assertEqual(p.returncode, 1)
            self.assertEqual(len(json.loads(Path(folder, "render/report.json").read_text())["machines"]), 2)
            self.assertIn('"end": "stopped"', next(Path(folder).glob(".cache/rent-a-render/runs/*.jsonl")).read_text())

    def test_one_sigterm(self):
        self.check(signal.SIGTERM)

    def test_two_sigterms(self):                       # `timeout` sends one to the process and one to its group
        self.check(signal.SIGTERM, signal.SIGTERM)

    def test_two_ctrl_c(self):
        self.check(signal.SIGINT, signal.SIGINT)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--run"]:
        run(sys.argv[2], *map(int, sys.argv[3:]))
    else:
        unittest.main()
