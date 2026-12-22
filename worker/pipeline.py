"""Transactional hand-off between translation and independent review."""

import json
import time
import uuid


def record(db, job_id, block_id, outcome, version):
    db.execute(
        """INSERT INTO job_results(job_id,block_id,outcome,version) VALUES(?,?,?,?)
        ON CONFLICT(job_id,block_id) DO UPDATE SET outcome=excluded.outcome,version=excluded.version""",
        (job_id, block_id, outcome, version),
    )


class StaleSelection(ValueError):
    def __init__(self, job, block):
        self.job, self.block = job, block
        super().__init__(
            "A seleção mudou. Confere o texto guardado e inicia uma nova tarefa para as lacunas."
        )


def verify(db, job_id, blocks, selection):
    current = {b["id"]: b for b in blocks}
    results = {
        r["block_id"]: r
        for r in db.execute("SELECT * FROM job_results WHERE job_id=?", (job_id,))
    }
    for key in selection:
        b = current.get(key)
        result = results.get(key)
        if (
            not b
            or not result
            or result["outcome"] in ("failed", "stale", "undone")
            or b.get("version", 0) != result["version"]
            or not b.get("target", "").strip()
            or (result["outcome"] == "approved") != (b.get("status") == "approved")
        ):
            raise StaleSelection(job_id, key)
    return [current[key] for key in selection]


def complete(db, item):
    # The parent and its one successor become visible in the same commit.
    with db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT options FROM jobs WHERE id=? AND status='running'", (item["id"],)
        ).fetchone()
        if not row:
            return
        now = int(time.time())
        if item["kind"] == "translate":
            options = json.loads(row["options"])
            if options.get("pipeline"):
                doc = db.execute(
                    "SELECT blocks FROM live_documents WHERE id=? AND status='ready' AND pair_reason=''",
                    (item["document_id"],),
                ).fetchone()
                if not doc:
                    raise ValueError(
                        "O documento deixou de estar disponível para revisão."
                    )
                selected = verify(
                    db, item["id"], json.loads(doc["blocks"]), options["selection"]
                )
                total = sum(b.get("status") != "approved" for b in selected)
                if total:
                    child = {
                        "parent_job": item["id"],
                        "selection": options["selection"],
                        "section": options.get("section"),
                    }
                    if "review_thinking" in options:
                        child["enable_thinking"] = options["review_thinking"]
                    db.execute(
                        """INSERT INTO jobs(id,project_id,document_id,kind,status,progress,total,error,model,options,created,updated)
                        VALUES(?,?,?,'review','queued',0,?,'',?,?,?,?)""",
                        (
                            uuid.uuid4().hex,
                            item["project_id"],
                            item["document_id"],
                            total,
                            options["review_model"],
                            json.dumps(child),
                            now,
                            now,
                        ),
                    )
        db.execute(
            "UPDATE jobs SET status='done',updated=? WHERE id=? AND status='running'",
            (now, item["id"]),
        )
