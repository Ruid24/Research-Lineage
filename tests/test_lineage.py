import json
import subprocess
from pathlib import Path
import sys
import tempfile
import unittest

from lineage.demo import example
from lineage.runs import run
from lineage.scan import scan
from lineage.store import Project


class LineageTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.project = Project(self.root)

    def write(self, path, data):
        dest = self.root / path
        dest.parent.mkdir(exist_ok=True, parents=True)
        dest.write_text(data, encoding="utf-8")
        return dest

    def test_scan(self):
        self.write("raw/a.csv", "x\n1")
        self.write("v1.py", 'from pathlib import Path\nsrc=Path("raw")/"a.csv"\ndf=pd.read_csv(src)\ndf.to_csv("data/b.csv")\nraise Exception()')
        self.write("data/b.csv", "x\n2")
        self.write("model.R", 'x <- read.csv("data/b.csv")\nwrite.csv(x, "results/plot.csv")')
        self.write("results/plot.csv", "x\n3")
        self.write("main.tex", "\\input{tbl}\n\\includegraphics{fig}")
        self.write("tbl.tex", "Table 1")
        self.write("fig.pdf", "")
        self.write("prep.do", 'use "sample.dta", clear\nsave "clean.dta", replace')
        self.write("sample.dta", "")
        self.write(".git/ignore.csv", "")
        self.write("broken.py", "if (")
        for _ in range(2):
            report = scan(self.project)
            self.assertEqual(len(report["warnings"]), 1)
            g = self.project.graph()
            self.assertEqual(len(g["edges"]), 8)
            self.assertTrue(all(e["review"] == "pending" for e in g["edges"]))
            self.assertFalse(any(n["path"].startswith(".") for n in g["nodes"]))
        a, b = g["edges"][:2]
        self.project.edit("review", {"id": a["id"], "state": "confirmed"})
        self.project.edit("review", {"id": b["id"], "state": "dismissed"})
        scan(self.project)
        edges = {e["id"]:e for e in self.project.graph()["edges"]}
        self.assertEqual(edges[a["id"]]["review"], "confirmed")
        self.assertNotIn(b["id"], edges)

    def test_versions_and_impact(self):
        self.write("network_v2.py", "print(2)")
        self.write("network_v10.py", "print(10)")
        scan(self.project)
        g = self.project.graph()
        edge = g["edges"][0]
        self.assertEqual(edge["type"], "version")
        self.assertEqual(next(n["name"] for n in g["nodes"] if n["id"] == edge["src"]), "network_v2.py")
        with self.project.connect(True) as db:
            t = self.project.node(db, name="图 2", kind="result")
            h = self.project.node(db, name="假设 H1", kind="claim")
            self.project.edge(db, edge["src"], t, "output")
            self.project.edge(db, t, h, "cite")
            with self.assertRaises(ValueError):
                self.project.edge(db, h, edge["src"], "input")
        self.write("network_v2.py", "print(3)")
        scan(self.project)
        g = self.project.graph()
        self.assertEqual({n["id"] for n in g["nodes"] if n["stale"]}, {t, h})
        versions = [v["digest"] for v in g["versions"] if v["node"]==edge["src"]]
        diff = self.project.edit("diff", {"first":versions[1], "second":versions[0]})
        self.assertIn("+print(3)", diff)
        self.project.edit("clear", {"id": h})
        self.assertFalse(next(n["stale"] for n in self.project.graph()["nodes"] if n["id"] == h))

    def test_notes(self):
        nid = self.project.edit("node", {"name":"结论", "kind":"claim"})
        self.project.edit("note", {"id":nid, "body":"# 中文\n"})
        self.assertEqual(Project(self.root).edit("note", {"id":nid}), "# 中文\n")
        with self.assertRaises(ValueError):
            self.project.edit("note", {"id":nid, "body":"x", "previous":""})
        with self.assertRaises(ValueError):
            self.project.edit("note", {"id":"../test"})
        with self.assertRaises(ValueError):
            self.project.edit("node", {"path":"../test.csv"})

    def test_runs(self):
        self.write("脚本.py", 'import os\nfrom pathlib import Path\nprint("完成")\nPath("y.csv").write_text(os.environ["LINEAGE_SEED"])')
        self.write("输入 x.csv", "x")
        args = self.project, "脚本.py", ["输入 x.csv"], ["y.csv"]
        for seed in (10, 11):
            rid, code = run(*args, seed=seed, params={"a":seed}, note="run")
            self.assertEqual(code, 0)
            self.assertIn("完成", self.project.edit("log", {"id":rid}))
            self.assertEqual(self.project.edit("note", {"id":rid}), "run")
        g = self.project.graph()
        self.assertEqual(len(g["edges"]), 2)
        self.assertEqual(len(g["runs"]), 2)
        new, old = [r["details"] for r in g["runs"]]
        self.assertEqual(new["params"]["a"], 11)
        self.assertEqual(len(new["inputs"][0]["digest"]), 64)
        self.assertNotEqual(new["outputs"][0]["digest"], old["outputs"][0]["digest"])
        with self.assertRaises(ValueError):
            self.project.edit("remove", {"id":new["script"]["id"]})
        self.assertEqual(run(*args, command=[sys.executable, "-c", "pass"])[1], 125)

    def test_failure(self):
        self.write("fail.py", 'raise SystemExit(4)')
        args = self.project, "fail.py", [], ["y.csv"]
        self.assertEqual(run(*args)[1], 4)
        self.assertEqual(run(*args, command=[sys.executable, "-c", "pass"])[1], 125)
        self.assertEqual(run(*args, command=["missing-interpreter-000000"])[1], 127)
        self.assertEqual(len(self.project.graph()["edges"]), 0)

    def test_removal_and_rescan(self):
        f = self.write("source.csv", "x")
        self.write("test.py", 'df = pd.read_csv("source.csv")')
        scan(self.project)
        f.unlink()
        scan(self.project)
        g = self.project.graph()
        self.assertTrue(next(n["changed"] for n in g["nodes"] if n["path"]=="source.csv"))
        edge = g["edges"][0]["id"]
        self.project.edit("note", {"id":edge, "body":"备注"})
        self.write("test.py", "pass")
        scan(self.project)
        self.assertFalse(self.project.graph()["edges"])
        self.write("test.py", 'df = pd.read_csv("source.csv")')
        scan(self.project)
        self.assertEqual(self.project.graph()["edges"][0]["id"], edge)
        self.assertEqual(self.project.edit("note", {"id":edge}), "备注")

    def test_example(self):
        p = example(self.root/"example")
        g = p.graph()
        self.assertEqual(len(g["nodes"]), 10)
        self.assertEqual(len(g["runs"]), 3)
        self.assertEqual(len(g["edges"]), 14)
        self.assertEqual(sum(e["review"]=="pending" for e in g["edges"]), 2)
        self.assertIn("0.67", (p.root/"results/表2_稳健性.tex").read_text(encoding="utf-8"))

    def test_cli(self):
        root = self.root / "论文 项目"
        root.mkdir()
        self.write("论文 项目/源 数据.csv", "1")
        self.write("论文 项目/生成表格.py",
                   'from pathlib import Path\nPath("表 2.tex").write_text(Path("源 数据.csv").read_text())')
        entry = Path(__file__).resolve().parents[1] / "research.py"

        def cli(*args):
            return subprocess.check_output([sys.executable, "-X", "utf8", str(entry), "-p", str(root), *args],
                                           cwd=self.root, encoding="utf8").strip()

        cli("scan")
        cli("run", "生成表格.py", "-i", "源 数据.csv", "-o", "表 2.tex",
            "--seed", "42", "--params", '{"year":2009}', "--", sys.executable, "生成表格.py")
        claim = cli("add", "--kind", "claim", "--name", "假设 1")
        edge = cli("link", "表 2.tex", "cite", claim, "--note", "支持假设")
        self.assertEqual(cli("note", edge), "支持假设")
        report = json.loads(cli("graph"))
        self.assertEqual(report["runs"][0]["details"]["params"], {"year":2009})
        self.assertEqual(report["runs"][0]["details"]["seed"], "42")
        self.assertEqual(len(report["edges"]), 3)
        self.assertTrue(all(e["review"]=="confirmed" for e in report["edges"]))
