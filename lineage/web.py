import json
import mimetypes
import secrets
import sqlite3
import subprocess
import sys
import threading
import webbrowser
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .store import Project
from .scan import scan

STATIC = Path(__file__).resolve().parent.parent / "web"


def open_project(folder, progress=None):
    existing = (Path(folder) / ".lineage" / "graph.sqlite3").is_file()
    project = Project(folder)
    return project, {"reused": True} if existing else scan(project, progress=progress)


PICK = """import tkinter as tk
from tkinter.filedialog import askdirectory
import json
w=tk.Tk()
w.withdraw()
w.attributes('-topmost', True)
print(json.dumps(askdirectory(parent=w, title='选择论文项目根目录', mustexist=True)))
w.destroy()
"""


def server(project, port=0, demo=None):
    token = secrets.token_hex(24)
    lock = threading.Lock()
    status = (None, {})

    @contextmanager
    def track(ticket):
        nonlocal status

        def progress(phase, count, total):
            nonlocal status
            status = (ticket, dict(phase=phase, count=count, total=total))

        try:
            yield progress
        finally:
            status = (None, {})

    class Handler(BaseHTTPRequestHandler):
        def send(self, data, mime="application/json", code=200):
            if not isinstance(data, bytes):
                data = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", mime + "; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def host_ok(self):
            return self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"

        def do_GET(self):
            if not self.host_ok():
                return self.send_error(403)
            name = "index.html" if self.path == "/" else self.path[1:]
            if name not in {"index.html", "app.css", "app.js", "layout.js", "icons.svg",
                            "series.js", "stacks.js", "stack-ui.js", "overview.js",
                            "flow.js", "fan.js", "cards.css", "modules.js",
                            "module-ui.js", "board.js", "windowing.js", "workspace.css",
                            "marked.min.js", "purify.min.js", "logo.svg"}:
                return self.send_error(404)
            data = (STATIC / name).read_bytes()
            if name == "index.html":
                data = data.replace(b"__TOKEN__", token.encode())
            self.send(data, mimetypes.guess_type(name)[0] or "application/octet-stream")

        def do_POST(self):
            nonlocal project
            if not self.host_ok() or self.headers.get("X-Lineage") != token:
                return self.send_error(403)
            try:
                length = int(self.headers.get("Content-Length", 0))
                if not 0 < length <= 4 * 1024**2:
                    raise ValueError("请求大小无效")
                args = json.loads(self.rfile.read(length))
                action = self.path.removeprefix("/api/")
                ticket = args.pop("_ticket", None)
                if action == "progress":
                    # Return only counters for the requesting window. Do not
                    # wait for the long-running scan's project lock.
                    active, counters = status
                    self.send(counters if ticket and ticket == active else {})
                    return

                with lock, track(ticket) as progress:
                    root = args.pop("_root", None)
                    if action == "graph":
                        result = project.graph()
                        result["demo"] = project.root == demo
                        from .large_demo import LARGE_DEMO
                        result["large_demo"] = project.root == LARGE_DEMO
                    elif root != str(project.root):
                        raise ValueError("项目已在其他窗口切换，请刷新页面")
                    elif action == "largeDemo":
                        from .large_demo import LARGE_DEMO, large_example
                        existing = (LARGE_DEMO / ".lineage" / "graph.sqlite3").is_file()
                        project = large_example(LARGE_DEMO, progress=progress)
                        result = {"reused": existing, "files": len(project.graph()["nodes"])}
                    elif action == "open":
                        try:
                            folder = json.loads(subprocess.check_output([sys.executable, "-I", "-c", PICK]))
                        except subprocess.SubprocessError:
                            raise ValueError("无法启动系统目录选择器。请将项目文件夹拖到启动脚本。")
                        result = None
                        if folder:
                            project, result = open_project(folder, progress=progress)
                    elif action in ("scan", "preview"):
                        result = scan(project, dry_run=action == "preview", report_limit=30,
                                      progress=progress)
                    else:
                        result = project.edit(action, args)
                self.send(result)
            except (sqlite3.Error, ValueError, KeyError, TypeError, OSError, AttributeError) as e:
                self.send({"error": str(e)}, code=400)

        def log_message(self, *args):
            pass

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def serve(project, port, no_browser, demo):
    with server(project, port, demo) as http:
        url = f"http://127.0.0.1:{http.server_port}/"
        print(f"Research Lineage   {url}\n{project.root}\n按 Ctrl+C 关闭服务", flush=True)
        if not no_browser:
            webbrowser.open(url)
        try:
            http.serve_forever()
        except KeyboardInterrupt:
            pass
