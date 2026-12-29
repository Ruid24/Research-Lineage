import difflib
import hashlib
import json
import os
import re
import sqlite3
import uuid
from collections import defaultdict
from contextlib import contextmanager
from datetime import datetime
from graphlib import CycleError, TopologicalSorter
from pathlib import Path

from .locations import assign, device_name, read_locations, remote_name, set_location
from .modules import edit_modules, prune_modules, read_modules
from .stacks import edit_stacks, forget_member, read_stacks

KINDS = ("raw", "script", "data", "result", "paper", "claim", "config")
TYPES = ("input", "output", "version", "replace", "cite", "obsolete")
FLOW = ("input", "output", "cite")
STATES = ("active", "trial", "retired")
SCRIPTS = {".py", ".r", ".do", ".ipynb", ".jl", ".m", ".sql", ".rmd", ".qmd", ".sh", ".ps1"}
DATA = set(".csv .tsv .txt .xls .xlsx .parquet .dta .sav .rds .rdata .rda .feather .db .sqlite .duckdb .arrow .npy .npz .pkl .pickle .jsonl .zip .gz .gml .graphml .gexf .shp .geojson .h5 .fst .mat .dat .sas7bdat".split())
CONFIG = {".yaml", ".yml", ".toml", ".json", ".ini"}
PAPER = {".tex", ".bib", ".docx", ".md", ".typ"}
RESULT = {".png", ".svg", ".pdf", ".jpg", ".eps", ".html", ".tiff", ".jpeg"}
KNOWN = SCRIPTS | DATA | CONFIG | PAPER | RESULT
SCHEMA = """
CREATE TABLE IF NOT EXISTS nodes(
 id TEXT PRIMARY KEY, path TEXT UNIQUE, name TEXT, kind TEXT, status TEXT DEFAULT 'active',
 size INTEGER, stamp TEXT, digest TEXT, changed INTEGER DEFAULT 0, stale INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS edges(
 id TEXT PRIMARY KEY, src TEXT REFERENCES nodes, dst TEXT REFERENCES nodes,
 type TEXT, origin TEXT, review TEXT, evidence TEXT, UNIQUE(src,dst,type));
CREATE TABLE IF NOT EXISTS versions(
 node TEXT REFERENCES nodes, digest TEXT, time TEXT, PRIMARY KEY(node,digest));
CREATE TABLE IF NOT EXISTS runs(
 id TEXT PRIMARY KEY, script TEXT REFERENCES nodes, start TEXT, end TEXT,
 code INTEGER, details TEXT);
"""


def uid(prefix):
    return prefix + uuid.uuid4().hex[:14]


def now():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def classify(path):
    p = Path(path)
    ext = p.suffix.lower()
    folders = {part.lower() for part in p.parts[:-1]}
    if ext in SCRIPTS:
        return "script"
    if folders & {"raw", "source", "original", "原始数据", "原始"}:
        return "raw"
    if ext in RESULT or folders & {"results", "result", "output", "outputs", "tables", "figures", "结果", "图表"}:
        return "result"
    if ext in PAPER:
        return "paper"
    if ext in CONFIG:
        return "config"
    return "data"


def check(value, choices):
    if value not in choices:
        raise ValueError(f"不支持的选项 {value}")
    return value


def fingerprint(file, full=False):
    try:
        st = file.stat()
    except FileNotFoundError:
        return None, None, None
    if not file.is_file():
        raise ValueError(f"需要文件路径 {file}")
    digest = None
    if full or st.st_size <= 64 * 1024**2:
        with file.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return st.st_size, str(st.st_mtime_ns), digest


class Project:
    def __init__(self, root, *, initialize=True):
        self.root = Path(root).resolve(strict=True)
        if not self.root.is_dir():
            raise ValueError("项目根目录必须是文件夹")
        self.home = self.root / ".lineage"
        database = self.internal("graph.sqlite3")
        exists = database.is_file()
        if exists:
            # Never install our schema into an unrelated or incomplete SQLite file.
            # These are the four tables shared by the original and current formats.
            try:
                with self.connect() as db:
                    tables = {r[0] for r in db.execute("select name from sqlite_master where type='table'")}
                    if not {"nodes", "edges", "versions", "runs"}.issubset(tables):
                        raise ValueError("记录库不完整或格式无法识别，请核对并恢复完整的 .lineage 备份")
                    db.execute("select id,path,name,kind,status,size,stamp,digest,changed,stale from nodes limit 0")
                    db.execute("select id,src,dst,type,origin,review,evidence from edges limit 0")
                    db.execute("select node,digest,time from versions limit 0")
                    db.execute("select id,script,start,end,code,details from runs limit 0")
            except sqlite3.DatabaseError as exc:
                raise ValueError(f"无法读取现有 .lineage/graph.sqlite3，请检查记录库。{exc}") from exc
        elif self.home.exists() and any(self.home.iterdir()):
            raise ValueError("已有 .lineage 内容，但缺少 graph.sqlite3。请先核对项目路径或恢复完整备份。")
        if not initialize:
            return
        for folder in ("", "notes", "scripts", "logs"):
            self.internal(folder).mkdir(exist_ok=True)
        if not exists:
            with self.connect(create=True) as db:
                db.executescript("begin immediate;\n" + SCHEMA + "\ncommit;")

    def internal(self, name):
        path = self.home / name
        if self.home.resolve() != self.home or not path.resolve().is_relative_to(self.home):
            raise ValueError("记录目录不能指向项目外部")
        return path

    @contextmanager
    def connect(self, write=False, *, create=False):
        # A sync client may remove the file while this window is open. A normal
        # sqlite3.connect(path) would silently create an empty replacement.
        mode = "rwc" if create else "rw" if write else "ro"
        path = self.internal("graph.sqlite3")
        db = sqlite3.connect(path.as_uri() + "?mode=" + mode, uri=True, timeout=30)
        db.row_factory = sqlite3.Row
        try:
            with db:
                db.execute("pragma foreign_keys=on")
                if write:
                    db.execute("begin immediate")
                yield db
        finally:
            db.close()

    def relative(self, path):
        dest = (self.root / path).resolve()
        if not dest.is_relative_to(self.root) or dest.is_relative_to(self.home) or dest == self.root:
            raise ValueError(f"请使用项目内文件 {path}")
        return dest.relative_to(self.root).as_posix()

    def node(self, db, path=None, name="", kind=None, status=None, id=None, full=False,
             device=None, remote_path=None, *, save_snapshot=True, changed_ids=None):
        if not remote_path:
            remote_path = None
        if remote_path and path:
            raise ValueError("本地路径与远端路径只能填写一个")
        if remote_path:
            remote_path = remote_name(remote_path)
            if not device or not device_name(device):
                raise ValueError("请指定远端设备")
            if not id:
                id = next((key for key, loc in read_locations(db).items()
                           if loc["device"] == device_name(device) and loc["remote_path"] == remote_path), None)
        path = self.relative(path) if path else None
        if id:
            row = db.execute("select * from nodes where id=?", (id,)).fetchone()
            if not row:
                raise ValueError("节点不存在")
            path = row["path"]
            loc = read_locations(db).get(id, {})
            if path and remote_path:
                raise ValueError("已有项目文件不能直接改为远端文件")
            remote_path = remote_path or loc.get("remote_path")
            if device is None:
                device = loc.get("device", "")
        elif path:
            row = db.execute("select * from nodes where path=?", (path,)).fetchone()
        else:
            row = None
        if not path and not remote_path and not name.strip() and not row:
            raise ValueError("请填写文件路径或节点名称")
        kind = check(kind or (row["kind"] if row else classify(path or remote_path or "")), KINDS)
        status = check(status or (row["status"] if row else "active"), STATES)
        name = name.strip() or (row["name"] if row else Path(path or remote_path).name)
        # Editing a label or device must not check an offline file or invalidate its descendants.
        if id:
            db.execute("update nodes set name=?,kind=?,status=? where id=?", (name, kind, status, id))
            if path or remote_path:
                set_location(db, id, device, remote_path)
            return id
        size, stamp, digest = fingerprint(self.root / path, full) if path else (None,) * 3
        nid = row["id"] if row else uid("n")
        if row:
            changed = (digest != row["digest"] if digest and row["digest"]
                       else (size, stamp) != (row["size"], row["stamp"]))
            if changed and changed_ids is None:
                self.invalidate(db, nid)
            if not changed and not digest:
                digest = row["digest"]
            db.execute("""update nodes set name=?,kind=?,status=?,size=?,stamp=?,digest=?,
                          changed=max(changed,?) where id=?""",
                       (name, kind, status, size, stamp, digest, int(changed), nid))
        else:
            db.execute("insert into nodes(id,path,name,kind,status,size,stamp,digest) values(?,?,?,?,?,?,?,?)",
                       (nid, path, name, kind, status, size, stamp, digest))
        if (path or remote_path) and (not row or device is not None):
            set_location(db, nid, device, remote_path)
        if kind == "script" and digest and size <= 4 * 1024**2:
            snapshot = self.internal(f"scripts/{digest}")
            if not snapshot.exists():
                data = (self.root / path).read_bytes()
                if hashlib.sha256(data).hexdigest() != digest:
                    raise ValueError("扫描期间脚本已变化，请重试")
                if save_snapshot:
                    snapshot.write_bytes(data)
            db.execute("insert or ignore into versions values(?,?,?)", (nid, digest, now()))
        if row and changed and changed_ids is not None:
            changed_ids.add(nid)
        return nid

    def invalidate(self, db, nid):
        db.execute("""with recursive affected(id) as (
          select ? union select dst from edges join affected on src=affected.id
          where type in ('input','output','cite') and review in ('pending','confirmed'))
          update nodes set stale=1 where id in affected and id!=?""", (nid, nid))

    def invalidate_all(self, db, ids):
        """Traverse common descendants once when an entire directory changes."""
        if len(ids) < 8:
            for nid in ids:
                self.invalidate(db, nid)
            return
        next_nodes = defaultdict(list)
        for src, dst in db.execute("""select src,dst from edges
                where type in ('input','output','cite') and review in ('pending','confirmed')"""):
            next_nodes[src].append(dst)
        pending, affected = list(ids), set()
        while pending:
            for dest in next_nodes.get(pending.pop(), ()):
                if dest not in affected:
                    affected.add(dest)
                    pending.append(dest)
        db.executemany("update nodes set stale=1 where id=? and stale=0", ((n,) for n in affected))

    def scan_edges(self, db, discovered):
        """Validate a whole acyclic batch before inserting its individual edges."""
        checked = False
        if len(discovered) >= 64:
            graph = TopologicalSorter()
            for src, dst in db.execute("""select src,dst from edges
                    where type in ('input','output','cite') and review in ('pending','confirmed')"""):
                graph.add(dst, src)
            for src, dst, kind in discovered:
                if kind in FLOW:
                    graph.add(dst, src)
            try:
                graph.prepare()
                checked = True
            except CycleError:
                # A mixed batch retains the normal discovery order. Only the
                # individual links closing a cycle are rejected.
                pass
        changed = set()
        for (src, dst, kind), evidence in discovered.items():
            self.edge(db, src, dst, kind, "scan", evidence, checked=checked, changed_ids=changed)
        self.invalidate_all(db, changed)

    def edge(self, db, src, dst, type, origin="manual", evidence="", *, checked=False, changed_ids=None):
        check(type, TYPES)
        if src == dst:
            raise ValueError("不能连接到自身")
        row = db.execute("select * from edges where src=? and dst=? and type=?", (src, dst, type)).fetchone()
        if row and origin == "scan" and row["review"] != "inactive":
            if row["review"] == "pending":
                db.execute("update edges set evidence=? where id=?", (evidence, row["id"]))
            return row["id"]
        if type in FLOW and not checked:
            cycle = db.execute("""with recursive reach(id) as (
              select ? union select dst from edges join reach on src=reach.id
              where type in ('input','output','cite') and review in ('pending','confirmed'))
              select 1 from reach where id=?""", (dst, src)).fetchone()
            if cycle:
                if origin == "scan":
                    return None
                raise ValueError("数据流出现循环，请为新版本建立独立节点")
        eid = row["id"] if row else uid("e")
        review = "pending" if origin == "scan" else "confirmed"
        db.execute("""insert into edges values(?,?,?,?,?,?,?) on conflict(id) do update set
          review=excluded.review,origin=excluded.origin,evidence=excluded.evidence""",
                   (eid, src, dst, type, origin, review, evidence))
        if type in FLOW and not (origin == "scan" and row) and db.execute(
                "select 1 from nodes where id=? and (changed or stale)", (src,)).fetchone():
            if changed_ids is None:
                self.invalidate(db, src)
            else:
                changed_ids.add(src)
        return eid

    def view_settings(self, db):
        defaults = dict(columns=0, depth=3, mode="family")
        if db.execute("select 1 from sqlite_master where type='table' and name='rl_view'").fetchone():
            row = db.execute("select * from rl_view limit 1").fetchone()
            if row:
                return dict(row)
        return defaults

    def graph(self):
        with self.connect() as db:
            db.execute("begin")
            nodes = [dict(r) for r in db.execute("select * from nodes order by name")]
            locations = read_locations(db)
            settings = self.view_settings(db)
            for n in nodes:
                loc = locations.get(n["id"], {})
                n.update(device=loc.get("device", ""), remote_path=loc.get("remote_path"))
            stacks = read_stacks(db, nodes)
            modules = read_modules(db)
            edges = [dict(r) for r in db.execute("select * from edges where review in ('pending','confirmed')")]
            runs = [dict(r) for r in db.execute("select * from runs order by rowid desc")]
            versions = [dict(r) for r in db.execute("select * from versions order by rowid desc")]
        for run in runs:
            run["details"] = json.loads(run["details"])
        return dict(root=str(self.root), name=self.root.name, nodes=nodes, edges=edges,
                    runs=runs, versions=versions, settings=settings, stacks=stacks, modules=modules,
                    host=device_name())

    def note(self, db, id, body=None, previous=None):
        if not re.fullmatch("[ner][a-f0-9]{14}", id):
            raise ValueError("记录编号无效")
        table = {"n": "nodes", "e": "edges", "r": "runs"}[id[0]]
        if not db.execute(f"select 1 from {table} where id=?", (id,)).fetchone():
            raise ValueError("记录不存在")
        path = self.internal(f"notes/{id}.md")
        old = path.read_text(encoding="utf-8-sig") if path.exists() else ""
        if body is None:
            return old
        if previous is not None and previous != old:
            raise ValueError("笔记已在其他窗口修改，请先复制草稿再刷新")
        temp = self.internal(f"notes/{uid('tmp')}")
        temp.write_text(body, encoding="utf-8")
        os.replace(temp, path)
        return body

    def diff(self, db, first, second):
        def lines(key):
            if not db.execute("select 1 from versions where digest=?", (key,)).fetchone():
                raise ValueError("快照不存在")
            return self.internal("scripts/" + key).read_text(encoding="utf-8-sig", errors="replace").splitlines()
        return "\n".join(difflib.unified_diff(lines(first), lines(second), first[:10], second[:10], lineterm=""))

    def edit(self, action, args):
        with self.connect(True) as db:
            if action == "module":
                return edit_modules(db, args)
            if action == "stack":
                return edit_stacks(db, args)
            if action == "assign":
                return assign(db, **args)
            if action == "view":
                columns, depth = int(args["columns"]), int(args["depth"])
                mode = check(args["mode"], ("family","hops"))
                if not (0 <= columns <= 16 and 0 <= depth <= 12):
                    raise ValueError("每行最多 16 个节点，关联深度最多 12")
                db.execute("create table if not exists rl_view(columns integer, depth integer, mode text)")
                db.execute("delete from rl_view")
                db.execute("insert into rl_view values(?,?,?)", (columns,depth,mode))
                return self.view_settings(db)
            if action == "node":
                return self.node(db, **args)
            if action == "edge":
                return self.edge(db, args["src"], args["dst"], args["type"])
            if action == "review":
                state = check(args["state"], ("confirmed", "dismissed"))
                if not db.execute("""update edges set review=? where id=?
                    and review in ('pending','confirmed')""", (state, args["id"])).rowcount:
                    raise ValueError("关系已变化，请刷新后重试")
            elif action == "clear":
                db.execute("update nodes set stale=0,changed=0 where id=?", (args["id"],))
            elif action == "remove":
                nid = args["id"]
                for row in db.execute("select script,details from runs"):
                    record = json.loads(row["details"])
                    if row["script"] == nid or any(x["id"] == nid for x in record["inputs"] + record["outputs"]):
                        raise ValueError("该节点有关联运行，请改为已废弃以保留历史")
                forget_member(db, nid)
                db.execute("delete from edges where src=? or dst=?", (nid, nid))
                db.execute("delete from versions where node=?", (nid,))
                db.execute("delete from nodes where id=?", (nid,))
                prune_modules(db)
            elif action == "note":
                return self.note(db, **args)
            elif action == "diff":
                return self.diff(db, **args)
            elif action == "log":
                rid = args["id"]
                if not db.execute("select 1 from runs where id=?", (rid,)).fetchone():
                    raise ValueError("无运行记录")
                with self.internal("logs/" + rid + ".log").open("rb") as f:
                    f.seek(max(0, f.seek(0, 2) - 65536))
                    return f.read().decode("utf8", errors="replace")
            else:
                raise ValueError("未知操作")
