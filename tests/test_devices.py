from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from lineage.store import Project
from lineage.runs import run
from lineage.scan import scan
from lineage.web import open_project


class DeviceTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.p = Project(self.root)

    def test_legacy_open_and_labels(self):
        with self.p.connect(True) as db:
            db.executemany("insert into nodes(id,path,name,kind) values(?,?,?,?)",
                           [(f"n{i:014x}", path, path, "data")
                            for i, path in enumerate(["data/a.csv", "data/b.csv", "data2/c.csv"])])
            self.p.note(db, "n00000000000000", "旧记录")
            self.p.edge(db, "n00000000000000", "n00000000000001", "version", "scan")
        original = self.p.internal('graph.sqlite3').read_bytes()
        with patch("lineage.web.scan", side_effect=AssertionError("unexpected scan")):
            p, result = open_project(self.root)
        self.assertTrue(result["reused"])
        self.assertTrue(all(not n["device"] for n in p.graph()["nodes"]))
        self.assertEqual(original, p.internal('graph.sqlite3').read_bytes())
        dry = p.edit("assign", dict(device="desktop", prefix="data/", dry_run=True))
        self.assertEqual(dry["changes"], 2)
        self.assertEqual(p.edit("assign", dict(device="desktop", prefix="data"))["changes"], 2)
        self.assertEqual(p.edit("assign", dict(device="Surface", all_files=True))["changes"], 1)
        p.edit("view", dict(depth=4, mode="hops", columns=6))
        new = Project(self.root).graph()
        self.assertEqual(new["settings"], dict(depth=4, mode="hops", columns=6))
        self.assertEqual([n["device"] for n in new["nodes"]], ["desktop", "desktop", "Surface"])
        self.assertEqual(new["edges"][0]["review"], "pending")
        self.assertEqual(p.edit("note",dict(id="n00000000000000")), "旧记录")

    def test_remote_identity_and_scan(self):
        args = dict(device="desktop", remote_path=r"D:\项目\回归.R")
        with patch("lineage.store.fingerprint", side_effect=AssertionError("no file access")):
            a = self.p.edit("node", args)
            self.assertEqual(a, self.p.edit("node", dict(device="desktop", remote_path="D:/项目/回归.R")))
            b = self.p.edit("node", dict(device="Surface", remote_path="D:/项目/回归.R"))
            self.assertNotEqual(a, b)
            self.p.edit("edge", dict(src=a,dst=b,type="version"))
            scan(self.p)
        with self.assertRaises(sqlite3.IntegrityError):
            self.p.edit("assign", dict(device="both", all_files=True, overwrite=True))
        self.assertEqual({n["device"] for n in self.p.graph()["nodes"]}, {"desktop","Surface"})
        self.assertEqual(len(self.p.graph()["edges"]), 1)
        self.p.edit("remove", dict(id=a))
        self.assertEqual(len(self.p.graph()["nodes"]), 1)

    def test_local_scan_preserves_tags(self):
        script = self.root / "make.py"
        script.write_text("open('out.csv','w').write('result')", encoding="utf8")
        with patch.dict("os.environ", LINEAGE_DEVICE="Surface"):
            scan(self.p)
            node = next(n for n in self.p.graph()["nodes"] if n["path"]=="make.py")
            self.assertEqual(node["device"], "Surface")
            self.p.edit("node", dict(id=node["id"], device="desktop"))
            scan(self.p)
            _, code = run(self.p, "make.py", [], ["out.csv"], device="compute")
        self.assertEqual(code, 0)
        details = self.p.graph()["runs"][0]["details"]
        self.assertEqual(details["device"], "compute")
        self.assertEqual(details["script"]["device"], "desktop")
        self.assertEqual(details["outputs"][0]["device"], "Surface")
