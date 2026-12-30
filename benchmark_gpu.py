"""Measure isolated Advanced inference on generated documents without using any HTTP service."""
import json
import re
import tempfile
import time
from pathlib import Path

from gpu_policy import Monitor
from gpu_worker import Worker, recipe
from zotero.qa_documents import make_documents


def documents(root):
    from reportlab.pdfgen.canvas import Canvas

    first, _ = make_documents(root)
    yield first, 2
    for case, length in enumerate((3, 5, 4, 6, 2), 1):
        path = root / f"case-{case}.pdf"
        pdf = Canvas(str(path), invariant=1, pagesize=(612, 792))
        for i in range(length):
            pdf.setFont("Helvetica-Bold", 21)
            pdf.drawString(60, 701, f"Experiment {case}: sensor {i+1}")
            pdf.setFont("Times-Roman", 14)
            pdf.drawString(60, 654, "The rotor speed was recorded at a constant load.")
            pdf.drawString(60, 630, f"Trial {case} used sample {i+1} to estimate the terminal voltage.")
            pdf.setFont("Times-Italic", 22)
            pdf.drawString(230, 560, f"y = {case+2}x + {i+1}")
            pdf.drawString(505, 560, f"({i+1})")
            pdf.setFont("Times-Roman", 14)
            pdf.drawString(60, 481, f"Table {i+1}. Measurements of current and power.")
            pdf.grid([100, 305, 510], [440, 400, 360, 320])
            for y, a, b in [(414, "Current (A)", "Power (W)"), (374, "2", "24"), (334, "3", "36")]:
                pdf.drawCentredString(202, y, a)
                pdf.drawCentredString(407, y, b)
            pdf.showPage()
        pdf.save()
        yield path, length


def run_case(root, label, samples, lanes, monitor):
    folder = root / label
    folder.mkdir()
    available = list(lanes)
    inflight = {}
    start = time.monotonic()
    count, low, peak = 0, float("inf"), 0
    while count < len(samples) or inflight:
        memory = monitor.sample({w.pid for w in lanes})
        low = min(low, memory["free_mib"] or 0)
        peak = max(peak, memory["worker_mib"] or 0)
        if low < 4096 or time.monotonic() - start > 240:
            raise RuntimeError("安全中止，空闲显存不足 4 GiB 或测试超时")
        while available and count < len(samples):
            worker = available.pop()
            output = folder / str(count)
            output.mkdir()
            worker.submit(count, samples[count][0], output, "advanced")
            inflight[count] = worker
            count += 1
        for worker in set(lanes):
            event = worker.poll()
            if event is None:
                continue
            key, pages, error, _ = event
            if error or pages != samples[key][1]:
                raise RuntimeError(error or "页数不符")
            available.append(inflight.pop(key))
        time.sleep(0.04)
    elapsed = time.monotonic() - start
    signatures = []
    for i, (_, pages) in enumerate(samples):
        dest = folder / str(i)
        md = (dest / "paper.md").read_text(encoding="utf-8")
        normalized = re.sub(r"[\s{}]", "", md)
        formulas = re.findall(r"\$\$(.*?)\$\$", normalized)
        images = re.findall(r"!\[.*?\]\((images/[^)]+)\)", md)
        assert all((dest / image).is_file() for image in images)
        assert len(json.loads((dest / "middle_json.json").read_bytes())["pages"]) == pages
        signatures.append([formulas, len(images), normalized.count("|2|24|"), normalized.count("|3|36|"),
                           normalized.count("rotorspeedwasrecorded")])
    result = dict(seconds=round(elapsed, 3), min_free_mib=low, worker_peak_mib=peak, signatures=signatures)
    print(label, elapsed, low, peak, flush=True)
    return result


def main():
    work = Path(__file__).resolve().parent / ".work"
    work.mkdir(exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="schedule-", dir=work))
    monitor = Monitor()
    report = dict(gpu=monitor.name, recipe=recipe(), runs={})
    print(root, flush=True)
    workers = []
    try:
        samples = list(documents(root))
        report["pages"] = sum(n for _, n in samples)
        if (monitor.sample()["free_mib"] or 0) < 15872:
            raise RuntimeError("空闲显存不足，请稍后重试")
        workers.append(Worker(1))
        runs = report["runs"]
        runs["warm1"] = run_case(root, "warm1", samples[:1], workers, monitor)
        for mode in ("serial", "shared", "dual", "dual2", "shared2", "serial2"):
            if mode == "dual":
                if (monitor.sample()["free_mib"] or 0) < 15872:
                    print("双实例启动余量不足，跳过", flush=True)
                    continue
                workers.append(Worker(2))
                runs["warm2"] = run_case(root, "warm2", samples[:1], workers[1:], monitor)
            if mode == "dual2" and len(workers) < 2:
                continue
            if mode == "shared2" and len(workers) == 2:
                workers.pop().close()
            lanes = workers * 2 if mode.startswith("shared") else workers
            runs[mode] = run_case(root, mode, samples, lanes, monitor)
    finally:
        for worker in workers:
            worker.close(force=True)
        report["after"] = monitor.sample()
        monitor.close()
        (root / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
