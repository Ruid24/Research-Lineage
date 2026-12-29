import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from lineage.scan import references, scan
from lineage.store import Project, fingerprint


class YearScanTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.p = Project(self.root)

    def write(self, name, source=""):
        dest = self.root / name
        dest.parent.mkdir(exist_ok=True, parents=True)
        dest.write_text(source, encoding="utf8")

    def test_literal_years_and_paths(self):
        for year in (2019, 2020, 2021):
            self.write(f"raw/专利_{year}.csv")
        self.write("专利_2019.csv")
        self.write("scripts/build.py", '''from pathlib import Path
base = Path("raw")
for year in range(2019, 2022):
    source = base.joinpath(f"专利_{year:04d}.csv")
    df = pd.read_csv(source)
    df.to_csv(Path("results") / f"统计_{year}.csv")
raise AssertionError("must not execute")
''')
        for _ in range(2):
            self.assertFalse(scan(self.p)["warnings"])
            g = self.p.graph()
            self.assertEqual(len(g["edges"]), 6)
            self.assertTrue(all(e["review"] == "pending" for e in g["edges"]))
            paths = {n["id"]: n["path"] for n in g["nodes"]}
            self.assertEqual({paths[e["src"]] for e in g["edges"] if e["type"] == "input"},
                             {f"raw/专利_{y}.csv" for y in (2019, 2020, 2021)})
            self.assertEqual({paths[e["dst"]] for e in g["edges"] if e["type"] == "output"},
                             {f"results/统计_{y}.csv" for y in (2019, 2020, 2021)})
            self.assertFalse((self.root / "results").exists())

    def test_sequences_and_comprehensions(self):
        code = '''years = [2017, 2020]
frames = [pd.read_csv(os.path.join("data", str(y)+".csv")) for y in years]
for year in range(2022, 2019, -1):
    file = f"年度{year}.tsv"
    open(file, "w")
for y in ("2022", "2023"):
    Path("reports").joinpath(y, "out.md").write_text("ok")
'''
        self.assertEqual(list(references("main.py", code)), [
            ("data/2017.csv", "input", 2), ("data/2020.csv", "input", 2),
            ("年度2022.tsv", "output", 5), ("年度2021.tsv", "output", 5),
            ("年度2020.tsv", "output", 5), ("reports/2022/out.md", "output", 7),
            ("reports/2023/out.md", "output", 7),
        ])

    def test_dynamic_or_unbounded_is_skipped(self):
        for expression in ("range(1800, 2200)", "range(2021, 10**50)", "range(1,5)", "range(2022,2024,0)",
                           "list_years()", "[2022, other]", "(str(y) for y in years)"):
            with self.subTest(expression=expression):
                source = f"for year in {expression}:\n    pd.read_csv(f'raw/{{year}}.csv')"
                self.assertFalse(list(references("x.py", source)))
        code = '''unknown.joinpath("fake.csv").read_text()
path = "a.csv"
def read(path):
    pd.read_csv(path)
for y in range(2019, 2021):
    if y < 2020: continue
    pd.read_csv(f"{y}.csv")
pd.read_csv(f"{make_name()}.csv")
pd.read_csv(f"{y}.csv")
'''
        self.assertFalse(list(references("x.py", code)))

    def test_literal_r_nested_calls(self):
        code = '''# read.csv("fake.csv")
df <- read.csv(file.path("raw", "企业", "2018.csv"))
write.csv(subset(df, x == "A"),
    file = file.path('data', '2018.csv'), row.names = FALSE)
saveRDS(df, file.path("cache", "2018.rds"))
print('read.csv("unused.csv")')
read.csv(file.path(getwd(), "fake.csv"))
write.csv(df, paste0("missing", y, ".csv"))
'''
        self.assertEqual(list(references("model.R", code)), [
            ("raw/企业/2018.csv", "input", 2),
            ("data/2018.csv", "output", 3),
            ("cache/2018.rds", "output", 5),
        ])

    def test_unreadable_file_does_not_erase_prior_graph(self):
        self.write("a.csv", "x")
        self.write("locked.py", 'open("a.csv")')
        scan(self.p)
        before = self.p.graph()
        self.write("locked.py", 'open("other.csv")')
        self.write("b.csv")
        self.write("also_locked.py")
        self.write("ok.py", 'open("b.csv")')

        def locked(path, full):
            if "locked" in path.name:
                raise PermissionError("locked")
            return fingerprint(path, full)

        with patch("lineage.store.fingerprint", side_effect=locked):
            report = scan(self.p)
        after = self.p.graph()
        self.assertEqual(len(report["warnings"]), 2)
        self.assertEqual(len(after["edges"]), 2)
        self.assertIn(before["edges"][0], after["edges"])
        self.assertTrue(all(n in after["nodes"] for n in before["nodes"]))
        self.assertFalse(any(n["name"] == "also_locked.py" for n in after["nodes"]))

    def test_partial_edit_keeps_pending_edge(self):
        self.write("a.csv")
        self.write("m.py", 'pd.read_csv("a.csv")')
        scan(self.p)
        old = self.p.graph()["edges"]
        self.write("m.py", 'pd.read_csv("a.csv"')
        self.assertTrue(scan(self.p)["warnings"])
        self.assertEqual(old, self.p.graph()["edges"])
        self.write("m.py", "pass")
        scan(self.p)
        self.assertEqual([], self.p.graph()["edges"])
