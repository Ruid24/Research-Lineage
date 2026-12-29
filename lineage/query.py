"""Small read-only answers for projects too large to print as a whole."""
from collections import Counter

from .locations import read_locations
from .modules import read_modules
from .store import KINDS


def add_lookup_parser(commands):
    cmd = commands.add_parser("lookup", help="按名称、路径或 ID 查已有节点及直接关系，不扫描")
    cmd.add_argument("keyword", nargs="?", default="")
    cmd.add_argument("--device", help="设备名，精确匹配")
    cmd.add_argument("--kind", choices=KINDS)
    cmd.add_argument("--links", choices=("in", "out", "both"), help="列出唯一命中节点的直接关系")
    cmd.add_argument("--limit", type=int, default=8, help="默认 8 项，0 只给计数")
    cmd.add_argument("--offset", type=int, default=0, help="跳过前几项")


def summary(db):
    result = {t: db.execute(f"select count(*) from {t}").fetchone()[0]
              for t in ("nodes", "runs", "versions")}
    result["modules"] = len(read_modules(db))
    result["reviews"] = dict(db.execute("select review,count(*) from edges "
                                        "where review in ('confirmed','pending') group by review"))
    result["edges"] = sum(result["reviews"].values())
    result["node_types"] = dict(db.execute("select kind,count(*) from nodes group by kind"))
    result["issues"] = dict(db.execute("select count(case when path is not null and size is null then 1 end) missing,"
                                        " count(case when changed then 1 end) changed,"
                                        " count(case when stale then 1 end) stale from nodes").fetchone())
    locations = read_locations(db)
    devices = Counter()
    for nid, path in db.execute("select id,path from nodes"):
        loc = locations.get(nid, {})
        if path or loc.get("remote_path"):
            devices[loc.get("device") or "未标注"] += 1
    result["files_by_device"] = dict(devices)
    return result


def lookup(db, args):
    if args.limit < 0 or args.offset < 0:
        raise ValueError("数量与偏移不能为负数")
    locations = read_locations(db)
    owners = {nid: m["name"] for m in read_modules(db) for nid in m["ids"]}
    query = args.keyword.casefold().replace("\\", "/")
    hits, nodes = [], {}
    for nid, name, kind, path in db.execute("select id,name,kind,path from nodes order by name,id"):
        loc = locations.get(nid, {})
        remote, device = loc.get("remote_path"), loc.get("device", "")
        node = dict(id=nid, name=name, kind=kind)
        if path or remote:
            node["path" if path else "remote_path"] = path or remote
            node["device"] = device
        if nid in owners:
            node["module"] = owners[nid]
        nodes[nid] = node
        if (args.kind and args.kind != kind) or (args.device is not None and args.device != device):
            continue
        if any(query in term.casefold() for term in (nid, name, path or remote or "")):
            hits.append(nid)
    if query in hits:  # A stable ID always takes precedence over a filename containing it.
        hits = [query]
    page = slice(args.offset, args.offset + args.limit)
    if not args.links:
        return dict(count=len(hits), offset=args.offset, items=[nodes[nid] for nid in hits[page]])
    if len(hits) != 1:
        raise ValueError(f"匹配了 {len(hits)} 个节点，请先用 lookup 查到唯一节点 ID 再查看关系")
    focus = hits[0]
    rows = db.execute("""select id,src,dst,type,origin,review,evidence from edges
                         where (src=? or dst=?) and review in ('confirmed','pending')""", (focus, focus))
    links = []
    for eid, src, dst, kind, origin, review, evidence in rows:
        side = "in" if dst == focus else "out"
        if args.links in (side, "both"):
            links.append((eid, side, kind, origin, review, evidence, src if dst == focus else dst))
    links.sort(key=lambda link: (link[1], nodes[link[-1]]["name"], link[-1], link[2]))
    return dict(node=nodes[focus], count=len(links), offset=args.offset,
                items=[dict(id=eid, direction=side, type=kind, origin=origin, review=review,
                            evidence=evidence, other=nodes[other])
                       for eid, side, kind, origin, review, evidence, other in links[page]])
