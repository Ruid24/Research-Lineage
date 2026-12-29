from pathlib import Path
import tempfile
import unittest

from lineage.store import Project
from lineage.web import open_project


class StackTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.p = Project(self.root)
        self.ids = []
        for year in range(2009, 2013):
            name = f"样本 {year}.csv"
            (self.root / name).write_text(str(year), encoding="utf-8")
            self.ids.append(self.p.edit("node", dict(path=name)))

    def stack(self, op, **kwargs):
        return self.p.edit("stack", dict(op=op, **kwargs))

    def test_read_legacy_without_writes(self):
        path = self.p.internal("graph.sqlite3")
        before = path.read_bytes()
        project, report = open_project(self.root)
        self.assertTrue(report["reused"])
        self.assertEqual(project.graph()["stacks"], dict(enabled=True, expanded=[], groups=[]))
        self.assertEqual(before, path.read_bytes())

    def test_expansion_enabled_and_reset_are_independent(self):
        key = r"桌面 · D:\测试\样本 <年> [v2] #01"
        self.stack("expand", key=key, expanded=True)
        self.stack("expand", key=key, expanded=True)
        self.stack("expand", key="其他", expanded=True)
        self.stack("expand", key="其他", expanded=False)
        self.stack("expand", key="其他", expanded=False)
        self.stack("enable", enabled=False)
        group = self.stack("create", name="小组", ids=self.ids)["groups"][0]
        self.assertEqual(Project(self.root).graph()["stacks"],
                         dict(enabled=False, expanded=[key], groups=[group]))
        self.assertEqual(self.stack("reset"), dict(enabled=False, expanded=[], groups=[group]))
        self.assertTrue(self.stack("enable", enabled=True)["enabled"])

    def test_group_and_ungroup_preserve_original_graph(self):
        first, second = self.ids[:2]
        remote = self.p.edit("node", dict(device="desktop", remote_path=r"D:\数据\样本 2014.csv"))
        edge = self.p.edit("edge", dict(src=first, dst=second, type="version"))
        self.p.edit("note", dict(id=edge, body="版本对比"))
        before = self.p.graph()
        members = [second, remote, first]
        group = self.stack("create", ids=members, name="  自定义组  ")["groups"][0]
        self.assertEqual(group["name"], "自定义组")
        self.assertEqual(group["ids"], members)
        for key in (group["id"], group["id"] + ":L1", "其他自动组"):
            self.stack("expand", key=key, expanded=True)
        self.assertEqual(self.stack("remove", id=group["id"]),
                         dict(enabled=True, expanded=["其他自动组"], groups=[]))
        self.stack("reset")
        self.assertEqual(before, self.p.graph())
        self.assertEqual(self.p.edit("note", dict(id=edge)), "版本对比")

    def test_invalid_changes_do_not_modify_existing_state(self):
        a, b, c, d = self.ids
        concept = self.p.edit("node", dict(kind="claim", name="假设"))
        state = self.stack("create", ids=[a, b], name="第一组")
        for ids in ([b, c], [c], [c, c], [c, concept], [c, "不存在"], [c, []], "xy"):
            with self.subTest(ids=ids), self.assertRaises(ValueError):
                self.stack("create", name="不合法", ids=ids)
        for args in (dict(op="create", name="  ", ids=[c, d]), dict(op="enable", enabled="false"),
                     dict(op="expand", key="", expanded=True), dict(op="remove", id="x"),
                     dict(op="typo")):
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.p.edit("stack", args)
        self.assertEqual(state, self.p.graph()["stacks"])

    def test_member_removal_dissolves_singletons(self):
        stack = self.stack("create", name="年度", ids=self.ids[:3])["groups"][0]
        self.stack("expand", key=stack["id"], expanded=True)
        self.p.edit("remove", dict(id=self.ids[0]))
        self.assertEqual(self.p.graph()["stacks"]["groups"][0]["ids"], self.ids[1:3])
        self.p.edit("remove", dict(id=self.ids[1]))
        self.assertEqual(self.p.graph()["stacks"], dict(enabled=True, expanded=[], groups=[]))
        self.stack("create", name="重组", ids=self.ids[2:])

    def test_update_preserves_identity_and_releases_old_members(self):
        a, b, c, d = self.ids
        group_id = self.stack("create", name="甲", ids=[a, b])["groups"][0]["id"]
        keys = [group_id, group_id + ":L2"]
        for key in keys:
            self.stack("expand", key=key, expanded=True)
        changed = self.stack("update", id=group_id, name=" 新甲 ", ids=[c, a])
        self.assertEqual(changed["groups"], [dict(id=group_id, name="新甲", ids=[c, a])])
        self.assertEqual(changed["expanded"], keys)
        before = self.stack("create", name="乙", ids=[d, b])
        for target, ids in [(group_id, [c, b]), (group_id, [a]), ("other", [a, c])]:
            with self.subTest(target=target, ids=ids), self.assertRaises(ValueError):
                self.stack("update", id=target, name="覆盖", ids=ids)
        self.assertEqual(Project(self.root).graph()["stacks"], before)

    def test_older_client_deletion_is_tolerated(self):
        self.stack("create", name="旧项目", ids=self.ids[:2])
        with self.p.connect(True) as db:
            db.execute("delete from nodes where id=?", (self.ids[0],))
        self.assertFalse(self.p.graph()["stacks"]["groups"])
        self.stack("create", name="重组", ids=self.ids[1:])

    def test_rule_persistence_and_removal(self):
        args = dict(name="统计年报", prefix="统计", suffix="企业",
                    scope='["Surface",false,"raw/","raw",".csv",0]')
        before = self.p.graph()
        rule = self.stack("rule", **args)["rules"][0]
        self.assertEqual(rule["prefix"], "统计")
        self.assertEqual(Project(self.root).graph()["stacks"]["rules"][0], rule)
        self.stack("expand", key=rule["id"], expanded=True)
        with self.assertRaises(ValueError):
            self.stack("rule", **args)
        with self.assertRaises(ValueError):
            self.stack("rule", name="空", scope=args["scope"])
        self.stack("unrule", id=rule["id"])
        self.assertEqual(before, self.p.graph())

    def test_rule_scope_validation_and_canonicalization(self):
        args = dict(name="统计表", prefix="统计")
        for scope in (
            "bad-json", "{}", "null", "[]", '["",true,"","raw",".csv",0,1]',
            '[0,true,"","raw",".csv",0]', '["",1,"","raw",".csv",0]',
            '["",true,false,"raw",".csv",0]', '["",true,"",null,".csv",0]',
            '["",true,"","raw",[],0]', '["",true,"","raw",".csv",-1]',
            '["",true,"","raw",".csv",true]', '["",true,"","raw",".csv",1.5]'
        ):
            with self.subTest(scope=scope), self.assertRaises(ValueError):
                self.stack("rule", scope=scope, **args)
        self.assertNotIn("rules", self.p.graph()["stacks"])
        state = self.stack("rule", scope='["桌面", true, "目录/", "raw", ".csv", 2]', **args)
        scope = '["桌面",true,"目录/","raw",".csv",2]'
        self.assertEqual(state["rules"][0]["scope"], scope)
        with self.assertRaises(ValueError):
            self.stack("rule", scope=scope, **args)
