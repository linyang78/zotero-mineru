"""Local CAJ conversion for the Windows worker."""

import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory


CONVERTER = Path(__file__).resolve().parent / ".local" / "caj2pdf" / "caj2pdf.exe"


def convert_caj(source: Path, target: Path) -> None:
    """Convert to a new PDF, leaving the original and existing output untouched."""
    if target.exists():
        raise FileExistsError(target)
    if not CONVERTER.is_file():
        raise RuntimeError("请在项目目录运行 install-caj.ps1 安装 CAJ 转换器。")
    with TemporaryDirectory(dir=target.parent) as work:
        pdf = Path(work) / "paper.pdf"
        result = subprocess.run(
            [CONVERTER, source.resolve(strict=True), "-o", pdf],
            capture_output=True, encoding="utf-8", errors="replace", timeout=300,
        )
        if result.returncode or "visual substitute" in result.stderr:
            raise RuntimeError(f"CAJ 转换失败或有字符缺失，请从原阅读器导出 PDF。{result.stderr.strip()}")
        pdf.rename(target)
