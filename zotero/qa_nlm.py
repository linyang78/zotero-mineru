"""Offline nlm transport. Exercise installed CLI parsing, with no account or network client."""
import json
import os
import sys
import time
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace


def offline(event, args):
    if event in {"socket.connect", "socket.getaddrinfo", "socket.sendto", "subprocess.Popen", "os.system"}:
        raise RuntimeError("network and nested programs disabled in test")


sys.addaudithook(offline)
root = Path(sys.argv.pop(1))
os.chdir(root)
for key in list(os.environ):
    if key.startswith(("NOTEBOOKLM_", "NLM_")):
        del os.environ[key]
os.environ.update(HOME=str(root), USERPROFILE=str(root), APPDATA=str(root), LOCALAPPDATA=str(root),
                  NOTEBOOKLM_MCP_CLI_PATH=str(root / "fake-nlm"))
args = sys.argv[1:]
if args[0] == "login":
    if args[1:] != ["--check"] and not (len(args) == 4 and args[1:3] == ["--check", "--profile"]):
        raise ValueError("Only simulated login checks are allowed")
    from notebooklm_tools.cli import main
    from notebooklm_tools.services import auth
    from notebooklm_tools.utils import config

    def fake_manager(name):
        email = {"qa-two":"second@example.invalid", "qa-alias":"FIRST@example.invalid",
                 "qa-missing":None}.get(name, "first@example.invalid")
        return SimpleNamespace(load_profile=lambda:SimpleNamespace(name=name, email=email))

    config.get_config = lambda: SimpleNamespace(auth=SimpleNamespace(default_profile="synthetic-qa"))
    auth.AuthManager = fake_manager
    auth.credentials_are_usable = lambda *,force,profile: (profile != "qa-expired", "stale", "")
    main._best_effort_notebook_count = lambda profile: 1
    main.login_app(args=args[1:], prog_name="nlm login")
elif args[-1] != "--json":
    raise ValueError("Expected a JSON command")
elif args[0] == "sleep":
    time.sleep(10)
elif args[0] == "bad-json":
    print("invalid")
elif args[0] == "large":
    print("warning" * 25000, file=sys.stderr)
    print(json.dumps(["电机" * 50000], ensure_ascii=False))
elif args[0] == "error":
    sys.exit("SYNTHETIC_PRIVATE " + args[1])
else:
    from notebooklm_tools.cli.commands import note, notebook, source

    book = "12345678-1111-4111-8111-000000000001"
    source_id = "98765432-1111-4111-8111-000000000002"

    class FakeClient:
        def __init__(self, profile):
            self.profile = profile

        def list_notebooks(self):
            return [SimpleNamespace(id=book, title="合成测试", source_count=4)]

        def create_notebook(self, title):
            assert self.profile == "synthetic-qa"
            return SimpleNamespace(id=book, title=title)

        def get_notebook_sources_with_types(self, notebook_id):
            assert notebook_id == book and self.profile == "synthetic-qa"
            return [{"id":source_id[:-1]+str(status), "title":"合成.md", "source_type_name":"Markdown",
                     "status":status} for status in (1,2,3,5)]

        def list_notes(self, notebook_id):
            assert notebook_id == book and self.profile == "synthetic-qa"
            return [{"id":"mock-note", "title":"模拟", "content":"complete note", "preview":"complete"}]

        def query(self, *, notebook_id, query_text, source_ids, conversation_id, timeout, new_conversation=False):
            assert notebook_id == book and self.profile == "synthetic-qa"
            if new_conversation:
                assert 0 < timeout <= 60 and source_ids == [source_id] and query_text == "Which axis?"
                return {"answer":"The rotor uses the q axis [1].","conversation_id":"mock-fresh",
                        "sources_used":source_ids, "citations":{1:source_id}, "references":[{"citation_number":1,
                        "source_id":source_id, "cited_text":"The rotor uses the q axis.", "chunk_id":"fixture-a"}]}
            assert source_ids == [source_id] and query_text == "Question?" and timeout > 0
            return {"answer":"Synthetic answer", "conversation_id":"mock-conversation", "sources_used":source_ids}

        def add_file(self, notebook_id, file_path, wait, wait_timeout):
            path = Path(file_path)
            assert notebook_id == book and wait and path.resolve().parent == root
            assert path.read_bytes() == b"synthetic"
            return {"id":source_id,"title":path.name}

        def rename_source(self, notebook_id, sid, title):
            assert notebook_id == book and sid == source_id
            return {"title":title}

    module = {"source":source, "notebook":notebook, "note":note}[args[0]]
    module.get_alias_manager = lambda: SimpleNamespace(resolve=lambda value: value)
    module.get_client = lambda profile: nullcontext(FakeClient(profile))
    module.app(args=args[1:], prog_name="nlm " + args[0])
