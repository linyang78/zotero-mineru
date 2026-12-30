"""Deterministic, synthetic documents for the isolated Zotero GPU test."""

import struct
from pathlib import Path

from PIL import Image, ImageDraw
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas


def make_documents(folder: Path) -> tuple[Path, Path]:
    pdf = folder / "合成 电机.pdf"
    caj = folder / "合成 传感器.caj"
    with pdf.open("xb") as output:
        page = Canvas(output, pagesize=(612, 792), invariant=1)
        page.setTitle("Synthetic Motor Test")
        page.setSubject("MinerU Local 1.1.1 integration test")
        page.setFont("Helvetica-Bold", 24)
        page.drawString(65, 705, "Synthetic Motor Test")
        page.setFont("Times-Roman", 15)
        page.drawString(65, 650, "The blue rotor completed seven cycles.")
        page.drawString(65, 625, "The model predicts the position of the rotor at time t.")
        page.setFont("Times-Italic", 23)
        page.drawString(240, 555, "s = 2t")
        page.setFont("Times-Roman", 14)
        page.drawString(292, 565, "2")
        page.drawString(525, 555, "(1)")

        chart = Image.new("RGB", (800, 400), "white")
        pen = ImageDraw.Draw(chart)
        pen.line([(24, 14), (24, 380), (780, 380)], fill="black", width=5)
        for i in range(7):
            x = 55 + i * 104
            pen.rectangle((x, 378 - 7 * (i + 1) ** 2, x + 68, 377), fill="#205DA5")
        page.drawImage(ImageReader(chart), 106, 278, width=400, height=200)
        page.drawCentredString(306, 250, "Figure 1. Rotor position over seven cycles.")
        page.showPage()

        page.setFont("Helvetica-Bold", 24)
        page.drawString(65, 705, "Power Measurements")
        page.setFont("Times-Roman", 15)
        page.drawString(65, 650, "The copper winding stayed cool.")
        page.drawString(65, 625, "Table 1. Power at a constant voltage of twelve volts.")
        page.grid([110, 306, 502], [568, 526, 484, 442])
        for y, current, power in [(540, "Current (A)", "Power (W)"), (498, "2", "24"), (456, "3", "36")]:
            page.drawCentredString(208, y, current)
            page.drawCentredString(404, y, power)
        page.save()

    # Classic CAJ stores page and content objects behind a little-endian header.
    stream = (
        b"% MinerU Local 1.1.1 integration test\n"
        b"BT /F1 24 Tf 65 705 Td (Synthetic Sensor Test) Tj ET\n"
        b"BT /F1 15 Tf 65 650 Td (The amber sensor recorded nine pulses.) Tj ET\n"
        b"BT /F1 15 Tf 65 625 Td (The calibration curve is linear.) Tj ET\n"
        b"BT /F1 23 Tf 250 555 Td (y = 3x + 2) Tj ET\n"
        b"BT /F1 14 Tf 525 555 Td (\\(1\\)) Tj ET\n"
    )
    body = (
        b"1 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        b"/Resources << /Font << /F1 4 0 R >> >> /Contents 3 0 R >>\nendobj\n"
        b"3 0 obj\n<< /Length %d >>\nstream\n%s"
        b"endstream\nendobj\n4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
    ) % (len(stream), stream)
    header = bytearray(0x120)
    header[:3] = b"CAJ"
    struct.pack_into("<II", header, 0x10, 1, 0x114)
    struct.pack_into("<III", header, 0x114, len(header), len(body), 1)
    with caj.open("xb") as output:
        output.write(header + body)
    return pdf, caj
