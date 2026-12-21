import json
import io
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import scribe_worker as worker


def openai_reply(content, finish_reason="stop", **message_fields):
    message = {"role": "assistant", "content": content, **message_fields}
    return io.BytesIO(
        json.dumps(
            {"choices": [{"finish_reason": finish_reason, "message": message}]}
        ).encode()
    )


class EventStream(io.BytesIO):
    headers = {"Content-Type": "text/event-stream; charset=utf-8"}

    def __init__(self, *events):
        super().__init__()
        self.events = events

    def __iter__(self):
        for event in self.events:
            if callable(event):
                event()
                continue
            data = event if isinstance(event, str) else json.dumps(event)
            yield ("data: " + data + "\r\n").encode()
            yield b"\r\n"


def frame(delta=None, finish=None):
    return {"choices": [{"index": 0, "delta": delta or {}, "finish_reason": finish}]}


def setup_database(db):
    db.executescript("""
        CREATE TABLE projects(id TEXT, kind TEXT, context TEXT, tone TEXT, audience TEXT, source_lang TEXT, target_lang TEXT);
        CREATE TABLE documents(id TEXT, project_id TEXT, name TEXT, format TEXT, mode TEXT, source_file TEXT, target_file TEXT, blocks TEXT, warnings TEXT, status TEXT);
        CREATE TABLE jobs(id TEXT, project_id TEXT, document_id TEXT, kind TEXT, status TEXT, progress INTEGER, total INTEGER, error TEXT, model TEXT, options TEXT, created INTEGER, updated INTEGER);
        CREATE TABLE job_activity(job_id TEXT PRIMARY KEY, section_title TEXT NOT NULL, thinking INTEGER, started INTEGER NOT NULL, segment INTEGER DEFAULT 0, segment_started INTEGER DEFAULT 0, phase TEXT DEFAULT '', preview TEXT DEFAULT '', completed_seconds REAL DEFAULT 0);
        CREATE TRIGGER clear_job_preview AFTER UPDATE OF status ON jobs WHEN NEW.status != 'running' BEGIN UPDATE job_activity SET segment=0,segment_started=0,phase='',preview='' WHERE job_id=NEW.id; END;
        CREATE TABLE glossaries(id TEXT);
        CREATE VIEW live_glossaries AS SELECT * FROM glossaries;
        CREATE VIEW live_memories AS SELECT * FROM memories;
        CREATE VIEW live_entries AS SELECT * FROM memory_entries;
        CREATE TABLE glossary_terms(source TEXT, target TEXT, alternatives TEXT, mode TEXT, glossary_id TEXT);
        CREATE VIEW live_glossary_terms AS SELECT * FROM glossary_terms;
        CREATE TABLE project_glossaries(project_id TEXT, glossary_id TEXT);
        CREATE TABLE memories(id TEXT, name TEXT);
        CREATE TABLE project_memories(project_id TEXT, memory_id TEXT);
        CREATE TABLE memory_entries(id TEXT, memory_id TEXT, source_lang TEXT, target_lang TEXT, source_hash TEXT, source TEXT, target TEXT, origin_document TEXT, created INTEGER);
        CREATE TABLE exports(id TEXT, document_id TEXT, format TEXT, path TEXT, created INTEGER, source_lang TEXT, target_lang TEXT, summary TEXT);
        ALTER TABLE documents ADD COLUMN revision INTEGER DEFAULT 1;
        ALTER TABLE documents ADD COLUMN source_lang TEXT DEFAULT 'en';
        ALTER TABLE documents ADD COLUMN target_lang TEXT DEFAULT 'pt-PT';
        ALTER TABLE documents ADD COLUMN pair_reason TEXT DEFAULT '';
        CREATE TRIGGER document_revision AFTER UPDATE OF blocks,status,warnings,source_lang,target_lang,pair_reason ON documents
        BEGIN UPDATE documents SET revision=OLD.revision+1 WHERE id=NEW.id; END;
        CREATE TRIGGER term_revision AFTER INSERT ON glossary_terms BEGIN UPDATE documents SET revision=revision+1; END;
        PRAGMA user_version=1;
        CREATE TABLE job_effects(job_id TEXT,block_id TEXT,before_state TEXT,after_state TEXT,change_id INTEGER,undone INTEGER DEFAULT 0,PRIMARY KEY(job_id,block_id));
        CREATE TABLE changes(document_id TEXT,block_id TEXT,actor TEXT,action TEXT,before_text TEXT,after_text TEXT,created INTEGER);
        """)
    db.execute("INSERT INTO projects VALUES('p','technical','','','','en','pt-PT')")


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.db_path = self.root / "scribe.db"
        self.data_patch = patch.object(worker, "DATA_DIR", self.root)
        self.path_patch = patch.object(worker, "DB_PATH", self.db_path)
        self.data_patch.start()
        self.path_patch.start()
        self.db = worker.connect()
        setup_database(self.db)
        (self.root / "files").mkdir()
        self.enterContext(
            patch.dict(
                "os.environ",
                {
                    "OMLX_BASE_URL": "http://127.0.0.1:8000/v1",
                    "OMLX_API_KEY": "test-key",
                },
            )
        )
        self.http = self.enterContext(
            patch.object(
                worker.urllib.request.OpenerDirector,
                "open",
                side_effect=AssertionError("Unexpected HTTP request"),
            )
        )

    def tearDown(self):
        self.db.close()
        self.path_patch.stop()
        self.data_patch.stop()
        self.temp.cleanup()

    def add_document(
        self,
        mode="translation",
        source="Hello {name}. 42\n\nSecond paragraph.",
        target="",
    ):
        source_path = self.root / "files" / "source.txt"
        target_path = self.root / "files" / "target.txt"
        source_path.write_text(source)
        target_path.write_text(target)
        self.db.execute(
            "INSERT INTO documents(id,project_id,name,format,mode,source_file,target_file,blocks,warnings,status) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (
                "d",
                "p",
                "Sample",
                "txt",
                mode,
                str(source_path),
                str(target_path),
                "[]",
                "[]",
                "importing",
            ),
        )
        self.db.execute(
            "INSERT INTO jobs VALUES('j1','p','d','import','queued',0,0,'','','{}',1,1)"
        )

    def queue_translation(self, source):
        self.add_document(source=source)
        worker.run_once(self.db)
        self.db.execute(
            "INSERT INTO jobs VALUES('j2','p','d','translate','queued',0,0,'','mock','{}',2,2)"
        )

    def test_useful_context_for_translation_and_review(self):
        self.queue_translation("Ada picked up the key.\n\nIt was rusty.\n\nShe left.")
        requests = []

        def completion(request, timeout):
            data = json.loads(json.loads(request.data)["messages"][1]["content"])
            requests.append(data)
            return openai_reply("Tradução." if "text" in data else '{"issue":false}')

        self.http.side_effect = completion
        worker.run_once(self.db)
        self.db.execute(
            "INSERT INTO jobs VALUES('review','p','d','review','queued',0,0,'','mock','{}',3,3)"
        )
        worker.run_once(self.db)
        self.assertEqual(len(requests), 6)
        for data in (requests[1], requests[4]):
            self.assertEqual(data["context"]["previous"], "Ada picked up the key.")
            self.assertEqual(data["context"]["next"], "She left.")

    def test_proposal_risks_are_separate(self):
        self.add_document(
            "review", "Open {file} after 5 minutes.", "Abrir {file} após 5 minutos."
        )
        worker.run_once(self.db)
        self.confirm_pairs()
        self.db.execute(
            "INSERT INTO jobs VALUES('review','p','d','review','queued',0,0,'','mock','{}',3,3)"
        )
        self.http.side_effect = lambda *a, **kw: openai_reply(
            '{"issue":true,"proposed":"Abrir após 50 minutos."}'
        )
        worker.run_once(self.db)
        block = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )[0]
        self.assertFalse(block["qa"])
        self.assertEqual(
            {q["type"] for q in block["suggestion"].get("qa", [])},
            {"number", "placeholder"},
        )

    def test_inference_cannot_overwrite_concurrent_edit(self):
        self.queue_translation("Open")

        def completion(request, timeout):
            self.db.execute(
                """UPDATE documents SET blocks=json_set(blocks,'$[0].target','Manual','$[0].status','edited')"""
            )
            return openai_reply("Abrir")

        self.http.side_effect = completion
        worker.run_once(self.db)
        block = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )[0]
        self.assertEqual(block["target"], "Manual")
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM job_effects").fetchone()[0], 0
        )

    def test_draft_rejects_empty_markup(self):
        self.add_document(source="One")
        worker.run_once(self.db)
        self.db.execute(
            """UPDATE documents SET format='docx',blocks=json_set(blocks,'$[0].target','<b></b>')"""
        )
        self.db.execute(
            """INSERT INTO jobs VALUES('exp','p','d','export','queued',0,0,'','','{"format":"txt"}',3,3)"""
        )
        worker.run_once(self.db)
        self.assertFalse(self.db.execute("SELECT path FROM exports").fetchall())

    def test_rule_change_during_export(self):
        self.add_document(source="One")
        worker.run_once(self.db)
        self.db.execute(
            """UPDATE documents SET blocks=json_set(blocks,'$[0].target','Um','$[0].status','approved')"""
        )
        self.db.execute(
            """INSERT INTO jobs VALUES('exp','p','d','export','queued',0,0,'','','{"format":"docx","delivery":"final"}',3,3)"""
        )
        render = worker.minimal_docx

        def change(blocks, destination):
            render(blocks, destination)
            self.db.execute(
                "INSERT INTO glossary_terms VALUES('One','Um','[]','translate','g')"
            )

        with patch.object(worker, "minimal_docx", change):
            worker.run_once(self.db)
        self.assertFalse(self.db.execute("SELECT path FROM exports").fetchall())
        self.assertIn(
            "409",
            self.db.execute("SELECT error FROM jobs WHERE id='exp'").fetchone()[0],
        )
        self.assertFalse(list((self.root / "files").glob("*/*.docx")))

    def test_incompatible_worker_stops_before_claim(self):
        self.add_document()
        self.db.execute("PRAGMA user_version=999")
        with self.assertRaisesRegex(RuntimeError, "incompatível"):
            worker.run_once(self.db)
        self.assertEqual(
            self.db.execute("SELECT status FROM jobs").fetchone()[0], "queued"
        )

    def test_translation_import_inference_and_export(self):
        self.add_document()
        self.assertTrue(worker.run_once(self.db))
        self.assertEqual(
            self.db.execute("SELECT status FROM documents").fetchone()[0], "ready"
        )
        self.db.execute(
            "INSERT INTO jobs VALUES('j2','p','d','translate','queued',0,0,'','mock','{}',2,2)"
        )

        requests = []
        translations = {
            "Hello {name}. 42": "Olá {name}. 42",
            "Second paragraph.": "Segundo parágrafo.",
        }

        def completion(request, timeout):
            payload = json.loads(request.data)
            requests.append(payload)
            original = json.loads(payload["messages"][-1]["content"])["text"]
            return openai_reply(translations[original], reasoning_content="private")

        self.http.side_effect = completion
        self.assertTrue(worker.run_once(self.db))
        job = self.db.execute(
            "SELECT status,progress,error FROM jobs WHERE id='j2'"
        ).fetchone()
        self.assertEqual((job["status"], job["progress"]), ("done", 2), job["error"])
        self.assertEqual(len(requests), 2)
        self.assertNotIn("response_format", requests[0])
        self.assertNotIn("chat_template_kwargs", requests[0])
        self.assertTrue(requests[0]["stream"])
        self.assertIn("pt-PT", requests[0]["messages"][0]["content"])
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(blocks[0]["target"], "Olá {name}. 42")
        self.db.execute(
            "INSERT INTO jobs VALUES('j-review','p','d','review','queued',0,0,'','mock','{}',3,3)"
        )

        def review(request, timeout):
            self.assertEqual(
                json.loads(request.data)["response_format"], {"type": "json_object"}
            )
            return openai_reply(
                json.dumps(
                    {
                        "issue": True,
                        "category": "style",
                        "severity": "minor",
                        "explanation": "Improve flow",
                        "proposed": "Olá, {name}. 42",
                    }
                )
            )

        self.http.side_effect = review
        self.assertTrue(worker.run_once(self.db))
        reviewed = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(reviewed[0]["suggestion"]["proposed"], "Olá, {name}. 42")
        records = self.db.execute(
            "SELECT j.kind,e.before_state,e.after_state FROM job_effects e JOIN jobs j ON j.id=e.job_id WHERE e.block_id=? ORDER BY change_id",
            (reviewed[0]["id"],),
        ).fetchall()
        self.assertEqual([r["kind"] for r in records], ["translate", "review"])
        self.assertEqual(json.loads(records[0]["before_state"])["target"], "")
        self.assertEqual(
            json.loads(records[0]["after_state"]),
            json.loads(records[1]["before_state"]),
        )
        self.assertEqual(
            json.loads(records[1]["after_state"])["suggestion"],
            reviewed[0]["suggestion"],
        )
        self.db.execute(
            "INSERT INTO jobs VALUES('j3','p','d','export','queued',0,0,'','','{\"format\":\"txt\"}',3,3)"
        )
        self.assertTrue(worker.run_once(self.db))
        exported = Path(
            self.db.execute("SELECT path FROM exports").fetchone()[0]
        ).read_text()
        self.assertEqual(exported, "Olá {name}. 42\n\nSegundo parágrafo.")

    def test_combined_import_translates_only_missing_segments_and_names_the_export(
        self,
    ):
        self.add_document(source="One.\n\nTwo.")
        self.db.execute(
            "INSERT INTO jobs VALUES('next','p','d','translate','waiting_import',0,0,'','mock','{\"missing_only\":true}',2,2)"
        )
        self.assertTrue(worker.run_once(self.db))
        self.assertEqual(
            self.db.execute("SELECT status FROM jobs WHERE id='next'").fetchone()[0],
            "queued",
        )
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        blocks[0].update(target="Um.", status="draft")
        self.db.execute("UPDATE documents SET blocks=?", (json.dumps(blocks),))
        self.http.side_effect = [openai_reply("Dois.")]
        self.assertTrue(worker.run_once(self.db))
        self.assertEqual(self.http.call_count, 1)
        self.assertEqual(
            tuple(
                self.db.execute(
                    "SELECT status,progress,total FROM jobs WHERE id='next'"
                ).fetchone()
            ),
            ("done", 1, 1),
        )
        self.db.execute(
            "INSERT INTO jobs VALUES('export','p','d','export','queued',0,0,'','','{\"format\":\"txt\"}',3,3)"
        )
        self.assertTrue(worker.run_once(self.db))
        download = Path(self.db.execute("SELECT path FROM exports").fetchone()[0])
        self.assertEqual(download.name, "Sample_pt-PT_rascunho.txt")
        self.assertEqual(download.read_text(), "Um.\n\nDois.")

    def test_review_rejects_mismatched_structure(self):
        self.add_document(mode="review", target="Um único parágrafo.")
        worker.run_once(self.db)
        doc = self.db.execute("SELECT * FROM documents").fetchone()
        self.assertEqual(doc["status"], "needs_confirmation")
        self.assertIn("estruturas diferentes", doc["warnings"])
        self.assertIn("posição 2", doc["warnings"])
        self.assertIn("Second paragraph.", doc["blocks"])
        self.assertIn("Um único parágrafo.", doc["blocks"])
        self.http.assert_not_called()

    def confirm_pairs(self):
        # The Go integration test exercises the actual confirmation route.
        self.assertEqual(
            self.db.execute("SELECT status FROM documents").fetchone()[0],
            "needs_confirmation",
        )
        self.db.execute("UPDATE documents SET status='ready'")

    def queue_review(self, source, target, thinking=True):
        self.add_document(mode="review", source=source, target=target)
        self.assertTrue(worker.run_once(self.db))
        self.confirm_pairs()
        self.db.execute(
            "INSERT INTO jobs VALUES('review','p','d','review','queued',0,0,'','mock',?,2,2)",
            (json.dumps({"enable_thinking": thinking}),),
        )

    def test_review_retries_length_with_precise_edits_and_preserves_the_base(self):
        target = "Um <b>livro</b> e uma casa."
        self.queue_review("A book and a house.", target)

        def compact(request, timeout):
            payload = json.loads(request.data)
            self.assertEqual(payload["chat_template_kwargs"], {"enable_thinking": True})
            self.assertIn("unique substring", payload["messages"][0]["content"])
            prompt = json.loads(payload["messages"][1]["content"])
            self.assertEqual(prompt["translation"], target)
            self.assertNotIn("previous", prompt["context"])
            self.assertEqual(
                self.db.execute(
                    "SELECT phase,preview FROM job_activity WHERE job_id='review'"
                ).fetchone()[:],
                ("review_compact", ""),
            )
            return openai_reply(
                json.dumps(
                    {
                        "issue": True,
                        "edits": [
                            {"before": "uma casa", "after": "uma moradia"},
                            {"before": "livro", "after": "volume"},
                        ],
                    }
                )
            )

        def respond(request, timeout):
            if self.http.call_count == 1:
                return EventStream(
                    frame({"content": '{"issue":true'}),
                    frame(finish="length"),
                    "[DONE]",
                )
            return compact(request, timeout)

        self.http.side_effect = respond
        self.assertTrue(worker.run_once(self.db))
        block = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )[0]
        self.assertEqual(
            self.db.execute(
                "SELECT status,progress,total FROM jobs WHERE id='review'"
            ).fetchone()[:],
            ("done", 1, 1),
        )
        self.assertEqual(block["target"], target)
        self.assertEqual(block["suggestion"]["base_target"], target)
        self.assertEqual(
            block["suggestion"]["proposed"], "Um <b>volume</b> e uma moradia."
        )

    def test_review_parts_preserve_spacing_progress_and_thinking(self):
        self.queue_review("One. Two. Three.", "Um.  Dois. Três.", thinking=False)
        requests = []

        def completion(request, timeout):
            payload = json.loads(request.data)
            prompt = json.loads(payload["messages"][-1]["content"])
            requests.append((prompt["source"], prompt["translation"]))
            self.assertEqual(
                payload["chat_template_kwargs"], {"enable_thinking": False}
            )
            phase, preview = self.db.execute(
                "SELECT phase,preview FROM job_activity WHERE job_id='review'"
            ).fetchone()
            self.assertEqual(preview, "")
            self.assertEqual(
                self.db.execute(
                    "SELECT progress FROM jobs WHERE id='review'"
                ).fetchone()[0],
                0,
            )
            if len(requests) <= 2:
                return openai_reply("truncated", finish_reason="length")
            self.assertEqual(phase, f"review_part_{len(requests) - 2}_3")
            if prompt["translation"] == "Dois.":
                return openai_reply(
                    '{"issue":true,"explanation":"Pontuação","proposed":"Dois!"}'
                )
            return openai_reply('{"issue":false}')

        self.http.side_effect = completion
        worker.run_once(self.db)
        self.assertEqual(
            requests[2:], [("One.", "Um."), ("Two.", "Dois."), ("Three.", "Três.")]
        )
        block = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )[0]
        self.assertEqual(block["suggestion"]["proposed"], "Um.  Dois! Três.")
        self.assertEqual(block["target"], "Um.  Dois. Três.")
        self.assertEqual(
            self.db.execute(
                "SELECT progress,total,status FROM jobs WHERE id='review'"
            ).fetchone()[:],
            (1, 1, "done"),
        )

    def test_review_failure_in_last_part_discards_partial_suggestion(self):
        self.queue_review("Hello.\n\nOne. Two.", "Olá.\n\nUm. Dois.", thinking=False)
        self.http.side_effect = [
            openai_reply('{"issue":false}'),
            openai_reply("cut", "length"),
            openai_reply("cut", "length"),
            openai_reply('{"issue":true,"proposed":"Uma."}'),
            openai_reply("cut", "length"),
        ]
        worker.run_once(self.db)
        status, progress, error = self.db.execute(
            "SELECT status,progress,error FROM jobs WHERE id='review'"
        ).fetchone()
        self.assertEqual((status, progress), ("failed", 1))
        self.assertIn("Segmento 2/2", error)
        self.assertIn("tokens de saída", error)
        self.assertNotIn("Thinking", error)
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(blocks[0]["status"], "reviewed")
        self.assertEqual(blocks[-1]["target"], "Um. Dois.")
        self.assertEqual(blocks[-1]["status"], "pending")
        self.assertFalse(blocks[-1].get("suggestion"))

    def test_review_recovery_respects_boundaries_and_reports_input_limit(self):
        self.assertEqual(worker.review_parts("One. Two.", "Uma frase."), [])
        self.assertEqual(worker.review_parts("One. Two.", "<b>Um. Dois.</b>"), [])
        self.queue_review("One. Two.", "Uma frase.")
        self.http.side_effect = lambda request, timeout: io.BytesIO(
            b'{"error":{"code":"context_length_exceeded"}}'
        )
        worker.run_once(self.db)
        self.assertEqual(self.http.call_count, 2)
        error = self.db.execute("SELECT error FROM jobs WHERE id='review'").fetchone()[
            0
        ]
        self.assertIn("Segmento 1/1", error)
        self.assertIn("janela de contexto", error)

    def test_cancelling_review_during_recovery_stops_before_next_request(self):
        self.queue_review("One. Two.", "Um. Dois.")

        def cancel(request, timeout):
            self.db.execute("UPDATE jobs SET status='cancelled' WHERE id='review'")
            return openai_reply("truncated", "length")

        self.http.side_effect = cancel
        worker.run_once(self.db)
        self.assertEqual(self.http.call_count, 1)
        self.assertEqual(
            self.db.execute(
                "SELECT status,progress FROM jobs WHERE id='review'"
            ).fetchone()[:],
            ("cancelled", 0),
        )
        block = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )[0]
        self.assertEqual(block["target"], "Um. Dois.")
        self.assertFalse(block.get("suggestion"))

    def test_compact_edits_must_be_unique_and_non_overlapping(self):
        for target, edits in [
            ("uma uma", [{"before": "uma", "after": "a"}]),
            (
                "casa",
                [{"before": "casa", "after": "lar"}, {"before": "asa", "after": "ave"}],
            ),
            ("casa", [{"before": "outro", "after": "lar"}]),
        ]:
            with self.subTest(target=target), self.assertRaises(ValueError):
                worker.review_suggestion(
                    json.dumps({"issue": True, "edits": edits}), target, True
                )

    def test_limit_retries_preserve_emphasis_and_never_save_partial_output(self):
        attempts = []

        def completion(request, timeout):
            payload = json.loads(request.data)
            self.assertEqual(
                payload["chat_template_kwargs"], {"enable_thinking": False}
            )
            part = json.loads(payload["messages"][-1]["content"])["text"]
            attempts.append(part)
            if len(attempts) == 1:
                details = {
                    "error": {
                        "code": "context_length_exceeded",
                        "message": "Input too large",
                    }
                }
                raise worker.urllib.error.HTTPError(
                    request.full_url,
                    400,
                    "Bad Request",
                    {},
                    io.BytesIO(json.dumps(details).encode()),
                )
            if len(attempts) == 2:
                return openai_reply("incompleto", finish_reason="length")
            return openai_reply(
                {"<b>One.</b>": "<b>Um.</b>", "<b>Two.</b>": "<b>Dois.</b>"}[part]
            )

        self.http.side_effect = completion
        translated = worker.translate_text(
            "mock",
            {"source_language": "en", "target_language": "pt", "previous": "prior"},
            "<b>One. Two.</b>",
            rich_text=True,
            cancelled=lambda: False,
            thinking=False,
        )
        self.assertEqual(translated, "<b>Um.</b> <b>Dois.</b>")
        self.assertEqual(
            attempts,
            ["<b>One. Two.</b>", "<b>One. Two.</b>", "<b>One.</b>", "<b>Two.</b>"],
        )

    def test_error_response_keeps_completed_segments_and_reports_which_one_failed(self):
        self.queue_translation("First.\n\nSecond.")
        self.http.side_effect = [
            openai_reply("Primeiro."),
            io.BytesIO(b'{"error":{"message":"Request aborted"}}'),
        ]
        worker.run_once(self.db)
        job = self.db.execute("SELECT status,error FROM jobs WHERE id='j2'").fetchone()
        self.assertEqual(job["status"], "failed")
        self.assertIn("Segmento 2/2", job["error"])
        self.assertIn("Request aborted", job["error"])
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual([b["target"] for b in blocks], ["Primeiro.", "\n\n", ""])

    def test_empty_legacy_edits_are_translated_and_manual_text_is_preserved(self):
        self.queue_translation("First.\n\nSecond.")
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        blocks[0].update(status="approved", target="")
        blocks[2].update(status="edited", target="Escrito à mão.")
        self.db.execute("UPDATE documents SET blocks=?", (json.dumps(blocks),))
        self.http.side_effect = [openai_reply("Primeiro.")]
        worker.run_once(self.db)
        self.assertEqual(self.http.call_count, 1)
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(
            [b["target"] for b in blocks], ["Primeiro.", "\n\n", "Escrito à mão."]
        )
        self.assertEqual(blocks[2]["status"], "edited")
        self.db.execute(
            "INSERT INTO jobs VALUES('review','p','d','review','queued',0,0,'','mock','{}',3,3)"
        )
        self.http.side_effect = [
            openai_reply('{"issue":false}'),
            openai_reply('{"issue":true,"proposed":"Segunda frase."}'),
        ]
        worker.run_once(self.db)
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(blocks[2]["suggestion"]["proposed"], "Segunda frase.")
        self.assertEqual(blocks[2]["target"], "Escrito à mão.")

    def test_failed_history_write_rolls_back_the_translated_block_and_progress(self):
        self.queue_translation("Hello")
        self.db.execute(
            "CREATE TRIGGER reject_change BEFORE INSERT ON changes BEGIN SELECT RAISE(ABORT, 'storage error'); END"
        )
        self.http.side_effect = [openai_reply("Olá")]
        worker.run_once(self.db)
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(blocks[0]["target"], "")
        job = self.db.execute(
            "SELECT status,progress FROM jobs WHERE id='j2'"
        ).fetchone()
        self.assertEqual(tuple(job), ("failed", 0))

    def test_inflight_translation_keeps_a_concurrent_manual_edit(self):
        self.queue_translation("Hello")

        def edit_then_reply(request, timeout):
            blocks = json.loads(
                self.db.execute("SELECT blocks FROM documents").fetchone()[0]
            )
            blocks[0].update(status="edited", target="Texto manual.")
            self.db.execute("UPDATE documents SET blocks=?", (json.dumps(blocks),))
            return openai_reply("Olá")

        self.http.side_effect = edit_then_reply
        worker.run_once(self.db)
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(blocks[0]["target"], "Texto manual.")
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM changes").fetchone()[0], 0
        )

    def test_legacy_translation_wrapper_is_distinct_from_a_json_source_document(self):
        reply = '{"translation":"Olá"}'
        self.assertEqual(worker.translation_content(reply, "Hello"), "Olá")
        self.assertEqual(
            worker.translation_content(reply, '{"translation":"Hello"}'), reply
        )
        with self.assertRaises(ValueError):
            worker.translation_content('{"translation":"  "}', "Hello")

    def test_reasoning_or_refusal_alone_cannot_complete_a_translation(self):
        for reply in (
            openai_reply(None, reasoning_content="analysis"),
            openai_reply(" ", refusal="refused"),
        ):
            with self.subTest(reply=reply):
                self.http.side_effect = [reply]
                with self.assertRaises(ValueError):
                    worker.chat("mock", "Translate", "Hello")

    def test_scoped_streams_publish_only_translation_and_commit_each_segment(self):
        self.queue_translation("Outside.\n\nOne.\n\nTwo.\n\nEnd.")
        scope = {"id": "b2", "last_id": "b4", "title": "Parte central"}
        self.db.execute(
            "UPDATE jobs SET options=? WHERE id='j2'",
            (
                json.dumps(
                    {"section": scope, "enable_thinking": False, "missing_only": True}
                ),
            ),
        )

        def observe(expected_phase, expected_preview):
            def check():
                row = self.db.execute(
                    "SELECT segment,phase,preview FROM job_activity WHERE job_id='j2'"
                ).fetchone()
                self.assertEqual(tuple(row), (2, expected_phase, expected_preview))
                self.assertEqual(
                    self.db.execute(
                        "SELECT progress FROM jobs WHERE id='j2'"
                    ).fetchone()[0],
                    0,
                )
                self.assertFalse(
                    json.loads(
                        self.db.execute("SELECT blocks FROM documents").fetchone()[0]
                    )[2]["target"]
                )

            return check

        self.http.side_effect = [
            EventStream(
                frame({"reasoning_content": "private"}),
                observe("processing", ""),
                frame({"content": "Um"}),
                observe("generating", "Um"),
                frame({"content": "."}),
                frame(finish="stop"),
                {"choices": [], "usage": {}},
                "[DONE]",
            ),
            openai_reply("Dois."),
        ]
        worker.run_once(self.db)
        row = self.db.execute(
            "SELECT status,progress,total,error FROM jobs WHERE id='j2'"
        ).fetchone()
        self.assertEqual(tuple(row), ("done", 2, 2, ""))
        for call in self.http.call_args_list:
            self.assertEqual(
                json.loads(call.args[0].data)["chat_template_kwargs"],
                {"enable_thinking": False},
            )
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(
            [b["target"] for b in blocks if worker.editable_block(b)],
            ["", "Um.", "Dois.", ""],
        )

        self.db.execute(
            "INSERT INTO jobs VALUES('review','p','d','review','queued',0,0,'','mock',?,3,3)",
            (json.dumps({"section": scope, "enable_thinking": True}),),
        )

        def review(request, timeout):
            payload = json.loads(request.data)
            self.assertEqual(payload["chat_template_kwargs"], {"enable_thinking": True})
            self.assertEqual(payload["response_format"], {"type": "json_object"})

            def during_json():
                row = self.db.execute(
                    "SELECT phase,preview FROM job_activity WHERE job_id='review'"
                ).fetchone()
                self.assertEqual(tuple(row), ("generating", ""))

            return EventStream(
                frame({"content": '{"issue":'}),
                during_json,
                frame({"content": "false}"}),
                frame(finish="stop"),
                "[DONE]",
            )

        self.http.side_effect = review
        worker.run_once(self.db)
        self.assertEqual(
            tuple(
                self.db.execute(
                    "SELECT status,progress,error FROM jobs WHERE id='review'"
                ).fetchone()
            ),
            ("done", 2, ""),
        )
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(
            [b["status"] for b in blocks if worker.editable_block(b)],
            ["pending", "reviewed", "reviewed", "pending"],
        )

    def test_stream_disconnect_and_cancellation_discard_unfinished_text(self):
        self.queue_translation("Hello")
        for expected in ["failed", "cancelled"]:
            self.db.execute("UPDATE jobs SET status='queued',error='' WHERE id='j2'")

            def interrupt():
                if expected == "cancelled":
                    self.db.execute("UPDATE jobs SET status='cancelled' WHERE id='j2'")

            self.http.side_effect = [
                EventStream(
                    frame({"content": "Parcial"}),
                    interrupt,
                    frame(finish="stop")
                    if expected == "cancelled"
                    else {"choices": []},
                    "[DONE]",
                )
            ]
            worker.run_once(self.db)
            self.assertEqual(
                tuple(
                    self.db.execute(
                        "SELECT status,progress FROM jobs WHERE id='j2'"
                    ).fetchone()
                ),
                (expected, 0),
            )
            self.assertEqual(
                self.db.execute("SELECT preview FROM job_activity").fetchone()[0], ""
            )
            self.assertEqual(
                json.loads(
                    self.db.execute("SELECT blocks FROM documents").fetchone()[0]
                )[0]["target"],
                "",
            )
            self.assertEqual(
                self.db.execute("SELECT COUNT(*) FROM changes").fetchone()[0], 0
            )

    def test_restart_resumes_original_scope_and_thinking_after_last_commit(self):
        self.queue_translation("Outside.\n\nOne.\n\nTwo.")
        self.db.execute(
            "UPDATE jobs SET options=? WHERE id='j2'",
            (
                json.dumps(
                    {
                        "section": {"id": "b2", "last_id": "b4", "title": "Capítulo"},
                        "enable_thinking": True,
                    }
                ),
            ),
        )
        self.http.side_effect = [openai_reply("Um."), KeyboardInterrupt()]
        with self.assertRaises(KeyboardInterrupt):
            worker.run_once(self.db)
        self.assertEqual(
            self.db.execute("SELECT progress FROM jobs WHERE id='j2'").fetchone()[0], 1
        )
        self.db.execute("UPDATE jobs SET status='queued' WHERE status='running'")
        self.http.side_effect = [openai_reply("Dois.")]
        worker.run_once(self.db)
        req = json.loads(self.http.call_args.args[0].data)
        self.assertTrue(req["chat_template_kwargs"]["enable_thinking"])
        self.assertEqual(json.loads(req["messages"][-1]["content"])["text"], "Two.")
        self.assertEqual(
            tuple(
                self.db.execute(
                    "SELECT status,progress,total FROM jobs WHERE id='j2'"
                ).fetchone()
            ),
            ("done", 2, 2),
        )
        self.assertEqual(
            [
                r[0]
                for r in self.db.execute("SELECT block_id FROM changes ORDER BY rowid")
            ],
            ["b2", "b4"],
        )

    def test_lossless_text_and_markdown(self):
        for fmt, raw, translations, expected in [
            (
                "txt",
                "  Café 日本\r\n\r\n\r\n  Olá",
                ["Café 日本", "Olá"],
                "  Café 日本\r\n\r\n\r\n  Olá",
            ),
            ("md", "- Open\n- Save", ["Abrir", "Guardar"], "- Abrir\n- Guardar"),
            (
                "md",
                "# Files\r\n  1. [Open](../files/a.md#b) `rm`\r\n~~~py\nfoo()\n~~~\n| Save | Close |\n| --- | --- |\n![Image](x.jpg)",
                ["Ficheiros", "Abrir", "Guardar", "Fechar"],
                "# Ficheiros\r\n  1. [Abrir](../files/a.md#b) `rm`\r\n~~~py\nfoo()\n~~~\n| Guardar | Fechar |\n| --- | --- |\n![Image](x.jpg)",
            ),
        ]:
            with self.subTest(fmt=fmt, raw=raw):
                path = self.root / ("test." + fmt)
                path.write_bytes(raw.encode())
                blocks, _ = worker.text_blocks(path, fmt)
                editable = [b for b in blocks if worker.editable_block(b)]
                self.assertEqual(len(editable), len(translations))
                for block, translated in zip(editable, translations):
                    self.assertNotRegex(block["source"], r"rm|foo|\.md|\||\r|\n|^- ")
                    block["target"] = translated
                self.assertEqual(worker.render_text(blocks), expected)

    def test_field_spanning_paragraphs_and_mixed_run_styles(self):
        path = self.root / "fields.docx"
        xml = f"""<w:document xmlns:w="{worker.NS["w"]}"><w:body>
        <w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>
        <w:p><w:r><w:t>Calculated</w:t></w:r></w:p>
        <w:p><w:r><w:fldChar w:fldCharType="end"/></w:r>
        <w:r><w:rPr><w:color w:val="FF0000"/></w:rPr><w:t>Red</w:t></w:r>
        <w:r><w:rPr><w:color w:val="0000FF"/></w:rPr><w:t>Blue</w:t></w:r></w:p>
        </w:body></w:document>"""
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("word/document.xml", xml)
        blocks, warnings = worker.docx_blocks(path)
        editable = [b for b in blocks if worker.editable_block(b)]
        self.assertEqual([b["source"] for b in editable], ["Red", "Blue"])
        self.assertTrue(any("Calculated" in w for w in warnings))
        for b, text in zip(editable, ["Vermelho", "Azul"]):
            b["target"] = text
        output = self.root / "translated.docx"
        worker.export_docx(path, blocks, output)
        with zipfile.ZipFile(output) as archive:
            root = worker.ET.fromstring(archive.read("word/document.xml"))
            self.assertEqual(
                [t.text for t in root.iter(worker.W + "t")],
                ["Calculated", "Vermelho", "Azul"],
            )
            self.assertEqual(
                [t.get(worker.W + "val") for t in root.iter(worker.W + "color")],
                ["FF0000", "0000FF"],
            )

    def test_docx_preserves_anchors_entities_breaks_and_disabled_styles(self):
        source = self.root / "mixed.docx"
        result = self.root / "result.docx"
        xml = f"""<w:document xmlns:w="{worker.NS["w"]}"><w:body>
        <w:p><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>A &amp; B &lt; 5</w:t></w:r>
        <w:hyperlink w:anchor="local"><w:r><w:t>Link</w:t></w:r></w:hyperlink>
        <w:r><w:rPr><w:i/></w:rPr><w:t>middle</w:t></w:r>
        <w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:t>end</w:t></w:r></w:p>
        <w:p><w:r><w:br w:type="page"/></w:r></w:p></w:body></w:document>"""
        with zipfile.ZipFile(source, "w") as archive:
            archive.writestr("word/document.xml", xml)
            archive.writestr("word/_rels/document.xml.rels", b"relations")
        blocks, _ = worker.docx_blocks(source)
        self.assertNotIn("<b>", blocks[0]["meta"]["rich_source"])
        for block in blocks:
            block["target"] = block["meta"]["rich_source"]
        worker.export_docx(source, blocks, result)
        with zipfile.ZipFile(result) as archive:
            self.assertEqual(archive.read("word/document.xml"), xml.encode())
        for block in blocks:
            block["target"] = (
                block["target"]
                .replace("A &amp; B", "B &amp; C")
                .replace("middle", "meio")
                .replace("end", "fim")
            )
        worker.export_docx(source, blocks, result)
        with zipfile.ZipFile(result) as archive:
            self.assertEqual(archive.read("word/_rels/document.xml.rels"), b"relations")
            root = worker.ET.fromstring(archive.read("word/document.xml"))
            self.assertEqual(
                [t.text for t in root.iter(worker.W + "t")],
                ["B & C < 5", "Link", "meio", "fim"],
            )
            self.assertEqual(
                root.find(".//w:br", worker.NS).get(worker.W + "type"), "page"
            )
            self.assertIsNotNone(root.find(".//w:footnoteReference", worker.NS))
            self.assertIsNotNone(root.find(".//w:i", worker.NS))

    def test_markdown_code_is_protected_across_blank_lines(self):
        path = self.root / "sample.md"
        path.write_text("# Title\n\n```python\nx = 1\n\ny = 2\n```\n\nBody.\n")
        blocks, warnings = worker.text_blocks(path, "md")
        self.assertEqual(warnings, [])
        code = [b for b in blocks if b["meta"]["kind"] == "code"]
        self.assertEqual(len(code), 1)
        self.assertIn("y = 2", code[0]["target"])
        self.assertEqual("".join(b["source"] for b in blocks), path.read_text())

    def test_docx_round_trip_retains_bold(self):
        source = self.root / "source.docx"
        output = self.root / "output.docx"
        worker.minimal_docx([{"target": "Hello <b>world</b>"}], source)
        blocks, warnings = worker.docx_blocks(source)
        self.assertEqual(warnings, [])
        self.assertEqual(blocks[0]["source"], "Hello world")
        self.assertIn("<b>world</b>", blocks[0]["meta"]["rich_source"])
        blocks[0]["target"] = "Olá <b>mundo</b>"
        worker.export_docx(source, blocks, output)
        translated, _ = worker.docx_blocks(output)
        self.assertEqual(translated[0]["source"], "Olá mundo")
        self.assertIn("<b>mundo</b>", translated[0]["meta"]["rich_source"])

    def test_external_docx_loss_of_emphasis_and_exclusions_survive_review(self):
        self.add_document("review")
        source = self.root / "files/source.txt"
        target = self.root / "files/target.txt"
        self.db.execute("UPDATE documents SET format='docx'")
        worker.minimal_docx([{"target": "Hello <b>world</b>"}], source)
        worker.minimal_docx([{"target": "Olá mundo"}], target)
        header = f'<w:hdr xmlns:w="{worker.NS["w"]}"><w:p><w:r><w:t>Só no destino</w:t></w:r></w:p></w:hdr>'
        with zipfile.ZipFile(target, "a") as archive:
            archive.writestr("word/header1.xml", header)
            archive.writestr("word/comments.xml", "<comments/>")
        worker.run_once(self.db)
        self.confirm_pairs()
        self.db.execute(
            "INSERT INTO jobs VALUES('review','p','d','review','queued',0,0,'','mock','{}',2,2)"
        )
        self.http.side_effect = [openai_reply('{"issue":false}')]
        worker.run_once(self.db)
        block = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )[0]
        self.assertEqual(block["status"], "reviewed")
        self.assertIn("formatting", [q["type"] for q in block["qa"]])
        self.db.execute(
            """INSERT INTO jobs VALUES('exp','p','d','export','queued',0,0,'','','{"format":"docx"}',3,3)"""
        )
        worker.run_once(self.db)
        path, summary = self.db.execute("SELECT path,summary FROM exports").fetchone()
        self.assertIn("comentários", summary)
        self.assertIn("header1.xml", summary)
        self.assertIn("Só no destino", summary)
        with zipfile.ZipFile(path) as archive:
            self.assertEqual(archive.read("word/header1.xml"), header.encode())
            self.assertIn("word/comments.xml", archive.namelist())

    def test_docx_external_review_preserves_translated_emphasis(self):
        source = self.root / "files" / "source.docx"
        target = self.root / "files" / "target.docx"
        output = self.root / "reviewed.docx"
        worker.minimal_docx([{"target": "Hello <b>world</b>"}], source)
        worker.minimal_docx([{"target": "Olá <b>mundo</b>"}], target)
        self.db.execute(
            "INSERT INTO documents(id,project_id,name,format,mode,source_file,target_file,blocks,warnings,status) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (
                "d",
                "p",
                "Review",
                "docx",
                "review",
                str(source),
                str(target),
                "[]",
                "[]",
                "importing",
            ),
        )
        self.db.execute(
            "INSERT INTO jobs VALUES('j1','p','d','import','queued',0,0,'','','{}',1,1)"
        )
        self.assertTrue(worker.run_once(self.db))
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(blocks[0]["target"], "Olá <b>mundo</b>")
        worker.export_docx(source, blocks, output)
        exported, _ = worker.docx_blocks(output)
        self.assertIn("<b>mundo</b>", exported[0]["meta"]["rich_source"])

    def test_docx_table_and_unprocessed_header_warning(self):
        source = self.root / "table.docx"
        output = self.root / "translated.docx"
        worker.minimal_docx([{"target": "Heading"}], source)
        with zipfile.ZipFile(source) as archive:
            files = {name: archive.read(name) for name in archive.namelist()}
        root = worker.ET.fromstring(files["word/document.xml"])
        body = root.find("w:body", worker.NS)
        table = worker.ET.SubElement(body, worker.W + "tbl")
        cell = worker.ET.SubElement(
            worker.ET.SubElement(table, worker.W + "tr"), worker.W + "tc"
        )
        paragraph = worker.ET.SubElement(cell, worker.W + "p")
        worker.write_paragraph(paragraph, "Cell text")
        files["word/document.xml"] = worker.ET.tostring(root)
        files["word/header1.xml"] = (
            f"<w:hdr xmlns:w='{worker.NS['w']}'><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:hdr>".encode()
        )
        with zipfile.ZipFile(source, "w") as archive:
            for name, content in files.items():
                archive.writestr(name, content)
        blocks, warnings = worker.docx_blocks(source)
        self.assertEqual([item["source"] for item in blocks], ["Heading", "Cell text"])
        self.assertTrue(any("header1.xml" in warning for warning in warnings))
        blocks[1]["target"] = "Texto da célula"
        worker.export_docx(source, blocks, output)
        translated, _ = worker.docx_blocks(output)
        self.assertEqual(translated[1]["source"], "Texto da célula")

    def test_local_chat_request(self):
        seen = {}

        class FakeOpener:
            def open(self, request, timeout):
                seen["request"] = request
                return openai_reply("Olá")

        def fake_build_opener(*handlers):
            seen["handlers"] = handlers
            return FakeOpener()

        with (
            patch.dict(
                "os.environ",
                {
                    "OMLX_BASE_URL": "http://127.0.0.1:8000/v1",
                    "OMLX_API_KEY": "local-key",
                    "HTTP_PROXY": "http://127.0.0.1:1",
                },
            ),
            patch.object(
                worker.urllib.request, "build_opener", side_effect=fake_build_opener
            ),
        ):
            result = worker.chat("local-model", "translate", "Hello")
        self.assertEqual(result, "Olá")
        self.assertEqual(
            seen["request"].full_url, "http://127.0.0.1:8000/v1/chat/completions"
        )
        self.assertEqual(
            seen["request"].get_header("Authorization"), "Bearer local-key"
        )
        self.assertEqual(json.loads(seen["request"].data)["model"], "local-model")
        self.assertEqual(seen["handlers"][0].proxies, {})

    def test_shared_checks(self):
        path = Path(__file__).resolve().parents[1] / "internal/app/testdata/checks.json"
        for source, target, expected, *rule in json.loads(path.read_text()):
            with self.subTest(source=source):
                terms = (
                    []
                    if not rule
                    else [
                        dict(
                            source=rule[0],
                            target=rule[1],
                            mode=rule[2],
                            alternatives=json.dumps(rule[3:]),
                        )
                    ]
                )
                codes = [q["type"] for q in worker.qa(source, target, terms)]
                if expected:
                    self.assertIn(expected, codes)
                else:
                    self.assertFalse(codes)

    def test_lighthouse_without_model(self):
        folder = Path(__file__).resolve().parents[1] / "Docs/amostras"
        self.add_document(
            "review",
            (folder / "original-en.txt").read_text(),
            (folder / "revisao-pt-PT.txt").read_text(),
        )
        self.db.executescript("""
        INSERT INTO glossaries VALUES('g');
        INSERT INTO project_glossaries VALUES('p','g');
        INSERT INTO glossary_terms VALUES('file','ficheiro','[]','mandatory','g');
        """)
        worker.run_once(self.db)
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        entries = [block for block in blocks if worker.editable_block(block)]
        self.assertEqual(len(entries), 16)
        alerts = {i for i, b in enumerate(entries, 1) if b["qa"]}
        self.assertTrue({6, 7, 8, 10, 14} <= alerts, alerts)
        self.assertFalse({1, 5, 9, 13, 15, 16} & alerts, alerts)
        self.http.assert_not_called()

    def test_qa_flags_glossary_placeholder_and_number(self):
        terms = [
            {
                "source": "network",
                "target": "rede",
                "alternatives": '["malha"]',
                "mode": "translate",
            }
        ]
        issues = worker.qa("network {name} 42", "net {nome} 43", terms)
        self.assertEqual(
            {issue["type"] for issue in issues}, {"glossary", "placeholder", "number"}
        )

    def test_docx_number_check_uses_text_without_inline_markers(self):
        source = "Rule 23, draft café2 {name}."
        target = "Regra 2<b>3</b>, rascunho café<i>3</i> {name}."
        self.assertEqual(worker.qa(source, target, [], docx=True), [])
        changed = target.replace("<b>3", "<b>4")
        self.assertEqual(
            worker.qa(source, changed, [], docx=True),
            [
                {
                    "type": "number",
                    "id": "number:1:23|24",
                    "severity": "major",
                    "message": "number: original [23]; tradução [24].",
                }
            ],
        )


if __name__ == "__main__":
    unittest.main()
