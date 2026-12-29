from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
import tempfile
import unittest

from lineage.scan import scan
from lineage.store import Project
from lineage.web import open_project


class ModuleTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.project = Project(self.root)
        self.source = self.root / "来源.csv"
        self.source.write_text("id\n1\n", encoding="utf8")
        self.a = self.project.edit("node", dict(path=self.source, kind="raw"))
        self.b = self.project.edit("node", dict(device="桌面", remote_path="D:/脚本/分析.R"))
        self.c = self.project.edit("node", dict(name="假设一", kind="claim"))
        self.d = self.project.edit("node", dict(name="假设二", kind="claim"))

    def module(self, op, **args):
        return self.project.edit("module", dict(op=op, **args))

    def test_legacy_read_and_failed_first_edit_leave_database_unchanged(self):
        db = self.project.internal("graph.sqlite3")
        before = db.read_bytes()
        project, report = open_project(self.root)
        self.assertTrue(report["reused"])
        self.assertEqual(project.graph()["modules"], [])
        with self.assertRaises(ValueError):
            self.module("create", name="模块", ids=[self.a, "不存在"])
        self.assertEqual(db.read_bytes(), before)

    def test_files_concepts_stacks_and_edges_survive_module_lifecycle(self):
        edge = self.project.edit("edge", dict(src=self.a, dst=self.b, type="input"))
        self.project.edit("edge", dict(src=self.b, dst=self.c, type="output"))
        self.project.edit("note", dict(id=edge, body="按地区分组"))
        self.project.edit("stack", dict(op="create", name="原始文件组", ids=[self.a, self.b]))
        before = self.project.graph()
        group, = self.module("create", name=" 跨层模块 ", ids=[self.c, self.a, self.b])
        self.assertRegex(group["id"], "^m[0-9a-f]{14}$")
        self.assertEqual(group["name"], "跨层模块")
        self.assertEqual(group["ids"], [self.c, self.a, self.b])
        self.assertEqual(Project(self.root).graph()["modules"], [group])
        revised = self.module("update", id=group["id"], name="新名称", ids=[self.c])
        self.assertEqual(revised, [dict(id=group["id"], name="新名称", ids=[self.c])])
        self.assertEqual(self.module("remove", id=group["id"]), [])
        self.assertEqual(self.project.graph(), before)
        self.assertEqual(self.project.edit("note", dict(id=edge)), "按地区分组")

    def test_bad_requests_cannot_move_members(self):
        first, = self.module("create", name="甲", ids=[self.a, self.b])
        before = self.module("create", name="乙", ids=[self.c])
        for request in (
                dict(op="create", name="冲突", ids=[self.d, self.a]),
                dict(op="create", name="重复", ids=[self.d, self.d]),
                dict(op="create", name="空组", ids=[]),
                dict(op="create", name="   ", ids=[self.d]),
                dict(op="update", id=first["id"], name="覆盖", ids=[self.b, self.c]),
                dict(op="update", id=first["id"], name="非数组", ids=self.a),
                dict(op="move", id=first["id"], ids=[self.c, "不存在"]),
                dict(op="move", id="无效", name="不能新建", ids=[self.a]),
                dict(op="move", ids=[self.a]),
                dict(op="move", id="", name="空组", ids=[]),
                dict(op="remove", id="不存在"),
                dict(op="typo")):
            with self.subTest(args=request), self.assertRaises(ValueError):
                self.module(**request)
            self.assertEqual(self.project.graph()["modules"], before)

    def test_move_existing_new_and_repeat(self):
        first, = self.module("create", name="甲", ids=[self.a, self.b])
        _, second = self.module("create", name="乙", ids=[self.c])
        groups = self.module("move", id=first["id"], ids=[self.d, self.a, self.c])
        self.assertEqual(groups, [{**first, "ids": [self.a, self.b, self.d, self.c]}])
        self.assertEqual(self.module("move", id=first["id"], ids=[self.c]), groups)
        groups = self.module("move", id="", name="新模块", ids=[self.c, self.d])
        self.assertEqual(groups[0], first)
        self.assertEqual(groups[1]["ids"], [self.c, self.d])
        self.assertNotEqual(groups[1]["id"], second["id"])
        only, = self.module("move", name="汇总", ids=[self.d, self.c, self.b, self.a])
        self.assertEqual(Project(self.root).graph()["modules"], [only])
        self.assertEqual(only["ids"], [self.d, self.c, self.b, self.a])

    def test_scan_missing_and_restored_file_keep_membership(self):
        initial = self.module("create", name="证据", ids=[self.a, self.c])
        scan(self.project)
        self.source.unlink()
        scan(self.project)
        self.assertEqual(self.project.graph()["modules"], initial)
        self.source.write_text("id\n2\n", encoding="utf8")
        scan(self.project)
        self.assertEqual(Project(self.root).graph()["modules"], initial)

    def test_delete_member_prunes_only_empty_modules(self):
        self.module("create", name="甲", ids=[self.a, self.b])
        first, second = self.module("create", name="乙", ids=[self.c])
        self.project.edit("remove", dict(id=self.b))
        self.assertEqual(self.project.graph()["modules"], [{**first, "ids": [self.a]}, second])
        self.project.edit("remove", dict(id=self.a))
        self.assertEqual(self.project.graph()["modules"], [second])
        with self.project.connect(True) as db:
            self.assertEqual(db.execute("select count(*) from rl_modules").fetchone()[0], 1)
            db.execute("delete from nodes where id=?", (self.c,))  # Older client.
        self.assertEqual(Project(self.root).graph()["modules"], [])

    def test_partial_move_rolls_back_on_storage_failure(self):
        self.module("create", name="甲", ids=[self.a, self.b])
        original = self.module("create", name="乙", ids=[self.c])
        with self.project.connect(True) as db:
            db.execute("""create trigger fail_after_one before insert on rl_module_members
                          when new.position=1 begin select raise(abort,'模拟写入失败'); end""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.module("move", id=original[1]["id"], ids=[self.a, self.b])
        self.assertEqual(self.project.graph()["modules"], original)

    def test_concurrent_claims_allow_only_one_winner(self):
        def create(name):
            try:
                self.module("create", name=name, ids=[self.a])
            except ValueError:
                return False
            return True

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sum(pool.map(create, ("甲", "乙"))), 1)
        group, = self.project.graph()["modules"]
        self.assertEqual(group["ids"], [self.a])
