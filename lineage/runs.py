import json
import os
import subprocess
import sys
from pathlib import Path

from .store import now, uid
from .locations import device_name


def git_head(root):
    try:
        return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root,
                                       stderr=subprocess.DEVNULL, timeout=5, text=True).strip()
    except (OSError, subprocess.SubprocessError):
        return None


def run(project, script, inputs, outputs, command=None, params=None, seed=None, note="", device=None):
    """Run a local command with explicit dependencies. No shell or HTTP entry point."""
    rid = uid("r")
    script = project.relative(script)
    inputs, outputs = ([project.relative(f) for f in group] for group in (inputs, outputs))
    if set(inputs + [script]) & set(outputs) or script in inputs:
        raise ValueError("脚本、输入和输出必须分开，原地处理请另存版本")
    if not command:
        exe = {".py": sys.executable, ".r": "Rscript"}.get(Path(script).suffix.lower())
        if not exe:
            raise ValueError("请在 -- 后指定完整命令")
        command = [exe, script]

    def snapshot(db, path, kind=None):
        nid = project.node(db, path, kind=kind, full=True)
        item = dict(db.execute("select id,path,size,stamp,digest from nodes where id=?", (nid,)).fetchone())
        # Legacy projects can still have no device table at the first run.
        if db.execute("select 1 from sqlite_master where type='table' and name='rl_locations'").fetchone():
            row = db.execute("select device from rl_locations where node=?", (nid,)).fetchone()
            item["device"] = row[0] if row else ""
        else:
            item["device"] = ""
        return item

    with project.connect(True) as db:
        src = snapshot(db, script, "script")
        before = [snapshot(db, p) for p in inputs]
        for item in [src] + before:
            if item["size"] is None:
                raise ValueError(f"未找到 {item['path']}")
        planned = [snapshot(db, p) for p in outputs]
        details = dict(script=src, inputs=before, outputs=planned, command=command,
                       params=params or {}, seed=seed, git=git_head(project.root), device=device_name(device))
        db.execute("insert into runs values(?,?,?,null,null,?)",
                   (rid, src["id"], now(), json.dumps(details)))
        if note:
            project.note(db, rid, note)
    env = dict(os.environ, PYTHONIOENCODING="utf-8")
    if seed is not None:
        env["LINEAGE_SEED"] = str(seed)
    with project.internal(f"logs/{rid}.log").open("wb") as log:
        def warn(message):
            log.write(("\n[Research Lineage] " + message + "\n").encode())
            log.flush()

        try:
            code = subprocess.call(command, cwd=project.root, stdout=log, stderr=subprocess.STDOUT, env=env)
        except (KeyboardInterrupt, OSError) as e:
            code = 130 if isinstance(e, KeyboardInterrupt) else 127
            warn(str(e))
        with project.connect(True) as db:
            try:
                details["outputs"] = [snapshot(db, p) for p in outputs]
                if code == 0:
                    for old, item in zip(planned, details["outputs"]):
                        if item["size"] is None:
                            raise ValueError("未生成声明的输出 " + item["path"])
                        if all(old[k] == item[k] for k in ("size", "stamp", "digest")):
                            raise ValueError("声明的输出与运行前完全相同，无法确认写入 " + item["path"])
                    for item in before + [src]:
                        if snapshot(db, item["path"])["digest"] != item["digest"]:
                            raise ValueError("运行期间输入或脚本已改变 " + item["path"])
                    db.execute("savepoint record")
                    try:
                        for item in before:
                            project.edge(db, item["id"], src["id"], "input", "run", rid)
                        for item in details["outputs"]:
                            project.edge(db, src["id"], item["id"], "output", "run", rid)
                            db.execute("update nodes set stale=0,changed=0 where id=?", (item["id"],))
                        db.execute("update nodes set stale=0,changed=0 where id=?", (src["id"],))
                    except ValueError:
                        db.execute("rollback to record")
                        raise
            except (ValueError, OSError) as e:
                code = code or 125
                warn(str(e))
            db.execute("update runs set end=?,code=?,details=? where id=?",
                       (now(), code, json.dumps(details), rid))
    return rid, code
