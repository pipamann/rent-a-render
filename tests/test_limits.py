#!/usr/bin/env python3
"""Checks how long a machine may take for a chunk. Nothing is rented and nothing waits: the machines are played by a clock that jumps.

  python3 tests/test_limits.py
"""
import itertools, subprocess as sp, sys, tempfile, time, unittest, unittest.mock as mock
from pathlib import Path
from types import SimpleNamespace as Some

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/rent-a-render"))
import rent_a_render as r

PASSES = {"light": (10, .7), "heavy": (95, 1.3)}        # seconds to build the scene and prepare the card, seconds per frame


class LimitTest(unittest.TestCase):
    def go(self, chunks, *trouble):
        """One seat renders chunks of 30 frames, "llh" is light, light, heavy. trouble[k](how many chunks it has started, usual seconds) tells how long it really takes on machine k."""
        now, numbers, log = [0.], itertools.count(1), []
        job = Some(name="test", stills=False, bundle=b"", chunks=[({"l": "light", "h": "heavy"}[c], list(range(30 * k, 30 * k + 30))) for k, c in enumerate(chunks)], count=lambda chunk: 31, command=lambda name, frames: name)

        def ssh(m, command, limit, *_, **__):
            if command not in PASSES:
                return Some(stdout=b"x", stderr=b"", returncode=0)     # fetches the result
            m.seen = [*getattr(m, "seen", []), command]
            warm_up, s = PASSES[command]
            seconds = warm_up * (m.seen.count(command) == 1) + 31 * s
            if m.number <= len(trouble):
                seconds = trouble[m.number - 1](len(m.seen), seconds)
            log.append((m.number, command, min(seconds, limit)))
            now[0] += min(seconds, limit)
            if seconds > limit:
                raise sp.TimeoutExpired("ssh", limit)
            return Some(stdout=b"SIZE 1\n", stderr=b"", returncode=0)

        machines = [{"id": n, "host_id": n, "gpu_name": "RTX 4090", "price": .3} for n in range(9)]
        with tempfile.TemporaryDirectory() as folder, mock.patch.multiple(r, AVOIDED=Path(folder, "hosts.json"), SSH_KEY=Path(folder, "key"), offers=lambda *_: machines, config=dict, log=lambda _: None, delete=lambda _: True,
                api=lambda method, *_: {"new_contract": next(numbers)} if method == "PUT" else {}, time=Some(time=lambda: now[0], sleep=lambda s: now.__setitem__(0, now[0] + s), strftime=time.strftime)), \
                mock.patch.multiple(r.Machine, ssh=ssh, wait=lambda *_: None, prepare=lambda *_: None), mock.patch.multiple(r.Run, note=lambda *_, **__: None, arrived=lambda *_, **__: None):
            Path(folder, "key.pub").write_text("key")
            run = r.Run(job, Some(machines=1, interruptible=False, min_vram=0, chunk_limit=15))
            run.seat()
            self.assertTrue(run.complete(), log)
            return [m.end.split(":")[0].split(",")[0] for m in run.rented], list(r.read(r.AVOIDED)), log

    def test_first_heavy_chunk(self):
        """A light pass says nothing about how long the first chunk of a heavy one takes."""
        ends, avoided, log = self.go("llllhhhh")
        self.assertEqual((ends, avoided), (["done"], []), log)

    def test_new_machine(self):
        """It has to get ready for every pass, here for up to 200 seconds, while the speed is known from machines that are ready."""
        ends, avoided, log = self.go("llhhlhhh", lambda k, s: s if k < 5 else 1e9, lambda k, s: s + 105 * (k < 3))
        self.assertEqual((ends, avoided), (["TimeoutExpired", "done"], []), log)

    def test_hanging_machine(self):
        """It is replaced soon, also when it is new and might still be getting ready."""
        ends, avoided, log = self.go("llhhlhhh", lambda k, s: s if k < 5 else 1e9, lambda k, s: s if k < 2 else 1e9)
        self.assertEqual((ends, avoided), (["TimeoutExpired", "TimeoutExpired", "done"], []), log)
        self.assertEqual([round(log[i][2] / 60) for i in (4, 6)], [2, 6], log)

    def test_hanging_soon_after_the_start(self):
        """The time for getting ready does not count as the speed of the pass."""
        ends, avoided, log = self.go("hhhh", lambda k, s: s if k < 3 else 1e9)
        self.assertEqual((ends, avoided), (["TimeoutExpired", "done"], []), log)
        self.assertLess(log[2][2], 180, log)

    def test_slow_machine(self):
        """Another one takes over when it is slow although it is ready, and its host is avoided."""
        ends, avoided, log = self.go("lllllllll", lambda k, s: s if k < 6 else 1e9, lambda k, s: 4 * s)
        self.assertEqual((ends, avoided), (["TimeoutExpired", "too slow", "done"], ["1"]), log)


if __name__ == "__main__":
    unittest.main()
