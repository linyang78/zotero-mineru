"""Local multilingual E5 ranking. No hub client, remote code or GPU provider."""
import hashlib
import stat
import threading
from functools import lru_cache
from pathlib import Path

# intfloat/multilingual-e5-small (MIT), revision 614241f622f53c4eeff9890bdc4f31cfecc418b3, onnx/.
MODEL_DIR = Path(__file__).resolve().parent / "models" / "semantic"
PINS = {
    "model_qint8_avx512_vnni.onnx": (118346824, "dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88"),
    "tokenizer.json": (17082730, "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39"),
}
_LOCK = threading.Lock()
_MISSING = "本地语义模型未安装或不可读。请将指定的 E5 Small 模型和分词器放到 models/semantic。"
_CORRUPT = "本地语义模型校验失败。请核对模型和分词器版本。"
_RUNTIME = "本地语义检索失败，请检查处理器和 ONNX Runtime 的兼容性。"


def _dependencies():
    try:
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer
    except (ImportError, OSError, RuntimeError):
        raise RuntimeError("本地语义检索需要 NumPy、ONNX Runtime 和 tokenizers。") from None
    return np, ort, Tokenizer


def _identity(folder):
    if str(folder).startswith(("\\\\", "//")) or not folder.is_absolute() or folder.is_symlink() or folder.is_junction():
        raise RuntimeError("请选择本机语义模型目录。")
    files = []
    for name, (size, _) in PINS.items():
        info = (folder / name).lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size != size:
            raise RuntimeError(_CORRUPT)
        files.append((info.st_ino, info.st_mtime_ns))
    return tuple(files)


@lru_cache(maxsize=1)
def _load(folder, identity):
    # Pass only the bytes whose digest was checked, even if the files are replaced mid-load.
    def checked(name):
        size, expected = PINS[name]
        with (folder / name).open("rb") as source:
            data = source.read(size + 1)
        if len(data) != size or hashlib.sha256(data).hexdigest() != expected:
            raise RuntimeError(_CORRUPT)
        return data

    model, tokenizer = (checked(name) for name in PINS)
    _, ort, Tokenizer = _dependencies()
    try:
        ort.disable_telemetry_events()
        opts = ort.SessionOptions()
        opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        opts.intra_op_num_threads = 2
        opts.inter_op_num_threads = 1
        opts.enable_cpu_mem_arena = False
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        session = ort.InferenceSession(model, opts, providers=["CPUExecutionProvider"])
        if session.get_providers() != ["CPUExecutionProvider"]:
            raise RuntimeError()
        tokenizer = Tokenizer.from_buffer(tokenizer)
        tokenizer.enable_truncation(max_length=256)
        return session, tokenizer
    except Exception:
        raise RuntimeError(_RUNTIME) from None


def semantic_search(query: str, passages: list[str], model_dir=MODEL_DIR) -> list[float]:
    """Return cosine scores in input order. Each query or passage uses its first 256 model tokens."""
    if not isinstance(query, str) or len(query) > 1024 or not query.strip():
        raise ValueError("语义检索需要 1–1024 字符的查询。")
    if not isinstance(passages, list) or len(passages) > 64 or any(
            not isinstance(p, str) or len(p) > 4096 or not p.strip() for p in passages):
        raise ValueError("语义检索最多接受 64 段，每段需 1–4096 字符。")
    if not passages:
        return []
    folder = Path(model_dir)
    with _LOCK:
        try:
            session, tokenizer = _load(folder, _identity(folder))
        except OSError:
            _load.cache_clear()
            raise RuntimeError(_MISSING) from None
        np, _, _ = _dependencies()

        def embed(text):
            # Dynamic INT8 quantization depends on the batch. Score each excerpt independently.
            ids = np.asarray([tokenizer.encode(text).ids], dtype=np.int64)
            output, = session.run(["last_hidden_state"], {
                "input_ids": ids, "attention_mask": np.ones_like(ids), "token_type_ids": np.zeros_like(ids)
            })
            vector = output[0].mean(axis=0)
            return vector / np.linalg.norm(vector)

        try:
            q = embed("query: " + query.strip())
            scores = [float(q @ embed("passage: " + text.strip())) for text in passages]
            if not np.isfinite(scores).all():
                raise RuntimeError()
            return np.clip(scores, -1, 1).tolist()
        except Exception:
            raise RuntimeError(_RUNTIME) from None
