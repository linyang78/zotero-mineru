"""Bounded PDF sampling and process-local estimates of warm inference time."""

import math
from itertools import islice
from pathlib import Path

from caj import convert_caj


def prepare_document(source: Path):
    """Run in the scheduler's single PDFium thread, ahead of GPU work."""
    import pypdfium2 as pdfium

    fmt = source.suffix.lower().lstrip(".")
    if fmt == "caj":
        target = source.with_suffix(".pdf")
        convert_caj(source, target)
        source = target
    with pdfium.PdfDocument(source) as pdf:
        pages = len(pdf)
        if not pages:
            raise ValueError("PDF 没有可识别的页面。")
        indices = sorted({0, pages // 4, pages // 2, 3 * pages // 4, pages - 1})
        chars, symbols, images = [], [], []
        scans = 0
        for index in indices:
            page = pdf[index]
            try:
                text = page.get_textpage()
                try:
                    count = min(text.count_chars(), 12000)
                    content = text.get_text_range(count=count) if count else ""
                finally:
                    text.close()
                chars.append(len("".join(content.split())))
                symbols.append(sum(content.count(c) for c in "=∫∑∏√±≤≥∂∇≈≠∞∈"))
                objects = page.get_objects(filter=[pdfium.raw.FPDF_PAGEOBJ_IMAGE])
                images.append(sum(1 for _ in islice(objects, 12)))
                scans += int(chars[-1] < 80 and images[-1] > 0)
            finally:
                page.close()

    samples = len(indices)
    density, math_count, figures = (sum(items) / samples for items in (chars, symbols, images))
    formulas = max(symbols) >= 18 or math_count >= 8
    long_document = pages >= 35
    heavy = (long_document or formulas or min(chars) < 80 or max(images) >= 10
             or source.stat().st_size >= 32 * 1024**2)
    kind = ("扫描" if scans else "公式密集" if formulas else "长文档" if long_document
            else "图文" if max(images) else "普通")
    # These weights seed the estimate only. Keep the light, one-equation fixture near 1.
    weight = (1 + min(0.7, max(0, density - 500) / 5000)
              + min(1.2, max(0, math_count - 1) * 0.09) + min(0.8, figures * 0.1)
              + scans / samples)
    basis = (f"{fmt.upper()} · 抽样 {samples} 页 · 页均 {density:.0f} 字、"
             f"{math_count:.1f} 个数学符号、{figures:.1f} 图")
    if scans:
        basis += f" · 疑似扫描 {scans} 页"
    features = dict(kind=kind, format=fmt, weight=round(weight, 3), basis=basis,
                    sampled_pages=samples, chars_per_page=round(density),
                    math_per_page=round(math_count, 1), images_per_page=round(figures, 1),
                    scan_pages=scans)
    return source, pages, heavy, features


class CostModel:
    """Estimate GPU work only. CAJ conversion and queueing precede this interval."""

    def __init__(self):
        self._rates = {}

    @staticmethod
    def _key(tier, features):
        return tier, features.get("kind", "普通"), features.get("format", "pdf")

    def _rate(self, key):
        # Initial prior: 22 synthetic pages; Standard ratios from two paired local runs.
        rate = 12.22 / 22
        if key[0] == "standard":
            rate *= 33.47 / 24.08 if key[1] == "公式密集" else 8.45 / 13.66
        return self._rates.get(key, rate)

    def estimate_duration(self, pages, tier, features=None):
        features = features or {}
        rate = self._rate(self._key(tier, features))
        return round(rate * pages * features.get("weight", 1), 2)

    def observe(self, pages, tier, features, seconds, *, cold=False, retry=False, cached=False):
        """Accept successful warm runs; limit the impact of contention on each update."""
        if cold or retry or cached or pages <= 0 or not math.isfinite(seconds) or seconds <= 0:
            return False
        features = features or {}
        key = self._key(tier, features)
        units = pages * features.get("weight", 1)
        previous = self._rate(key)
        sample = min(previous * 2, max(previous / 2, seconds / units))
        self._rates[key] = 0.75 * previous + 0.25 * sample
        return True
