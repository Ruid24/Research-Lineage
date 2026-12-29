"""Build a reproducible, entirely synthetic multi-module project on first use."""
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile

from .scan import scan
from .store import Project

LARGE_DEMO = Path(__file__).resolve().parents[1] / "示例项目" / "区域创新协作网络（大型示例）"
YEARS = range(2019, 2024)
CITIES = ("上海", "宁波", "厦门", "青岛", "武汉", "成都", "西安", "合肥")
REGIONS = {"全样本": CITIES, "沿海城市": CITIES[:4], "内陆城市": CITIES[4:]}

# Each module's city estimates also take the same city and year from the
# indicated upstream panels. These are file dependencies, not synthetic edges.
TOPICS = {
    "企业研发": (),
    "高校科研": (),
    "联合专利": ("企业研发", "高校科研"),
    "论文合作": ("高校科研",),
    "人才流动": ("企业研发", "论文合作"),
    "技术转让": ("企业研发", "联合专利"),
    "产学研协同": ("联合专利", "论文合作"),
    "综合创新": ("人才流动", "技术转让", "产学研协同"),
}

_SCRIPT = '''"""虚构数据演示。在项目根目录下运行。"""
import csv
from pathlib import Path

rows = []
'''


def _read(paths):
    return _SCRIPT + "".join(
        f'with Path({path!r}).open(encoding="utf-8") as stream:\n'
        '    rows.extend(csv.DictReader(stream))\n'
        for path in paths
    )


def _save(path, header, expression):
    return (f'with Path({path!r}).open("w", encoding="utf-8", newline="") as stream:\n'
            f'    out = csv.writer(stream, lineterminator="\\n")\n'
            f'    out.writerow({header.split(",")!r})\n'
            f'    out.writerows({expression})\n')


def _panel(topic, city, year):
    return f"data/{topic}/{city}/跨域占比_{year}.csv"


def _build(project, progress=None):
    members = {topic: [] for topic in TOPICS}
    scores = {}
    notes = {}
    expected = set()
    count = 0

    def emit(topic, path, text):
        nonlocal count
        target = project.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("x", encoding="utf-8", newline="") as output:
            output.write(text)
        members[topic].append(path)
        count += 1
        if progress and (count % 32 == 0 or count == 1676):
            progress("generate", count, 1676)

    def emit_script(topic, path, text, inputs, outputs):
        emit(topic, path, text)
        expected.update((file, path, "input") for file in inputs)
        expected.update((path, file, "output") for file in outputs)

    for index, (topic, upstream) in enumerate(TOPICS.items()):
        for city_no, city in enumerate(CITIES):
            for year in YEARS:
                raw = f"raw/{topic}/{city}/{year}年{city}{topic}记录.csv"
                panel = _panel(topic, city, year)
                result = f"results/{topic}/{city}/{city}_{year}_{topic}得分.csv"
                # Generate deterministic counts without running any scripts.
                local = 45 + (index * 11 + city_no * 13 + year * 7) % 57
                distant = 15 + (index * 19 + city_no * 7 + year * 3) % 39
                emit(topic, raw, f"城市,年度,联系范围,模拟次数\n{city},{year},市内,{local}\n"
                     f"{city},{year},跨市,{distant}\n")

                ratio = f"{distant / (distant + local):.6f}"
                scores[topic, city, year] = float(ratio)
                header = "城市,年度,跨域占比"
                clean = _read([raw]) + (
                    'counts = {r["联系范围"]: int(r["模拟次数"]) for r in rows}\n'
                    'ratio = counts["跨市"] / sum(counts.values())\n'
                ) + _save(panel, header, '[(rows[0]["城市"], rows[0]["年度"], f"{ratio:.6f}")]')
                emit_script(topic, f"scripts/清洗/{topic}/{city}/{topic}清洗_{year}.py",
                            clean, [raw], [panel])
                emit(topic, panel, f"{header}\n{city},{year},{ratio}\n")

                sources = (topic, *upstream)
                mean = sum(scores[t, city, year] for t in sources) / len(sources)
                header = "城市,年度,纳入维度,等权得分"
                inputs = [_panel(t, city, year) for t in sources]
                analysis = _read(inputs) + (
                    'score = sum(float(r["跨域占比"]) for r in rows) / len(rows)\n'
                ) + _save(result, header, '[(rows[0]["城市"], rows[0]["年度"], len(rows), f"{score:.6f}")]')
                script = f"scripts/测算/{topic}/{city}/{year}_{city}等权测算.py"
                emit_script(topic, script, analysis, inputs, [result])
                emit(topic, result, f"{header}\n{city},{year},{len(sources)},{mean:.6f}\n")
                if city == CITIES[0] and year == YEARS[-1]:
                    notes[script] = (
                        f"### {city} · {year} 年{topic}\n\n"
                        f"取同一城市、同一年度的{'、'.join(sources)}跨域占比，按维度等权平均。"
                        "可沿输入连线核对分母。所有观测均为模拟值。"
                    )

        # The regional tables compare within-topic ratios. They consume the
        # intermediate panels directly, so all results stay on the fifth layer.
        for region, cities in REGIONS.items():
            paths = [_panel(topic, city, y) for city in cities for y in YEARS]
            program = _read(paths) + (
                'values = {(r["城市"], int(r["年度"])): float(r["跨域占比"]) for r in rows}\n'
                f'cities, years = {cities!r}, {tuple(YEARS)!r}\n'
            )
            folder = f"results/{topic}/区域比较/{region}"
            yearly = f"{folder}/分年均值.csv"
            by_city = f"{folder}/分城市均值.csv"
            outputs = [yearly, by_city]
            program += _save(yearly, "年度,城市等权均值",
                             '[(y, f"{sum(values[c, y] for c in cities) / len(cities):.6f}") for y in years]')
            program += _save(by_city, "城市,五年均值",
                             '[(c, f"{sum(values[c, y] for y in years) / len(years):.6f}") for c in cities]')
            emit(topic, yearly, "年度,城市等权均值\n" + "".join(
                f"{y},{sum(scores[topic, c, y] for c in cities) / len(cities):.6f}\n" for y in YEARS))
            emit(topic, by_city, "城市,五年均值\n" + "".join(
                f"{c},{sum(scores[topic, c, y] for y in YEARS) / len(YEARS):.6f}\n" for c in cities))
            if topic == "综合创新" and region == "全样本":
                for y in YEARS[1:]:
                    delta = f"{folder}/跨市创新协作占比相较上一年度的城市差异与方向对照表_{y}.csv"
                    outputs.append(delta)
                    header = "城市,年度,占比变化"
                    program += _save(delta, header,
                                     f'[(c, {y}, f"{{values[c, {y}] - values[c, {y-1}]:.6f}}") for c in cities]')
                    emit(topic, delta, header + "\n" + "".join(
                        f"{c},{y},{scores[topic,c,y] - scores[topic,c,y-1]:.6f}\n" for c in cities))
                notes[yearly] = ("### 全样本口径\n\n每个城市权重相同，计算综合创新原始跨市占比的均值。"
                                 "城市得分表另加入人才、技术转让与产学研协同三个维度，二者口径不同。")
            emit_script(topic, f"scripts/汇总/{topic}/{region}分年度与分城市比较.py",
                        program, paths, outputs)

    report = scan(project, progress=progress)
    if report["warnings"]:
        raise ValueError(f"大型示例扫描未完成，{report['warnings'][0]}")
    # Use fictional device labels to demonstrate filtering. All example files
    # still live under this single local directory.
    _demo_devices(project)
    graph = project.graph()
    nodes = {n["path"]: n["id"] for n in graph["nodes"]}
    if set(nodes) != {path for paths in members.values() for path in paths}:
        raise ValueError("大型示例扫描结果与生成的文件不一致")
    # The templates declare all their inputs and outputs as literals. Verify
    # the static scanner's links before marking this generated fixture reviewed.
    if {(nodes[a], nodes[b], kind) for a, b, kind in expected} != {
            (e["src"], e["dst"], e["type"]) for e in graph["edges"]}:
        raise ValueError("大型示例未能识别全部输入输出关系")
    with project.connect(True) as db:
        db.execute("update edges set review='confirmed' where origin='scan' and review='pending'")
        for path, note in notes.items():
            project.note(db, nodes[path], note)
        ref = db.execute("select id from edges where src=? and dst=?",
                         (nodes[_panel("人才流动", "上海", 2023)],
                          nodes["scripts/测算/综合创新/上海/2023_上海等权测算.py"])).fetchone()
        project.note(db, ref[0], "上海 2023 年人才流动的跨市占比，作为综合创新测算的一个等权分量。")
    for topic, paths in members.items():
        project.edit("module", dict(op="create", name=topic, ids=[nodes[path] for path in paths]))


def _demo_devices(project):
    project.edit("assign", dict(device="计算工作站", all_files=True, overwrite=True))
    project.edit("assign", dict(device="研究笔记本", prefix="raw", overwrite=True))


def large_example(root, progress=None):
    """Publish only a fully generated example. Never regenerate an existing project."""
    root = Path(root).absolute()
    database = root / ".lineage" / "graph.sqlite3"
    if root.exists():
        if not database.is_file():
            raise ValueError(f"大型示例目录已被占用，请保留原有内容并改用新目录。{root}")
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
            tables = {r[0] for r in db.execute("select name from sqlite_master where type='table'")}
        if not {"nodes", "edges", "versions", "runs"} <= tables:
            raise ValueError("目标目录中存在其他数据库，已保留原文件")
        return Project(root)

    root.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".rl-", dir=root.parent) as staging:
        scratch = Path(staging) / "example"
        scratch.mkdir()
        _build(Project(scratch), progress)
        if root.exists():
            raise ValueError("生成期间目标目录已被占用，未覆盖任何文件")
        scratch.rename(root)
    return Project(root)
