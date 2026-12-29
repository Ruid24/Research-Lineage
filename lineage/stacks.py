"""Project-local display state. Stacking never rewrites graph identities."""
import json
import uuid

from .locations import read_locations


def _files(db):
    locations = read_locations(db)
    return {node for node, path in db.execute("select id,path from nodes")
            if path or locations.get(node, {}).get("remote_path")}


def _drop(state, group):
    state["groups"].remove(group)
    # A manual stack can have separate projections on different graph layers.
    key = group["id"]
    state["expanded"] = [k for k in state["expanded"]
                         if k != key and not k.startswith(key + ":")]


def read_stacks(db, nodes=None):
    if not db.execute("select 1 from sqlite_master where type='table' and name='rl_stacks'").fetchone():
        return dict(enabled=True, expanded=[], groups=[])
    state = json.loads(db.execute("select state from rl_stacks where id=1").fetchone()[0])
    if state["groups"]:
        # An older application can still delete nodes without knowing about stacks.
        valid = (_files(db) if nodes is None else
                 {n["id"] for n in nodes if n["path"] or n["remote_path"]})
        for group in state["groups"][:]:
            group["ids"] = [nid for nid in group["ids"] if nid in valid]
            if len(group["ids"]) < 2:
                _drop(state, group)
    return state


def _save(db, state):
    # Called under Project.edit's immediate transaction, including the initial read.
    db.execute("""create table if not exists rl_stacks(
                  id integer primary key check(id=1), state text not null)""")
    db.execute("""insert into rl_stacks values(1,?)
                  on conflict(id) do update set state=excluded.state""",
               (json.dumps(state, ensure_ascii=False, separators=(",", ":")),))
    return state


def forget_member(db, nid):
    state = read_stacks(db)
    for group in state["groups"]:
        if nid in group["ids"]:
            group["ids"].remove(nid)
            if len(group["ids"]) < 2:
                _drop(state, group)
            _save(db, state)
            return


def _scope(value):
    # Match the JSON.stringify key produced for a file in web/series.js.
    try:
        parts = json.loads(value)
    except (ValueError, RecursionError):
        raise ValueError("规则的匹配范围格式无效") from None
    if (not isinstance(parts, list) or len(parts) != 6
            or not all(isinstance(parts[i], str) for i in (0, 2, 3, 4))
            or not isinstance(parts[1], bool)
            or type(parts[5]) is not int or parts[5] < 0):
        raise ValueError("规则的匹配范围格式无效")
    return json.dumps(parts, ensure_ascii=False, separators=(",", ":"))


def edit_stacks(db, args):
    state = read_stacks(db)
    if "previous" in args and state != args["previous"]:
        raise ValueError("堆叠或命名规则已在其他窗口修改。本次未写入，请刷新后重试。")
    op = args.get("op")
    if op == "enable":
        if not isinstance(args.get("enabled"), bool):
            raise ValueError("请指定是否启用堆叠")
        state["enabled"] = args["enabled"]
    elif op == "expand":
        key = args.get("key")
        if not isinstance(key, str) or not key.strip() or not isinstance(args.get("expanded"), bool):
            raise ValueError("请指定堆叠及其展开状态")
        expanded = state["expanded"]
        if args["expanded"] and key not in expanded:
            expanded.append(key)
        elif not args["expanded"] and key in expanded:
            expanded.remove(key)
    elif op == "reset":
        state["expanded"] = []
    elif op == "rule":
        fields = {}
        for field in ("scope", "name", "prefix", "suffix"):
            value = args.get(field, "")
            if not isinstance(value, str):
                raise ValueError("规则内容应为文本")
            fields[field] = value.strip()
        if not fields["scope"] or not fields["name"] or not (fields["prefix"] or fields["suffix"]):
            raise ValueError("请选择目录、填写规则名称，并至少指定一个文件名前缀或后缀")
        fields["scope"] = _scope(fields["scope"])
        rules = state.setdefault("rules", [])
        if any(all(r[k] == fields[k] for k in ("scope","prefix","suffix")) for r in rules):
            raise ValueError("已有相同规则")
        rules.append(dict(id="rule" + uuid.uuid4().hex[:14], **fields))
    elif op == "unrule":
        rules = state.get("rules", [])
        key = args.get("id")
        rule = next((r for r in rules if r["id"] == key), None)
        if not rule:
            raise ValueError("规则不存在，请刷新后重试")
        rules.remove(rule)
        if not rules:
            del state["rules"]
        state["expanded"] = [k for k in state["expanded"] if k != key]
    elif op in ("create", "update"):
        current = None
        if op == "update":
            current = next((g for g in state["groups"] if g["id"] == args.get("id")), None)
            if current is None:
                raise ValueError("手动堆叠不存在，请刷新后重试")
        name = args.get("name")
        ids = args.get("ids")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("请输入堆叠名称")
        if (not isinstance(ids, list) or len(ids) < 2 or not all(isinstance(n, str) for n in ids)
                or len(ids) != len(set(ids))):
            raise ValueError("请选择至少两个不同的文件，不能重复选择")
        requested = set(ids)
        if not requested.issubset(_files(db)):
            raise ValueError("所选节点包含非文件或已移除的文件，请刷新后重试")
        for group in state["groups"]:
            if group is not current and not requested.isdisjoint(group["ids"]):
                raise ValueError("所选文件已在其他手动堆叠中，请先解散原堆叠")
        if current is None:
            current = dict(id="s" + uuid.uuid4().hex[:14])
            state["groups"].append(current)
        current.update(name=name.strip(), ids=ids)
    elif op == "remove":
        group = next((g for g in state["groups"] if g["id"] == args.get("id")), None)
        if group is None:
            raise ValueError("手动堆叠不存在，请刷新后重试")
        _drop(state, group)
    else:
        raise ValueError("未知的堆叠操作")
    return _save(db, state)
