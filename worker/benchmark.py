"""Run from the root with python3 -B worker/benchmark.py."""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
from statistics import median
import tempfile
import time
from unittest.mock import patch

import scribe_worker as worker
from test_scribe_worker import setup_database


def measure(count):
    with (
        tempfile.TemporaryDirectory() as directory,
        closing(sqlite3.connect(":memory:", isolation_level=None)) as db,
    ):
        db.row_factory = sqlite3.Row
        setup_database(db)
        path = Path(directory) / "sample.txt"
        path.write_text("\n\n".join(["The blue door is closed."] * count))
        db.execute(
            """INSERT INTO documents(id,project_id,name,format,mode,source_file,blocks,status)
            VALUES('d','p','Sample','txt','translation',?,'[]','importing')""",
            (str(path),),
        )
        for kind in ("import", "translate"):
            db.execute(
                """INSERT INTO jobs(id,project_id,document_id,kind,status,progress,total,error,model,options,created,updated)
                  VALUES(?,'p','d',?,'queued',0,0,'','mock','{}',1,1)""",
                (kind, kind),
            )
        worker.run_once(db)
        dumps = json.dumps
        size = 0

        def measured(value, **kwargs):
            nonlocal size
            result = dumps(value, **kwargs)
            if isinstance(value, list) and len(value) == 2 * count - 1:
                size += len(result.encode())
            return result

        with (
            patch.object(worker.LocalModel, "check_available"),
            patch.object(worker.json, "dumps", measured),
            patch.object(
                worker, "chat", lambda *_args, **_kw: "A porta azul está fechada."
            ),
        ):
            start = time.perf_counter()
            worker.run_once(db)
            duration = time.perf_counter() - start
        row = db.execute("SELECT * FROM jobs WHERE kind='translate'").fetchone()
        if row["status"] != "done" or row["progress"] != count:
            raise RuntimeError(dict(row))
        return duration, size


if __name__ == "__main__":
    for n in (100, 500, 1000, 2000):
        times, sizes = zip(*(measure(n) for _ in range(3)))
        print(n, f"{median(times):.3f} s", median(sizes), "bytes", flush=True)
