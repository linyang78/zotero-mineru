"""Agentero 0.22 self-hosted MinerU transport using the shared local worker."""

import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile

from engine import MAX_BYTES


def _bundle(markdown: Path):
    folder = markdown.parent
    images = (folder / "images").glob("*")
    assets = (p for p in images if p.suffix.lower() in {
        ".webp", ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tiff", ".svg"
    })
    data = tempfile.TemporaryFile()
    try:
        with ZipFile(data, "w", ZIP_DEFLATED, compresslevel=1) as archive:
            metadata = ([folder / "layout.json", folder / "content_list.json"]
                        if (folder / "cloud.json").is_file() else [folder / "middle_json.json"])
            for file in [markdown, *metadata, *assets]:
                if not file.is_file() or not file.resolve().is_relative_to(folder.resolve()):
                    raise HTTPException(409, "结果缺失或包含指向外部的链接")
                name = "markdown.md" if file == markdown else file.relative_to(folder)
                archive.write(file, name)
        data.seek(0)
        return StreamingResponse(
            iter(lambda: data.read(1024**2), b""), media_type="application/zip",
            background=BackgroundTask(data.close),
        )
    except Exception:
        data.close()
        raise


def create_router(submit_pdf, lookup, submission) -> APIRouter:
    """Mount under /agentero with the same Bearer check as the local job API."""
    router = APIRouter()

    @router.get("/health")
    def health():
        # Agentero negotiates the multipart transport when /v1/health is absent.
        return {"status": "ok", "version": "mineru-local-bridge"}

    def enqueue(pdf):
        try:
            if b"%PDF-" not in pdf.read(1024):
                raise HTTPException(415, "需要 PDF 文件")
            pdf.seek(0)
            return {"task_id": submit_pdf(pdf)["id"]}
        except (ValueError, OSError):
            raise HTTPException(400, "无法读取或暂存上传的 PDF。") from None

    @router.post("/tasks", dependencies=[Depends(submission)])
    async def upload(request: Request):
        length = request.headers.get("content-length", "")
        if not length.isdecimal():
            raise HTTPException(411, "需要 Content-Length")
        if int(length) > MAX_BYTES + 65536:
            raise HTTPException(413, "PDF 超过 512 MiB")
        async with request.form(max_files=1, max_fields=16) as form:
            pdf = form.get("files")
            if not isinstance(pdf, UploadFile):
                raise HTTPException(400, "需要 files 字段")
            if pdf.size is None or pdf.size > MAX_BYTES:
                raise HTTPException(413, "PDF 超过 512 MiB")
            return await run_in_threadpool(enqueue, pdf.file)

    @router.get("/tasks/{job_id}")
    def status(job_id: str):
        try:
            job = lookup(job_id)
        except KeyError:
            return JSONResponse({"status": "failed", "error": "任务不存在，请重新提交"}, 404)
        state = {"queued": "pending", "running": "processing", "done": "completed", "error": "failed"}
        return {"status": state[job["status"]], "error": job.get("error")}

    @router.get("/tasks/{job_id}/result")
    def result(job_id: str):
        try:
            job = lookup(job_id)
        except KeyError:
            raise HTTPException(404, "任务不存在") from None
        if job["status"] != "done":
            raise HTTPException(409, "任务尚未成功完成")
        return _bundle(Path(job["markdown"]))

    return router
