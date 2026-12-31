"""Local job journal shared by managed releases pointing to the same outputs."""
import json
import logging
import math
import os
import re
import shutil
import sqlite3


def _valid_state(key, state):
    if (not isinstance(state, dict) or state.get("id") != key or state.get("tier") != key.split("-")[0]
            or state.get("provider") not in ("local", "cloud")
            or state.get("priority") not in ("interactive", "normal", "batch", "agentero")
            or state.get("status") not in ("queued", "running", "done", "error")
            or not isinstance(state.get("path"), str) or "\0" in state["path"]):
        return False
    for field in ("force", "cancel_requested", "cancelled", "pinned", "review_required", "poll_only", "cached", "cold",
                  "candidate_only"):
        if type(state.get(field, False)) is not bool:
            return False
    for field in ("updated_at", "pages", "seconds", "estimate_seconds", "wait_seconds"):
        value = state.get(field, 0)
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
            return False
    pages = state.get("page_range")
    if pages is not None and not (isinstance(pages, list) and len(pages) == 2
                                  and all(type(n) is int for n in pages) and 1 <= pages[0] <= pages[1]):
        return False
    if state.get("poll_only") or "_receipt" in state:
        receipt = state.get("_receipt")
        return (state["provider"] == "cloud" and isinstance(receipt, dict)
                and isinstance(receipt.get("batch_id"), str) and isinstance(receipt.get("data_id"), str)
                and bool(re.fullmatch("[0-9a-zA-Z_-]{1,128}", receipt["batch_id"]))
                and bool(re.fullmatch("[a-f0-9]{32}", receipt["data_id"])))
    return True


class JobStore:
    def __init__(self, output):
        output = output.resolve()
        self.inputs = output / ".queued"
        self.damaged = set()
        path = output.with_name(f".{output.name}-jobs.sqlite3")
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, state TEXT NOT NULL)")

    def load(self):
        states = {}
        damaged = set()
        # Decode rows separately. A bad UTF-8 value must not abort iteration over healthy jobs.
        for raw_key, data in self.db.execute("SELECT CAST(id AS BLOB), CAST(state AS BLOB) FROM jobs"):
            key = (raw_key or b"").decode("ascii", errors="replace")
            try:
                state = json.loads(data)
                if re.fullmatch(r"(advanced|standard)-(pdf|caj)-[a-f0-9]{64}", key) and _valid_state(key, state):
                    states[key] = state
                    continue
            except (ValueError, RecursionError, OverflowError):
                pass
            damaged.add(key)
        if damaged:
            logging.warning("任务数据库中有 %d 条异常记录，已保留并跳过。", len(damaged))
        self.damaged = damaged
        return states

    def snapshot(self, key):
        return self.inputs / (key + ".pdf")

    def keep_stream(self, key, source):
        # Agentero sends a stream without a durable source path.
        self.inputs.mkdir(exist_ok=True)
        target = self.snapshot(key)
        if not target.exists():
            try:
                os.link(source, target)
            except OSError:
                shutil.copyfile(source, target)

    def save(self, state):
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO jobs VALUES (?,?)", (state["id"], json.dumps(state)))
        if state["status"] in ("done", "error") and not state["path"]:
            self.snapshot(state["id"]).unlink(missing_ok=True)
