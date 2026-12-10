"""Tests of bench.py's report on the stats the Go code writes (testdata/ was produced by the daemon's
statsJSON and the runner's logged Stats). Run: python3 -m unittest discover scripts/mount-bench"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import bench  # noqa: E402


def data(name):
    return os.path.join(HERE, "testdata", name)


def results_with(stats):
    return {"meta": {"started": "t", "kernel": "k", "cpus": 1, "memoryMax": "m", "mount": "fuse", "sizes": [500],
                     "repeat": 1, "skip": [], "kitSha256": "x", "tools": {}, "daemonMemoryLimit": None,
                     "treeLoadMs": None, "treeEntries": None},
            "order": ["r [mount]", "r [local]"],
            "samples": [{"row": "r", "side": "mount", "rep": 0, "seconds": 0.5, "rc": 0, "stats": stats},
                        {"row": "r", "side": "local", "rep": 0, "seconds": 0.1, "rc": 0, "stats": None}],
            "notes": {}, "notRun": {}, "daemonFirst": None, "daemonLast": None, "seconds": 1}


class ReportTest(unittest.TestCase):
    def setUp(self):
        self.before = bench.load_json(data("daemon-before.json"))
        self.after = bench.load_json(data("daemon-after.json"))
        self.runner = bench.load_json(data("runner-log.txt"))

    def test_delta_reads_the_daemon_fields(self):
        d = bench.stats_delta(self.before, self.after)
        self.assertEqual(d["fuse"]["READ"]["count"], 2)
        self.assertEqual(d["runner"]["BULKREAD"]["count"], 1)
        self.assertEqual(d["cacheHits"], 1)

    def test_runner_split(self):
        d = bench.stats_delta(self.before, self.after)
        sp = bench.split_runner(d, bench.runner_means(self.runner))
        waited = sum(t["runnerNs"] for t in d["fuse"].values()) / 1e9
        self.assertAlmostEqual(sp["transit"] + sp["queue"] + sp["disk"], waited, places=6)
        self.assertGreater(sp["disk"], 0)

    def test_report_from_outside_stats(self):
        """Results with no stats of their own take ctl mount-stats files and the runner's log line."""
        text = bench.report(results_with(bench.stats_delta(self.before, self.after)), self.runner, self.after, self.before)
        self.assertIn("| r | 0.500 | 0.100 | 5.0 |", text)
        self.assertIn("transit | r.queue | r.disk", text)
        self.assertIn("| BULKREAD | 1 | 0 |", text)
        self.assertIn("merged from the runner log of mount " + self.runner["mountId"], text)
        self.assertIn("4294967296", text)  # the daemon's memory limit, taken from its totals

    def test_report_without_stats(self):
        text = bench.report(results_with(None))
        self.assertIn("The mount daemon served no stats", text)

    def test_command_line(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "results.json")
            with open(path, "w") as f:
                json.dump(results_with(None), f)
            out = subprocess.run([sys.executable, os.path.join(HERE, "bench.py"), "report", path, "--daemon",
                                  data("daemon-after.json"), "--daemon-before", data("daemon-before.json"),
                                  "--runner", data("runner-log.txt")], check=True, capture_output=True, text=True).stdout
        self.assertIn("### Requests to the runner", out)
        self.assertIn("PING arrival to PONG queued at the runner", out)


if __name__ == "__main__":
    unittest.main()
