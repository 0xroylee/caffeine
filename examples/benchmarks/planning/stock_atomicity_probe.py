"""Replay the stock-import planning example against two SQLite transaction boundaries."""

import csv
from io import StringIO
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory


def apply_file(path, rows, *, file_transaction):
    db = sqlite3.connect(path, isolation_level=None)
    try:
        if file_transaction:
            db.execute("BEGIN")
        for sku, count in csv.reader(StringIO(rows)):
            db.execute("UPDATE stock SET count = ? WHERE sku = ?", (int(count), sku))
    except ValueError:
        db.rollback()
        return "rejected"
    else:
        db.commit()
        return "accepted"
    finally:
        db.close()


def observe(path, rows, *, file_transaction):
    db = sqlite3.connect(path)
    try:
        db.execute("CREATE TABLE stock (sku TEXT PRIMARY KEY, count INTEGER)")
        db.executemany("INSERT INTO stock VALUES (?, ?)", [("A", 7), ("B", 9)])
        db.commit()
    finally:
        db.close()
    outcome = apply_file(path, rows, file_transaction=file_transaction)
    reader = sqlite3.connect(path)
    try:
        counts = tuple(row[0] for row in reader.execute("SELECT count FROM stock ORDER BY sku"))
        return outcome, counts
    finally:
        reader.close()


def check_invariant(directory):
    """Reorder a valid batch and move the failing row through each position."""
    cases = 0
    violations = 0
    for order in ("AAB", "ABA", "BAA", "ABB", "BAB", "BBA"):
        for invalid in range(len(order)):
            rows = "".join(
                f"{sku},{'?' if index == invalid else index + 1}\n"
                for index, sku in enumerate(order)
            )
            cases += 1
            for atomic in (True, False):
                path = directory / f"generated-{cases}-{atomic}.db"
                outcome, counts = observe(path, rows, file_transaction=atomic)
                changed = counts != (7, 9)
                # Every valid prefix writes at least one different count.
                if outcome != "rejected" or changed != (not atomic and invalid > 0):
                    raise SystemExit(f"Unexpected outcome for {order}, row {invalid + 1}, atomic={atomic}")
                violations += int(changed)
    print(f"{cases} generated batches. Per-file rollback passed all. Per-row writes violated {violations}.")


def main():
    cases = [
        ("valid", "A,2\nB,4", ("accepted", (2, 4))),
        ("invalid-first", "A,?\nB,4", ("rejected", (7, 9))),
        ("invalid-later", "A,2\nB,?", ("rejected", (7, 9))),
    ]
    mismatches = []
    with TemporaryDirectory(prefix="stock-plan-probe-") as directory:
        for name, rows, expected in cases:
            for mode in ["per row", "per file"]:
                path = Path(directory) / f"{name}-{mode}.db"
                status, counts = observe(path, rows, file_transaction=(mode == "per file"))
                matches = (status, counts) == expected
                print(f"{name:14} {mode:8} {status:8} A={counts[0]} B={counts[1]} "
                      f"{'PASS' if matches else 'VIOLATION'}")
                if not matches:
                    mismatches.append((name, mode))
        check_invariant(Path(directory))
    if mismatches != [("invalid-later", "per row")]:
        raise SystemExit("The probe failed to distinguish the expected implementations.")


if __name__ == "__main__":
    main()
