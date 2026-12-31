"""Local job journal shared by managed releases pointing to the same outputs."""
import json
import os
import re
import shutil
import sqlite3


class JobStore:
    def __init__(self, output):
        output = output.resolve()
        self.inputs = output / ".queued"
        path = output.with_name(f".{output.name}-jobs.sqlite3")
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, state TEXT NOT NULL)")

    def load(self):
        states = {}
        for key, data in self.db.execute("SELECT id,state FROM jobs"):
            state = json.loads(data)
            if (not re.fullmatch(r"(advanced|standard)-(pdf|caj)-[a-f0-9]{64}", key)
                    or state.get("id") != key or state.get("tier") != key.split("-")[0]
                    or state.get("provider") not in ("local", "cloud")
                    or state.get("priority") not in ("interactive", "normal", "batch", "agentero")
                    or state.get("status") not in ("queued", "running", "done", "error")):
                raise ValueError("本机任务记录异常，已停止自动恢复。")
            states[key] = state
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
