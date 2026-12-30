import struct
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from caj import CONVERTER, convert_caj


@unittest.skipUnless(CONVERTER.is_file(), "Run install-caj.ps1 for the Windows CAJ tests")
class CajTests(unittest.TestCase):
    def setUp(self):
        work = TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.source = Path(work.name) / "论文 1.caj"
        self.target = self.source.with_suffix(".pdf")

    def test_caj_preserves_page_content_and_never_overwrites(self):
        # One CAJ page containing a short vector line.
        body = (
            b"1 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 250] "
            b"/Resources << >> /Contents 3 0 R >>\nendobj\n"
            b"3 0 obj\n<< /Length 16 >>\nstream\n0 0 m 20 20 l S\nendstream\nendobj\n"
        )
        header = bytearray(0x120)
        header[:3] = b"CAJ"
        struct.pack_into("<II", header, 0x10, 1, 0x114)
        struct.pack_into("<III", header, 0x114, len(header), len(body), 1)
        self.source.write_bytes(header + body)
        convert_caj(self.source, self.target)
        pdf = self.target.read_bytes()
        self.assertTrue(pdf.startswith(b"%PDF-"))
        self.assertIn(b"0 0 m 20 20 l S", pdf)
        self.assertIn(b"/Count 1 ", pdf)
        with self.assertRaises(FileExistsError):
            convert_caj(self.source, self.target)
        self.assertEqual(self.target.read_bytes(), pdf)
        self.assertEqual(self.source.read_bytes(), header + body)

    def test_truncated_document_leaves_no_output(self):
        self.source.write_bytes(b"CAJ")
        with self.assertRaisesRegex(RuntimeError, "CAJ 转换失败"):
            convert_caj(self.source, self.target)
        self.assertFalse(self.target.exists())

    def test_missing_glyph_is_not_silently_accepted(self):
        self.source.touch()
        warning = subprocess.CompletedProcess([], 0, stderr="glyph(s) rendered with a visual substitute")
        with patch("caj.subprocess.run", return_value=warning):
            with self.assertRaisesRegex(RuntimeError, "字符缺失"):
                convert_caj(self.source, self.target)
        self.assertFalse(self.target.exists())
