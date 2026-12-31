import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from benchmark_gpu import verified_profile
from gpu_worker import read_profile, recipe


class CalibrationTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(tmp) / "profile.json"
        self.runs = {}
        self.data = dict(gpu="test", recipe=recipe(), runs=self.runs)
        for mode, seconds in (("serial", 12), ("shared", 8), ("dual", 10)):
            for suffix in ("", "2"):
                self.runs[mode + suffix] = dict(seconds=seconds, min_free_mib=6144, signatures=[["s=2t^2"]])

    def profile(self):
        self.path.write_text(json.dumps(self.data))
        return read_profile(self.path, "test")

    def test_only_verified_modes(self):
        self.assertEqual(self.profile(), {"shared": True})
        self.runs["shared2"]["signatures"] = [["s=2t"]]
        self.assertEqual(self.profile(), {"dual": True})
        self.runs["dual"]["min_free_mib"] = 5119
        self.assertEqual(self.profile(), {})

    def test_no_gain_or_unstable_control(self):
        self.runs["shared"]["seconds"] = 14
        self.runs["dual2"]["seconds"] = 12
        self.assertEqual(self.profile(), {})
        self.runs["shared"]["seconds"] = 8
        self.runs["serial2"]["signatures"] = []
        self.assertEqual(self.profile(), {})

    def test_stale_or_incomplete_profile(self):
        self.assertEqual(read_profile(self.path, "test"), {})
        self.data["gpu"] = "other"
        self.assertEqual(self.profile(), {})
        self.data.update(gpu="test", recipe="outdated")
        self.assertEqual(self.profile(), {})
        self.path.write_text("{")
        self.assertEqual(read_profile(self.path, "test"), {})

    def test_driver_runtime_fingerprint_is_required(self):
        monitor = SimpleNamespace(name="test")
        with patch("benchmark_gpu.fingerprint", return_value="current"):
            for value, expected in (("stale", {}), ("current", {"shared": True})):
                self.data["fingerprint"] = value
                self.path.write_text(json.dumps(self.data))
                self.assertEqual(verified_profile(self.path, monitor), expected)
        self.assertEqual(verified_profile(self.path, monitor), {})
