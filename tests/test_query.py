from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from lineage.store import Project
import research


class LookupTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.p = Project(self.root)
        self.local = self.p.edit("node", dict(path="原始/合作.csv", device="笔记本"))
        self.remote = self.p.edit("node", dict(remote_path=r"D:\原始\合作.csv", device="工作站"))
        self.script = self.p.edit("node", dict(path="清洗.py", device="笔记本"))
        self.p.edit("module", dict(op="create", name="清洗", ids=[self.script]))
        with self.p.connect(True) as db:
            self.p.edge(db, self.local, self.script, "input", "scan", "清洗.py 第 1 行")
            self.p.edge(db, self.remote, self.script, "input")
            self.p.edge(db, self.script, self.p.node(db, name="输出"), "output")
            ignored = self.p.edge(db, self.script, self.p.node(db, name="取消"), "output")
        self.p.edit("review", dict(id=ignored, state="dismissed"))

    def cli(self, *args):
        out = io.StringIO()
        with redirect_stdout(out), patch("lineage.store.fingerprint", side_effect=AssertionError):
            research.main(["-p", str(self.root), *args])
        return json.loads(out.getvalue())

    def test_devices_counts_evidence_paging_and_no_writes(self):
        before = self.p.internal("graph.sqlite3").read_bytes()
        summary = self.cli("summary")
        self.assertEqual(summary["reviews"], {"pending": 1, "confirmed": 2})
        self.assertEqual(summary["issues"], {"missing": 2, "changed": 0, "stale": 0})
        self.assertEqual(self.cli("lookup", "--kind", "script")["items"][0]["module"], "清洗")
        self.assertEqual(self.cli("lookup", "原始\\合作.csv", "--limit", "0"),
                         dict(count=2, items=[], offset=0))
        other = self.cli("lookup", "合作", "--device", "工作站")["items"][0]
        self.assertEqual(other["remote_path"], "D:/原始/合作.csv")
        self.assertNotIn("path", other)
        with self.assertRaisesRegex(ValueError, "唯一"):
            self.cli("lookup", "合作", "--links", "out")
        with self.assertRaisesRegex(ValueError, "负数"):
            self.cli("lookup", "合作", "--offset", "-1")
        hits = self.cli("lookup", self.script, "--links", "both")
        self.assertEqual(hits["count"], 3)
        self.assertEqual(self.cli("lookup", "清洗.py", "--links", "in")["count"], 2)
        self.assertEqual(self.cli("lookup", "清洗.py", "--links", "out")["count"], 1)
        pages = [self.cli("lookup", self.script, "--links", "both", "--limit", "1",
                          "--offset", str(i))["items"][0] for i in range(3)]
        self.assertEqual(pages, hits["items"])
        self.assertEqual(next(e for e in pages if e["other"]["id"] == self.local)["evidence"], "清洗.py 第 1 行")
        self.assertEqual(before, self.p.internal("graph.sqlite3").read_bytes())

    def test_no_new_database_on_typo(self):
        folder = self.root / "other"
        folder.mkdir()
        for action in ["summary", "module", "lookup", "graph"]:
            with self.assertRaisesRegex(ValueError, "未找到"):
                research.main(["-p", str(folder), action])
        self.assertFalse((folder / ".lineage").exists())
