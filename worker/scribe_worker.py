#!/usr/bin/env python3
"""Single local worker for document import, inference, QA and export."""

from __future__ import annotations

from collections.abc import Callable
import review_contract
import pipeline
import hashlib
import html
from html.parser import HTMLParser
import json
import os
import re
import sqlite3
import sys
import time
from omlx import (
    LocalModel,
    job_settings,
    Activity,
    CompletionLimitError,
    ContextLimitError,
    chat,
)
import unicodedata
import uuid
import zipfile
from pathlib import Path
from prompt_context import References, guidance as prompt_guidance, budget
from text_layout import text_blocks, render_text, WRAP
from xml.etree import ElementTree as ET

DATA_DIR = Path(os.getenv("NOX_SCRIBE_DATA_DIR", "/data"))
DB_PATH = DATA_DIR / "scribe.db"
NS = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
W = "{" + NS["w"] + "}"
ET.register_namespace("w", NS["w"])


def connect() -> sqlite3.Connection:
    db = sqlite3.connect(DB_PATH, timeout=10, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA busy_timeout=5000")
    db.execute("PRAGMA foreign_keys=ON")
    return db


def normalized_hash(value: str) -> str:
    return hashlib.sha256(" ".join(value.lower().split()).encode()).hexdigest()


def paragraphs(root: ET.Element):
    body = root.find("w:body", NS)
    if body is None:
        return

    def visit(parent: ET.Element, prefix: str):
        for index, element in enumerate(parent):
            path = f"{prefix}/{index}"
            if element.tag == W + "p":
                yield path, element
            elif element.tag == W + "tbl":
                for row_index, row in enumerate(element.findall("w:tr", NS)):
                    for cell_index, cell in enumerate(row.findall("w:tc", NS)):
                        yield from visit(cell, f"{path}/r{row_index}/c{cell_index}")

    yield from visit(body, "body")


def paragraph_content(paragraph: ET.Element) -> tuple[str, str, bool]:
    plain, rich = [], []
    has_unsupported = False
    for child in paragraph:
        if child.tag == W + "hyperlink":
            has_unsupported = True
            continue
        if child.tag != W + "r":
            continue
        if (
            child.find("w:drawing", NS) is not None
            or child.find("w:pict", NS) is not None
        ):
            has_unsupported = True
            continue
        value = "".join(
            (node.text or "")
            if node.tag == W + "t"
            else "\n"
            if node.tag == W + "br"
            else "\t"
            if node.tag == W + "tab"
            else ""
            for node in child.iter()
            if node.tag in {W + "t", W + "br", W + "tab"}
        )
        if not value:
            continue
        plain.append(value)
        rpr = child.find("w:rPr", NS)

        def enabled(name):
            node = rpr.find("w:" + name, NS) if rpr is not None else None
            return node is not None and node.get(W + "val", "1").lower() not in (
                "0",
                "false",
                "off",
            )

        bold = enabled("b")
        italic = enabled("i")
        segment = html.escape(value, quote=False)
        if italic:
            segment = "<i>" + segment + "</i>"
        if bold:
            segment = "<b>" + segment + "</b>"
        rich.append(segment)
    return "".join(plain), "".join(rich), has_unsupported


def document_regions(root):
    """Use immutable child positions as anchors, including fields across paragraphs."""
    depth = 0
    for path, paragraph in paragraphs(root):
        regions = []
        start = None
        style = ()
        for index, child in enumerate(paragraph):
            simple = (
                child.tag == W + "r"
                and not depth
                and all(part.tag in (W + "t", W + "rPr") for part in child)
            )
            for field in child.iter(W + "fldChar"):
                kind = field.get(W + "fldCharType")
                if kind == "begin":
                    depth += 1
                elif kind == "end":
                    depth = max(0, depth - 1)
            # Bold and italic are editable inline. All other style changes
            # start a separate region so replacement cannot merge them.
            current = tuple(
                ET.tostring(prop)
                for prop in child.findall("w:rPr/*", NS)
                if prop.tag not in (W + "b", W + "i")
            )
            if start is not None and (not simple or current != style):
                regions.append((start, index))
                start = None
            if simple and start is None:
                start = index
                style = current
        if start is not None:
            regions.append((start, len(paragraph)))
        yield path, paragraph, regions


def region_content(paragraph, start, end):
    fragment = ET.Element(W + "p")
    fragment.extend(paragraph[start:end])
    return paragraph_content(fragment)[:2]


def docx_blocks(path: Path) -> tuple[list[dict], list[str]]:
    warnings = []
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        if (
            len(entries) > 10000
            or sum(entry.file_size for entry in entries) > 100 * 1024 * 1024
        ):
            raise ValueError("O DOCX excede o limite seguro de expansão (100 MiB).")
        root = ET.fromstring(archive.read("word/document.xml"))
        if "word/comments.xml" in archive.namelist():
            warnings.append("O DOCX inclui comentários que se mantêm na cópia.")
        if any(name.startswith("docProps/") for name in archive.namelist()):
            warnings.append(
                "O DOCX inclui propriedades do ficheiro que se mantêm na cópia."
            )
        if any(tag.tag in {W + "ins", W + "del"} for tag in root.iter()):
            warnings.append(
                "As revisões registadas serão conservadas sem processamento."
            )
        for name in archive.namelist():
            if re.match(r"word/(header|footer|footnotes|endnotes)\d*\.xml$", name):
                try:
                    extra = ET.fromstring(archive.read(name))
                    text = " ".join(
                        (item.text or "").strip() for item in extra.iter(W + "t")
                    ).strip()
                    if text:
                        warnings.append(
                            f"Texto em {name} fora do processamento · {text}"
                        )
                except ET.ParseError:
                    warnings.append(f"Não foi possível inspecionar {name}.")
        for tag, description in (
            ("txbxContent", "caixa de texto"),
            ("sdt", "controlo de conteúdo"),
        ):
            for container in root.iter(W + tag):
                text = " ".join(
                    (item.text or "").strip() for item in container.iter(W + "t")
                ).strip()
                if text:
                    warnings.append(
                        f"Texto em {description} fora do processamento · {text}"
                    )
    blocks = []
    for path_id, paragraph, regions in document_regions(root):
        covered = {index for start, end in regions for index in range(start, end)}
        if any(
            index not in covered
            and child.tag != W + "pPr"
            and (
                any(t.text for t in child.iter(W + "t"))
                or child.find("w:drawing", NS) is not None
            )
            for index, child in enumerate(paragraph)
        ):
            protected = " ".join(
                t.text or ""
                for index, child in enumerate(paragraph)
                if index not in covered
                for t in child.iter(W + "t")
            ).strip()
            warnings.append(
                f"Elementos protegidos no parágrafo {path_id} ficam inalterados."
                + (" · " + protected if protected else "")
            )
        style = paragraph.find("w:pPr/w:pStyle", NS)
        heading = paragraph.find("w:pPr/w:outlineLvl", NS)
        is_heading = (heading is not None and heading.get(W + "val") != "9") or (
            style is not None
            and re.match(
                r"(?:heading|t[ií]tulo)\s*[1-9]$", style.get(W + "val", ""), re.I
            )
            is not None
        )

        def label(nodes):
            return "".join(
                (t.text or "")
                for node in nodes
                if node.tag == W + "hyperlink"
                for t in node.iter(W + "t")
            )

        for number, (start, end) in enumerate(regions or [(0, 0)]):
            plain, rich = region_content(paragraph, start, end)
            # Keep visible labels as read-only context. Never include field instructions.
            prior = regions[number - 1][1] if number else 0
            before = label(paragraph[prior:start])
            after = label(paragraph[end:]) if number + 1 == len(regions) else ""
            blocks.append(
                {
                    "id": f"b{len(blocks)}",
                    "source": plain,
                    "target": "",
                    "status": "pending" if plain.strip() else "protected",
                    "meta": {
                        "kind": "docx",
                        "path": path_id,
                        "region": [start, end],
                        **({"before": before} if before else {}),
                        **({"after": after} if after else {}),
                        "rich_source": rich,
                        "heading": is_heading and number == 0,
                    },
                }
            )
    return blocks, warnings


def load_blocks(path: Path, fmt: str) -> tuple[list[dict], list[str]]:
    if fmt == "docx":
        return docx_blocks(path)
    return text_blocks(path, fmt)


def emphasis_changed(original, target):
    return any(original.count(tag) != target.count(tag) for tag in ("<b>", "<i>"))


def formatting_warning():
    return {
        "type": "formatting",
        "message": "A ênfase do original pode não ter sido preservada.",
    }


def import_document(db: sqlite3.Connection, item: sqlite3.Row) -> None:
    document = db.execute(
        "SELECT * FROM documents WHERE id=?", (item["document_id"],)
    ).fetchone()
    if document["status"] != "importing":
        return
    source, warnings = load_blocks(Path(document["source_file"]), document["format"])
    if document["mode"] == "review":
        target, target_warnings = load_blocks(
            Path(document["target_file"]), document["format"]
        )
        warnings = ["Original · " + warning for warning in warnings] + [
            "Tradução · " + warning for warning in target_warnings
        ]
        originals = [b for b in source if editable_block(b)]
        targets = [b for b in target if editable_block(b)]
        terms = relevant_terms(db, document["id"])
        mismatch = len(originals) != len(targets)
        if mismatch:
            position = min(len(originals), len(targets)) + 1
            for index, (left, right) in enumerate(zip(originals, targets), 1):
                a, b = left["meta"], right["meta"]
                if a.get("heading") != b.get("heading") or (
                    document["format"] == "docx" and a["path"] != b["path"]
                ):
                    position = index
                    break
            warnings.append(
                f"Os ficheiros têm estruturas diferentes. Segmentos no original · {len(originals)}. Segmentos na tradução · {len(targets)}. "
                f"A primeira diferença estrutural visível está na posição {position}. "
                "Confere também os pares anteriores, corrige a divisão dos parágrafos e volta a importar."
            )
        for index, b in enumerate(targets):
            meta = b["meta"]
            b["target"] = meta.get("rich_source", b["source"])
            meta.update(
                rich_target=b["target"],
                target_heading=meta.get("heading", False),
                pair_index=-1 if mismatch else index,
            )
            if index >= len(originals):
                b.update(source="", status="protected")
                meta["unmatched"] = "target"
                continue
            original = originals[index]
            info = original["meta"]
            b["source"] = original["source"]
            meta.update(
                source_path=info["path"],
                source_before=info.get("before", ""),
                rich_source=info.get("rich_source", original["source"]),
                heading=info.get("heading", False),
            )
            if not mismatch:
                b["qa"] = qa(
                    b["source"], b["target"], terms, docx=document["format"] == "docx"
                )
                if document["format"] == "docx" and emphasis_changed(
                    meta["rich_source"], b["target"]
                ):
                    b["qa"].append(formatting_warning())
            scope_issues(document["id"], b, b.get("qa", []), b["target"])
        for original in originals[len(targets) :]:
            original.update(id="unmatched-" + original["id"], status="protected")
            original["meta"]["unmatched"] = "source"
            target.append(original)
        source = target
    if not any(editable_block(b) or b["meta"].get("unmatched") for b in source):
        raise ValueError("O documento não contém texto processável.")
    status = (
        "needs_confirmation" if warnings or document["mode"] == "review" else "ready"
    )
    with db:
        db.execute("BEGIN IMMEDIATE")
        if (
            db.execute(
                "SELECT 1 FROM jobs WHERE id=? AND status='running'", (item["id"],)
            ).fetchone()
            is None
        ):
            return
        db.execute(
            "UPDATE documents SET blocks=?,warnings=?,status=? WHERE id=?",
            (
                json.dumps(source, ensure_ascii=False),
                json.dumps(warnings, ensure_ascii=False),
                status,
                document["id"],
            ),
        )
        store_counts(db, document["id"], progress_counts(source))
        if status == "ready":
            db.execute(
                "UPDATE jobs SET status='queued',updated=? WHERE document_id=? AND status='waiting_import'",
                (int(time.time()), document["id"]),
            )


def editable_block(block: dict) -> bool:
    return (
        bool(block["source"].strip())
        and block.get("status") != "protected"
        and block.get("meta", {}).get("kind") not in {"code", "separator"}
    )


def relevant_terms(db: sqlite3.Connection, document_id: str) -> list[dict]:
    rows = db.execute(
        "SELECT id,version,source,target,alternatives,mode FROM document_rules WHERE document_id=? AND NOT ambiguous ORDER BY id",
        (document_id,),
    )
    return [
        {**dict(row), "alternatives": json.loads(row["alternatives"] or "[]") or []}
        for row in rows
    ]


def memory_matches(
    db: sqlite3.Connection, project_id: str, source: str, src_lang: str, dst_lang: str
) -> list[dict]:
    digest = normalized_hash(source)
    rows = db.execute(
        """SELECT e.id,e.source,e.target,e.origin_document,m.name,e.source_hash=? AS exact
        FROM project_memories a JOIN live_memories m ON m.id=a.memory_id
        JOIN live_entries e ON e.memory_id=m.id JOIN memory_validations v ON v.entry_id=e.id
        WHERE a.project_id=? AND e.source_lang=? AND e.target_lang=? AND (e.source_hash=? OR instr(?,e.source)>0)
        ORDER BY exact DESC,length(e.source) DESC,e.created DESC,e.id""",
        (digest, project_id, src_lang, dst_lang, digest, source),
    )
    matches = []
    for row in rows:
        if row["exact"] or contains_term(source, row["source"]):
            matches.append(dict(row))
            if len(matches) == 8:
                break
    return matches


contract = Path(__file__).with_name("quality.json")
if not contract.is_file():
    contract = Path(__file__).resolve().parents[1] / "internal/app/quality.json"
PATTERNS = {
    key: re.compile(value) for key, value in json.loads(contract.read_text()).items()
}
NUMBERS = PATTERNS["number"]
URLS = PATTERNS["url"]
PLACEHOLDERS = PATTERNS["placeholder"]


def number_tokens(text):
    for name in ("url", "email", "identifier", "placeholder"):
        text = PATTERNS[name].sub(" ", text)
    tokens = []
    matches = list(NUMBERS.finditer(text))
    for match in matches:
        start, end = match.start(2), match.end()
        before, after = text[max(0, start - 1) : start], text[end : end + 1]
        suffix = match[3] or ""
        if before.isalnum() or before == "_":
            continue
        if after.isalnum() or after == "_":
            if match.start(3) <= match.end(2):
                continue
            suffix = ""
            end = match.end(2)
        amount = re.sub("[   ]", "", match[2]).replace("−", "-")
        ambiguous = bool(re.fullmatch(r"[+-]?[0-9]{1,3}[.,][0-9]{3}", amount))
        if "," in amount and "." in amount:
            amount = amount.replace(
                "," if amount.rfind(".") > amount.rfind(",") else ".", ""
            )
        value = amount.replace(",", ".") + (match[1] or "") + suffix
        start = match.start()
        label = re.search(r"(?:^|[^\w])([A-Z])\s*$", text[max(0, start - 16) : start])
        if label and len(matches) > 1:
            value = label[1] + "=" + value
            start = max(0, start - 16) + label.start(1)
        tokens.append((text[start:end], value, ambiguous))
    return tokens


def token_diff(code, source, target):
    def tokens(text):
        if code == "number":
            return number_tokens(text)
        return [(v, v, False) for v in sorted(PATTERNS[code].findall(text))]

    from itertools import zip_longest

    for i, (a, b) in enumerate(
        zip_longest(tokens(source), tokens(target), fillvalue=("", "", False)), 1
    ):
        kind = code
        if a[1] == b[1]:
            if not a[2] or a[0] == b[0]:
                continue
            kind = "ambiguous"
        title = {
            "number": "Número",
            "ambiguous": "Separador numérico ambíguo",
            "placeholder": "Variável",
            "identifier": "Identificador",
            "url": "Ligação",
            "email": "Endereço",
        }[kind]
        index = 0 if kind == "ambiguous" else 1
        key = hashlib.sha256((a[index] + "\0" + b[index]).encode()).hexdigest()
        yield {
            "type": kind,
            "severity": "critical" if kind == "placeholder" else "major",
            "id": f"{kind}:2:{i}:{key}",
            "occurrence": i,
            "original": a[0],
            "translation": b[0],
            "message": f"{title} · original [{a[0]}], tradução [{b[0]}].",
        }


def contains_term(text, term):
    def word(char):
        return bool(char) and (
            char.isnumeric()
            or unicodedata.category(char).startswith("M")
            or (
                char.isalpha()
                and not unicodedata.name(char, "").startswith(
                    ("CJK ", "HIRAGANA ", "KATAKANA ")
                )
            )
        )

    if not term:
        return False
    text, term = text.lower(), term.lower()
    start = text.find(term)
    while start >= 0:
        end = start + len(term)
        if not (start and word(text[start - 1]) and word(term[0])) and not (
            word(text[end : end + 1]) and word(term[-1])
        ):
            return True
        start = text.find(term, start + 1)
    return False


def qa(
    source: str, target: str, terms: list[dict], *, docx: bool = False
) -> list[dict]:
    warnings = []
    if docx:
        stack = []
        for tag in re.findall(r"</?[bi]>", target):
            if tag[1] != "/":
                stack.append(tag[1])
            elif not stack or stack.pop() != tag[2]:
                stack = ["invalid"]
                break
        if stack:
            warnings.append(
                {
                    "type": "structure",
                    "message": "Corrige as marcas de negrito e itálico.",
                }
            )
        target = re.sub(r"</?[bi]>", "", target)
        target = re.sub(r"&(lt|gt|amp);", lambda match: html.unescape(match[0]), target)
    if source.strip() and not target.strip():
        warnings.append({"type": "empty", "message": "A tradução está vazia."})
    if not re.search(r"\n\s*\n", source) and re.search(r"\n\s*\n", target):
        warnings.append(
            {
                "type": "structure",
                "message": "A tradução introduziu uma divisão de parágrafo.",
            }
        )
    for code in ("number", "url", "email", "placeholder", "identifier"):
        warnings.extend(token_diff(code, source, target))
    for term in terms:
        if not contains_term(source, term["source"]):
            continue
        alternatives = term["alternatives"]
        if isinstance(alternatives, str):
            alternatives = json.loads(alternatives or "[]")
        allowed = [term["target"]] + (alternatives or [])
        forbidden = term["mode"] == "forbidden"
        if any(contains_term(target, value) for value in allowed) == forbidden:
            warnings.append(
                {
                    "type": "glossary",
                    "severity": "major"
                    if term["mode"] in ("mandatory", "preserve", "forbidden")
                    else "minor",
                    "id": "glossary:1:"
                    + term["mode"]
                    + "|"
                    + term["source"]
                    + "|"
                    + ",".join(allowed)
                    + (f"\0{term['id']}:{term['version']}" if term.get("id") else ""),
                    "message": f"Evita o termo proibido «{term['target']}»."
                    if forbidden
                    else f"Verifica o termo «{term['source']}». Esperado {', '.join(allowed)}.",
                }
            )
    return warnings


def split_passage(text: str, rich_text: bool) -> tuple[str, str, str] | None:
    """Split near the middle, retaining the separator and any DOCX emphasis."""
    middle = len(text) / 2

    def rank(match):
        distance = abs((match.start() + match.end()) / 2 - middle)
        sentence = text[match.start() - 1] in ".!?。！？"
        return (not sentence or distance > middle / 2, distance)

    breaks = re.finditer(r"(?<=[.!?。！？])\s+(?=\S)|(?<=[。！？])(?=\S)", text)

    def safe(match):
        if text[match.start() - 1] != ".":
            return True
        preceding = text[max(0, match.start() - 12) : match.start()]
        return not re.search(
            r"(?i)\b(?:[a-z]|mr|ms|mrs|dr|prof|sr|sra|dra|st|vs|etc)\.$", preceding
        )

    boundary = min(filter(safe, breaks), key=rank, default=None)
    if boundary is None:
        return None
    left, right = text[: boundary.start()], text[boundary.end() :]
    if rich_text:
        tag_pattern = r"</?[bi]>"
        if not all(re.sub(tag_pattern, "", side).strip() for side in (left, right)):
            return None
        open_tags = []
        for tag in re.findall(tag_pattern, left):
            if tag[1] == "/":
                open_tags.pop()
            else:
                open_tags.append(tag[1])
        left += "".join(f"</{tag}>" for tag in reversed(open_tags))
        right = "".join(f"<{tag}>" for tag in open_tags) + right
    return left, boundary.group(), right


def translation_content(content: str, source: str) -> str:
    # Older translation prompts asked for a single-field JSON object. Preserve
    # a JSON document being translated, including one with that same field.
    if not content.lstrip().startswith("{"):
        return content
    try:
        wrapped = json.loads(content)
    except ValueError:
        return content
    if not isinstance(wrapped, dict) or set(wrapped) != {"translation"}:
        return content
    if source.lstrip().startswith("{"):
        try:
            json.loads(source)
        except ValueError:
            pass
        else:
            return content
    translation = wrapped["translation"]
    if not isinstance(translation, str) or not translation.strip():
        raise ValueError("A resposta contém uma tradução vazia ou inválida.")
    return translation


def translate_text(
    model: LocalModel,
    context: dict,
    text: str,
    *,
    rich_text: bool,
    cancelled: Callable[[], bool],
    thinking: bool | None = None,
    activity: Activity | None = None,
) -> str:
    if not text.strip():
        return text
    system = prompt_guidance(context) + (
        "Preserve facts, negation, modality, conditions, ambiguities, names and markup. "
        f"Translate the text field from {context['source_language']} to "
        f"{context['target_language']}. Use the context only as reference. "
        "Write idiomatic, fluent prose in the exact target locale. Translate the meaning as a whole, not word by word. "
        "Return only the translated text, without commentary or a JSON wrapper. "
        "Preserve paragraph boundaries, numbers, URLs, placeholders and inline <b>/<i> tags."
    )

    def translate(part, reference):
        current = dict(reference)
        while True:
            if cancelled():
                raise InterruptedError("Tarefa cancelada.")
            prompt = json.dumps({"context": current, "text": part}, ensure_ascii=False)
            try:
                return translation_content(
                    chat(model, system, prompt, thinking=thinking, activity=activity),
                    part,
                )
            except CompletionLimitError as error:
                split = split_passage(part, rich_text)
                # A cut-off answer needs a shorter translation. An oversized
                # input can often be fixed by trimming distant references alone.
                if split and not isinstance(error, ContextLimitError):
                    break
                if current.get("memory"):
                    current["memory"] = current["memory"][:-1]
                    continue
                distant = ("earlier", "later", "table", "approved")
                if any(current.get(key) for key in distant):
                    for key in distant:
                        current.pop(key, None)
                    continue
                if any(len(current.get(key, "")) > 320 for key in ("previous", "next")):
                    current["previous"] = current.get("previous", "")[-320:]
                    current["next"] = current.get("next", "")[:320]
                    continue
                if split:
                    break
                if current.get("previous") or current.get("next"):
                    current.pop("previous", None)
                    current.pop("next", None)
                    continue
                raise

        left, separator, right = split

        # The halves have a new boundary. Keep the outer neighbours and
        # only the approved pairs that still correspond to them.
        def half(key, sibling, outside):
            result = {**current, key: sibling}
            result.pop("earlier" if key == "previous" else "later", None)
            if "approved" in result:
                result["approved"] = {
                    k: v for k, v in result["approved"].items() if k == outside
                }
            return result

        return (
            translate(left, half("next", right[:800], "previous")).rstrip()
            + separator
            + translate(right, half("previous", left[-800:], "next")).lstrip()
        )

    return translate(text, budget(context, [text], thinking))


def translate_spans(model, context, text, spans, thinking, activity, cancelled):
    """Translate a formatted passage jointly, retaining stable document anchors."""
    system = prompt_guidance(context) + (
        f"Translate the whole passage from {context['source_language']} to {context['target_language']}. "
        "The text field shows the passage as read. Its spans are formatting boundaries, not independent sentences. "
        "Write one fluent, idiomatic translation, preserving meaning, names, negation, numbers, placeholders and inline <b>/<i> tags. "
        "Distribute it among the spans in order. Keep emphasis on the corresponding meaning. "
        "Do not repeat read-only text between spans. "
        'Return only a JSON object {"spans":["..."]} with exactly one nonempty translated string per input span.'
    )
    reference = budget(context, [text, *spans], thinking)
    for attempt in range(2):
        if cancelled():
            raise InterruptedError("Tarefa cancelada.")
        prompt = json.dumps(
            {"context": reference, "text": text, "spans": spans}, ensure_ascii=False
        )
        try:
            content = chat(
                model,
                system,
                prompt,
                thinking=thinking,
                activity=activity,
                json_output=True,
            )
        except CompletionLimitError:
            if attempt:
                raise
            reference = {
                k: v
                for k, v in reference.items()
                if k not in ("memory", "earlier", "later", "table")
            }
            continue
        try:
            data = json.loads(content)
        except ValueError:
            data = None
        values = data.get("spans") if isinstance(data, dict) else None
        if (
            isinstance(values, list)
            and len(values) == len(spans)
            and all(isinstance(v, str) and v.strip() for v in values)
        ):
            return [v.strip() for v in values]
        system += (
            f" Correct the response structure. Return exactly {len(spans)} strings."
        )
    raise ValueError(
        "Não foi possível alinhar a tradução com a formatação do parágrafo. Confere a seleção e retoma a tarefa."
    )


def review_parts(source: str, target: str) -> list[tuple[str, str, str]]:
    """Use corresponding breaks in both texts. Keep the target separators verbatim."""

    def boundaries(text, pattern):
        result = []
        depth = 0
        start = 0
        for match in re.finditer(pattern, text):
            preceding = text[start : match.start()]
            depth += len(re.findall(r"<[bi]>", preceding)) - len(
                re.findall(r"</[bi]>", preceding)
            )
            result.append(match.span() if depth == 0 else None)
            start = match.end()
        return result

    # Prefer paragraphs/lines. Never cut open emphasis or guess a word-level alignment.
    for pattern in (
        r"(?<=\S)[^\S\n]*\n\s*(?=\S)",
        r"(?<=[.!?。！？])\s+(?=\S)|(?<=[。！？])(?=[^\s<])",
    ):
        left = boundaries(source, pattern)
        right = boundaries(target, pattern)
        if len(left) != len(right):
            continue
        aligned = [(src, dst) for src, dst in zip(left, right) if src and dst]
        if not aligned:
            continue
        count = len(aligned) + 1
        groups = min(4, count)
        pieces = []
        src_start = dst_start = 0
        for i in range(1, groups):
            cut = (i * count // groups) - 1
            (src_end, src_next), (dst_end, dst_next) = aligned[cut]
            pieces.append(
                (
                    source[src_start:src_end],
                    target[dst_start:dst_end],
                    target[dst_end:dst_next],
                )
            )
            src_start, dst_start = src_next, dst_next
        pieces.append((source[src_start:], target[dst_start:], ""))
        return pieces
    return []


def review_text(model, context, source, target, *, thinking, activity, cancelled):
    instructions = prompt_guidance(context) + review_contract.INSTRUCTIONS
    repaired = False

    def ask(original, translation, reference, phase=""):
        nonlocal repaired

        def progress(stage, preview):
            activity(phase or stage, "")

        prompt = json.dumps(
            {"context": reference, "source": original, "translation": translation},
            ensure_ascii=False,
        )
        suffix = ""
        while True:
            if cancelled():
                raise InterruptedError("Tarefa cancelada.")
            content = chat(
                model,
                instructions + suffix,
                prompt,
                json_output=True,
                thinking=thinking,
                activity=progress,
            )
            try:
                return review_contract.parse(content, original, translation)
            except ValueError as error:
                if repaired:
                    raise ValueError(
                        "A revisão devolveu uma resposta inválida após uma tentativa de correção."
                    ) from error
                repaired = True
                suffix = " The last answer was invalid. Check the schema, distinct exact spans, categories and severity."

    context = budget(context, [source, target], thinking)
    while True:
        try:
            return ask(source, target, context)
        except CompletionLimitError:
            if not context.get("memory"):
                break
            context["memory"] = context["memory"][:-1]
    reference = {
        key: value
        for key, value in context.items()
        if key not in ("previous", "next", "earlier", "later", "approved", "table")
    }
    try:
        return ask(source, target, reference, "review_compact")
    except CompletionLimitError as error:
        limit = error

    parts = review_parts(source, target)
    suggestions = []
    try:
        for i, (original, translation, _) in enumerate(parts, 1):
            partial_reference = {
                **reference,
                "terms": [
                    t
                    for t in reference.get("terms", [])
                    if contains_term(original, t["source"])
                ],
            }
            found, question = ask(
                original,
                translation,
                partial_reference,
                f"review_part_{i}_{len(parts)}",
            )
            if question:
                return [], question
            suggestions.extend(found)
        if parts:
            # A unique anchor inside one part may be ambiguous in the whole paragraph.
            if suggestions:
                return review_contract.validate(suggestions, source, target), ""
            return [], ""
    except CompletionLimitError as error:
        limit = error
    if isinstance(limit, ContextLimitError):
        raise ValueError(
            "O pedido de revisão continua a exceder a janela de contexto. Reduz o contexto do projeto ou aumenta a janela no oMLX e repete a revisão."
        ) from limit
    guidance = "A resposta ficou incompleta. Verifica o limite de tokens de saída e o espaço disponível na janela de contexto do oMLX."
    if thinking is not False:
        guidance += " Podes também repetir com Thinking desativado."
    raise ValueError(guidance) from limit


def update_counts(counts, block, step):
    if not editable_block(block):
        return
    target = block.get("target", "")
    if block.get("meta", {}).get("kind") == "docx":
        target = re.sub(r"</?[bi]>", "", target)
    status = block.get("status")
    counts["total"] += step
    if target.strip():
        counts["translated"] += step
        if status == "approved":
            counts["approved"] += step
    if (
        status not in ("approved", "rejected")
        and (block.get("suggestion") or {}).get("proposed", "").strip()
    ):
        counts["suggestions"] += step


def progress_counts(blocks):
    counts = dict(total=0, translated=0, approved=0, suggestions=0)
    for block in blocks:
        update_counts(counts, block, 1)
    return counts


def store_counts(db, document_id, counts):
    db.execute(
        "INSERT OR REPLACE INTO document_counts VALUES(?,?)",
        (document_id, json.dumps(counts)),
    )


class SavedDocument:
    """The job snapshot stays immutable. Re-read live state after other writers."""

    def __init__(self, document):
        self.id = document["id"]
        self.reload(document)

    def reload(self, document):
        self.revision = document["revision"]
        self.blocks = json.loads(document["blocks"])
        self.index = {b["id"]: b for b in self.blocks}
        self.counts = progress_counts(self.blocks)

    def refresh(self, db):
        row = db.execute(
            "SELECT revision,CASE WHEN revision<>? THEN blocks END AS blocks FROM live_documents WHERE id=?",
            (self.revision, self.id),
        ).fetchone()
        if not row:
            raise ValueError("O documento já não está disponível.")
        if row["revision"] != self.revision:
            self.reload(row)


def save_block(
    db: sqlite3.Connection,
    document_id: str,
    original: dict,
    patch: dict,
    job: sqlite3.Row,
    saved: SavedDocument,
) -> tuple[str, int]:
    saved.refresh(db)
    blocks = saved.blocks
    current = saved.index.get(original["id"])
    if (
        current is None
        or current["source"] != original["source"]
        or current.get("version", 0) != original.get("version", 0)
        or current.get("target", "") != original.get("target", "")
        or current.get("status") != original.get("status")
        or current.get("suggestion") != original.get("suggestion")
    ):
        if (
            current is not None
            and "target" in patch
            and not current.get("target", "").strip()
        ):
            raise RuntimeError(
                "O segmento foi editado durante a tradução e continua vazio. Repete a tarefa."
            )
        return "stale", original.get("version", 0)
    if "qa" in patch:
        scope_issues(
            document_id,
            current,
            patch["qa"],
            patch.get("target", current.get("target", "")),
        )
        if patch.get("suggestion"):
            proposal = patch["suggestion"]
            scope_issues(
                document_id, current, proposal.get("qa", []), proposal["proposed"]
            )
        patch["qa"] = keep_decisions(current, patch["qa"])
    if "target" in patch and patch["target"] != current.get("target", ""):
        for key in ("review_job", "review_question"):
            if current.get(key):
                patch[key] = None
        patch["version"] = current.get("version", 0) + 1
    fields = (
        "target",
        "status",
        "suggestion",
        "qa",
        "memory",
        "reviewed_version",
        "review_job",
        "review_question",
    )
    before = {key: current.get(key) for key in fields}
    update_counts(saved.counts, current, -1)
    current.update(patch)
    update_counts(saved.counts, current, 1)
    after = {key: current.get(key) for key in fields}
    if before != after:
        change = db.execute(
            "INSERT INTO changes(document_id,block_id,actor,action,before_text,after_text,created) VALUES(?,?,?,?,?,?,?)",
            (
                document_id,
                current["id"],
                "model:" + job["model"],
                "ai_" + job["kind"],
                before["target"] or "",
                after["target"] or "",
                int(time.time()),
            ),
        )
        db.execute(
            "INSERT INTO job_effects(job_id,block_id,before_state,after_state,change_id) VALUES(?,?,?,?,?)",
            (
                job["id"],
                current["id"],
                json.dumps(before, ensure_ascii=False),
                json.dumps(after, ensure_ascii=False),
                change.lastrowid,
            ),
        )
    db.execute(
        "UPDATE documents SET blocks=? WHERE id=?",
        (json.dumps(blocks, ensure_ascii=False, separators=(",", ":")), document_id),
    )

    saved.revision = db.execute(
        "SELECT revision FROM documents WHERE id=?", (document_id,)
    ).fetchone()[0]
    store_counts(db, document_id, saved.counts)
    if job["kind"] == "translate":
        outcome = "translated"
    elif patch.get("review_question"):
        outcome = "context"
    else:
        outcome = "issues" if patch.get("suggestion") else "clear"
    return outcome, current.get("version", 0)


class SegmentError(ValueError):
    def __init__(self, block, number, total, error):
        self.block = block["id"]
        self.version = block.get("version", 0)
        super().__init__(f"Segmento {number}/{total}: {error}")


def process_ai(db: sqlite3.Connection, item: sqlite3.Row) -> None:
    document = db.execute(
        "SELECT * FROM documents WHERE id=?", (item["document_id"],)
    ).fetchone()
    project = db.execute(
        "SELECT * FROM projects WHERE id=?", (item["project_id"],)
    ).fetchone()
    if document["pair_reason"]:
        raise ValueError("Confirma as línguas antes de iniciar a tarefa.")
    if document["status"] != "ready":
        raise ValueError("Document is not ready")
    options = json.loads(item["options"] or "{}")
    if options.get("parent_job"):
        pipeline.verify(
            db,
            options["parent_job"],
            json.loads(document["blocks"]),
            options["selection"],
        )
    if "blocks" not in options:
        options.update(
            undo_version=1,
            project=dict(project),
            terms=relevant_terms(db, document["id"]),
            blocks=json.loads(document["blocks"]),
            model=item["model"],
        )
    project, terms, blocks = options["project"], options["terms"], options["blocks"]
    project.update(
        source_lang=document["source_lang"], target_lang=document["target_lang"]
    )
    translating = item["kind"] == "translate"
    missing_only = options.get("missing_only", False)
    segments = [(i, block) for i, block in enumerate(blocks) if editable_block(block)]
    scoped = list(enumerate(segments, start=1))

    saved = SavedDocument(document)
    references = References(segments, blocks, document["format"])

    section = options.get("section")
    if section is not None:
        ids = [block["id"] for _, block in segments]
        try:
            first, last = ids.index(section["id"]), ids.index(section["last_id"])
        except (ValueError, KeyError) as error:
            raise ValueError("A secção da tarefa já não está disponível.") from error
        if first > last:
            raise ValueError("Os limites da secção são inválidos.")
        scoped = scoped[first : last + 1]

    if options.get("selection"):
        selected = set(options["selection"])
        scoped = [row for row in scoped if row[1][1]["id"] in selected]
        if [b["id"] for _, (_, b) in scoped] != options["selection"]:
            raise ValueError("A seleção foi alterada. Volta a escolher os segmentos.")
    else:
        options["selection"] = [b["id"] for _, (_, b) in scoped]

    def filled(block):
        text = block.get("target", "")
        if document["format"] == "docx":
            text = re.sub(r"</?[bi]>", "", text)
        return bool(text.strip())

    if not translating and any(not filled(b) for _, (_, b) in scoped):
        raise ValueError("Ainda há segmentos sem tradução na seleção.")
    work = [
        (number, index, block)
        for number, (index, block) in scoped
        if not (
            filled(block)
            and (
                block.get("status") == "approved"
                or (translating and (missing_only or block.get("status") == "edited"))
            )
        )
    ]
    # A recovered job may only need to commit its hand-off, with no inference left.
    if item["progress"] < len(work):
        model = job_settings(db, item["kind"] == "review", options)
        item = dict(item, model=model.name)
        if not item["progress"]:
            options["model"] = model.name
        db.execute("UPDATE jobs SET model=? WHERE id=?", (model.name, item["id"]))
        model.check_available()
    thinking = options.get("enable_thinking")
    diagnostics = dict(
        prompt_version=3,
        temperature=0.2,
        parameters_confirmed=False,
        model=item["model"],
        thinking=thinking,
        worker_schema=2,
    )

    with db:
        db.execute("BEGIN IMMEDIATE")
        if item["progress"]:
            for previous in db.execute(
                "SELECT block_id,version FROM job_results WHERE job_id=? AND outcome NOT IN ('failed','stale')",
                (item["id"],),
            ).fetchall():
                live = saved.index.get(previous["block_id"])
                if not live or live.get("version", 0) != previous["version"]:
                    pipeline.record(
                        db,
                        item["id"],
                        previous["block_id"],
                        "stale",
                        previous["version"],
                    )
        for _, (_, b) in scoped:
            if filled(b) and (
                b.get("status") == "approved"
                or (translating and (missing_only or b.get("status") == "edited"))
            ):
                pipeline.record(
                    db,
                    item["id"],
                    b["id"],
                    "approved" if b.get("status") == "approved" else "preserved",
                    b.get("version", 0),
                )
        db.execute(
            "UPDATE jobs SET options=?,total=? WHERE id=?",
            (json.dumps(options, ensure_ascii=False), len(work), item["id"]),
        )
        db.execute(
            "INSERT INTO job_activity(job_id,section_title,thinking,started) VALUES(?,?,?,?) ON CONFLICT(job_id) DO UPDATE SET thinking=excluded.thinking",
            (
                item["id"],
                section["title"] if section else "",
                thinking,
                int(time.time()),
            ),
        )

        db.execute(
            "UPDATE job_activity SET diagnostics=? WHERE job_id=?",
            (json.dumps(diagnostics), item["id"]),
        )

    def cancelled():
        return (
            db.execute(
                "SELECT 1 FROM jobs WHERE id=? AND status='running'", (item["id"],)
            ).fetchone()
            is None
        )

    # On a worker restart the same snapshot and committed cursor resume the job.
    translated_spans = {}
    cursor = item["progress"]
    for completed, (number, index, block) in enumerate(work[cursor:], start=cursor + 1):
        if cancelled():
            return
        saved.refresh(db)
        began = time.monotonic()
        segment_started = int(time.time())
        last_write = 0.0
        last_phase = ""

        def activity(phase: str, preview: str):
            nonlocal last_write, last_phase
            now = time.monotonic()
            if phase == last_phase and now - last_write < 0.35:
                return
            result = db.execute(
                """UPDATE job_activity SET segment=?,segment_started=?,phase=?,preview=? WHERE job_id=?
                   AND EXISTS (SELECT 1 FROM jobs WHERE id=? AND status='running')""",
                (number, segment_started, phase, preview, item["id"], item["id"]),
            )
            if not result.rowcount:
                raise InterruptedError("Tarefa cancelada.")
            last_write, last_phase = now, phase

        source = block["source"]
        target = block.get("target", "")
        status = block.get("status")
        # Only group contiguous, eligible spans within this selection. Never
        # translate through a manual edit, an approval or a sample boundary.
        start = number - 1
        end = start + 1
        if translating and number not in translated_spans:
            limit = (
                min(5, len(work))
                if options.get("sample") and completed <= 5
                else len(work)
            )
            for pos in range(completed, limit):
                if end >= references.ends[start] or work[pos][0] != end + 1:
                    break
                end += 1
        passage = references.passage(start, end)
        terms = relevant_terms(db, document["id"])
        related = [term for term in terms if contains_term(passage, term["source"])]
        matches = memory_matches(
            db,
            item["project_id"],
            passage,
            project["source_lang"],
            project["target_lang"],
        )
        for match in matches:
            match["conflict"] = any(
                q["type"] == "glossary" and q["severity"] == "major"
                for q in qa(match["source"], match["target"], related)
            )
        resources = [(t["id"], t["version"]) for t in related] + [
            (m["id"], m["conflict"]) for m in matches
        ]
        diagnostics["resources"] = hashlib.sha256(
            json.dumps(resources).encode()
        ).hexdigest()
        context = {
            "type": project["kind"],
            "project_context": project["context"],
            "tone": project["tone"],
            "audience": project["audience"],
            "address": project.get("address", ""),
            "spelling": project.get("spelling", ""),
            "source_language": project["source_lang"],
            "target_language": project["target_lang"],
            **references.around(saved.blocks, start, end),
            "terms": [
                {key: term[key] for key in ("source", "target", "alternatives", "mode")}
                for term in related
            ],
            "memory": [
                {key: m[key] for key in ("source", "target", "name")}
                for m in matches
                if not m["conflict"]
            ],
        }
        if translating:
            rich = block.get("meta", {}).get("rich_source") or source
            prefix = block.get("meta", {}).get("prefix", "")
            if prefix:
                rich = rich[len(prefix) :]
            try:
                if end > start + 1:
                    spans = [
                        WRAP.sub(
                            " ", b.get("meta", {}).get("rich_source") or b["source"]
                        )
                        for _, b in segments[start:end]
                    ]
                    outputs = translate_spans(
                        model, context, passage, spans, thinking, activity, cancelled
                    )
                    translated_spans.update(enumerate(outputs, start=number))
                if number in translated_spans:
                    output = translated_spans.pop(number)
                else:
                    output = translate_text(
                        model,
                        context,
                        WRAP.sub(" ", rich)
                        if block.get("meta", {}).get("wrapped")
                        else rich,
                        rich_text=document["format"] == "docx",
                        cancelled=cancelled,
                        thinking=thinking,
                        activity=activity,
                    )
                if document["format"] == "docx":
                    output = (
                        rich[: len(rich) - len(rich.lstrip())]
                        + output.strip()
                        + rich[len(rich.rstrip()) :]
                    )
            except (ValueError, OSError, RuntimeError) as error:
                raise SegmentError(block, number, len(segments), error) from error
            if prefix:
                output = prefix + output.lstrip()
            if block.get("meta", {}).get("newline") and not output.endswith("\n"):
                output += "\n"
            issues = qa(source, output, terms, docx=document["format"] == "docx")
            if document["format"] == "docx" and emphasis_changed(rich, output):
                issues.append(formatting_warning())
            patch = {
                "target": output,
                "status": "draft",
                "suggestion": None,
                "qa": issues,
                "memory": matches,
            }
        else:
            try:
                findings, question = review_text(
                    model,
                    context,
                    source,
                    target,
                    thinking=thinking,
                    activity=activity,
                    cancelled=cancelled,
                )
            except (ValueError, OSError, RuntimeError) as error:
                raise SegmentError(block, number, len(segments), error) from error
            suggestion = review_contract.pending(block, findings, item["id"])

            def checked(text):
                checks = qa(source, text, terms, docx=document["format"] == "docx")
                if document["format"] == "docx" and emphasis_changed(
                    block["meta"]["rich_source"], text
                ):
                    checks.append(formatting_warning())
                return checks

            if suggestion:
                for proposal in suggestion.get("issues", []):
                    proposal["qa"] = checked(proposal["proposed"])
                    scope_issues(
                        document["id"], block, proposal["qa"], proposal["proposed"]
                    )
                suggestion["qa"] = checked(suggestion["proposed"])
            patch = {
                "suggestion": suggestion,
                "memory": matches,
                "review_question": question or None,
                "review_job": item["id"],
                "reviewed_version": None if question else block.get("version", 0),
                "status": "edited"
                if status == "edited"
                else (
                    "suggested" if suggestion else "draft" if question else "reviewed"
                ),
                "qa": checked(target),
            }
        # Re-read the block after inference while holding the write transaction.
        # Its text, history and progress must become visible together.
        with db:
            db.execute("BEGIN IMMEDIATE")
            if cancelled():
                return
            outcome, version = save_block(
                db, item["document_id"], block, patch, item, saved
            )
            pipeline.record(db, item["id"], block["id"], outcome, version)
            db.execute(
                "UPDATE job_activity SET diagnostics=? WHERE job_id=?",
                (json.dumps(diagnostics), item["id"]),
            )
            db.execute(
                "UPDATE jobs SET progress=?,updated=? WHERE id=?",
                (completed, int(time.time()), item["id"]),
            )
            db.execute(
                "UPDATE job_activity SET segment=0,segment_started=0,phase='',preview='',completed_seconds=completed_seconds+? WHERE job_id=?",
                (time.monotonic() - began, item["id"]),
            )
            if options.get("sample") and completed == 5 and len(work) > 5:
                db.execute(
                    "UPDATE jobs SET status='paused' WHERE id=? AND status='running'",
                    (item["id"],),
                )
                return


class RichText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.bold = self.italic = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag not in {"b", "i"} or attrs:
            raise ValueError("Unsupported inline formatting tag")
        if tag == "b":
            self.bold += 1
        else:
            self.italic += 1

    def handle_endtag(self, tag):
        if tag == "b":
            self.bold -= 1
        elif tag == "i":
            self.italic -= 1
        else:
            raise ValueError("Unsupported inline formatting tag")
        if self.bold < 0 or self.italic < 0:
            raise ValueError("Unbalanced inline formatting")

    def handle_data(self, data):
        if data:
            self.parts.append((data, self.bold > 0, self.italic > 0))


def write_paragraph(paragraph: ET.Element, value: str) -> None:
    rich = RichText()
    if "<b>" in value or "<i>" in value:
        rich.feed(value)
        rich.close()
        if rich.bold or rich.italic:
            raise ValueError("Unbalanced inline formatting")
    else:
        rich.parts.append((decode_text(value), False, False))
    for child in list(paragraph):
        if child.tag == W + "r" and any(
            child.find("w:" + name, NS) is not None for name in ("t", "br", "tab")
        ):
            paragraph.remove(child)
    insertion = 1 if len(paragraph) and paragraph[0].tag == W + "pPr" else 0
    for text, bold, italic in rich.parts:
        run = ET.Element(W + "r")
        if bold or italic:
            rpr = ET.SubElement(run, W + "rPr")
            if bold:
                ET.SubElement(rpr, W + "b")
            if italic:
                ET.SubElement(rpr, W + "i")
        for line_index, line in enumerate(text.split("\n")):
            if line_index:
                ET.SubElement(run, W + "br")
            for tab_index, part in enumerate(line.split("\t")):
                if tab_index:
                    ET.SubElement(run, W + "tab")
                t = ET.SubElement(run, W + "t")
                t.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
                t.text = part
        paragraph.insert(insertion, run)
        insertion += 1


def minimal_docx(blocks: list[dict], destination: Path) -> None:
    document = ET.Element(W + "document")
    body = ET.SubElement(document, W + "body")
    for block in blocks:
        if block.get("meta", {}).get("kind") == "separator":
            ET.SubElement(body, W + "p")
            continue
        p = ET.SubElement(body, W + "p")
        value = block.get("target", "").rstrip("\n")
        marker = re.match(r"^\s*(#{1,6})\s+", value)
        if marker:
            ppr = ET.SubElement(p, W + "pPr")
            ET.SubElement(
                ppr, W + "pStyle", {W + "val": f"Heading{len(marker.group(1))}"}
            )
            value = value[marker.end() :]
        elif re.match(r"^\s*[-*+]\s+", value):
            value = re.sub(r"^\s*[-*+]\s+", "• ", value, count=1)
        write_paragraph(p, value)
    content_types = b"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"""
    relationships = b"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"""
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types)
        archive.writestr("_rels/.rels", relationships)
        archive.writestr(
            "word/document.xml",
            ET.tostring(document, encoding="utf-8", xml_declaration=True),
        )


def decode_text(value):
    return re.sub(r"&(lt|gt|amp);", lambda m: html.unescape(m[0]), value)


def replace_region(paragraph, start, end, value):
    fragment = ET.Element(W + "p")
    write_paragraph(fragment, value)
    original = paragraph[start:end]
    # Keep run styles and explicit disabled properties when only words changed.
    if len(original) == len(fragment):
        for old, new in zip(original, fragment):
            old_text = old.findall("w:t", NS)
            new_text = new.findall("w:t", NS)
            if (
                len(old_text) != 1
                or len(new_text) != 1
                or len(new) != len(new_text) + int(new.find("w:rPr", NS) is not None)
            ):
                break

            def emphasis(run):
                p = ET.Element(W + "p")
                p.append(run)
                return re.findall(r"</?[bi]>", paragraph_content(p)[1])

            if emphasis(old) != emphasis(new):
                break
        else:
            for old, new in zip(original, fragment):
                node = old.find("w:t", NS)
                node.text = new.find("w:t", NS).text
                node.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
            return
    # All input runs in this region share the same non-editable properties.
    if original:
        properties = original[0].findall("w:rPr/*", NS)
        for run in fragment:
            for prop in properties:
                if prop.tag in (W + "b", W + "i"):
                    continue
                rpr = run.find("w:rPr", NS)
                if rpr is None:
                    rpr = ET.Element(W + "rPr")
                    run.insert(0, rpr)
                rpr.append(prop)
    paragraph[start:end] = list(fragment)


def export_docx(source: Path, blocks: list[dict], destination: Path) -> None:
    with (
        zipfile.ZipFile(source) as original,
        zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as output,
    ):
        root = ET.fromstring(original.read("word/document.xml"))
        by_path = {}
        for block in blocks:
            if editable_block(block) and block.get("target"):
                by_path.setdefault(block["meta"]["path"], []).append(block)
        changed = False
        for path, paragraph, regions in document_regions(root):
            # Descending order keeps the original offsets valid across edits.
            for block in reversed(by_path.pop(path, [])):
                value = block["target"]
                region = block["meta"].get("region")
                if region is None:
                    if value == paragraph_content(paragraph)[1]:
                        continue
                    if len(regions) != 1:
                        raise ValueError(
                            f"O parágrafo antigo {path} contém elementos protegidos. Confere o original."
                        )
                    region = regions[0]
                if tuple(region) not in regions:
                    raise ValueError(f"A estrutura do parágrafo {path} mudou.")
                start, end = region
                if value == region_content(paragraph, start, end)[1]:
                    continue
                replace_region(paragraph, start, end, value)
                changed = True
        if by_path:
            raise ValueError("Não foi possível localizar todos os parágrafos no DOCX.")
        for entry in original.infolist():
            content = (
                ET.tostring(root, encoding="utf-8", xml_declaration=True)
                if changed and entry.filename == "word/document.xml"
                else original.read(entry.filename)
            )
            output.writestr(entry, content)


def scope_issues(doc_id, block, issues, target):
    # Pre-v2 decisions used the unscoped rule. Only upgrade unique matches.
    legacy = {}
    for q in block.get("qa") or []:
        key = q.get("id", "")
        if (
            key.startswith(("glossary:1:", "number:1:"))
            and q.get("dismissed")
            and q.get("actor")
            and q.get("reason")
        ):
            legacy[key] = None if key in legacy else q
    counts = {}
    for q in issues:
        key = q.get("id", "").split("\0")[0]
        counts[key] = counts.get(key, 0) + 1
    for issue in issues:
        raw = issue.get("id")
        if not raw:
            raw = (
                issue["type"]
                + ":1:"
                + hashlib.sha256((block["source"] + "\0" + target).encode()).hexdigest()
            )
        issue["id"] = hashlib.sha256(
            (doc_id + "\0" + block["id"] + "\0" + raw).encode()
        ).hexdigest()
        if legacy:
            key, suffix = raw.split("\0", 1) if "\0" in raw else (raw, "")
            saved = None
            if (
                issue["type"] == "glossary"
                and suffix.endswith(":1")
                and counts[key] == 1
            ):
                saved = legacy.get(key)
            if issue["type"] == "number" and issue["occurrence"] == 1:
                left, right = number_tokens(block["source"]), number_tokens(target)
                if len(left) == len(right) == 1:
                    saved = legacy.get("number:1:" + left[0][1] + "|" + right[0][1])
            if saved:
                for field in (
                    "dismissed",
                    "reason",
                    "actor",
                    "decided_at",
                    "decision_version",
                ):
                    issue[field] = saved.get(field)
    return issues


def keep_decisions(block, issues):
    accepted = {
        q["id"]: q
        for q in block.get("qa") or []
        if q.get("id") and q.get("dismissed") and q.get("actor") and q.get("reason")
    }
    for issue in issues:
        if (
            issue["type"] not in ("empty", "structure", "placeholder", "anchor")
            and issue.get("id") in accepted
        ):
            saved = accepted[issue["id"]]
            issue.update(
                {
                    key: saved.get(key)
                    for key in (
                        "dismissed",
                        "reason",
                        "actor",
                        "decided_at",
                        "decision_version",
                    )
                }
            )
    return issues


def delivery_state(db, item, revision, final):
    document = db.execute(
        "SELECT * FROM documents WHERE id=?", (item["document_id"],)
    ).fetchone()
    if (
        not document
        or document["revision"] != revision
        or document["status"] != "ready"
    ):
        raise ValueError("409: O documento mudou. Confirma novamente a exportação.")
    if final and document["pair_reason"]:
        raise ValueError("Confirma as línguas do documento.")
    blocks = json.loads(document["blocks"])
    terms = relevant_terms(db, document["id"])
    summary = dict(
        delivery="final" if final else "draft",
        revision=revision,
        source_lang=document["source_lang"],
        target_lang=document["target_lang"],
        total=0,
        approved=0,
        reviewed=0,
        exceptions=[],
        pending=0,
        exclusions=json.loads(document["warnings"] or "[]"),
        created=int(time.time()),
    )
    for block in blocks:
        if not editable_block(block):
            continue
        summary["total"] += 1
        approved = block.get("status") == "approved"
        summary["approved"] += int(approved)
        summary["reviewed"] += int(
            block.get("reviewed_version") == block.get("version", 0)
        )
        issues = qa(
            block["source"],
            block.get("target", ""),
            terms,
            docx=document["format"] == "docx",
        )
        if document["format"] == "docx" and emphasis_changed(
            block.get("meta", {}).get("rich_source", ""), block.get("target", "")
        ):
            summary["pending"] += 1
        scope_issues(document["id"], block, issues, block["target"])
        for issue in keep_decisions(block, issues):
            if issue["type"] in ("empty", "structure", "anchor"):
                raise ValueError(issue["message"])
            if issue.get("dismissed"):
                summary["exceptions"].append(
                    dict(
                        block_id=block["id"],
                        code=issue["type"],
                        reason=issue["reason"],
                        actor=issue["actor"],
                    )
                )
            elif final and issue.get("severity") != "minor":
                raise ValueError(issue["message"])
            else:
                summary["pending"] += 1
        suggestion = block.get("suggestion") or {}
        if final and (
            not approved or suggestion.get("severity") in ("major", "critical")
        ):
            raise ValueError(
                "A versão final exige aprovação humana e resolução dos problemas graves."
            )
    return document, blocks, summary


def export_document(db: sqlite3.Connection, item: sqlite3.Row) -> None:
    if db.execute("SELECT 1 FROM exports WHERE id=?", (item["id"],)).fetchone():
        return
    options = json.loads(item["options"])
    draft = options.get("delivery", "draft") != "final"
    revision = options.get("revision")
    if revision is None:
        if not draft:
            raise ValueError("409: Confirma novamente a versão final.")
        revision = db.execute(
            "SELECT revision FROM documents WHERE id=?", (item["document_id"],)
        ).fetchone()[0]
    document, blocks, _ = delivery_state(db, item, revision, not draft)
    fmt = options.get("format")
    if fmt not in {"docx", "txt", "md"}:
        raise ValueError("Formato de exportação inválido.")
    lang = document["target_lang"]

    def filename_part(text):
        return re.sub(r"[^\w-]+", "-", text, flags=re.UNICODE).strip("-") or "Documento"

    # Bound Unicode names by bytes to respect filesystem filename limits.
    stem = (
        filename_part(document["name"]).encode("utf-8")[:155].decode("utf-8", "ignore")
    )
    language = filename_part(lang).encode("utf-8")[:40].decode("utf-8", "ignore")
    filename = f"{stem}_{language}{'_rascunho' if draft else ''}.{fmt}"
    directory = DATA_DIR / "files" / uuid.uuid4().hex
    directory.mkdir(mode=0o700)
    destination = directory / filename
    try:
        if fmt == "docx":
            if document["format"] == "docx":
                export_docx(
                    Path(
                        document["target_file"]
                        if document["mode"] == "review"
                        else document["source_file"]
                    ),
                    blocks,
                    destination,
                )
            else:
                minimal_docx(
                    [{"target": line} for line in render_text(blocks).splitlines()],
                    destination,
                )
        elif fmt in {"txt", "md"}:
            if document["format"] == "docx":
                values = []
                for block in blocks:
                    value = block.get("target", "")
                    if not value.strip():
                        continue
                    if fmt == "md":
                        value = re.sub(r"</?b>", "**", value)
                        value = re.sub(r"</?i>", "*", value)
                    else:
                        value = re.sub(r"</?[bi]>", "", value)
                    values.append(decode_text(value))
                rendered = "\n\n".join(values)
            else:
                rendered = render_text(blocks)
            destination.write_text(rendered, encoding="utf-8")
        else:
            raise ValueError("Unsupported export format")
        with db:
            db.execute("BEGIN IMMEDIATE")
            _, _, summary = delivery_state(db, item, revision, not draft)
            saved = db.execute(
                """INSERT INTO exports(id,document_id,format,path,created,source_lang,target_lang,summary)
                   SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM jobs WHERE id=? AND status='running')""",
                (
                    item["id"],
                    document["id"],
                    fmt,
                    str(destination),
                    summary["created"],
                    document["source_lang"],
                    lang,
                    json.dumps(summary, ensure_ascii=False),
                    item["id"],
                ),
            )
            if not saved.rowcount:
                raise InterruptedError("Exportação cancelada.")
    except Exception:
        destination.unlink(missing_ok=True)
        directory.rmdir()
        raise


def claim(db: sqlite3.Connection):
    db.execute("BEGIN IMMEDIATE")
    try:
        item = db.execute(
            "SELECT * FROM jobs WHERE status='queued' ORDER BY created,rowid LIMIT 1"
        ).fetchone()
        if item:
            db.execute(
                "UPDATE jobs SET status='running',updated=? WHERE id=?",
                (int(time.time()), item["id"]),
            )
        db.execute("COMMIT")
        return item
    except Exception:
        db.execute("ROLLBACK")
        raise


def require_schema(db):
    if db.execute("PRAGMA user_version").fetchone()[0] != 2:
        raise RuntimeError(
            "Esquema incompatível. Inicia primeiro a API da mesma versão."
        )


def run_once(db: sqlite3.Connection) -> bool:
    require_schema(db)
    item = claim(db)
    if not item:
        return False
    try:
        if item["kind"] == "import":
            import_document(db, item)
        elif item["kind"] in {"translate", "review"}:
            process_ai(db, item)
        elif item["kind"] == "export":
            export_document(db, item)
        else:
            raise ValueError("Unknown job kind")
        pipeline.complete(db, item)
    except Exception as error:
        with db:
            db.execute("BEGIN IMMEDIATE")
            failed = db.execute(
                "UPDATE jobs SET status='failed',error=?,updated=? WHERE id=? AND status='running'",
                (str(error)[:1000], int(time.time()), item["id"]),
            )
            if failed.rowcount:
                db.execute(
                    "UPDATE job_activity SET diagnostics=json_set(diagnostics,'$.error_class',?) WHERE job_id=?",
                    (type(error.__cause__ or error).__name__, item["id"]),
                )
            if failed.rowcount and isinstance(error, SegmentError):
                pipeline.record(db, item["id"], error.block, "failed", error.version)
            if failed.rowcount and isinstance(error, pipeline.StaleSelection):
                db.execute(
                    "UPDATE job_results SET outcome='stale' WHERE job_id=? AND block_id=?",
                    (error.job, error.block),
                )
            if failed.rowcount and item["kind"] == "import":
                db.execute(
                    "UPDATE jobs SET status='cancelled' WHERE document_id=? AND status='waiting_import'",
                    (item["document_id"],),
                )
                db.execute(
                    "UPDATE documents SET status='import_error' WHERE id=?",
                    (item["document_id"],),
                )
    return True


def main() -> int:
    while not DB_PATH.exists():
        time.sleep(1)
    db = connect()
    require_schema(db)
    db.execute("UPDATE jobs SET status='queued' WHERE status='running'")
    once = "--once" in sys.argv
    while True:
        if not run_once(db):
            if once:
                break
            time.sleep(1)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
