"""Disposable high-degree graph for tests/scale.js, with an optional disk scan."""
import os
from pathlib import Path
import sys
import tempfile
import threading
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from lineage.scan import scan
from lineage.store import Project, uid
from lineage.web import server


def make_project(root, disk):
    project = Project(root)
    hub = uid("n")
    nodes = [(hub, "汇总.py", "汇总.py", "script", 1)]
    edges, script = [], ["from pathlib import Path"]
    for i in range(4800):
        district = f"片区{i//300 + 1:02}"
        source, dest = uid("n"), uid("n")
        src = f"raw/{district}/样本_{i:05}.csv"
        dst = f"results/{district}/占比_{i:05}.csv"
        nodes.extend([(source, src, Path(src).name, "raw", 1),
                      (dest, dst, Path(dst).name, "result", 1)])
        edges.extend([(uid("e"), source, hub, "input"), (uid("e"), hub, dest, "output")])
        if disk:
            script.extend([f"Path({src!r}).read_text()", f"Path({dst!r}).write_text('ratio')"])
    for i in range(400):
        name = f"笔记_{i:03}.md"
        nodes.append((uid("n"), f"notes/{name}", name, "paper", 1))
    if disk:
        started = perf_counter()
        for _, path, _, _, _ in nodes:
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text("\n".join(script) if path == "汇总.py" else "1", encoding="utf-8")
        generated = perf_counter()
        first = scan(project)
        scanned = perf_counter()
        report = scan(project, dry_run=True)
        print(f"Created in {generated-started:.2f}s, scanned in {scanned-generated:.2f}s, "
              f"previewed in {perf_counter()-scanned:.2f}s", file=sys.stderr)
        assert first == {"files": 10001, "warnings": []}
        assert not any(change["count"] for change in report["changes"].values())
    else:
        with project.connect(True) as db:
            db.executemany("insert into nodes(id,path,name,kind,size) values(?,?,?,?,?)", nodes)
            db.executemany("insert into edges(id,src,dst,type,origin,review)"
                           " values(?,?,?,?,'scan','pending')", edges)
        project.edit("assign", dict(all_files=True, device="Notebook"))
    return project


if __name__ == "__main__":
    os.environ["LINEAGE_DEVICE"] = "Notebook"
    with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp:
        p = make_project(Path(tmp), "--disk" in sys.argv)
        with server(p) as http:
            worker = threading.Thread(target=http.serve_forever, daemon=True)
            worker.start()
            print(f"http://127.0.0.1:{http.server_port}/", flush=True)
            input()
            http.shutdown()
            worker.join()
