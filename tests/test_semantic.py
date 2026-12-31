"""CPU-only multilingual retrieval checks. Optional model data is never downloaded."""
import math
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import semantic

ROOT = Path(__file__).resolve().parent
TEST_MODEL = Path(os.environ.get("MINERU_TEST_E5", semantic.MODEL_DIR))
QUERY = "永磁同步电机转矩脉动抑制"
PASSAGES = [
    "小麦育种实验比较了降水和土壤盐分对产量的影响。",
    "Harmonic current injection suppresses torque ripple in a permanent magnet synchronous motor at 1200 rpm.",
    "A telescope measures the redshift of distant galaxies.",
    "对十二槽十极永磁同步电机进行转子斜极优化，峰峰值转矩波动从 0.5 N·m 降至 0.2 N·m。",
]


class SemanticTest(unittest.TestCase):
    def test_limits_before_loading(self):
        with patch.object(semantic, "_load", side_effect=AssertionError("unnecessary model load")):
            self.assertEqual(semantic.semantic_search(QUERY, []), [])
            for query, passages in [("", PASSAGES), (1, PASSAGES), ("a"*1025, PASSAGES),
                                    (QUERY, "bad"), (QUERY, [None]), (QUERY, ["   "]),
                                    (QUERY, ["a"]*65), (QUERY, ["a"*4097])]:
                with self.subTest(query=type(query), count=len(passages)), self.assertRaises(ValueError):
                    semantic.semantic_search(query, passages)

    def test_absent_or_untrusted_files(self):
        with TemporaryDirectory(dir=ROOT) as temp, patch("socket.socket.connect", side_effect=AssertionError):
            root = Path(temp)
            with self.assertRaisesRegex(RuntimeError, "未安装"):
                semantic.semantic_search(QUERY, PASSAGES, root)
            self.assertEqual(list(root.iterdir()), [])
            for name in semantic.PINS:
                (root/name).write_bytes(b"corrupt")
            with self.assertRaisesRegex(RuntimeError, "校验"):
                semantic.semantic_search(QUERY, PASSAGES, root)

    def test_invalid_digest_rejected_even_for_matching_size(self):
        with TemporaryDirectory(dir=ROOT) as temp, patch.object(semantic, "PINS",
                {"model.onnx":(4, "a"*64), "tokenizer.json":(4, "b"*64)}):
            root = Path(temp)
            for name in semantic.PINS:
                (root/name).write_bytes(b"fake")
            with self.assertRaisesRegex(RuntimeError, "校验"):
                semantic.semantic_search(QUERY, PASSAGES, root)

    def test_dependency_error_is_actionable(self):
        with patch.dict("sys.modules", {"numpy": None}):
            with self.assertRaisesRegex(RuntimeError, "ONNX Runtime"):
                semantic._dependencies()

    def test_rejects_network_directory(self):
        with self.assertRaisesRegex(RuntimeError, "本机"):
            semantic.semantic_search(QUERY, PASSAGES, r"\\example.invalid\models\semantic")

    @unittest.skipUnless(all((TEST_MODEL/name).is_file() for name in semantic.PINS),
                         "Optional pinned E5 model not installed")
    def test_real_cpu_multilingual_ranking(self):
        with patch("socket.socket.connect", side_effect=AssertionError("network disabled")) as network:
            scores = semantic.semantic_search(QUERY, PASSAGES, TEST_MODEL)
            self.assertEqual(len(scores), len(PASSAGES))
            self.assertTrue(all(type(s) is float and math.isfinite(s) and -1 <= s <= 1 for s in scores))
            self.assertGreater(min(scores[1],scores[3]),max(scores[0],scores[2]))
            reverse = semantic.semantic_search(QUERY, PASSAGES[::-1], TEST_MODEL)
            for left, right in zip(scores, reversed(reverse)):
                self.assertAlmostEqual(left,right,places=5)
            for index, passage in enumerate(PASSAGES):
                single, = semantic.semantic_search(QUERY, [passage], TEST_MODEL)
                self.assertAlmostEqual(single, scores[index], places=6)
            session, _ = semantic._load(TEST_MODEL, semantic._identity(TEST_MODEL))
            self.assertEqual(session.get_providers(), ["CPUExecutionProvider"])
            next_scores = semantic.semantic_search("galaxies", PASSAGES, TEST_MODEL)
            self.assertEqual(next_scores.index(max(next_scores)), 2)
            self.assertEqual(len(semantic.semantic_search(QUERY, ["转矩脉动"*1024]*5, TEST_MODEL)), 5)
            network.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
