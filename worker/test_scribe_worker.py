import json
import io
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import scribe_worker as worker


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

    def test_translation_import_inference_and_export(self):
        self.add_document()
        self.assertTrue(worker.run_once(self.db))
        self.assertEqual(
            self.db.execute("SELECT status FROM documents").fetchone()[0], "ready"
        )
        self.db.execute(
            "INSERT INTO jobs VALUES('j2','p','d','translate','queued',0,0,'','mock','{}',2,2)"
        )

        def fake_chat(model, system, user):
            original = json.loads(user)["text"]
            return {
                "translation": original.replace("Hello", "Olá").replace(
                    "Second", "Segundo"
                )
            }

        with patch.object(worker, "chat", side_effect=fake_chat):
            self.assertTrue(worker.run_once(self.db))
        self.assertEqual(
            tuple(
                self.db.execute(
                    "SELECT status,progress FROM jobs WHERE id='j2'"
                ).fetchone()
            ),
            ("done", 3),
        )
        blocks = json.loads(
            self.db.execute("SELECT blocks FROM documents").fetchone()[0]
        )
        self.assertEqual(blocks[0]["target"], "Olá {name}. 42")
        self.db.execute(
            "INSERT INTO jobs VALUES('j-review','p','d','review','queued',0,0,'','mock','{}',3,3)"
        )
        with patch.object(
            worker,
            "chat",
            return_value={
                "issue": True,
                "category": "style",
                "severity": "minor",
                "explanation": "Improve flow",
                "proposed": "Olá, {name}. 42",
            },
        ):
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
        self.assertIn("Olá {name}. 42", exported)
        self.assertIn("Segundo paragraph.", exported)

    def test_review_rejects_mismatched_structure(self):
        self.add_document(mode="review", target="Um único parágrafo.")
        worker.run_once(self.db)
        job = self.db.execute("SELECT status,error FROM jobs").fetchone()
        self.assertEqual(job[0], "failed")
        self.assertIn("estruturas diferentes", job[1])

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
                return io.BytesIO(
                    json.dumps(
                        {"choices": [{"message": {"content": '{"translation":"Olá"}'}}]}
                    ).encode()
                )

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
        self.assertEqual(result["translation"], "Olá")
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
