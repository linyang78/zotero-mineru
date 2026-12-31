"""Build an isolated PDF for a confirmed one-based, inclusive page range."""
import hashlib
import math
import mmap
import re
import tempfile
import zlib
from contextlib import closing
from pathlib import Path

import pypdfium2 as pdfium

import caj
import cloud
from engine import MAX_BYTES


def _region_crop(w, h, region):
    left, top, right, bottom = region
    scale = min(600/72, 4096/max(w*(right-left), h*(bottom-top)))
    # PDFium applies page rotation first. Round all four edges into the selected box.
    width, height = math.ceil(w*scale), math.ceil(h*scale)
    x, y = math.ceil(width*left), math.ceil(height*top)
    x2, y2 = math.floor(width*right), math.floor(height*bottom)
    if min(x2-x, y2-y) < 32:
        raise ValueError("公式区域过小，请扩大选区。")
    # pypdfium2 rounds crop margins up, in left, bottom, right, top order.
    crop = tuple(max(0, px-.5)/scale for px in (x, height-y2, width-x2, y))
    return scale, crop


def _raster_pdf(source, pages, path, region=None):
    # Stream one bitmap at a time. The new file contains only visible pixels, no source PDF objects.
    with path.open("xb") as out:
        out.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets = []

        def obj(fields, data=None):
            offsets.append(out.tell())
            out.write(f"{len(offsets)} 0 obj\n<< {fields}".encode("ascii"))
            if data is None:
                out.write(b" >>")
            else:
                out.write(f" /Length {len(data)} >>\nstream\n".encode("ascii"))
                out.write(data)
                out.write(b"\nendstream")
            out.write(b"\nendobj\n")

        obj("/Type /Catalog /Pages 2 0 R")
        kids = " ".join(f"{3 + 3*i} 0 R" for i in range(len(pages)))
        obj(f"/Type /Pages /Count {len(pages)} /Kids [{kids}]")
        for index in pages:
            with closing(source[index]) as page:
                w, h = page.get_size()
                if not (1 <= w <= 14400 and 1 <= h <= 14400):
                    raise ValueError("页面尺寸异常，无法安全渲染。")
                scale, crop = (_region_crop(w,h,region) if region is not None
                               else (min(300/72, 4096/max(w,h)), (0,0,0,0)))
                with closing(page.render(scale=scale, crop=crop, draw_annots=False, may_draw_forms=False, rev_byteorder=True)) as bmp:
                    if bmp.mode != "RGB" or bmp.stride != bmp.width*3:
                        raise ValueError("页面像素格式异常。")
                    if region is not None:
                        # Preserve the selected pixels at MinerU's default 200 dpi input scale.
                        w, h = bmp.width*72/200, bmp.height*72/200
                    image = len(offsets) + 2
                    obj(f"/Type /Page /Parent 2 0 R /MediaBox [0 0 {w:.5f} {h:.5f}] "
                        f"/Resources << /XObject << /Im {image} 0 R >> >> /Contents {image+1} 0 R")
                    obj(f"/Type /XObject /Subtype /Image /Width {bmp.width} /Height {bmp.height} "
                        "/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode", zlib.compress(bmp.buffer))
                    obj("", f"q {w:.5f} 0 0 {h:.5f} 0 0 cm /Im Do Q".encode("ascii"))
            if out.tell() > cloud.MAX_PDF:
                raise ValueError("选中页渲染后超过 200 MB，请缩小范围。")
        xref = out.tell()
        count = len(offsets)+1
        out.write(f"xref\n0 {count}\n0000000000 65535 f \n".encode("ascii"))
        for offset in offsets:
            out.write(f"{offset:010d} 00000 n \n".encode("ascii"))
        out.write(f"trailer\n<< /Root 1 0 R /Size {count} >>\nstartxref\n{xref}\n%%EOF\n".encode("ascii"))


def _local_pdf(source, pages, path):
    with pdfium.PdfDocument.new() as part:
        part.import_pages(source, pages=list(pages))
        part.save(path)
    # PDFium adds a fresh timestamp and trailer ID on save. Keep xref byte offsets unchanged.
    with path.open("r+b") as out, mmap.mmap(out.fileno(), 0) as data:
        for pattern in (rb"3 0 obj\s*<<(/CreationDate\(D:[^)]{14,30}\))/Creator\(PDFium\)",
                        rb"(/ID\[<[A-F0-9]{32}><[A-F0-9]{32}>\])>>\s*startxref\s+\d+\s*%%EOF\s*\Z"):
            match = re.search(pattern, data)
            if match:
                start, end = match.span(1)
                data[start:end] = b" " * (end-start)


def _extract(path, start, end, provider, source_hash, target, region=None):
    size = path.stat().st_size
    if not 0 < size <= MAX_BYTES:
        raise ValueError("源文件为空或超过 512 MiB。")
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    if len(data) != size or hashlib.sha256(data).hexdigest() != source_hash.lower():
        raise ValueError("源文件已变化，请重新确认页码。")
    if path.suffix.lower() == ".caj":
        source = target.with_name("input.caj")
        source.write_bytes(data)
        data = source.with_suffix(".pdf")
        try:
            caj.convert_caj(source, data)
        except RuntimeError:
            raise ValueError("CAJ 转换失败，请检查转换器和源文件。") from None
    try:
        with pdfium.PdfDocument(data) as pdf:
            if end > len(pdf):
                raise ValueError("页码超出原文范围。")
            pages = range(start-1, end)
            if provider == "cloud" or region is not None:
                _raster_pdf(pdf, pages, target, region)
            else:
                _local_pdf(pdf, pages, target)
        with pdfium.PdfDocument(target) as result:
            if len(result) != len(pages):
                raise ValueError("截取页数不匹配。")
    except pdfium.PdfiumError:
        raise ValueError("无法读取或截取选中页。") from None


def submit_pages(jobs, path, start, end, provider, source_hash, *, region=None):
    if not path.is_absolute() or path.drive.startswith("\\") or path.suffix.lower() not in (".pdf", ".caj") or not path.is_file():
        raise ValueError("请选择本机 PDF 或 CAJ。")
    if provider not in ("local", "cloud") or not isinstance(source_hash, str) or not re.fullmatch("[a-fA-F0-9]{64}", source_hash):
        raise ValueError("解析方式或源文件摘要无效。")
    if type(start) is not int or type(end) is not int or not 1 <= start <= end:
        raise ValueError("请选择有效的起止页码。")
    if region is not None:
        if provider != "local" or jobs.scheduler.cloud_only or start != end:
            raise ValueError("公式区域仅支持单页本地 GPU 识别。")
        if (not isinstance(region, (list,tuple)) or len(region) != 4
                or not all(type(n) in (int,float) and 0 <= n <= 1 for n in region)
                or region[0] >= region[2] or region[1] >= region[3]):
            raise ValueError("请选择有效的公式区域。")
    if provider == "cloud" and end-start+1 > 200:
        raise ValueError("官方云端每次最多选择 200 页。")
    with tempfile.TemporaryDirectory(dir=jobs.output, prefix=".review-") as folder:
        target = Path(folder) / f"pages-{start}-{end}.pdf"
        jobs.scheduler.cpu.submit(_extract, path, start, end, provider, source_hash, target, region).result()
        if provider == "cloud" and target.stat().st_size > cloud.MAX_PDF:
            raise ValueError("选中页渲染后超过 200 MB，请缩小范围。")
        return jobs.submit(target, priority="interactive", provider=provider, page_range=(start,end))
