"""Synthetic page-range requests. Both recognizers are local test doubles."""
import hashlib
import io
import sqlite3
import struct
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import pypdfium2 as pdfium
from fastapi.testclient import TestClient

import caj
import cloud
from engine import Jobs
from review_pages import submit_pages
from server import create_app
from tests.local_jobs import FakeMonitor, LocalWorker


def synthetic_pdf(rotation=0):
    stream = io.BytesIO()
    with pdfium.PdfDocument.new() as doc:
        for i in range(3):
            with closing(doc.new_page(96+i, 120)) as page:
                page.set_rotation(rotation)
                with closing(pdfium.PdfBitmap.new_native(24,30,pdfium.raw.FPDFBitmap_BGR)) as bitmap:
                    bitmap.fill_rect((40*i, 80, 120, 255), 0, 0, 24, 30)
                    bitmap.fill_rect((0, 255, 0, 255), 0, 15, 24, 15)
                    image = pdfium.PdfImage.new(doc)
                    image.set_bitmap(bitmap)
                    image.set_matrix(pdfium.PdfMatrix().scale(96+i, 120))
                    page.insert_obj(image)
                    page.gen_content()
        doc.new_attachment("private.txt").set_data(b"private attachment contents")
        doc.save(stream)
    return stream.getvalue().replace(b"/Creator(PDFium)", b"/Author(SECRET!)")


class ReviewPages(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.source = self.root / "合成 文档.pdf"
        self.original = synthetic_pdf()
        self.source.write_bytes(self.original)
        self.digest = hashlib.sha256(self.original).hexdigest()
        self.enterContext(patch("cloud.KEY", self.root/"synthetic.dpapi"))
        cloud.KEY.touch()
        self.remote = self.enterContext(patch("cloud.recognize_cloud", side_effect=self.cloud_parse))
        self.local = self.enterContext(patch("engine.recognize", side_effect=self.local_parse))
        self.jobs = self.open_jobs()
        self.addCleanup(self.assert_clean)

    def open_jobs(self):
        jobs = Jobs(self.root / "outputs", config_path=self.root / "scheduler.json",
                    monitor=FakeMonitor(), worker_factory=LocalWorker)
        self.addCleanup(jobs.shutdown)
        return jobs

    def local_parse(self, source, dest, tier):
        self.vector = source.read_bytes()
        for name in ("paper.md", "middle_json.json", "structured_content.json"):
            (dest/name).write_text("test")
        return 1

    def cloud_parse(self, pdf, pages, dest, progress, **options):
        self.sent = pdf.read_bytes()
        (dest/"paper.md").write_text("test")
        (dest/"cloud.json").write_text("{}")

    def assert_clean(self):
        self.assertTrue(self.jobs.wait(5))
        self.assertEqual(self.source.read_bytes(), self.original)
        for pattern in (".review-*", ".pending-*", ".queued/*.pdf"):
            self.assertFalse(list(self.jobs.output.glob(pattern)))

    def submit(self, first=2, last=2, provider="local"):
        return submit_pages(self.jobs, self.source, first, last, provider, self.digest)

    def test_local_page_is_preserved_and_temporary_path_is_not_saved(self):
        first = self.submit()
        self.assertTrue(self.jobs.wait(5))
        with pdfium.PdfDocument(self.vector) as pdf, closing(pdf[0]) as page:
            self.assertEqual(len(pdf), 1)
            self.assertEqual(page.get_size(), (97,120))
            image, = page.get_objects()
            self.assertEqual(image.get_px_size(), (24,30))
        self.assertEqual(first["page_range"], [2,2])
        self.assertFalse(first["path"])
        hit = self.submit()
        self.assertTrue(hit["cached"])
        self.assertEqual(hit["id"], first["id"])
        self.assertEqual(self.jobs.history()[0]["page_range"], [2,2])
        original = self.root / "existing.pdf"
        original.write_bytes(self.vector)
        self.assertTrue(self.jobs.submit(original)["cached"])
        self.assertEqual(self.submit()["path"], str(original))
        self.local.assert_called_once()
        self.remote.assert_not_called()

    def test_cloud_sends_only_authorized_pixels_and_preserves_color_and_orientation(self):
        with pdfium.PdfDocument(self.original) as pdf:
            self.assertEqual(pdf.count_attachments(),1)
            self.assertEqual(pdf.get_metadata_value("Author"), "SECRET!")
        api = create_app(self.jobs, "test", "synthetic")
        with TestClient(api, base_url="http://localhost") as client:
            payload = dict(path=str(self.source), start=2, end=3, provider="cloud", source_hash=self.digest)
            self.assertEqual(client.post("/pages",json=payload).status_code,401)
            client.headers["Authorization"] = "Bearer test"
            self.assertEqual(client.post("/pages",json=payload).status_code,400)
            self.remote.assert_not_called()
            payload["confirm_cloud"] = True
            submitted = client.post("/pages",json=payload).json()
            self.assertEqual(submitted["page_range"], [2,3])
            self.assertTrue(self.jobs.wait(5))
            self.assertEqual(self.jobs.lookup(submitted["id"])["status"],"done")
            self.assertTrue(client.post("/pages",json=payload).json()["cached"])
        self.local.assert_not_called()
        self.remote.assert_called_once()
        with pdfium.PdfDocument(self.sent) as pdf:
            self.assertEqual((len(pdf), pdf.count_attachments()), (2,0))
            self.assertFalse(any(pdf.get_metadata_dict().values()))
            for i in (0,1):
                with closing(pdf[i]) as page, closing(page.render(rev_byteorder=True)) as bitmap:
                    self.assertEqual(page.get_size(), (97+i,120))
                    image, = page.get_objects()
                    self.assertGreater(image.get_px_size()[0], 400)
                    self.assertEqual(tuple(bitmap.buffer[:3]), (40*(i+1),80,120))
                    self.assertEqual(tuple(bitmap.buffer[-3:]), (0,255,0))

    def test_rejected_requests_leave_no_job_or_temporary_file(self):
        for first,last,provider in [(0,1,"local"),(True,1,"local"),(3,2,"cloud"),(2,4,"local"),
                                    (1,201,"cloud"),(1,1,"auto")]:
            with self.assertRaises(ValueError):
                self.submit(first,last,provider)
        with patch("cloud.MAX_PDF",64), self.assertRaisesRegex(ValueError,"200 MB"):
            self.submit(provider="cloud")
        self.digest = "0"*64
        with self.assertRaisesRegex(ValueError,"变化"):
            self.submit(provider="cloud")
        self.assertFalse(self.jobs.history())
        self.remote.assert_not_called()
        self.local.assert_not_called()

    def test_region_request_contains_only_selected_pixels_and_reuses_cache(self):
        payload = dict(path=str(self.source), start=2, end=2, provider="local", source_hash=self.digest,
                       region=[.11, .1, .89, .39])
        with TestClient(create_app(self.jobs,"test","synthetic"), base_url="http://localhost") as client:
            self.assertEqual(client.post("/pages",json=payload).status_code,401)
            client.headers["Authorization"] = "Bearer test"
            request = client.post("/pages",json=payload)
            self.assertEqual(request.status_code, 200)
            state = request.json()
            self.assertTrue(self.jobs.wait(5))
            self.assertEqual((state["page_range"],state["provider"],state["path"]), ([2,2],"local",""))
            hit = client.post("/pages",json=payload).json()
            self.assertEqual((state["id"],True),(hit["id"],hit["cached"]))
        with pdfium.PdfDocument(self.vector) as pdf, closing(pdf[0]) as page:
            self.assertEqual((len(pdf),pdf.count_attachments()), (1,0))
            self.assertFalse(any(pdf.get_metadata_dict().values()))
            image, = page.get_objects()
            width, height = image.get_px_size()
            self.assertTrue(628 <= width <= 631 and 288 <= height <= 291)
            with closing(page.render(rev_byteorder=True)) as bitmap:
                self.assertEqual(bytes(bitmap.buffer), bytes((40,80,120)) * (bitmap.width*bitmap.height))
        self.local.assert_called_once()
        self.remote.assert_not_called()

    def test_rotated_region_uses_visible_top_left_coordinates(self):
        self.original = synthetic_pdf(90)
        self.source.write_bytes(self.original)
        self.digest = hashlib.sha256(self.original).hexdigest()
        jobs = []
        for region, color in (([.1,.1,.4,.9], (0,255,0)), ([.6,.1,.9,.9], (40,80,120))):
            state = submit_pages(self.jobs,self.source,2,2,"local",self.digest,region=region)
            self.assertTrue(self.jobs.wait(5))
            jobs.append(state["id"])
            with pdfium.PdfDocument(self.vector) as pdf, closing(pdf[0]) as page:
                with closing(page.render(rev_byteorder=True)) as bitmap:
                    self.assertEqual(bytes(bitmap.buffer), bytes(color) * (bitmap.width*bitmap.height))
        self.assertNotEqual(*jobs)
        self.remote.assert_not_called()

    def test_region_never_falls_back_to_full_page_or_cloud(self):
        payload = dict(path=str(self.source), start=1, end=1, provider="local", source_hash=self.digest,
                       region=[0,0,1,1])
        with TestClient(create_app(self.jobs,"test","synthetic"), base_url="http://localhost",
                        headers={"Authorization":"Bearer test"}) as client:
            for region in (None,[], [0,0,1], [0,0,1,1,1], [-.1,0,1,1], [0,0,1.01,1],
                           [.5,.7,.5,.8], [0,.9,1,.1], [0,0,.001,1], [False,0,1,1], [0,"0",1,1]):
                with self.subTest(region=region):
                    response = client.post("/pages",json=dict(payload,region=region))
                    self.assertIn(response.status_code, (400,422))
            for changes in (dict(end=2), dict(provider="cloud",confirm_cloud=True)):
                self.assertEqual(client.post("/pages",json=dict(payload,**changes)).status_code,400)
            with patch.object(self.jobs.scheduler,"cloud_only",True):
                self.assertEqual(client.post("/pages",json=payload).status_code,400)
        for bad in (float("nan"),float("inf"),float("-inf")):
            with self.assertRaises(ValueError):
                submit_pages(self.jobs,self.source,1,1,"local",self.digest,region=[0,0,bad,1])
        self.assertFalse(self.jobs.history())
        self.local.assert_not_called()
        self.remote.assert_not_called()

    def test_snapshot_is_removed_if_journal_write_fails(self):
        with patch.object(self.jobs.store, "save", side_effect=sqlite3.OperationalError):
            with self.assertRaisesRegex(OSError, "任务记录"):
                self.submit()
        self.assertFalse(self.jobs.history())
        self.local.assert_not_called()

    def test_local_range_can_be_cancelled_or_resumed_without_the_temporary_folder(self):
        self.jobs.scheduler.control("pause",{})
        cancelled = self.submit(1,1)
        self.jobs.cancel(cancelled["id"])
        self.assertTrue(self.jobs.wait(5))
        saved = self.submit()
        self.assertFalse(list(self.jobs.output.glob(".review-*")))
        self.jobs.shutdown()
        self.jobs = self.open_jobs()
        self.assertTrue(self.jobs.wait(5))
        self.assertTrue(self.jobs.lookup(cancelled["id"])["cancelled"])
        result = self.jobs.lookup(saved["id"])
        self.assertEqual((result["status"],result["page_range"]), ("done",[2,2]))
        self.local.assert_called_once()

    @unittest.skipUnless(caj.CONVERTER.is_file(), "Requires the optional CAJ converter")
    def test_real_caj_conversion_stays_private(self):
        body = (b"1 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 250] "
                b"/Resources << >> /Contents 3 0 R >>\nendobj\n"
                b"3 0 obj\n<< /Length 16 >>\nstream\n0 0 m 20 20 l S\nendstream\nendobj\n")
        header = bytearray(0x120)
        header[:3] = b"CAJ"
        struct.pack_into("<II",header,0x10,1,0x114)
        struct.pack_into("<III",header,0x114,len(header),len(body),1)
        self.source = self.source.with_suffix(".caj")
        self.original = bytes(header)+body
        self.source.write_bytes(self.original)
        self.digest = hashlib.sha256(self.original).hexdigest()
        self.submit(1,1,"cloud")
        self.assertTrue(self.jobs.wait(5))
        with pdfium.PdfDocument(self.sent) as pdf:
            self.assertEqual(pdf.get_page_size(0), (100,250))
            self.assertEqual(len(pdf), 1)
        self.remote.assert_called_once()
