"""Operate on existing project metadata without scanning the project tree."""
import argparse
from contextlib import closing
from pathlib import Path
import posixpath
import sqlite3
import sys

from .locations import read_locations
from .modules import edit_modules, read_modules


def add_module_parser(commands):
    parser = commands.add_parser("module", help="查看和管理跨层模块，不扫描文件")
    parser.set_defaults(dry_run=False)
    parser.add_argument("--dry-run", action="store_true", help="仅预览变更")
    actions = parser.add_subparsers(dest="module_op")
    actions.add_parser("list", help="列出模块、ID 和成员数")
    actions.add_parser("show", help="显示成员和设备路径").add_argument("id")
    for op, help_text in (("create", "新建模块"), ("update", "重命名或替换全部成员"),
                          ("move", "将节点移入现有模块"), ("remove", "解散模块，保留原节点")):
        cmd = actions.add_parser(op, help=help_text)
        if op != "create":
            cmd.add_argument("id", help="模块 ID")
        if op in ("create", "update"):
            cmd.add_argument("--name", required=True, help="模块名称")
        if op != "remove":
            cmd.add_argument("--member", action="append",
                             help="已有节点的文件路径或 ID，可重复；更新时省略则只改名")
            cmd.add_argument("--members-file", metavar="FILE",
                             help="UTF-8 清单，每行一个节点 ID 或路径，- 表示标准输入")
        cmd.add_argument("--dry-run", action="store_true", default=argparse.SUPPRESS, help="仅预览变更")


def _members(db):
    locations = read_locations(db)
    members = {}
    for nid, name, kind, path in db.execute("select id,name,kind,path from nodes"):
        loc = locations.get(nid, {})
        members[nid] = dict(id=nid, name=name, kind=kind, path=path or loc.get("remote_path"),
                            device=loc.get("device", ""))
    return members


def _resolve_ids(db, root, keys):
    # Exact metadata lookup only, even for an offline device or a missing local file.
    members = _members(db)
    paths = {}
    for nid, item in members.items():
        if item["path"]:
            path = posixpath.normpath(item["path"].replace("\\", "/"))
            paths.setdefault(path, set()).add(nid)
    ids = []
    prefix = root.as_posix().rstrip("/") + "/"
    for key in keys:
        if key in members:
            ids.append(key)
            continue
        path = posixpath.normpath(key.replace("\\", "/"))
        candidates = paths.get(path, set())
        if path.startswith(prefix):
            candidates = candidates | paths.get(path[len(prefix):], set())
        if not candidates:
            raise ValueError(f"找不到已登记的节点 {key}，请使用已有路径或节点 ID")
        if len(candidates) > 1:
            raise ValueError(f"路径对应多个设备或节点，请改用节点 ID {key}")
        ids.append(next(iter(candidates)))
    return ids


def _member_keys(args):
    """Read the list before acquiring SQLite's write lock, especially for stdin."""
    keys = list(args.member or [])
    if args.members_file is not None:
        if args.members_file == "-":
            data = sys.stdin.buffer.read().decode("utf-8-sig")
        else:
            data = Path(args.members_file).read_text(encoding="utf-8-sig")
        lines = [entry for entry in data.splitlines() if entry.strip()]
        if not lines:
            raise ValueError("成员清单为空，未修改模块")
        keys.extend(lines)
    if not keys and args.module_op != "update":
        raise ValueError("请通过 --member 或 --members-file 指定模块成员")
    return keys


def _command(db, project, args, keys):
    op = args.module_op or "list"
    before = read_modules(db)
    if op == "list":
        return dict(modules=[dict(id=m["id"], name=m["name"], count=len(m["ids"])) for m in before])
    request = dict(op=op)
    original = None
    if op != "create":
        original = next((m for m in before if m["id"] == args.id), None)
        if original is None:
            raise ValueError("模块不存在，请通过 module list 查看模块 ID")
        request["id"] = args.id
    if op == "show":
        members = _members(db)
        return dict(**original, members=[members[nid] for nid in original["ids"]])
    if op in ("create", "update"):
        request["name"] = args.name
    if op != "remove":
        request["ids"] = (_resolve_ids(db, project.root, keys) if keys
                          else original["ids"])
    after = edit_modules(db, request)
    current = (after[-1] if op == "create" else
               next((m for m in after if m["id"] == args.id), None))
    old_ids = set(original["ids"]) if original else set()
    new_ids = set(current["ids"]) if current else set()
    added = new_ids - old_ids
    return dict(op=op, dry_run=args.dry_run,
                id=None if op == "create" and args.dry_run else (current or original)["id"],
                name=(current or original)["name"], count=len(new_ids),
                added=len(added), removed=len(old_ids - new_ids),
                transfers=[dict(id=m["id"], name=m["name"], count=len(added.intersection(m["ids"])))
                           for m in before if not added.isdisjoint(m["ids"])])


def run_module_command(project, args):
    write = args.module_op in ("create", "update", "move", "remove")
    keys = _member_keys(args) if args.module_op in ("create", "update", "move") else None
    if write and args.dry_run:
        # Run the real validation and SQL on an in-memory copy, without a write
        # transaction or rollback journal on the original database.
        with closing(sqlite3.connect(":memory:")) as copy:
            with project.connect() as source:
                source.backup(copy)
            copy.row_factory = sqlite3.Row
            copy.execute("pragma foreign_keys=on")
            return _command(copy, project, args, keys)
    with project.connect(write) as db:
        if not write:
            db.execute("begin")
        return _command(db, project, args, keys)
