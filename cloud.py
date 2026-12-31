"""MinerU official Precision API v4. Never invoked by local jobs."""
import ctypes
import json
import os
import re
import stat
import tempfile
import time
import uuid
from pathlib import Path, PureWindowsPath
from urllib.parse import urlsplit
from zipfile import BadZipFile, ZipFile

import httpx
from httpx import TimeoutException

API = "https://mineru.net/api/v4"
KEY = Path.home() / ".mineru-local" / "cloud.dpapi"
MAX_PDF = 200 * 1024**2
MAX_RESULT = 512 * 1024**2
IMAGES = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tif", ".tiff"}


class CloudError(Exception):
    """Only safe, locally authored messages may reach clients."""


def _protect(data, *, decrypt=False):
    class Blob(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.c_void_p)]

    lib = ctypes.WinDLL("crypt32", winmode=0x800, use_last_error=True)
    func = lib.CryptUnprotectData if decrypt else lib.CryptProtectData
    buf = ctypes.create_string_buffer(data)
    src = Blob(len(data), ctypes.addressof(buf))
    dst = Blob()
    if not func(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(dst)):
        raise OSError("无法使用当前 Windows 账户保护或读取 Token。")
    try:
        return ctypes.string_at(dst.data, dst.size)
    finally:
        ctypes.WinDLL("kernel32", winmode=0x800).LocalFree(ctypes.c_void_p(dst.data))


def save_token(value):
    token = value.strip()
    if token.lower().startswith("bearer "):
        token = token[7:].strip()
    if not re.fullmatch(r"[!-~]{1,8192}", token):
        raise ValueError("请输入有效的 MinerU 官方 API Token。")
    encrypted = _protect(token.encode("ascii"))
    KEY.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=KEY.parent, delete=False) as out:
        tmp = Path(out.name)
        out.write(encrypted)
    try:
        tmp.replace(KEY)
    finally:
        tmp.unlink(missing_ok=True)


def configured():
    return KEY.is_file()


def get_token():
    try:
        return _protect(KEY.read_bytes(), decrypt=True).decode("ascii")
    except (OSError, ValueError):
        raise CloudError("未配置或无法读取官方 Token，请在 desktop.cmd 中设置。") from None


def _storage_url(url):
    if not isinstance(url, str) or any(c.isspace() for c in url) or "\\" in url:
        raise CloudError("官方存储地址无效。")
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ""
        valid = (parsed.scheme == "https" and parsed.port in (None, 443)
                 and parsed.username is None and parsed.password is None and not parsed.fragment
                 and (host == "mineru.net" or host.endswith(".mineru.net")
                      or host == "cdn-mineru.openxlab.org.cn"
                      or re.fullmatch(r"[a-z0-9-]+\.oss[a-z0-9-]*\.aliyuncs\.com", host)))
    except ValueError:
        valid = False
    if not valid:
        raise CloudError("拒绝非官方存储地址，请核对 MinerU API 文档。")
    return url


def _api(client, token, endpoint, body=None):
    response = client.request("POST" if body else "GET", API + endpoint,
                              headers={"Authorization": "Bearer " + token}, json=body)
    if response.status_code in (401, 403):
        raise CloudError("官方 Token 无效、已过期或没有权限，请重新配置。")
    if response.status_code == 429:
        raise CloudError("官方 API 限流，请稍后重试。")
    if not response.is_success:
        raise CloudError(f"官方 API 返回 HTTP {response.status_code}。")
    try:
        payload = response.json()
    except ValueError:
        raise CloudError("官方 API 未返回有效的 JSON。") from None
    if not isinstance(payload, dict):
        raise CloudError("官方 API 响应格式异常。")
    code = str(payload.get("code"))
    if code != "0":
        message = {"A0202":"官方 Token 无效", "A0211":"官方 Token 已过期",
                   "-60018":"今日云端解析额度已用完", "-60009":"云端队列已满",
                   "-60005":"文件超过云端大小限制", "-60006":"文件超过云端页数限制"}
        raise CloudError(message.get(code, "官方 API 请求失败，请检查额度、令牌和文件。"))
    if not isinstance(payload.get("data"), dict):
        raise CloudError("官方 API 缺少任务数据。")
    return payload["data"]


def _unpack(stream, dest):
    with ZipFile(stream) as archive:
        items = archive.infolist()
        if len(items) > 5000 or sum(i.file_size for i in items) > MAX_RESULT:
            raise CloudError("云端压缩包展开后过大。")
        for item in items:
            path = PureWindowsPath(item.filename)
            if (path.drive or path.root or "\\" in item.filename or ":" in item.filename
                    or stat.S_ISLNK(item.external_attr >> 16) or item.flag_bits & 1
                    or any(c in (".", "..") or c.endswith((".", " ")) or PureWindowsPath(c).is_reserved()
                           for c in item.filename.rstrip("/").split("/"))):
                raise CloudError("拒绝压缩包中的不安全路径或链接。")
        docs = [i for i in items if i.filename.split("/")[-1] in ("full.md", "markdown.md")]
        if len(docs) != 1:
            raise CloudError("云端结果中未找到唯一的 Markdown。")
        prefix = docs[0].filename.rpartition("/")[0]
        prefix = prefix + "/" if prefix else ""
        for item in items:
            if item.is_dir() or not item.filename.startswith(prefix):
                continue
            name = item.filename[len(prefix):]
            if item == docs[0]:
                name = "paper.md"
            elif name.startswith("images/") and Path(name).suffix.lower() in IMAGES:
                pass
            elif "/" not in name and (name == "content_list.json" or name.endswith("_content_list.json")):
                name = "content_list.json"
            elif name != "layout.json":
                continue
            target = dest / name
            if not target.resolve().is_relative_to(dest.resolve()):
                raise CloudError("云端结果目录异常。")
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(item) as src, target.open("xb") as out:
                while part := src.read(1024**2):
                    out.write(part)
    if not (dest / "paper.md").read_text(encoding="utf-8-sig").strip():
        raise CloudError("云端返回空白 Markdown。")


def recognize_cloud(pdf, pages, dest, progress, *, receipt=None, checkpoint=None):
    if not 0 < pages <= 200 or (receipt is None and not 0 < pdf.stat().st_size <= MAX_PDF):
        raise CloudError("官方云端限 200 页、200 MB，请改用本地识别或拆分 PDF。")
    token = get_token()
    try:
        with httpx.Client(trust_env=False, follow_redirects=False, timeout=90) as client:
            if receipt is None:
                data_id = uuid.uuid4().hex
                payload = {"files":[{"name":"paper.pdf", "data_id":data_id}],
                           "model_version":"vlm", "enable_formula":True, "enable_table":True}
                progress("申请官方上传地址")
                data = _api(client, token, "/file-urls/batch", payload)
                batch = data.get("batch_id")
                urls = data.get("file_urls")
                if (not isinstance(batch, str) or not re.fullmatch(r"[0-9a-zA-Z_-]{1,128}", batch)
                        or not isinstance(urls, list) or len(urls) != 1):
                    raise CloudError("官方 API 返回的批次或上传链接无效。")
                url = _storage_url(urls[0])
                if checkpoint:
                    checkpoint({"batch_id":batch, "data_id":data_id})
                progress("上传 PDF 至 MinerU 官方云端")
                with pdf.open("rb") as source:
                    if not client.put(url, content=source).is_success:
                        raise CloudError("云端 PDF 上传失败，请检查网络。")
            else:
                batch, data_id = receipt["batch_id"], receipt["data_id"]
                if not re.fullmatch(r"[0-9a-zA-Z_-]{1,128}", batch) or not re.fullmatch(r"[a-f0-9]{32}", data_id):
                    raise CloudError("无法验证云端任务编号，请在官网核对。")
            deadline = time.monotonic() + 1200
            while time.monotonic() < deadline:
                progress("查询云端进度")
                data = _api(client, token, "/extract-results/batch/" + batch)
                results = data.get("extract_result", [])
                if (data.get("batch_id", batch) != batch or not isinstance(results, list) or len(results) > 1):
                    raise CloudError("云端结果批次不匹配。")
                item = results[0] if results else {}
                if not isinstance(item, dict) or item.get("data_id", data_id) != data_id:
                    raise CloudError("云端结果与提交的文档不匹配。")
                state = item.get("state", "pending" if not results else None)
                if receipt is not None and state == "waiting-file":
                    raise CloudError("无法确认上次上传是否完成，请在官网核对。")
                if state == "done":
                    if item.get("data_id") != data_id:
                        raise CloudError("官方结果缺少对应文档编号。")
                    link = _storage_url(item.get("full_zip_url"))
                    break
                if state not in ("waiting-file", "pending", "running", "converting"):
                    raise CloudError("官方云端解析失败或返回未知状态，请核对官方任务记录。")
                progress("云端排队" if state in ("waiting-file", "pending") else "云端解析中")
                time.sleep(3)
            else:
                raise CloudError("等待云端超时，请先在官网核对任务，避免重复提交。")
            progress("下载并校验云端结果")
            with tempfile.TemporaryFile(dir=dest.parent) as archive:
                with client.stream("GET", link) as response:
                    if not response.is_success:
                        raise CloudError("云端结果下载失败。")
                    for chunk in response.iter_bytes(1024**2):
                        progress("下载并校验云端结果")
                        if archive.tell() + len(chunk) > MAX_RESULT:
                            raise CloudError("云端结果包过大。")
                        archive.write(chunk)
                _unpack(archive, dest)
            (dest / "cloud.json").write_text(json.dumps({"provider":"mineru.net", "model":"vlm", "pages":pages}))
    except TimeoutException:
        raise CloudError("官方 API 请求超时，请先核对云端记录，避免重复提交。") from None
    except httpx.HTTPError:
        raise CloudError("官方 API 网络请求失败，请先核对云端记录，避免重复提交。") from None
    except (BadZipFile, UnicodeError, OSError, NotImplementedError):
        raise CloudError("无法校验或保存云端结果包。") from None
