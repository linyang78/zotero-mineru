"""Offline nlm transport. Exercise installed CLI parsing, with no account or network client."""
import json
import os
import sys
import time
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace


def offline(event, args):
    if event in {"socket.connect", "socket.getaddrinfo", "subprocess.Popen"}:
        raise RuntimeError("network and nested programs disabled in test")


sys.addaudithook(offline)
root = Path(sys.argv.pop(1))
os.chdir(root)
os.environ.update(HOME=str(root), USERPROFILE=str(root), APPDATA=str(root), LOCALAPPDATA=str(root))
args = sys.argv[1:]
assert args[-1] == "--json"
if args[0] == "sleep":
    time.sleep(10)
elif args[0] == "bad-json":
    print("invalid")
elif args[0] == "large":
    print("warning" * 25000, file=sys.stderr)
    print(json.dumps(["电机" * 50000], ensure_ascii=False))
elif args[0] == "error":
    sys.exit("SYNTHETIC_PRIVATE " + args[1])
else:
    from notebooklm_tools.cli.commands import notebook, source

    book = "12345678-1111-4111-8111-000000000001"
    source_id = "98765432-1111-4111-8111-000000000002"

    class FakeClient:
        def list_notebooks(self):
            return [SimpleNamespace(id=book, title="合成测试", source_count=4)]

        def add_file(self, notebook_id, file_path, wait, wait_timeout):
            path = Path(file_path)
            assert notebook_id == book and wait and path.resolve().parent == root
            assert path.read_bytes() == b"synthetic"
            return {"id":source_id,"title":path.name}

        def rename_source(self, notebook_id, sid, title):
            assert notebook_id == book and sid == source_id
            return {"title":title}

    source.get_alias_manager = lambda: SimpleNamespace(resolve=lambda value: value)
    source.get_client = notebook.get_client = lambda profile: nullcontext(FakeClient())
    module = {"source":source, "notebook":notebook}[args[0]]
    module.app(args=args[1:], prog_name="nlm " + args[0])
