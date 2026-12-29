import errno
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from lineage.scan import scan
from lineage.store import Project


class ScanSafetyTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.source = self.root / '原始表.csv'
        self.source.write_text('value\n1', encoding='utf8')
        self.script = self.root / '程序' / '年度分析.py'
        self.script.parent.mkdir()
        self.script.write_text('data = pd.read_csv("原始表.csv")\ndata.to_csv("预计结果.csv")',
                               encoding='utf8')

    def cli(self, *args):
        app = Path(__file__).resolve().parents[1] / "research.py"
        result = subprocess.check_output(
            [sys.executable, "-X", "utf8", str(app), "-p", str(self.root), "scan", *args],
            cwd=self.root, encoding="utf8")
        return json.loads(result)

    def state(self):
        return {f.relative_to(self.root): f.read_bytes() for f in self.root.rglob('*') if f.is_file()}

    def test_new_project_preview_never_initializes_a_database(self):
        before = self.state()
        report = self.cli('--dry-run')
        self.assertTrue(report['dry_run'])
        changes = report['changes']
        self.assertEqual(changes['added']['count'], 2)
        self.assertEqual(changes['planned']['items'], ['预计结果.csv'])
        self.assertEqual(changes['pending_added']['count'], 2)
        self.assertFalse((self.root / '.lineage').exists())
        self.assertEqual(before, self.state())
        self.assertEqual(self.cli('--changes')['changes'], changes)
        self.assertTrue((self.root / '.lineage' / 'graph.sqlite3').is_file())

    def test_missing_or_unrelated_database_never_becomes_a_blank_project(self):
        p = Project(self.root)
        scan(p)
        p.edit("note", dict(id=p.graph()["nodes"][0]["id"], body="以前的分析"))
        database = p.internal("graph.sqlite3")
        database.rename(p.internal("backup.sqlite3"))
        before = self.state()
        with self.assertRaises(sqlite3.OperationalError):
            p.graph()
        for initialize in (True, False):
            with self.assertRaisesRegex(ValueError, "缺少 graph.sqlite3"):
                Project(self.root, initialize=initialize)
        self.assertEqual(self.state(), before)
        conn = sqlite3.connect(database)
        conn.execute("create table unrelated(x integer)")
        conn.close()
        before = self.state()
        with self.assertRaisesRegex(ValueError, "格式无法识别"):
            Project(self.root)
        self.assertEqual(self.state(), before)
        database.write_bytes(b"invalid database")
        with self.assertRaisesRegex(ValueError, "无法读取现有"):
            Project(self.root)
        self.assertEqual(database.read_bytes(), b"invalid database")

    def test_database_uri_handles_spaces_percent_and_hash(self):
        root = self.root / "记录 #1 100% 项目"
        root.mkdir()
        p = Project(root)
        nid = p.edit("node", dict(name="原有", kind="claim"))
        self.assertEqual(Project(root).graph()["nodes"][0]["id"], nid)

    def test_diff_preview_no_snapshot_or_db_mutation_and_matching_application(self):
        p = Project(self.root)
        scan(p)
        g = p.graph()
        ids = [n['id'] for n in g['nodes']]
        modules = p.edit('module', dict(op='create', name='处理', ids=ids))
        p.edit('note', dict(id=g['edges'][0]['id'], body='原始研究决策'))
        self.source.unlink()
        (self.root / '预计结果.csv').write_text('value\n2', encoding='utf8')
        for i in range(10):
            (self.root / f'新增_{i}.csv').touch()
        self.script.write_text('pd.read_csv("新增_2.csv")\nraise AssertionError', encoding='utf8')
        before = self.state()
        report = self.cli('--dry-run', '--limit', '2')
        changes = report['changes']
        self.assertEqual(changes['added']['count'], 10)
        self.assertEqual(len(changes['added']['items']), 2)
        self.assertEqual(changes['missing']['items'], ['原始表.csv'])
        self.assertEqual(changes['restored']['items'], ['预计结果.csv'])
        self.assertEqual(changes['modified']['items'], ['程序/年度分析.py'])
        self.assertEqual(changes['affected']['count'], 2)
        self.assertEqual(changes['pending_retired']['count'], 2)
        self.assertEqual(changes['pending_added']['count'], 1)
        self.assertEqual(changes['pending_added']['items'][0],
                         ['新增_2.csv', 'input', '程序/年度分析.py'])
        self.assertEqual(self.state(), before)
        self.assertEqual(p.graph()['modules'], modules)
        self.assertEqual(self.cli('--changes', '--limit', '2')['changes'], changes)
        self.assertEqual(p.graph()['modules'], modules)
        self.assertEqual(len(p.graph()['versions']), 2)
        self.assertTrue(all(not c['count'] for c in self.cli('--dry-run')['changes'].values()))
        self.assertEqual(p.edit('note', {'id':g['edges'][0]['id']}), '原始研究决策')

    def denied_walk(self, locked):
        original = os.walk

        def walk(folder, *args, **kwargs):
            for base, dirs, names in original(folder):
                if Path(base) == locked:
                    kwargs['onerror'](PermissionError(errno.EACCES, '暂时无法读取目录', str(base)))
                else:
                    yield base, dirs, names
        return patch('lineage.scan.os.walk', side_effect=walk)

    def test_failed_directory_listing_keeps_pending_links_and_updates_other_directories(self):
        p = Project(self.root)
        scan(p)
        g = p.graph()
        self.script.write_text('pass', encoding='utf8')
        (self.root / '另一张表.csv').touch()
        with self.denied_walk(self.script.parent):
            info = scan(p, report_limit=5)
        self.assertTrue(info['warnings'])
        self.assertEqual(info['changes']['missing']['count'], 0)
        self.assertEqual(info['changes']['added']['count'], 1)
        self.assertEqual(p.graph()['edges'], g['edges'])
        self.assertTrue(all(node in p.graph()['nodes'] for node in g['nodes']))
        scan(p)
        self.assertFalse(p.graph()['edges'])

    def test_failed_root_listing_does_not_change_project(self):
        p = Project(self.root)
        scan(p)
        before = self.state()
        with self.denied_walk(self.root), self.assertRaisesRegex(ValueError, "取消扫描"):
            scan(p)
        self.assertEqual(self.state(), before)

    def test_two_editors_do_not_lose_data(self):
        p = Project(self.root)
        scan(p)
        a, b, c = [n['id'] for n in p.graph()['nodes']]
        for action in ('stack', 'module'):
            previous = p.edit(action, dict(op='create', name='旧名称', ids=[a, b]))
            key = (previous['groups'] if action == 'stack' else previous)[0]['id']
            actual = p.edit(action, dict(op='update', id=key, name='第一位用户', ids=[a, b, c],
                                         previous=previous))
            with self.assertRaisesRegex(ValueError, '其他窗口'):
                p.edit(action, dict(op='update', id=key, name='过期的第二位用户', ids=[a, b],
                                    previous=previous))
            self.assertEqual(p.graph()['stacks' if action == 'stack' else 'modules'], actual)

    def test_project_root_has_precedence_and_local_paths_are_indexed(self):
        (self.script.parent / self.source.name).touch()
        (self.script.parent / '本地.csv').touch()
        self.script.write_text('open("原始表.csv")\nopen("本地.csv")\nopen("../原始表.csv")\n'
                               'open("//example.invalid/share/外部.csv","w")', encoding='utf8')
        p = Project(self.root)
        report = scan(p, dry_run=True, report_limit=10)
        self.assertEqual(report['changes']['pending_added']['items'], [
            ('原始表.csv', 'input', '程序/年度分析.py'),
            ('程序/本地.csv', 'input', '程序/年度分析.py')])
        self.assertEqual(report['changes']['planned']['count'], 0)
        self.assertFalse(p.graph()['nodes'])
