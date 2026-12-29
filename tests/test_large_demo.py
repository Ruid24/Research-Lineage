from collections import Counter
from graphlib import TopologicalSorter
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import research
from lineage.large_demo import TOPICS, large_example
from lineage.scan import files, scan


class LargeDemoTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "大型 示例"

    def test_generated_project_and_rescan(self):
        root = self.root
        project = large_example(root)
        graph = project.graph()
        nodes = {node["id"]: node["path"] for node in graph["nodes"]}
        self.assertEqual(len(nodes), 1676)
        self.assertEqual(set(nodes.values()), set(files(root)))
        self.assertEqual(len(graph["versions"]), 664)
        self.assertEqual(len(graph["edges"]), 2452)
        self.assertEqual(len(graph["modules"]), 8)
        self.assertEqual(Counter(n["device"] for n in graph["nodes"]),
                         {"研究笔记本": 320, "计算工作站": 1356})
        self.assertEqual(Counter(n for m in graph["modules"] for n in m["ids"]), Counter(nodes.keys()))

        owners = {n: m["name"] for m in graph["modules"] for n in m["ids"]}
        links = Counter()
        deps = {n: set() for n in nodes}
        for edge in graph["edges"]:
            self.assertEqual((edge["origin"], edge["review"]), ("scan", "confirmed"))
            a, b = edge["src"], edge["dst"]
            deps[b].add(a)
            if owners[a] != owners[b]:
                links[owners[a], owners[b]] += 1
        self.assertEqual(links, {(a, b): 40 for b, parents in TOPICS.items() for a in parents})
        levels = {}
        for n in TopologicalSorter(deps).static_order():
            levels[n] = 1 + max((levels[parent] for parent in deps[n]), default=0)
        self.assertEqual(Counter(levels.values()), {1: 320, 2: 320, 3: 320, 4: 344, 5: 372})
        for module in graph["modules"]:
            self.assertEqual({levels[n] for n in module["ids"]}, {1, 2, 3, 4, 5})

        # Only run scripts generated in the test's private, synthetic project.
        scripts = ["scripts/清洗/综合创新/上海/综合创新清洗_2023.py",
                   "scripts/测算/综合创新/上海/2023_上海等权测算.py",
                   "scripts/汇总/综合创新/全样本分年度与分城市比较.py"]
        outputs = [root / nodes[e["dst"]] for e in graph["edges"] if nodes[e["src"]] in scripts]
        self.assertEqual(len(outputs), 8)
        before = {path: path.read_bytes() for path in outputs}
        for script in scripts:
            subprocess.run([sys.executable, "-I", script], cwd=root, check=True, timeout=15)
        for path, content in before.items():
            self.assertEqual(path.read_bytes(), content)

        notes = {path.stem: path.read_bytes() for path in project.internal("notes").glob("*.md")}
        self.assertEqual(len(notes), 10)
        self.assertTrue(any(key.startswith("e") for key in notes))
        custom = next(iter(nodes))
        with project.connect(True) as db:
            project.note(db, custom, "保留我的修改")
        with patch("lineage.large_demo.scan", side_effect=AssertionError("重复打开时不能扫描")):
            with patch.object(research, "LARGE_DEMO", root), patch.object(research, "serve") as serve:
                self.assertEqual(research.main(["serve", "--large-demo", "--no-browser"]), 0)
                reopened = serve.call_args.args[0]
                self.assertEqual(reopened.root, root.resolve())
                self.assertEqual(serve.call_args.args[1:], (0, True, research.DEMO))
        self.assertEqual(scan(reopened), {"files": 1676, "warnings": []})
        after = reopened.graph()
        self.assertEqual({n["id"]: n["path"] for n in after["nodes"]}, nodes)
        self.assertEqual([n["device"] for n in after["nodes"]], [n["device"] for n in graph["nodes"]])
        self.assertFalse(any(n["changed"] or n["stale"] for n in after["nodes"]))
        for key in ("edges", "versions", "modules"):
            self.assertEqual(graph[key], after[key])
        with reopened.connect() as db:
            self.assertEqual(reopened.note(db, custom), "保留我的修改")
        for key, content in notes.items():
            if key != custom:
                self.assertEqual(reopened.internal(f"notes/{key}.md").read_bytes(), content)

    def test_does_not_overwrite_existing_directories(self):
        root = self.root
        root.mkdir()
        (root / "existing.csv").write_bytes(b"original")
        with self.assertRaises(ValueError):
            large_example(root)
        self.assertEqual(list(root.iterdir()), [root / "existing.csv"])
        db = root / ".lineage" / "graph.sqlite3"
        db.parent.mkdir()
        connection = sqlite3.connect(db)
        connection.execute("create table other_data (id text)")
        connection.close()
        before = db.read_bytes()
        with self.assertRaises(ValueError):
            large_example(root)
        self.assertEqual(db.read_bytes(), before)
        self.assertEqual((root / "existing.csv").read_bytes(), b"original")

    def test_interrupted_generation_leaves_no_partial_project(self):
        with patch("lineage.large_demo._build", side_effect=OSError("空间不足")):
            with self.assertRaises(OSError):
                large_example(self.root)
        self.assertEqual(list(self.root.parent.iterdir()), [])
