"""Device annotations are independent of the legacy file identity and history."""
import os
import socket
from pathlib import PureWindowsPath, PurePosixPath


def device_name(name=None):
    if name is None:
        name = os.environ.get("LINEAGE_DEVICE") or socket.gethostname()
    if not isinstance(name, str) or len(name.strip()) > 80 or any(ord(c) < 32 for c in name):
        raise ValueError("设备名称限 80 个字符，不可含控制字符")
    return name.strip()


def remote_name(path):
    if not path or not isinstance(path, str) or "\0" in path:
        raise ValueError("请填写远端文件路径")
    # Treat the path strictly as metadata, including drive letters and UNC paths.
    p = PureWindowsPath(path) if "\\" in path or PureWindowsPath(path).drive else PurePosixPath(path)
    if not p.name or ".." in p.parts:
        raise ValueError("远端路径须包含文件名且不能包含 ..")
    return p.as_posix()


def read_locations(db):
    if not db.execute("select 1 from sqlite_master where type='table' and name='rl_locations'").fetchone():
        return {}
    return {r["node"]: dict(r) for r in db.execute("select * from rl_locations")}


def set_location(db, nid, device, remote_path=None):
    name = device_name(device)
    if remote_path and not name:
        raise ValueError("远端文件必须填写所在设备")
    db.execute("""create table if not exists rl_locations(
        node text primary key references nodes(id) on delete cascade,
        device text not null, remote_path text, unique(device,remote_path))""")
    db.execute("""insert into rl_locations values(?,?,?) on conflict(node) do update set
        device=excluded.device,remote_path=excluded.remote_path""", (nid, name, remote_path))


def assign(db, device, ids=None, prefix=None, all_files=False, overwrite=False, dry_run=False):
    """Change labels only, without touching fingerprints or reading any project files."""
    name = device_name(device)
    if not name:
        raise ValueError("请填写设备名")
    if sum([bool(ids), prefix is not None, bool(all_files)]) != 1:
        raise ValueError("请选择节点、目录或全部文件中的一种范围")
    if prefix is not None:
        prefix = prefix.replace("\\", "/").removeprefix("./").rstrip("/")
        if not prefix or ".." in prefix.split("/"):
            raise ValueError("请填写项目相对目录")
    locations = read_locations(db)
    requested = set(ids or [])
    targets = []
    matched = 0
    for row in db.execute("select id,path from nodes"):
        nid = row["id"]
        loc = locations.get(nid, {})
        path = row["path"] or loc.get("remote_path")
        if not path or (ids and nid not in requested):
            continue
        if prefix is not None and not (path == prefix or path.startswith(prefix + "/")):
            continue
        matched += 1
        if (loc.get("device") and not overwrite) or loc.get("device") == name:
            continue
        targets.append((nid, loc.get("remote_path")))
    if ids and matched != len(requested):
        raise ValueError("选区包含未知节点或非文件节点，请重新选择")
    if not dry_run:
        for nid, remote in targets:
            set_location(db, nid, name, remote)
    return dict(device=name, matched=matched, changes=len(targets), dry_run=dry_run)
