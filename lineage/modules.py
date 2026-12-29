"""Explicit project modules, independent of layers, stacks and file paths."""
import uuid


def _exists(db):
    return db.execute(
        "select 1 from sqlite_master where type='table' and name='rl_modules'"
    ).fetchone() is not None


def _ensure_tables(db):
    # Keep DDL inside Project.edit's transaction. executescript would commit first.
    db.execute("""create table if not exists rl_modules(
        id text primary key, name text not null)""")
    db.execute("""create table if not exists rl_module_members(
        node text primary key references nodes(id) on delete cascade,
        module text not null references rl_modules(id) on delete cascade,
        position integer not null, unique(module,position))""")


def read_modules(db):
    if not _exists(db):
        return []
    # Older clients can delete nodes. Hide empty modules even before the next edit.
    modules = {}
    for mid, name, nid in db.execute("""
        select g.id, g.name, m.node from rl_modules g
        join rl_module_members m on g.id=m.module
        join nodes n on n.id=m.node
        order by g.rowid, m.position"""):
        if mid not in modules:
            modules[mid] = dict(id=mid, name=name, ids=[])
        modules[mid]["ids"].append(nid)
    return list(modules.values())


def prune_modules(db):
    if _exists(db):
        db.execute("""delete from rl_modules where not exists
            (select 1 from rl_module_members where module=rl_modules.id)""")


def edit_modules(db, args):
    """The caller holds an immediate transaction for validation and all changes."""
    op = args.get("op")
    if op not in ("create", "update", "move", "remove"):
        raise ValueError("未知的模块操作")
    modules = read_modules(db)
    # Web editors can stay open while the CLI or another window edits the same
    # project. Compare against the state the user actually reviewed, under the
    # same immediate transaction that will write the membership changes.
    if "previous" in args and args["previous"] != modules:
        raise ValueError("模块已在其他窗口或命令行中修改。本次未写入，请刷新后核对成员再保存。")
    mid = args.get("id")
    new = op == "create" or (op == "move" and mid in (None, ""))
    target = None if new else next((m for m in modules if m["id"] == mid), None)
    if not new and target is None:
        raise ValueError("模块不存在，请刷新后重试")
    if op == "remove":
        db.execute("delete from rl_modules where id=?", (mid,))
        return read_modules(db)

    name = args.get("name")
    if (new or op == "update") and (not isinstance(name, str) or not name.strip()):
        raise ValueError("请输入模块名称")
    ids = args.get("ids")
    if (not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids)
            or len(ids) != len(set(ids))):
        raise ValueError("请选择至少一个原始节点，不能重复选择")
    requested = set(ids)
    if not requested.issubset(row[0] for row in db.execute("select id from nodes")):
        raise ValueError("所选节点不存在，请刷新后重试")
    if op != "move":
        for module in modules:
            if module is not target and not requested.isdisjoint(module["ids"]):
                raise ValueError("所选节点已属于其他模块，请使用移动操作")

    if new:
        _ensure_tables(db)
        mid = "m" + uuid.uuid4().hex[:14]
        db.execute("insert into rl_modules(id,name) values(?,?)", (mid, name.strip()))
    elif op == "update":
        db.execute("update rl_modules set name=? where id=?", (name.strip(), mid))
    if op == "move":
        if target:
            existing = set(target["ids"])
            ids = target["ids"] + [nid for nid in ids if nid not in existing]
        db.executemany("delete from rl_module_members where node=?", ((nid,) for nid in ids))
    elif op == "update":
        db.execute("delete from rl_module_members where module=?", (mid,))
    db.executemany("insert into rl_module_members(node,module,position) values(?,?,?)",
                   ((nid, mid, index) for index, nid in enumerate(ids)))
    prune_modules(db)
    return read_modules(db)
