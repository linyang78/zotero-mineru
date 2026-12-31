import asyncio
import secrets
import socket
from collections import Counter
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from time import monotonic
from typing import Literal
from uuid import uuid4

import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictFloat
from starlette.middleware.trustedhost import TrustedHostMiddleware

import caj
import cloud
from agentero.bridge import create_router
from engine import Jobs, ROOT, TOKEN, Tier, Priority
from review_pages import submit_pages
from semantic import semantic_search
from status import identity, service_build

BUILD = service_build()
HEARTBEAT_TTL = 90
IDLE_CHECK_SECONDS = 5


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: Path
    tier: Tier = "advanced"
    priority: Priority = "normal"
    provider: Literal["local", "cloud"] = "local"


class PageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: Path
    source_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    start: int = Field(strict=True, ge=1)
    end: int = Field(strict=True, ge=1)
    provider: Literal["local", "cloud"]
    confirm_cloud: bool = Field(default=False, strict=True)
    region: list[StrictFloat] | None = None


class SemanticRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    query: str
    passages: list[str]


class Control(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    action: Literal["pause", "resume", "release", "configure", "calibrate", "cancel_calibration", "prewarm"]
    simulation_link: bool | None = None
    adaptive_idle: bool | None = None
    strategy: Literal["balanced", "fast", "low", "simulation"] | None = None
    idle_seconds: int | None = None
    secondary_idle_seconds: int | None = None
    max_workers: int | None = None
    reserve_mib: int | None = None
    service_idle_seconds: int | None = None


class Retry(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    confirm_cloud: bool = False
    poll_only: bool = False
    candidate_only: bool = False
    path: str | None = None


class Heartbeat(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    client_id: str = Field(pattern=r"^[a-zA-Z0-9_.-]{1,64}$")
    active: bool = True


def create_app(jobs, token, gpu, *, install_id=None):
    clients = {}
    last_active = monotonic()

    def count_clients():
        now = monotonic()
        for key in [key for key, expires in clients.items() if expires <= now]:
            del clients[key]
        return len(clients)

    def request_exit():
        jobs.stopping = True
        app.state.server.should_exit = True

    def calibrating():
        return jobs.scheduler.calibration == "running"

    def gpu_busy():
        return calibrating() or jobs.scheduler.prewarm in ("queued", "running")

    async def check_idle():
        nonlocal last_active
        while True:
            await asyncio.sleep(IDLE_CHECK_SECONDS)
            with jobs.lock:
                limit = jobs.scheduler.settings.get("service_idle_seconds", 0)
                if not limit or count_clients() or gpu_busy() or any(counts().values()):
                    last_active = monotonic()
                elif not jobs.stopping and monotonic() - last_active >= limit:
                    request_exit()
                    return

    @asynccontextmanager
    async def lifespan(app):
        try:
            async with asyncio.TaskGroup() as tasks:
                watcher = tasks.create_task(check_idle())
                try:
                    yield
                finally:
                    watcher.cancel()
        finally:
            jobs.shutdown()

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    started = datetime.now().astimezone().isoformat(timespec="seconds")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    def auth(authorization: str = Header(default="")):
        nonlocal last_active
        if not secrets.compare_digest(authorization.encode(), ("Bearer " + token).encode()):
            raise HTTPException(401, "需要本机访问令牌")
        with jobs.lock:
            last_active = monotonic()

    def submission():
        # Account for multipart reads and hashing before there is a job ID.
        with jobs.lock:
            if jobs.stopping:
                raise HTTPException(503, "服务正在停止，暂不接受新任务。")
            if calibrating():
                raise HTTPException(409, "请等待 GPU 校准结束。")
            jobs.preparing += 1
        try:
            yield
        finally:
            with jobs.lock:
                jobs.preparing -= 1

    def counts():
        states = Counter(job["status"] for job in jobs.jobs.values())
        return dict(preparing=jobs.preparing, queued=states["queued"], running=states["running"])

    @app.get("/health")
    def health(response: Response):
        response.headers["Cache-Control"] = "no-store"
        with jobs.lock:
            queue = counts()
            remote = Counter(job["status"] for job in jobs.jobs.values() if job.get("provider") == "cloud")
            light = jobs.scheduler.cloud_only
            return {"status": "stopping" if jobs.stopping else "ok", "gpu": "Cloud only" if light else gpu,
                    "engine": "cloud" if light else "lmdeploy", "edition": "cloud" if light else "local",
                    "caj": caj.CONVERTER.is_file(),
                    "api_version": 1, "install_id": install_id, "clients": count_clients(),
                    "service_idle_seconds": jobs.scheduler.settings.get("service_idle_seconds", 0),
                    "heartbeat_ttl": HEARTBEAT_TTL,
                    "cloud": {"configured": cloud.configured(), "model": "vlm", "token_setup": True,
                              "queued": remote["queued"], "running": remote["running"]},
                    "build": BUILD, "started_at": started, "queue": queue,
                    "idle": not jobs.stopping and not gpu_busy() and not any(queue.values()),
                    "scheduler": jobs.scheduler.status()}

    @app.post("/heartbeat", dependencies=[Depends(auth)])
    def heartbeat(beat: Heartbeat):
        with jobs.lock:
            if jobs.stopping:
                raise HTTPException(503, "服务正在停止，暂不接受客户端。")
            if beat.active:
                clients[beat.client_id] = monotonic() + HEARTBEAT_TTL
            else:
                clients.pop(beat.client_id, None)
            return {"status": "ok", "clients": count_clients(), "heartbeat_ttl": HEARTBEAT_TTL}

    @app.post("/settings/cloud-token", dependencies=[Depends(auth)])
    async def set_cloud_token(request: Request):
        # Keep the secret out of validation errors, query strings and responses.
        length = request.headers.get("content-length", "")
        if (not length.isdecimal() or not 0 < int(length) <= 8200
                or request.headers.get("content-type", "").split(";")[0] != "text/plain"):
            raise HTTPException(400, "请提供有效的官方 API Token。")
        try:
            value = (await request.body()).decode("ascii")
            cloud.save_token(value)
        except (ValueError, OSError):
            raise HTTPException(400, "保存失败。请检查 Token 格式与当前 Windows 账户。") from None
        return {"configured": True}

    @app.post("/semantic", dependencies=[Depends(auth), Depends(submission)])
    async def semantic(request: Request, response: Response):
        # Avoid reflecting passages in validation errors or storing them in the job journal.
        length = request.headers.get("content-length", "")
        if (not length.isdecimal() or not 0 < int(length) <= 2 * 1024**2
                or request.headers.get("content-type", "").split(";")[0] != "application/json"):
            raise HTTPException(400, "Invalid semantic search request.")
        try:
            data = SemanticRequest.model_validate_json(await request.body())
            scores = await asyncio.to_thread(semantic_search, data.query, data.passages)
        except ValueError:
            raise HTTPException(400, "Invalid semantic search input.") from None
        except RuntimeError:
            raise HTTPException(503, "Check the local E5 model and CPU dependencies.") from None
        response.headers["Cache-Control"] = "no-store"
        return {"scores": scores}

    @app.post("/control", dependencies=[Depends(auth)])
    def control(command: Control, response: Response):
        options = command.model_dump(exclude={"action"}, exclude_none=True)
        if (command.action == "configure") != bool(options):
            raise HTTPException(400, "仅 configure 需要提供调度设置。")
        try:
            jobs.scheduler.control(command.action, options)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(500, "无法保存调度设置。") from exc
        return health(response)

    @app.post("/jobs", dependencies=[Depends(auth), Depends(submission)])
    def submit(doc: Input):
        try:
            if doc.provider == "cloud":
                return jobs.submit(doc.path, doc.tier, doc.priority, provider="cloud")
            return jobs.submit(doc.path, doc.tier, doc.priority)
        except (ValueError, OSError) as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.post("/pages", dependencies=[Depends(auth), Depends(submission)])
    def pages(doc: PageRequest):
        if "region" in doc.model_fields_set and doc.region is None:
            raise HTTPException(400, "请选择有效的公式区域。")
        if (doc.provider == "cloud") != doc.confirm_cloud:
            raise HTTPException(400, "请明确确认云端页码范围。")
        try:
            return submit_pages(jobs, doc.path, doc.start, doc.end, doc.provider, doc.source_hash, region=doc.region)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(400, "无法读取选定页面。") from exc

    @app.get("/jobs", dependencies=[Depends(auth)])
    def history(response: Response):
        response.headers["Cache-Control"] = "no-store"
        return {"jobs": jobs.history()}

    @app.get("/jobs/{job_id}", dependencies=[Depends(auth)])
    def lookup(job_id: str):
        try:
            return jobs.lookup(job_id)
        except KeyError as exc:
            raise HTTPException(404, "任务不存在，服务重启后请重新提交。") from exc

    @app.post("/jobs/{job_id}/cancel", dependencies=[Depends(auth)])
    def cancel(job_id: str):
        try:
            return jobs.cancel(job_id)
        except KeyError as exc:
            raise HTTPException(404, "任务不存在。") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc

    @app.post("/jobs/{job_id}/promote", dependencies=[Depends(auth)])
    def promote(job_id: str):
        try:
            return jobs.promote(job_id)
        except KeyError as exc:
            raise HTTPException(404, "任务不存在。") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc

    @app.post("/jobs/{job_id}/{action}", dependencies=[Depends(auth), Depends(submission)])
    def retry(job_id: str, action: Literal["retry", "reprocess"], options: Retry):
        try:
            return jobs.retry(job_id, force=action == "reprocess", poll_only=options.poll_only,
                              candidate_only=options.candidate_only,
                              approved_path=options.path if options.confirm_cloud else None)
        except KeyError as exc:
            raise HTTPException(404, "任务不存在。") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(400, "无法读取或保存任务文件。") from exc

    @app.post("/stop", dependencies=[Depends(auth)])
    def stop(request: Request):
        with jobs.lock:
            if request.query_params.get("install_id", install_id) != install_id:
                raise HTTPException(409, "服务安装标识不匹配。")
            if count_clients() or gpu_busy() or any(counts().values()):
                raise HTTPException(409, "仍有活动客户端或任务，完成后再停止服务。")
            request_exit()
        return {"status": "stopping"}

    app.include_router(create_router(jobs.submit_pdf, jobs.lookup, submission),
                       prefix="/agentero", dependencies=[Depends(auth)])
    return app


def serve(listener):
    local = ROOT / ".local"
    local.mkdir(exist_ok=True)
    marker = local / "installation-id"
    if not marker.exists():
        with marker.open("x", encoding="ascii") as file:
            file.write(uuid4().hex)
    install_id = identity(ROOT)
    if not install_id:
        raise RuntimeError("服务安装标识异常，请修复安装。")
    TOKEN.parent.mkdir(parents=True, exist_ok=True)
    if not TOKEN.exists():
        with TOKEN.open("x", encoding="ascii") as file:
            file.write(secrets.token_urlsafe(32))
    token = TOKEN.read_text(encoding="ascii").strip()
    if len(token) < 32:
        raise RuntimeError("本机令牌异常，请检查 " + str(TOKEN))
    jobs = Jobs(ROOT / "outputs", config_path=ROOT / ".local" / "scheduler.json")
    gpu = jobs.scheduler.name
    host, port = listener.getsockname()
    print(f"Zotero MinerU | {gpu} | http://{host}:{port}", flush=True)
    app = create_app(jobs, token, gpu, install_id=install_id)
    config = uvicorn.Config(app, host=host, port=port, access_log=False, proxy_headers=False)
    app.state.server = uvicorn.Server(config)
    app.state.server.run(sockets=[listener])


if __name__ == "__main__":
    # Claim the port before creating credentials, workers or output directories.
    with socket.socket() as listener:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            listener.bind(("127.0.0.1", 18765))
        except OSError:
            raise SystemExit("18765 端口已被占用，请检查服务状态。") from None
        serve(listener)
