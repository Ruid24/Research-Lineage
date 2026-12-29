import argparse
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from lineage.module_cli import add_module_parser, run_module_command
from lineage.store import Project


class ModuleCliTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.p = Project(self.root)
        self.parser = argparse.ArgumentParser()
        add_module_parser(self.parser.add_subparsers(dest="action"))
        self.a = self.p.edit("node", dict(path="raw/原始 数据.csv", device="Surface"))
        self.b = self.p.edit("node", dict(remote_path=r"D:\分析\清洗.py", device="Desktop"))
        self.c = self.p.edit("node", dict(name="结论", kind="claim"))

    def cli(self, *args):
        parsed = self.parser.parse_args(["module", *args])
        result = run_module_command(self.p, parsed)
        return json.loads(json.dumps(result))

    def test_metadata_lookup_and_rename(self):
        self.assertEqual(self.cli(), {"modules": []})
        with patch("lineage.store.fingerprint", side_effect=AssertionError("unexpected file access")):
            created = self.cli("create", "--name", "链一", "--member", r"raw\原始 数据.csv",
                               "--member", "D:/分析/清洗.py", "--member", self.c)
            mid = created["id"]
            self.assertEqual(self.cli("list")["modules"], [dict(name="链一", id=mid, count=3)])
            self.assertEqual(self.cli("update", mid, "--name", "证据")["added"], 0)
            details = self.cli("show", mid)
            self.assertEqual(details["name"], "证据")
            self.assertEqual(details["ids"], [self.a, self.b, self.c])
            self.assertEqual(details["members"][1]["device"], "Desktop")
            updated = self.cli("update", mid, "--name", "链一", "--member", str(self.root / "raw/原始 数据.csv"))
            self.assertEqual(updated["removed"], 2)
            self.assertEqual(self.cli("show", mid)["ids"], [self.a])
            self.assertEqual(self.cli("remove", mid)["removed"], 1)
            self.assertEqual(self.cli("list")["modules"], [])
            self.assertEqual(len(self.p.graph()["nodes"]), 3)

    def test_preview_never_changes_the_database(self):
        path = self.p.internal("graph.sqlite3")
        before = path.read_bytes()
        preview = self.cli("create", "--name", "甲", "--member", self.a, "--dry-run")
        self.assertTrue(preview["dry_run"])
        self.assertIsNone(preview["id"])
        self.assertEqual(path.read_bytes(), before)
        source = self.cli("create", "--name", "甲", "--member", self.a)["id"]
        target = self.cli("create", "--name", "乙", "--member", self.b)["id"]
        before = path.read_bytes()
        self.cli("--dry-run", "update", target, "--name", "乙变更", "--member", self.c)
        self.cli("remove", target, "--dry-run")
        moved = self.cli("move", target, "--member", self.a, "--dry-run")
        self.assertEqual(moved["transfers"], [dict(id=source, name="甲", count=1)])
        self.assertEqual(path.read_bytes(), before)
        self.assertEqual(self.cli("move", target, "--member", self.a), {**moved, "dry_run": False})
        self.assertEqual(self.cli("show", target)["ids"], [self.b, self.a])
        self.assertEqual(len(self.cli("list")["modules"]), 1)

    def test_ambiguous_missing_and_duplicate_member_inputs(self):
        self.p.edit("node", dict(remote_path=r"D:\分析\清洗.py", device="Other"))
        before = self.p.graph()
        for members in (["D:/分析/清洗.py"], ["missing.csv"], ["结论"], [self.a, "raw/原始 数据.csv"]):
            flags = [flag for key in members for flag in ("--member", key)]
            for preview in ([], ["--dry-run"]):
                with self.subTest(members=members, flags=preview), self.assertRaises(ValueError):
                    self.cli("create", "--name", "无效", *flags, *preview)
        self.assertEqual(before, self.p.graph())

    def test_bulk_file_and_stdin_support_long_windows_commands(self):
        ids = [f"n{i:014x}" for i in range(2400)]
        with self.p.connect(True) as db:
            db.executemany("insert into nodes(id,name,kind) values(?,?,'claim')",
                           ((nid, nid) for nid in ids))
        members = self.root / "模块成员.txt"
        body = "\r\n".join(["raw/原始 数据.csv", "", r"D:\分析\清洗.py", *ids])
        self.assertGreater(len(body), 32767)
        members.write_bytes(body.encode("utf-8-sig"))
        create = ("create", "--name", "整批导入", "--member", self.c, "--members-file", str(members))
        self.assertEqual(self.cli(*create, "--dry-run")["added"], 2403)
        self.assertEqual(self.cli()["modules"], [])
        mid = self.cli(*create)["id"]
        self.assertEqual(self.cli("show", mid)["ids"], [self.c, self.a, self.b, *ids])
        with patch("sys.stdin", io.TextIOWrapper(io.BytesIO(self.b.encode("utf-8")))):
            self.cli("update", mid, "--name", "脚本", "--members-file", "-")
        self.assertEqual(self.cli("show", mid)["ids"], [self.b])

    def test_invalid_or_empty_members_file_preserves_existing_module(self):
        mid = self.cli("create", "--name", "原模块", "--member", self.a)["id"]
        before = self.p.graph()
        members = self.root / "list.txt"
        for value in (" \n", self.a + "\n" + self.a, self.c + "\nmissing.csv"):
            members.write_text(value, encoding="utf-8")
            with self.assertRaises(ValueError):
                self.cli("update", mid, "--name", "变更", "--members-file", str(members))
            self.assertEqual(self.p.graph(), before)
        with self.assertRaises(ValueError):
            self.cli("move", mid)
