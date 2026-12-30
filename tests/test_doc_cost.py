import json
import tempfile
import unittest
from pathlib import Path

import pypdfium2 as pdfium
from PIL import Image
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

from caj import CONVERTER
from doc_cost import CostModel, prepare_document
from zotero.qa_documents import make_documents


class DocumentCostTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.model = CostModel()

    def make_pdf(self, name, count=1, lines=2, formulas=0, images=0):
        path = self.root / (name + ".pdf")
        pdf = Canvas(str(path), invariant=1)
        figure = ImageReader(Image.new("RGB", (64, 64), "red"))
        for _ in range(count):
            for i in range(lines):
                pdf.drawString(32, 780 - i * 13, "SyntheticSecret " + name + " rotor signal with a constant voltage.")
            for i in range(formulas):
                pdf.drawString(32, 650 - i * 13, f"y = {i}x + 2")
            for i in range(images):
                pdf.drawImage(figure, 32, 20 + i * 16, width=500, height=740 if not lines else 12)
            pdf.showPage()
        pdf.save()
        return path

    def test_bounded_samples_and_private_metadata(self):
        doc = self.make_pdf("PrivateDocument", count=35)
        source, pages, heavy, features = prepare_document(doc)
        self.assertEqual((source, pages, heavy), (doc, 35, True))
        self.assertEqual(features["kind"], "长文档")
        self.assertEqual(features["sampled_pages"], 5)
        summary = json.dumps(features, ensure_ascii=False)
        for private in ("SyntheticSecret", "PrivateDocument", str(self.root)):
            self.assertNotIn(private, summary)

    def test_complexity_and_cost(self):
        ordinary = prepare_document(self.make_pdf("plain"))
        self.assertFalse(ordinary[2])
        self.assertEqual(ordinary[3]["kind"], "普通")
        base = self.model.estimate_duration(1, "advanced", ordinary[3])
        for name, kind, heavy, kwargs in [
            ("formula", "公式密集", True, {"formulas": 20}),
            ("chart", "图文", False, {"images": 2}),
            ("many", "图文", True, {"images": 11}),
            ("scan", "扫描", True, {"lines": 0, "images": 1}),
            ("dense", "普通", False, {"lines": 42}),
        ]:
            with self.subTest(name=name):
                _, _, actual, features = prepare_document(self.make_pdf(name, **kwargs))
                self.assertEqual((features["kind"], actual), (kind, heavy))
                self.assertGreater(self.model.estimate_duration(1, "advanced", features), base)

    def test_damaged_pdf_is_not_scheduled_as_light_work(self):
        invalid = self.root / "damaged.pdf"
        invalid.write_bytes(b"%PDF-1.4\ntruncated")
        with self.assertRaises(pdfium.PdfiumError):
            prepare_document(invalid)

    @unittest.skipUnless(CONVERTER.exists(), "CAJ converter unavailable")
    def test_caj_conversion_and_separate_cost_bucket(self):
        _, caj = make_documents(self.root)
        original = caj.read_bytes()
        pdf, pages, _, features = prepare_document(caj)
        self.assertEqual(caj.read_bytes(), original)
        self.assertEqual((pdf.suffix, pages, features["format"]), (".pdf", 1, "caj"))
        before = self.model.estimate_duration(pages, "advanced", features)
        self.assertTrue(self.model.observe(1, "advanced", features, 2))
        self.assertGreater(self.model.estimate_duration(1, "advanced", features), before)
        self.assertEqual(self.model.estimate_duration(1, "advanced", {**features, "format": "pdf"}), before)
        with self.assertRaises(FileExistsError):
            prepare_document(caj)

    def test_only_successful_warm_samples_update_estimate(self):
        self.assertEqual(self.model.estimate_duration(22, "advanced"), 12.22)
        for flag in ("cached", "retry", "cold"):
            self.assertFalse(self.model.observe(22, "advanced", None, 50, **{flag: True}))
        for invalid in (0, -1, float("inf"), float("nan")):
            self.assertFalse(self.model.observe(22, "advanced", {}, invalid))
        self.assertFalse(self.model.observe(0, "advanced", {}, 10))
        self.assertEqual(self.model.estimate_duration(22, "advanced"), 12.22)

    def test_bounded_learning_by_tier_and_kind(self):
        f = {"kind": "公式密集", "format": "pdf", "weight": 2}
        base = self.model.estimate_duration(11, "advanced", f)
        standard = self.model.estimate_duration(11, "standard", f)
        self.assertTrue(self.model.observe(11, "advanced", f, 99999))
        raised = self.model.estimate_duration(11, "advanced", f)
        self.assertAlmostEqual(raised, 1.25 * base, delta=0.01)
        self.assertEqual(self.model.estimate_duration(11, "standard", f), standard)
        self.assertEqual(self.model.estimate_duration(22, "advanced"), 12.22)
        for _ in range(20):
            self.model.observe(11, "advanced", f, 8)
        self.assertAlmostEqual(self.model.estimate_duration(11, "advanced", f), 8, delta=0.05)
        self.assertAlmostEqual(self.model.estimate_duration(22, "advanced", f), 16, delta=0.1)
