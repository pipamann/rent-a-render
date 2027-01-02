#!/usr/bin/env python3
"""Checks that a run notices when two machines draw the same frame differently. Nothing is rented: this computer plays the machines and "renders" with ffmpeg.

  python3 tests/test_seams.py
"""
import io, json, subprocess as sp, sys, tempfile, unittest, unittest.mock
from pathlib import Path
from types import SimpleNamespace as Some

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/rent-a-render"))
import rent_a_render as r


def machine(job, chunk, folder, lines):
    """Does what Machine.render() does, with the command that the rented machine would get."""
    for f in [job.seam(*chunk) or chunk[1][0], *chunk[1]]:
        line = f",drawbox=x={lines}:y=40:w=3:h=150:c=black:t=fill" if lines else ""
        sp.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc2=s=320x240,trim=start_frame={f}:end_frame={f + 1}{line}", "-frames:v", "1", f"{folder}/{f:05}.png"], check=True)
    command = job.command(*chunk).split("exit 3; }; done; ")[1].replace("/root/", f"{folder}/").replace("-i %05d", f"-i {folder}/%05d").replace("stat -c", "echo").replace(" -v error", " -nostdin -v error")
    for kind in ("CLIP", "SIZE"):                      # macOS has another `stat`
        command = command.replace(f"echo '{kind} %s' {folder}/result", f"echo {kind} $(wc -c < {folder}/result)")
    out = sp.run(["bash", "-c", command], capture_output=True, text=True, check=True).stdout.split()
    data, sizes = Path(folder, "result").read_bytes(), dict(zip(out[::2], map(int, out[1::2])))
    assert len(data) == sizes["SIZE"]
    return data[:sizes.get("CLIP", len(data))], data[sizes.get("CLIP", len(data)):]


class SeamTest(unittest.TestCase):
    def go(self, bad, x=100):
        """Three chunks of four frames from three machines, one of them draws a black line at x. Something else lies in the folder for the pictures."""
        with tempfile.TemporaryDirectory() as folder:
            job = r.Job.__new__(r.Job)
            job.render, job.frame, job.after, job.background, job.fps, job.processes, job.stills = "true", "%05d.png", "", None, 30, 1, False
            job.passes, job.chunks = {"a": (1, 13)}, [("a", [1, 2, 3, 4]), ("a", [5, 6, 7, 8]), ("a", [9, 10, 11, 12])]
            self.assertEqual([job.seam(*c) for c in job.chunks], [None, 4, 8])
            self.assertEqual([job.count(c) for c in job.chunks], [4, 5, 5])
            run = Some(job=job, done={}, seams={}, by={n: Some(where=f"machine {n}") for n in range(3)}, complete=lambda: True)
            for n, chunk in enumerate(job.chunks):
                run.done[n], run.seams[n] = machine(job, chunk, folder, x * (n == bad))
            out = Path(folder, "render")
            (out / "seams").mkdir(parents=True)
            (out / "seams/mine.txt").write_text("keep")
            self.assertTrue(r.assemble(run, out))      # the clip has its 12 frames, none of them twice
            return [s["difference"] > r.SEAM for s in r.compare(run, out)], sorted(f.name for f in out.glob("seams/*.png")) + [f.name for f in out.glob("seams/mine.txt")]

    def test_alike(self):
        self.assertEqual(self.go(None), ([False, False], ["mine.txt"]))

    def test_lines_in_the_middle(self):
        self.assertEqual(self.go(1), ([True, True], ["a_4.png", "a_8.png", "mine.txt"]))

    def test_lines_at_the_end(self):
        for x in range(100, 104):                      # wherever the line lies
            self.assertEqual(self.go(2, x), ([False, True], ["a_8.png", "mine.txt"]))

    def test_sizes_come_last(self):
        job, m = Some(command=lambda *_: "", count=lambda _: 1), r.Machine.__new__(r.Machine)
        m.speed, m.traffic, m.up_cost = [], 0, 0
        for printed, expected in ((b"CLIP 1\nSIZE 2\nCLIP 3\nSIZE 5\n", (b"abc", b"de")), (b"CLIP 1\nhello\nSIZE 5\n", (b"abcde", b""))):
            m.ssh = lambda command, *_, **__: Some(stdout=b"abcde" if command.startswith("cat") else printed, stderr=b"", returncode=0)
            with unittest.mock.patch.object(r, "config", dict):
                self.assertEqual(m.render(job, ("a", [1]), 9), expected)

    def test_stills_have_no_seam(self):
        job = r.Job.__new__(r.Job)
        job.stills, job.passes = True, {"a": (1, 13)}
        self.assertIsNone(job.seam("a", [5, 9]))


if __name__ == "__main__":
    unittest.main()
