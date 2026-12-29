"""Conservative static discovery. Never import or execute project code."""
import ast
import json
import os
import re
from collections import defaultdict
from pathlib import Path

from .store import KNOWN
from .changes import compare, scan_connection, snapshot

SKIP = {"node_modules", "venv", "__pycache__", "renv", "site-packages", "env", "dist", "build"}
is_junction = getattr(os.path, "isjunction", lambda p: Path(p).resolve() != Path(p))
VERSION = re.compile(r"^(.*?)[._ -]?(?:v|ver|版本)(\d+(?:\.\d+)*)$", re.I)


def files(root, onerror=None):
    for base, dirs, names in os.walk(root, onerror=onerror):
        keep = []
        for name in sorted(dirs):
            if name.startswith(".") or name.lower() in SKIP:
                continue
            folder = Path(base) / name
            try:
                if not folder.is_symlink() and not is_junction(folder):
                    keep.append(name)
            except (OSError, RuntimeError) as exc:
                if onerror:
                    onerror(OSError(None, str(exc), str(folder)))
        dirs[:] = keep
        for name in sorted(names):
            path = Path(base) / name
            if name.startswith((".", "~", "#")) or path.suffix.lower() not in KNOWN:
                continue
            try:
                if not path.is_symlink():
                    yield path.relative_to(root).as_posix()
            except OSError as exc:
                if onerror:
                    onerror(exc)


MAX_YEARS = 150
MAX_REF_LENGTH = 4096


def _call_name(func):
    return func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else ""


def _years(node):
    """Only expand short, literal year sequences with strictly bounded endpoints."""
    if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
            and node.func.id == "range" and not node.keywords and 2 <= len(node.args) <= 3):
        args = []
        for arg in node.args:
            sign = 1
            if isinstance(arg, ast.UnaryOp) and isinstance(arg.op, ast.USub):
                sign, arg = -1, arg.operand
            if not isinstance(arg, ast.Constant) or type(arg.value) is not int:
                return None
            args.append(sign * arg.value)
        if not (1800 <= args[0] <= 2199 and 1799 <= args[1] <= 2200):
            return None
        if len(args) == 3 and not 1 <= abs(args[2]) <= 400:
            return None
        years = range(*args)
        if 0 < len(years) <= MAX_YEARS:
            return [str(y) for y in years]
    elif isinstance(node, (ast.List, ast.Tuple)) and 0 < len(node.elts) <= MAX_YEARS:
        years = []
        for item in node.elts:
            if not isinstance(item, ast.Constant) or not re.fullmatch(r"(?:18|19|20|21)[0-9]{2}", str(item.value)):
                return None
            years.append(str(item.value))
        return years
    return None


def _join(parts):
    if not parts or not all(parts) or sum(map(len, parts)) + len(parts) > MAX_REF_LENGTH:
        return None
    if any(part.startswith(("/", "\\")) or ":" in part for part in parts[1:]):
        return None
    return "/".join(parts)


class _PythonRefs(ast.NodeVisitor):
    """Resolve static strings and a single literal year loop, without evaluating Python."""

    def __init__(self):
        self.values = {}
        self.refs = {}
        self.in_year_loop = False
        self.remaining = 300_000

    def visit(self, node):
        self.remaining -= 1
        if self.remaining < 0:
            raise ValueError("脚本静态解析超出规模限制")
        return super().visit(node)

    def val(self, node):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return node.value if len(node.value) <= MAX_REF_LENGTH else None
        if isinstance(node, ast.Name):
            value = self.values.get(node.id)
            return value if isinstance(value, str) else None
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Div, ast.Add)):
            a, b = self.val(node.left), self.val(node.right)
            if a is not None and b is not None and len(a) + len(b) <= MAX_REF_LENGTH:
                return _join([a, b]) if isinstance(node.op, ast.Div) else a + b
        if isinstance(node, ast.JoinedStr):
            result = ""
            for item in node.values:
                if isinstance(item, ast.FormattedValue):
                    if item.conversion not in (-1, 115):
                        return None
                    part = self.val(item.value)
                    if item.format_spec:
                        spec = self.val(item.format_spec)
                        if spec not in ("d", "04d") or not re.fullmatch("[0-9]{4}", part or ""):
                            return None
                else:
                    part = self.val(item)
                if part is None or len(result) + len(part) > MAX_REF_LENGTH:
                    return None
                result += part
            return result
        if isinstance(node, ast.Call) and not node.keywords:
            method = _call_name(node.func)
            if method == "str" and len(node.args) == 1:
                return self.val(node.args[0])
            if method in ("Path", "PurePath", "join", "joinpath"):
                parts = [self.val(arg) for arg in node.args]
                if method == "joinpath":
                    if not isinstance(node.func, ast.Attribute):
                        return None
                    parts.insert(0, self.val(node.func.value))
                if method == "join" and isinstance(node.func, ast.Attribute):
                    if _call_name(node.func.value) != "path":
                        return None
                return _join(parts)
        return None

    def visit_Assign(self, node):
        self.visit(node.value)
        value = _years(node.value) or self.val(node.value)
        for target in node.targets:
            if isinstance(target, ast.Name):
                self.values[target.id] = value

    def visit_AnnAssign(self, node):
        if node.value:
            self.visit(node.value)
        if isinstance(node.target, ast.Name):
            self.values[node.target.id] = _years(node.value) or self.val(node.value)

    def visit_AugAssign(self, node):
        self.visit(node.value)
        if isinstance(node.target, ast.Name):
            self.values.pop(node.target.id, None)

    def visit_FunctionDef(self, node):
        outer = self.values
        self.values = outer.copy()
        for param in ast.walk(node.args):
            if isinstance(param, ast.arg):
                self.values.pop(param.arg, None)
        for statement in node.body:
            self.visit(statement)
        self.values = outer

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_If(self, node):
        self.visit(node.test)
        outer = self.values
        self.values = outer.copy()
        for statement in node.body:
            self.visit(statement)
        yes = self.values
        self.values = outer.copy()
        for statement in node.orelse:
            self.visit(statement)
        self.values = {k: v for k, v in self.values.items() if yes.get(k) == v}

    def loop(self, target, iterable, body, allow_expand=True):
        self.visit(iterable)
        outer, nested = self.values, self.in_year_loop
        years = None
        if not nested and allow_expand and isinstance(target, ast.Name):
            years = _years(iterable)
            if isinstance(iterable, ast.Name) and isinstance(outer.get(iterable.id), list):
                years = outer[iterable.id]
        assigned = {n.id for statement in [target, *body] for n in ast.walk(statement)
                    if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)}
        for year in years or [None]:
            self.values = outer.copy()
            for name in assigned:
                self.values.pop(name, None)
            if year:
                self.in_year_loop = True
                self.values[target.id] = year
            for statement in body:
                self.visit(statement)
        self.values, self.in_year_loop = outer, nested
        return assigned

    def visit_For(self, node):
        simple = not any(isinstance(n, (ast.Break, ast.Continue, ast.Return, ast.If, ast.IfExp, ast.Match))
                         for item in node.body for n in ast.walk(item))
        for name in self.loop(node.target, node.iter, node.body, simple):
            self.values.pop(name, None)
        for statement in node.orelse:
            self.visit(statement)

    def visit_ListComp(self, node):
        if len(node.generators) == 1:
            gen = node.generators[0]
            self.loop(gen.target, gen.iter, [node.elt], not gen.ifs)
        else:
            self.generic_visit(node)

    visit_GeneratorExp = visit_ListComp
    visit_SetComp = visit_ListComp

    def visit_Call(self, call):
        self.generic_visit(call)
        if isinstance(call.func, ast.Attribute) and isinstance(call.func.value, ast.Name):
            name = call.func.value.id
            if isinstance(self.values.get(name), list):
                self.values.pop(name)
        method = _call_name(call.func).lower()
        kwargs = {k.arg: self.val(k.value) for k in call.keywords}
        path = self.val(call.args[0]) if call.args else None
        path = path or next((kwargs[k] for k in ("path", "file", "fname", "path_or_buf", "filepath_or_buffer",
                                                  "excel_writer") if k in kwargs), None)
        receiver = self.val(call.func.value) if isinstance(call.func, ast.Attribute) else None
        if method == "open":
            idx = 0 if receiver else 1
            mode = kwargs.get("mode") or (self.val(call.args[idx]) if len(call.args) > idx else "")
            path = receiver or path
            output = any(c in (mode or "") for c in "wax")
        elif method in ("read_text", "read_bytes", "write_text", "write_bytes"):
            path, output = receiver, method.startswith("write")
        elif method.startswith(("read_", "load", "scan_")) or method in ("genfromtxt", "imread"):
            output = False
        elif method.startswith(("write_", "save", "to_", "dump")) or method in ("imwrite", "excelwriter"):
            output = True
            if method.startswith("dump") and len(call.args) > 1:
                path = self.val(call.args[1])
        else:
            return
        if path:
            if len(self.refs) >= 10_000:
                raise ValueError("脚本文件引用数量超出限制")
            self.refs.setdefault((path, "output" if output else "input", call.lineno), None)


def python_refs(text):
    finder = _PythonRefs()
    finder.visit(ast.parse(text))
    yield from finder.refs


_R_QUOTE = r'"(?:[^"\\\n]|\\.)*"' + r"|'(?:[^'\\\n]|\\.)*'"
_R_CALL = re.compile(_R_QUOTE + r"|#[^\n]*|\b((?:read|write|load|save|ggsave|fread|fwrite|source|png|pdf)[\w.]*)\s*\(", re.I)
_R_TOKEN = re.compile(_R_QUOTE + r"|#[^\n]*|[(),\[\]{}]")


def _r_args(text, start):
    """Split only the top-level arguments; keep nested calls such as file.path intact."""
    depth = 0
    args = []
    for token in _R_TOKEN.finditer(text, start, start + MAX_REF_LENGTH):
        value = token[0]
        if value in ("(", "{", "["):
            depth += 1
        elif value in (",", ")") and not depth:
            args.append(text[start:token.start()].strip())
            if value == ")":
                return args
            start = token.end()
        elif value in (")", "}", "]"):
            depth -= 1
    return []


def _r_path(arg):
    if re.fullmatch(_R_QUOTE, arg):
        return arg[1:-1].replace("\\\\", "\\")
    match = re.fullmatch(r"file\.path\s*\((.*)\)", arg, re.S)
    if match:
        parts = _r_args(arg, arg.index("(") + 1)
        if all(re.fullmatch(_R_QUOTE, part) for part in parts):
            return _join([part[1:-1].replace("\\\\", "\\") for part in parts])
    return None


def r_refs(text):
    line, previous = 1, 0
    for call in _R_CALL.finditer(text):
        if not call[1]:
            continue
        line += text.count("\n", previous, call.start())
        previous = call.start()
        name = call[1].lower()
        args = _r_args(text, call.end())
        named = next((m[1] for arg in args
                      if (m := re.fullmatch(r"(?:file|filename|path|con|input|dsn)\s*=\s*(.*)", arg, re.S))), None)
        pos = 1 if name.startswith(("write", "fwrite", "saverds")) else 0
        arg = named or (args[pos] if len(args) > pos else "")
        path = _r_path(arg)
        if path:
            mode = "input" if name.startswith(("read", "load", "source", "fread")) else "output"
            yield path, mode, line


def references(path, text):
    suffix = Path(path).suffix.lower()
    if suffix in (".py", ".ipynb"):
        if suffix == ".ipynb":
            text = "\n".join("".join(c["source"]) for c in json.loads(text)["cells"] if c["cell_type"] == "code")
            text = re.sub(r"(?m)^\s*[%!].*$", "", text)
        yield from python_refs(text)
        return
    if suffix in (".r", ".rmd", ".qmd"):
        yield from r_refs(text)
        return
    for i, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if line.startswith(("#", "*", "//", "%")):
            continue
        if suffix == ".tex":
            for cmd, file in re.findall(r"\\(input|include|includegraphics|addbibresource|bibliography)\s*(?:\[.*?\])?\s*\{([^}]+)\}", line.split("%")[0]):
                if not Path(file).suffix:
                    file += {"input": ".tex", "include": ".tex", "bibliography": ".bib"}.get(cmd, "")
                yield file, "cite", i
        elif suffix == ".do":
            m = re.match(r'(use|merge|append|import \w+|save|export \w+|graph export)\b[^"]*"([^"]+)"', line, re.I)
            if m:
                yield m[2], "output" if m[1].lower().startswith(("save", "export", "graph")) else "input", i
        elif suffix in (".jl", ".m"):
            for m in re.finditer(r"""\b((?:read|write|load|save|ggsave|fread|fwrite|source|png|pdf)[\w.]*)\s*\([^)]*?["']([^"']+)["']""", line, re.I):
                yield m[2], "input" if m[1].lower().startswith(("read", "load", "source", "fread")) else "output", i


def scan(project, full=False, *, dry_run=False, report_limit=None, progress=None):
    if dry_run and report_limit is None:
        report_limit = 12
    if report_limit is not None and report_limit < 0:
        raise ValueError("预览数量不能为负数")
    warnings = []
    inaccessible = set()

    def report_progress(phase, count=0, total=0):
        if progress and (count % 32 == 0 or count == total):
            progress(phase, count, total)

    def unreadable(exc):
        # A temporary access failure is not evidence that files were removed.
        path = Path(exc.filename or project.root)
        rel = path.relative_to(project.root).as_posix() if path.is_relative_to(project.root) else "."
        inaccessible.add(rel)
        warnings.append(f"{rel} 无法列出，保留上次的文件和关系记录。{exc}")

    report_progress("enumerate")
    found = list(files(project.root, unreadable))
    if "." in inaccessible:
        raise ValueError(f"无法读取项目根目录，已取消扫描。{warnings[0]}")
    def protected(path):
        return inaccessible and (path in inaccessible or
                                 any(p.as_posix() in inaccessible for p in Path(path).parents))

    with scan_connection(project, dry_run) as db:
        if report_limit is not None:
            previous = snapshot(db)
        skipped, changed = set(), set()

        def register(path):
            # A locked file or a script changed mid-snapshot should not undo the
            # rest of the scan, or invalidate its own existing downstream graph.
            db.execute("savepoint one_file")
            try:
                return project.node(db, path, full=full, save_snapshot=not dry_run,
                                    changed_ids=changed)
            except (OSError, ValueError, RuntimeError) as e:
                db.execute("rollback to one_file")
                skipped.add(path)
                warnings.append(f"{path} 无法读取，跳过本次更新。{e}")
            finally:
                db.execute("release one_file")
            return None

        report_progress("read", 0, len(found))
        for index, path in enumerate(found, 1):
            register(path)
            report_progress("read", index, len(found))
        nodes = {n["path"]: n for n in db.execute("select * from nodes where path is not null")}
        for path in nodes.keys() - set(found):
            if protected(path):
                skipped.add(path)
            else:
                register(path)
        versions = defaultdict(list)
        lookup = {os.path.normcase(k): v["id"] for k, v in nodes.items()}
        discovered = {}
        for index, path in enumerate(found):
            report_progress("infer", index, len(found))
            if path in skipped:
                continue
            node = nodes[path]
            p = Path(path)
            version = VERSION.match(p.stem)
            if version and version[1] and len(version[2]) <= 64:
                group = (p.parent, version[1].lower(), p.suffix.lower())
                versions[group].append((tuple(map(int, version[2].split("."))), node["id"]))
            if p.suffix.lower() not in {".py",".ipynb",".r",".rmd",".qmd",".do",".jl",".m",".tex"}:
                continue
            if node["size"] is None or node["size"] > 4 * 1024**2:
                skipped.add(path)
                warnings.append(path + " 超过解析大小或已移动")
                continue
            try:
                text = (project.root / path).read_text(encoding="utf-8-sig")
                refs = list(references(path, text))
            except (ValueError, SyntaxError, RecursionError, KeyError, TypeError, AttributeError, OSError) as e:
                skipped.add(path)
                warnings.append(f"{path} 解析失败 {e}")
                continue
            for ref, link, line in refs:
                if not ref or any(x in ref for x in ("*", "?", "$", "{", "}", "\0", "://")):
                    continue
                if ref.startswith(("\\\\", "//")):
                    continue
                # Most static references are paths that were just registered.
                # Reuse the verified index instead of probing the filesystem
                # twice for each edge, especially for large annual series.
                key = None
                candidates = []
                ref_path = Path(ref)
                if ref_path.drive and os.path.normcase(ref_path.drive) != os.path.normcase(project.root.drive):
                    continue
                for candidate in dict.fromkeys((ref_path, p.parent / ref)):
                    if not candidate.anchor and ".." not in candidate.parts:
                        rel = candidate.as_posix()
                        key = lookup.get(os.path.normcase(rel))
                        if key:
                            break
                    try:
                        rel = project.relative(candidate)
                    except (ValueError, OSError, RuntimeError):
                        continue
                    candidates.append(rel)
                    key = lookup.get(os.path.normcase(rel))
                    if link == "cite" and not Path(rel).suffix:
                        for ext in (".pdf", ".png", ".jpg", ".eps"):
                            if key:
                                break
                            key = lookup.get(os.path.normcase(rel + ext))
                    if key:
                        break
                if (not key and link == "output" and candidates and candidates[0] not in skipped
                        and not protected(candidates[0])
                        and ref_path.suffix.lower() in KNOWN):
                    key = register(candidates[0])
                    if key:
                        lookup[os.path.normcase(candidates[0])] = key
                if key and key != node["id"]:
                    a, b = (node["id"], key) if link == "output" else (key, node["id"])
                    discovered[a, b, link] = f"{path} · 第 {line} 行 · {ref}"
        # Keep prior evidence on a failed read. Only replace pending edges
        # after parsing so the stale ones cannot block reversed dependencies.
        report_progress("infer", len(found), len(found))
        report_progress("validate")
        project.invalidate_all(db, changed)
        if skipped:
            db.execute("create temporary table unreadable(id text primary key)")
            db.executemany("insert into unreadable values(?)",
                           [(nodes[p]["id"],) for p in skipped if p in nodes])
            db.execute("""update edges set review='inactive' where review='pending'
                          and src not in unreadable and dst not in unreadable""")
        else:
            db.execute("update edges set review='inactive' where review='pending'")
        project.scan_edges(db, discovered)
        for group in versions.values():
            group.sort()
            for (_, a), (_, b) in zip(group, group[1:]):
                project.edge(db, a, b, "version", "scan", "文件名中的版本号")
        report_progress("finish")
        report = {"files": len(found), "warnings": warnings}
        if report_limit is not None:
            report.update(dry_run=dry_run, changes=compare(previous, snapshot(db), report_limit))
    return report
