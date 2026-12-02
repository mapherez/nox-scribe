import json
import io
import sqlite3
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
        self.db.executescript("""
        CREATE TABLE projects(id TEXT, kind TEXT, context TEXT, tone TEXT, audience TEXT, source_lang TEXT, target_lang TEXT);
        CREATE TABLE documents(id TEXT, project_id TEXT, name TEXT, format TEXT, mode TEXT, source_file TEXT, target_file TEXT, blocks TEXT, warnings TEXT, status TEXT);
        CREATE TABLE jobs(id TEXT, project_id TEXT, document_id TEXT, kind TEXT, status TEXT, progress INTEGER, total INTEGER, error TEXT, model TEXT, options TEXT, created INTEGER, updated INTEGER);
        CREATE TABLE glossary_terms(source TEXT, target TEXT, alternatives TEXT, mode TEXT, glossary_id TEXT);
        CREATE TABLE project_glossaries(project_id TEXT, glossary_id TEXT);
        CREATE TABLE memories(id TEXT, name TEXT);
        CREATE TABLE project_memories(project_id TEXT, memory_id TEXT);
        CREATE TABLE memory_entries(id TEXT, memory_id TEXT, source_lang TEXT, target_lang TEXT, source_hash TEXT, source TEXT, target TEXT, origin_document TEXT, created INTEGER);
        CREATE TABLE exports(id TEXT, document_id TEXT, format TEXT, path TEXT, created INTEGER);
        CREATE TABLE changes(document_id TEXT,block_id TEXT,actor TEXT,action TEXT,before_text TEXT,after_text TEXT,created INTEGER);
        """)
        self.db.execute(
            "INSERT INTO projects VALUES('p','technical','','','','en','pt-PT')"
        )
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
            "INSERT INTO documents VALUES(?,?,?,?,?,?,?,?,?,?)",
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
        job = self.db.execute("SELECT status,error FROM jobs").fetchone()
        self.assertEqual(job[0], "failed")
        self.assertIn("estruturas diferentes", job[1])

    def test_limit_retries_preserve_emphasis_and_never_save_partial_output(self):
        attempts = []

        def completion(request, timeout):
            payload = json.loads(request.data)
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

    def test_docx_external_review_preserves_translated_emphasis(self):
        source = self.root / "files" / "source.docx"
        target = self.root / "files" / "target.docx"
        output = self.root / "reviewed.docx"
        worker.minimal_docx([{"target": "Hello <b>world</b>"}], source)
        worker.minimal_docx([{"target": "Olá <b>mundo</b>"}], target)
        self.db.execute(
            "INSERT INTO documents VALUES(?,?,?,?,?,?,?,?,?,?)",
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


if __name__ == "__main__":
    unittest.main()
