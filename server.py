import secrets
from collections import Counter
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Literal

import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict
from starlette.middleware.trustedhost import TrustedHostMiddleware

import cloud
from agentero.bridge import create_router
from engine import Jobs, ROOT, TOKEN, Tier, Priority
from status import service_build

BUILD = service_build()


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: Path
    tier: Tier = "advanced"
    priority: Priority = "normal"
    provider: Literal["local", "cloud"] = "local"


class Control(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    action: Literal["pause", "resume", "release", "configure"]
    idle_seconds: int | None = None
    secondary_idle_seconds: int | None = None
    max_workers: int | None = None
    reserve_mib: int | None = None


def create_app(jobs, token, gpu):
    @asynccontextmanager
    async def lifespan(app):
        try:
            yield
        finally:
            jobs.shutdown()

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    started = datetime.now().astimezone().isoformat(timespec="seconds")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    def auth(authorization: str = Header(default="")):
        if not secrets.compare_digest(authorization.encode(), ("Bearer " + token).encode()):
            raise HTTPException(401, "需要本机访问令牌")

    def submission():
        # Account for multipart reads and hashing before there is a job ID.
        with jobs.lock:
            if jobs.stopping:
                raise HTTPException(503, "服务正在停止，暂不接受新任务。")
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
            return {"status": "stopping" if jobs.stopping else "ok", "gpu": gpu, "engine": "lmdeploy",
                    "cloud": {"configured": cloud.configured(), "model": "vlm", "token_setup": True,
                              "queued": remote["queued"], "running": remote["running"]},
                    "build": BUILD, "started_at": started, "queue": queue,
                    "idle": not jobs.stopping and not any(queue.values()),
                    "scheduler": jobs.scheduler.status()}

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

    @app.get("/jobs/{job_id}", dependencies=[Depends(auth)])
    def lookup(job_id: str):
        try:
            return jobs.lookup(job_id)
        except KeyError as exc:
            raise HTTPException(404, "任务不存在，服务重启后请重新提交。") from exc

    @app.post("/stop", dependencies=[Depends(auth)])
    def stop():
        with jobs.lock:
            if any(counts().values()):
                raise HTTPException(409, "仍有任务准备、排队或识别中，完成后再停止服务。")
            jobs.stopping = True
            app.state.server.should_exit = True
        return {"status": "stopping"}

    app.include_router(create_router(jobs.submit_pdf, jobs.lookup, submission),
                       prefix="/agentero", dependencies=[Depends(auth)])
    return app


if __name__ == "__main__":
    TOKEN.parent.mkdir(parents=True, exist_ok=True)
    if not TOKEN.exists():
        with TOKEN.open("x", encoding="ascii") as file:
            file.write(secrets.token_urlsafe(32))
    token = TOKEN.read_text(encoding="ascii").strip()
    if len(token) < 32:
        raise RuntimeError("本机令牌异常，请检查 " + str(TOKEN))
    jobs = Jobs(ROOT / "outputs", config_path=ROOT / ".local" / "scheduler.json")
    gpu = jobs.scheduler.monitor.name
    print(f"Zotero MinerU | {gpu} | http://127.0.0.1:18765", flush=True)
    app = create_app(jobs, token, gpu)
    config = uvicorn.Config(app, host="127.0.0.1", port=18765, access_log=False, proxy_headers=False)
    app.state.server = uvicorn.Server(config)
    app.state.server.run()
