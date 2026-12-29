"""File and relationship deltas for a single scan, with no permanent history table."""
from contextlib import closing, contextmanager
import sqlite3

from .store import SCHEMA


@contextmanager
def scan_connection(project, dry_run):
    """Run the actual scan on an isolated SQLite copy for previews."""
    if not dry_run:
        with project.connect(True) as db:
            yield db
        return
    with closing(sqlite3.connect(":memory:")) as db:
        database = project.internal("graph.sqlite3")
        if database.exists():
            with project.connect() as source:
                source.backup(db)
        db.executescript(SCHEMA)
        db.row_factory = sqlite3.Row
        db.execute("pragma foreign_keys=on")
        with db:
            db.execute("begin immediate")
            yield db


def snapshot(db):
    files = {}
    names = {}
    stale = set()
    for row in db.execute("select id, path, name, size, stamp, digest, stale from nodes"):
        nid, path, name, size, stamp, digest, affected = row
        if path:
            files[path] = (size, stamp, digest)
        names[nid] = path or name
        if affected:
            stale.add(nid)
    pending = {(names[src], kind, names[dst]) for src, kind, dst in
               db.execute("select src, type, dst from edges where review='pending'")}
    return files, names, stale, pending


def compare(previous, current, limit):
    old, _, old_stale, old_edges = previous
    new, names, stale, edges = current
    changes = {key: [] for key in ("added", "modified", "missing", "restored", "planned")}
    for path, (size, stamp, digest) in new.items():
        if path not in old:
            key = "planned" if size is None else "added"
        else:
            old_size, old_stamp, old_digest = old[path]
            if old_size is None and size is not None:
                key = "restored"
            elif old_size is not None and size is None:
                key = "missing"
            elif (digest != old_digest if digest and old_digest else (size, stamp) != (old_size, old_stamp)):
                key = "modified"
            else:
                continue
        changes[key].append(path)
    changes["affected"] = [names[nid] for nid in stale - old_stale]
    changes["pending_added"] = edges - old_edges
    changes["pending_retired"] = old_edges - edges
    return {key: {"count": len(items), "items": sorted(items)[:limit] if limit else []}
            for key, items in changes.items()}
