import tempfile
import unittest
from pathlib import Path

from lineage.store import Project


class BatchScanTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.project = Project(Path(temp.name))
        with self.project.connect(True) as db:
            self.ids = [self.project.node(db, name=f"计算节点{i}", kind="data") for i in range(166)]

    def test_matches_single_inserts_including_cycles_and_reviews(self):
        project, ids = self.project, self.ids
        batch = {}
        for i in range(80):
            batch[ids[i], ids[80], "input"] = f"读{i}"
            batch[ids[80], ids[i+81], "output"] = f"写{i}"
        with project.connect(True) as db:
            project.edge(db, ids[0], ids[80], "input", "manual", "保留我的注释")
            ignored = project.edge(db, ids[1], ids[80], "input", "scan")
            db.execute("update edges set review='dismissed' where id=?", (ignored,))
            db.execute("update nodes set changed=1 where id=?", (ids[2],))

            def state():
                return ([tuple(r) for r in db.execute("select src,dst,type,origin,review,evidence "
                                                       "from edges order by src,dst,type")],
                        {row[0] for row in db.execute("select id from nodes where stale=1")})

            for cyclic in (False, True):
                if cyclic:
                    batch[ids[81], ids[0], "cite"] = "构成环的关系"
                db.execute("savepoint compare")
                for (a, b, kind), evidence in batch.items():
                    project.edge(db, a, b, kind, "scan", evidence)
                expected = state()
                db.execute("rollback to compare")
                project.scan_edges(db, batch)
                self.assertEqual(state(), expected)
                self.assertEqual(len(expected[0]), 160)
                self.assertEqual(expected[1], set(ids[80:161]))
                db.execute("rollback to compare")
                db.execute("release compare")

    def test_common_descendants_include_changed_files_affected_by_another_change(self):
        project, ids = self.project, self.ids
        with project.connect(True) as db:
            for src in ids[:80]:
                project.edge(db, src, ids[80], "input", "scan")
            for dst in ids[81:161]:
                project.edge(db, ids[80], dst, "output")
            project.edge(db, ids[80], ids[161], "version")
            project.edge(db, ids[161], ids[162], "output")
            project.edge(db, ids[81], ids[163], "cite")
            ignored = project.edge(db, ids[80], ids[164], "output")
            db.execute("update edges set review='dismissed' where id=?", (ignored,))
            changed = ids[:81]
            project.invalidate_all(db, changed)
            stale = {r[0] for r in db.execute("select id from nodes where stale=1")}
            self.assertEqual(stale, set(ids[80:161]) | {ids[163]})
