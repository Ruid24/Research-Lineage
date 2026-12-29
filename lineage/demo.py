"""A small, synthetic, executable example."""
from pathlib import Path

from .runs import run
from .store import Project
from .scan import scan

BUILD = '''import csv

with open("raw/企业名录.csv", encoding="utf-8") as f:
    firms = {r["企业"]: r["行业"] for r in csv.DictReader(f)}
with open("raw/合作专利.csv", encoding="utf-8") as f:
    patents = list(csv.DictReader(f))

with open("data/合作网络_v1.csv", "w", newline="", encoding="utf-8") as f:
    writer = csv.writer(f)
    writer.writerow(["行业A", "行业B"])
    for p in patents:
        a, b = firms[p["申请人"]], firms[p["合作者"]]
        writer.writerow([a, b])
'''
SUMMARY = r'''import csv

def summarize(source, target):
    rows = list(csv.DictReader(source))
    share = sum(r["行业A"] == r["行业B"] for r in rows) / len(rows)
    target.write(r"\begin{tabular}{lr}" + "\n")
    target.write("合作次数 & " + str(len(rows)) + r" \\" + "\n")
    target.write(f"同行业占比 & {share:.2f}" + r" \\" + "\n")
    target.write(r"\end{tabular}" + "\n")

with open("data/合作网络_v1.csv", encoding="utf-8") as a, open("results/表1_全样本.tex", "w", encoding="utf-8") as b:
    summarize(a, b)
with open("data/合作网络_v2.csv", encoding="utf-8") as a, open("results/表2_稳健性.tex", "w", encoding="utf-8") as b:
    summarize(a, b)
'''


def example(root: Path, annual=False):
    if root.exists():
        if not (root / ".lineage/graph.sqlite3").is_file():
            raise ValueError(f"示例路径已被占用 {root}")
        return Project(root)
    root.mkdir(parents=True)
    project = Project(root)
    raw = ["raw/企业名录.csv", "raw/合作专利.csv"]
    scripts = ["scripts/构建网络_v1.py", "scripts/构建网络_v2.py", "scripts/描述性统计.py"]
    data = ["data/合作网络_v1.csv", "data/合作网络_v2.csv"]
    results = ["results/表1_全样本.tex", "results/表2_稳健性.tex"]
    files = {
        raw[0]: "企业,行业\n甲,C35\n乙,C35\n丙,D44\n丁,C25\n",
        raw[1]: "申请人,合作者\n甲,乙\n乙,丁\n丙,甲\n丁,丙\n乙,甲\n",
        scripts[0]: BUILD,
        scripts[1]: BUILD.replace("v1", "v2").replace("        writer.writerow([a, b])",
            '        if "D44" in (a, b):\n            continue\n        writer.writerow([a, b])'),
        scripts[2]: SUMMARY,
        "main.tex": "\\documentclass{ctexart}\n\\begin{document}\n\\section{描述性统计}\n"
                    "\\input{results/表1_全样本.tex}\n\\section{稳健性检验}\n\\input{results/表2_稳健性.tex}\n\\end{document}\n"
    }
    if annual:
        # Partition the same five fictitious observations into a real series.
        header, *records = files.pop(raw.pop()).splitlines()
        for year, record in enumerate(records, 2019):
            name = f"raw/合作专利_{year}.csv"
            files[name] = header + "\n" + record + "\n"
            raw.append(name)
        for script in scripts[:2]:
            files[script] = files[script].replace(
                'with open("raw/合作专利.csv", encoding="utf-8") as f:\n    patents = list(csv.DictReader(f))',
                'patents = []\nfor year in range(2019, 2024):\n'
                '    with open(f"raw/合作专利_{year}.csv", encoding="utf-8") as f:\n'
                '        patents.extend(csv.DictReader(f))')
    for name, contents in files.items():
        path = root / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(contents, encoding="utf-8")
    for sub in ["data", "results"]:
        (root / sub).mkdir()
    for i in range(3):
        rid, code = run(project, scripts[i], raw if i < 2 else data, [data[i]] if i < 2 else results,
                        params=[{"sample": "全样本"}, {"exclude": "D44"}, {"metric": "同行业占比"}][i],
                        note=["保留全部行业。", "排除涉及 D44 的合作。", "比较两组样本。"][i])
        if code:
            raise ValueError(project.edit("log", dict(id=rid)))
    scan(project)
    with project.connect(True) as db:
        db.execute("update edges set review='confirmed',origin='manual' where type='version'")
        selected = db.execute("select id from nodes where path=?", (scripts[1],)).fetchone()[0]
        project.note(db, selected, """### 为什么剔除 D44？

检验电力行业是否影响企业间的合作模式。保留全样本作为对照，单独构建稳健性检验网络。

### 相对 v1 的修改

- 排除任一方属于 **D44** 的合作
- 保持其他行业的匹配规则不变

### 论文位置

稳健性检验 · 表 2

> 示例使用虚构的企业与专利记录。""")
        edge = db.execute("select id from edges where src=? and type='output'", (selected,)).fetchone()[0]
        project.note(db, edge, "### 生成行业合作边表\n\n由企业名称匹配行业代码。每行代表一次合作，保留重复申请。")
    return project
