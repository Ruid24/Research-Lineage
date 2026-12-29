"""Research Lineage command line."""
import argparse
import json
import sqlite3
import sys
from pathlib import Path

from lineage.demo import example
from lineage.large_demo import LARGE_DEMO, large_example
from lineage.runs import run
from lineage.scan import scan
from lineage.store import Project, KINDS, TYPES, STATES
from lineage.web import serve, open_project
from lineage.module_cli import add_module_parser, run_module_command
from lineage.query import add_lookup_parser, lookup, summary

DEMO = Path(__file__).resolve().parent / "示例项目" / "年度专利合作网络"


def main(argv):
    parser = argparse.ArgumentParser(description="Research Lineage · 科研文件溯源")
    parser.add_argument("-p", "--project", type=Path, help="论文项目根目录")
    commands = parser.add_subparsers(dest="action", required=True)
    web = commands.add_parser("serve", help="打开本地界面，未指定项目时打开示例")
    web.add_argument("--port", type=int, default=0)
    web.add_argument("--no-browser", action="store_true")
    web.add_argument("--large-demo", action="store_true", help="打开区域创新协作网络大型示例")
    scanner = commands.add_parser("scan", help="扫描项目文件及推断关系")
    scanner.add_argument("--full", action="store_true")
    scanner.add_argument("--dry-run", action="store_true", help="预览文件和待核实关系的变化，不写入项目或快照")
    scanner.add_argument("--changes", action="store_true", help="扫描更新并列出本次变化")
    scanner.add_argument("--limit", type=int, help="各类变化最多输出多少项，0 只给计数，默认 12")
    commands.add_parser("graph", help="导出关系及运行记录 JSON")
    add_module_parser(commands)
    add_lookup_parser(commands)
    commands.add_parser("summary", help="读取旧库计数和设备统计，不扫描项目")
    device = commands.add_parser("device", help="按文件 ID 或目录批量补设备，默认只填空白")
    device.add_argument("name")
    scope = device.add_mutually_exclusive_group(required=True)
    scope.add_argument("--id", dest="ids", action="append")
    scope.add_argument("--prefix", help="相对目录或文件路径")
    scope.add_argument("--all", dest="all_files", action="store_true")
    device.add_argument("--overwrite", action="store_true")
    device.add_argument("--dry-run", action="store_true")
    add = commands.add_parser("add", help="登记节点")
    add.add_argument("path", nargs="?")
    add.add_argument("--name", default="")
    add.add_argument("--kind", choices=KINDS)
    add.add_argument("--status", choices=STATES)
    add.add_argument("--device", help="文件所在设备名")
    add.add_argument("--remote-path", help="仅登记其他设备上的路径，不访问此文件")
    link = commands.add_parser("link", help="确认关系，端点可使用文件路径或节点 ID")
    link.add_argument("src")
    link.add_argument("type", choices=TYPES)
    link.add_argument("dst")
    annotate = commands.add_parser("note", help="读写 Markdown")
    annotate.add_argument("id")
    annotate.add_argument("--text")
    annotate.add_argument("--file", type=Path)
    track = commands.add_parser("run", help="记录一次运行，在 -- 后可指定完整命令")
    track.add_argument("script")
    track.add_argument("-i", "--input", action="append", default=[])
    track.add_argument("-o", "--output", action="append", required=True)
    track.add_argument("--params", type=json.loads, default={})
    track.add_argument("--seed")
    track.add_argument("--device", help="本次命令执行所在设备名，默认当前主机名")
    for cmd in (track, add, link):
        cmd.add_argument("--note")
    split = argv.index("--") if "--" in argv else len(argv)
    args = parser.parse_args(argv[:split])
    if args.action == "serve":
        if args.large_demo:
            if args.project is not None:
                parser.error("--large-demo 与 --project 只能选择一个")
            project = large_example(LARGE_DEMO)
        elif args.project:
            project, opened = open_project(args.project)
            print(opened)
        else:
            project = example(DEMO, annual=True)
        serve(project, args.port, args.no_browser, DEMO)
        return 0
    existing_only = args.action in ("summary", "lookup", "device", "module", "graph", "note")
    if existing_only and not (Path(args.project or ".") / ".lineage" / "graph.sqlite3").is_file():
        raise ValueError("未找到原有记录库，请确认 -p 指向包含 .lineage 的项目根目录")
    project = Project(args.project or ".", initialize=not (
        args.action in ("summary", "lookup", "device", "module", "graph") or args.action == "scan" and args.dry_run))
    if args.action == "scan":
        limit = 12 if args.limit is None and args.changes else args.limit
        result = scan(project, args.full, dry_run=args.dry_run, report_limit=limit)
    elif args.action == "graph":
        result = project.graph()
    elif args.action == "module":
        result = run_module_command(project, args)
    elif args.action == "device":
        result = project.edit("assign", dict(device=args.name, ids=args.ids, prefix=args.prefix,
                                             all_files=args.all_files, overwrite=args.overwrite,
                                             dry_run=args.dry_run))
    elif args.action in ("summary", "lookup"):
        with project.connect() as db:
            db.execute("begin")
            result = summary(db) if args.action == "summary" else lookup(db, args)
    elif args.action == "run":
        rid, code = run(project, args.script, args.input, args.output, argv[split+1:],
                        args.params, args.seed, args.note, args.device)
        print(rid, "exit", code, project.internal(f"logs/{rid}.log"))
        if code:
            print(project.edit("log", dict(id=rid)), file=sys.stderr)
        return code
    else:
        with project.connect(True) as db:
            if args.action == "note":
                print(project.note(db, args.id, args.file.read_text(encoding="utf-8-sig") if args.file else args.text))
                return 0
            if args.action == "add":
                result = project.node(db, args.path, args.name, args.kind, args.status,
                                      device=args.device, remote_path=args.remote_path)
            else:
                def resolve(key):
                    if db.execute("select id from nodes where id=?", (key,)).fetchone():
                        return key
                    return project.node(db, key)
                result = project.edge(db, resolve(args.src), resolve(args.dst), args.type)
            if args.note:
                project.note(db, result, args.note)
    print(json.dumps(result, ensure_ascii=False, indent=2) if isinstance(result, dict) else result)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (ValueError, OSError, sqlite3.Error) as exc:
        sys.exit(str(exc))
