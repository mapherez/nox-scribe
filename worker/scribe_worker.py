#!/usr/bin/env python3
"""Single local worker for document import, inference, QA and export."""

from __future__ import annotations

from collections.abc import Callable
import hashlib
import html
from html.parser import HTMLParser
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from pathlib import Path
from text_layout import text_blocks, render_text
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
        for number, (start, end) in enumerate(regions or [(0, 0)]):
            plain, rich = region_content(paragraph, start, end)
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
        "message": "Confere a ênfase do original e da tradução.",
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
        terms = relevant_terms(db, document["project_id"])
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


def relevant_terms(db: sqlite3.Connection, project_id: str) -> list[dict]:
    rows = db.execute(
        "SELECT source,target,alternatives,mode FROM live_glossary_terms WHERE glossary_id IN (SELECT a.glossary_id FROM project_glossaries a JOIN live_glossaries g ON g.id=a.glossary_id WHERE a.project_id=?)",
        (project_id,),
    )
    return [
        {**dict(row), "alternatives": json.loads(row["alternatives"] or "[]") or []}
        for row in rows
    ]


def memory_matches(
    db: sqlite3.Connection, project_id: str, source: str, src_lang: str, dst_lang: str
) -> list[dict]:
    rows = db.execute(
        """SELECT e.id,e.source,e.target,e.origin_document,m.name FROM live_entries e JOIN live_memories m ON m.id=e.memory_id
        WHERE e.memory_id IN (SELECT memory_id FROM project_memories WHERE project_id=?)
          AND e.source_lang=? AND e.target_lang=? AND e.source_hash=? ORDER BY e.created DESC LIMIT 20""",
        (project_id, src_lang, dst_lang, normalized_hash(source)),
    )
    return [dict(row) for row in rows]


contract = Path(__file__).with_name("quality.json")
if not contract.is_file():
    contract = Path(__file__).resolve().parents[1] / "internal/app/quality.json"
PATTERNS = {
    key: re.compile(value) for key, value in json.loads(contract.read_text()).items()
}
NUMBERS = PATTERNS["number"]
URLS = PATTERNS["url"]
PLACEHOLDERS = PATTERNS["placeholder"]


def number_tokens(text: str) -> list[str]:
    text = PLACEHOLDERS.sub(" ", URLS.sub(" ", text))
    tokens = []
    for match in NUMBERS.finditer(text):
        start, end = match.start(2), match.end()
        before, after = text[max(0, start - 1) : start], text[end : end + 1]
        suffix = match[3] or ""
        if before.isalnum() or before == "_":
            continue
        if after.isalnum() or after == "_":
            if match.start(3) <= match.end(2):
                continue
            suffix = ""
        tokens.append(
            match[2].replace("−", "-").replace(",", ".") + (match[1] or "") + suffix
        )
    return tokens


def contains_term(text, term):
    if not term:
        return False
    return (
        re.search(
            (r"(?<!\w)" if term[0].isalnum() else "")
            + re.escape(term)
            + (r"(?!\w)" if term[-1].isalnum() else ""),
            text,
            re.I,
        )
        is not None
    )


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
    for label, left, right in (
        ("number", number_tokens(source), number_tokens(target)),
        ("url", URLS.findall(source), URLS.findall(target)),
        ("placeholder", PLACEHOLDERS.findall(source), PLACEHOLDERS.findall(target)),
        (
            "identifier",
            PATTERNS["identifier"].findall(source),
            PATTERNS["identifier"].findall(target),
        ),
    ):
        if label != "number":
            left.sort()
            right.sort()
        if left != right:
            separator = ";" if label == "number" else " "
            title = {
                "number": "number",
                "placeholder": "Variável",
                "identifier": "Identificador",
                "url": "Ligação",
            }[label]
            warnings.append(
                {
                    "type": label,
                    "severity": "critical" if label == "placeholder" else "major",
                    "id": label
                    + ":1:"
                    + separator.join(left)
                    + "|"
                    + separator.join(right),
                    "message": f"{title}: original [{' '.join(left)}]; tradução [{' '.join(right)}].",
                }
            )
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
                    + ",".join(allowed),
                    "message": f"Evita o termo proibido «{term['target']}»."
                    if forbidden
                    else f"Verifica o termo «{term['source']}». Esperado {', '.join(allowed)}.",
                }
            )
    return warnings


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        raise ValueError("oMLX returned a redirect; external inference is refused")


def local_model_url() -> str:
    value = os.getenv("OMLX_BASE_URL", "http://host.docker.internal:8000/v1").rstrip(
        "/"
    )
    parsed = urllib.parse.urlparse(value)
    if parsed.scheme != "http" or parsed.hostname not in {
        "host.docker.internal",
        "localhost",
        "127.0.0.1",
    }:
        raise ValueError("OMLX_BASE_URL must point to the local Mac host")
    return value


class CompletionLimitError(ValueError):
    """The input or output did not fit in one completion."""


class ContextLimitError(CompletionLimitError):
    """The provider rejected the size of the input context."""


def completion_error(body: object, status: int | None = None) -> Exception:
    detail = (
        (body.get("error") or body.get("detail")) if isinstance(body, dict) else None
    )
    code = detail.get("code") if isinstance(detail, dict) else None
    message = detail.get("message") if isinstance(detail, dict) else detail
    label = f"oMLX HTTP {status}" if status else "oMLX"
    if code == "context_length_exceeded" or (
        isinstance(message, str) and "prompt is too long" in message.lower()
    ):
        return ContextLimitError(
            message
            if isinstance(message, str) and message
            else "O pedido excedeu a janela de contexto do modelo."
        )
    if not isinstance(message, str) or not message.strip():
        return RuntimeError(f"{label} devolveu um erro sem descrição.")
    return RuntimeError(f"{label}: {message[:800]}")


Activity = Callable[[str, str], None]


def stream_events(response):
    data = []
    for raw in response:
        line = raw.decode("utf-8").rstrip("\r\n")
        if line.startswith("data:"):
            data.append(line[5:].lstrip(" "))
        elif not line and data:
            yield "\n".join(data)
            data.clear()
    if data:
        yield "\n".join(data)


def stream_completion(response, activity: Activity | None, json_output: bool) -> dict:
    parts = []
    reason = None
    preview = prefix = ""
    for event in stream_events(response):
        if event == "[DONE]":
            break
        try:
            frame = json.loads(event)
        except ValueError as error:
            raise ValueError(
                "O oMLX enviou um evento de streaming incompleto ou inválido."
            ) from error
        if not isinstance(frame, dict):
            raise ValueError("O oMLX enviou um evento de streaming inválido.")
        if "error" in frame or "detail" in frame:
            raise completion_error(frame)
        choices = frame.get("choices")
        if not choices:  # Usage and timing frames have no choice.
            continue
        choice = choices[0]
        delta = choice.get("delta") or {}
        if delta.get("refusal"):
            raise ValueError("O modelo recusou o pedido.")
        if delta.get("reasoning_content") and activity:
            activity("processing", "")
        content = delta.get("content")
        if isinstance(content, str) and content:
            parts.append(content)
            if activity:
                # Only expose ordinary translation text. Review JSON and inline
                # reasoning wrappers are handled after the response is complete.
                prefix = (prefix + content).lstrip()[:12]
                preview = (preview + content)[-1200:]
                hidden = (
                    not prefix
                    or prefix.startswith(("{", "<think"))
                    or "<think>".startswith(prefix)
                )
                activity("generating", "" if json_output or hidden else preview)
        if choice.get("finish_reason"):
            reason = choice["finish_reason"]
    if reason is None:
        raise ValueError(
            "A ligação ao oMLX terminou antes de o segmento estar concluído."
        )
    return {
        "choices": [{"finish_reason": reason, "message": {"content": "".join(parts)}}]
    }


def chat(
    model: str,
    system: str,
    user: str,
    *,
    json_output: bool = False,
    thinking: bool | None = None,
    activity: Activity | None = None,
) -> str:
    endpoint = local_model_url() + "/chat/completions"
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "temperature": 0.2,
        "stream": True,
    }
    if thinking is not None:
        payload["chat_template_kwargs"] = {"enable_thinking": thinking}
    if json_output:
        payload["response_format"] = {"type": "json_object"}
    headers = {"Content-Type": "application/json"}
    if key := os.getenv("OMLX_API_KEY"):
        headers["Authorization"] = "Bearer " + key
    elif urllib.parse.urlparse(endpoint).hostname == "host.docker.internal":
        raise ValueError("OMLX_API_KEY is required for the Docker-to-host connection")
    request = urllib.request.Request(
        endpoint, json.dumps(payload).encode(), headers=headers, method="POST"
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    if activity:
        activity("waiting", "")
    try:
        with opener.open(
            request, timeout=int(os.getenv("OMLX_TIMEOUT_SECONDS", "600"))
        ) as response:
            media_type = getattr(response, "headers", {}).get("Content-Type", "")
            if media_type.partition(";")[0].strip().lower() == "text/event-stream":
                body = stream_completion(response, activity, json_output)
            else:
                body = json.load(response)
    except urllib.error.HTTPError as error:
        with error:
            try:
                body = json.loads(error.read(16384))
            except ValueError:
                body = {}
        raise completion_error(body, error.code) from error
    if isinstance(body, dict) and ("error" in body or "detail" in body):
        raise completion_error(body)
    choices = body.get("choices") if isinstance(body, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ValueError("A resposta do oMLX não contém uma escolha de chat.")
    choice = choices[0]
    reason = choice.get("finish_reason")
    if reason == "length":
        raise CompletionLimitError("O limite de tokens interrompeu a resposta.")
    if reason not in (None, "stop"):
        raise ValueError(f"A resposta do oMLX foi interrompida ({reason}).")
    message = choice.get("message")
    if not isinstance(message, dict):
        raise ValueError("A resposta do oMLX não contém uma mensagem.")
    if message.get("refusal"):
        raise ValueError(f"O pedido foi recusado: {str(message['refusal'])[:600]}")
    content = message.get("content")
    if isinstance(content, str) and content.lstrip().startswith("<think>"):
        _, end, content = content.partition("</think>")
        if not end:
            content = ""
        content = content.lstrip()
    if not isinstance(content, str) or not content.strip():
        raise ValueError("O oMLX devolveu uma mensagem sem texto final.")
    return content


def split_passage(text: str, rich_text: bool) -> tuple[str, str, str] | None:
    """Split near the middle, retaining the separator and any DOCX emphasis."""
    middle = len(text) / 2

    def rank(match):
        distance = abs((match.start() + match.end()) / 2 - middle)
        sentence = text[match.start() - 1] in ".!?。！？"
        return (not sentence or distance > middle / 2, distance)

    breaks = re.finditer(r"(?<=\S)\s+(?=\S)|(?<=[。！？])(?=\S)", text)
    boundary = min(breaks, key=rank, default=None)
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
    model: str,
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
    system = (
        f"Translate the text field from {context['source_language']} to "
        f"{context['target_language']}. Use the context only as reference. "
        "Return only the translated text, without commentary or a JSON wrapper. "
        "Preserve paragraph boundaries, numbers, URLs, placeholders and inline <b>/<i> tags."
    )

    def translate(part, reference):
        if cancelled():
            raise InterruptedError("Tarefa cancelada.")
        prompt = json.dumps({"context": reference, "text": part}, ensure_ascii=False)
        try:
            return translation_content(
                chat(model, system, prompt, thinking=thinking, activity=activity), part
            )
        except CompletionLimitError:
            if reference.get("previous") or reference.get("next"):
                return translate(part, {**reference, "previous": "", "next": ""})
            split = split_passage(part, rich_text)
            if split is None:
                raise
        left, separator, right = split
        return (
            translate(left, reference).rstrip()
            + separator
            + translate(right, reference).lstrip()
        )

    return translate(text, context)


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


def review_suggestion(content: str, target: str, compact: bool) -> dict | None:
    result = json.loads(content)
    if not isinstance(result, dict) or not isinstance(result.get("issue"), bool):
        raise ValueError("A revisão não indicou se há uma correção.")
    if not result["issue"]:
        return None
    proposed = result.get("proposed")
    if compact and ("edits" in result or proposed is None):
        edits = result.get("edits")
        if not isinstance(edits, list) or not edits:
            raise ValueError("A revisão não identificou as alterações propostas.")
        # Resolve all offsets in the unmodified text. A replacement must never
        # become an anchor for another edit or change a second occurrence by mistake.
        spans = []
        for edit in edits:
            before = edit.get("before") if isinstance(edit, dict) else None
            after = edit.get("after") if isinstance(edit, dict) else None
            if not isinstance(before, str) or not before or not isinstance(after, str):
                raise ValueError("Uma das alterações propostas é inválida.")
            start = target.find(before)
            if start < 0 or target.find(before, start + 1) >= 0:
                raise ValueError(
                    "Não foi possível localizar uma correção de forma inequívoca na tradução."
                )
            spans.append((start, start + len(before), after))
        pieces = []
        end = 0
        for start, stop, after in sorted(spans):
            if start < end:
                raise ValueError("A revisão propôs alterações sobrepostas.")
            pieces.extend([target[end:start], after])
            end = stop
        proposed = "".join(pieces) + target[end:]
    if not isinstance(proposed, str) or not proposed.strip():
        raise ValueError("A revisão indicou uma correção sem texto proposto.")
    suggestion = {"proposed": proposed}
    for key in ("category", "severity", "explanation"):
        value = result.get(key)
        suggestion[key] = value if isinstance(value, str) else ""
    return suggestion


def review_text(model, context, source, target, *, thinking, activity, cancelled):
    instructions = (
        "Review a translation against its source for meaning, omissions, terminology and fluency. "
        "Preserve paragraph boundaries, placeholders and inline tags. Return only JSON. "
        'If correct, return {"issue":false}. Otherwise set issue=true, with category, severity and a short explanation. '
    )

    def ask(original, translation, reference, phase=""):
        if cancelled():
            raise InterruptedError("Tarefa cancelada.")
        compact = phase == "review_compact"
        format_instruction = (
            'Return edits, an array of {"before":"exact unique substring of translation","after":"replacement"}. '
            "Use non-overlapping edits against the supplied translation. Include enough adjacent text to identify each occurrence."
            if compact
            else "Return the entire corrected translation in proposed."
        )

        def progress(stage, preview):
            activity(phase or stage, "")

        content = chat(
            model,
            instructions + format_instruction,
            json.dumps(
                {"context": reference, "source": original, "translation": translation},
                ensure_ascii=False,
            ),
            json_output=True,
            thinking=thinking,
            activity=progress,
        )
        return review_suggestion(content, translation, compact)

    try:
        return ask(source, target, context)
    except CompletionLimitError:
        pass
    reference = {
        key: value for key, value in context.items() if key not in ("previous", "next")
    }
    try:
        return ask(source, target, reference, "review_compact")
    except CompletionLimitError as error:
        limit = error

    parts = review_parts(source, target)
    corrected = []
    suggestions = []
    try:
        for i, (original, translation, separator) in enumerate(parts, 1):
            partial_reference = {
                **reference,
                "terms": [
                    term
                    for term in reference.get("terms", [])
                    if term["source"].casefold() in original.casefold()
                ],
            }
            suggestion = ask(
                original,
                translation,
                partial_reference,
                f"review_part_{i}_{len(parts)}",
            )
            if suggestion:
                suggestions.append(suggestion)
            corrected.append(
                (suggestion["proposed"] if suggestion else translation) + separator
            )
        if parts:
            if not suggestions:
                return None
            merged = {"proposed": "".join(corrected)}
            for key in ("category", "severity", "explanation"):
                merged[key] = " · ".join(
                    dict.fromkeys(s[key] for s in suggestions if s.get(key))
                )
            return merged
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


def save_block(
    db: sqlite3.Connection,
    document_id: str,
    original: dict,
    patch: dict,
    job: sqlite3.Row,
) -> None:
    raw = db.execute(
        "SELECT blocks FROM documents WHERE id=?", (document_id,)
    ).fetchone()["blocks"]
    blocks = json.loads(raw)
    current = next((item for item in blocks if item["id"] == original["id"]), None)
    if (
        current is None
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
        return
    if "qa" in patch:
        patch["qa"] = keep_decisions(current, patch["qa"])
    if "target" in patch and patch["target"] != current.get("target", ""):
        patch["version"] = current.get("version", 0) + 1
    fields = ("target", "status", "suggestion", "qa", "memory")
    before = {key: current.get(key) for key in fields}
    current.update(patch)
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
    if "blocks" not in options:
        options.update(
            undo_version=1,
            project=dict(project),
            terms=relevant_terms(db, item["project_id"]),
            blocks=json.loads(document["blocks"]),
            model=item["model"],
        )
    project, terms, blocks = options["project"], options["terms"], options["blocks"]
    project.update(
        source_lang=document["source_lang"], target_lang=document["target_lang"]
    )
    translating = item["kind"] == "translate"
    missing_only = options.get("missing_only", False)
    thinking = options.get("enable_thinking")
    segments = [(i, block) for i, block in enumerate(blocks) if editable_block(block)]
    scoped = list(enumerate(segments, start=1))

    def neighbour(position, step):
        other = position + step
        if not 0 <= other < len(segments):
            return ""
        left, right = sorted((position, other))
        meta = segments[right][1].get("meta", {})
        if meta.get("heading") or meta.get("prefix", "").lstrip().startswith("#"):
            return ""
        text = segments[other][1]["source"].strip()
        return text[-1000:] if step < 0 else text[:1000]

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
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "UPDATE jobs SET options=?,total=? WHERE id=?",
            (json.dumps(options, ensure_ascii=False), len(work), item["id"]),
        )
        db.execute(
            "INSERT INTO job_activity(job_id,section_title,thinking,started) VALUES(?,?,?,?) ON CONFLICT(job_id) DO NOTHING",
            (
                item["id"],
                section["title"] if section else "",
                thinking,
                int(time.time()),
            ),
        )

    def cancelled():
        return (
            db.execute(
                "SELECT 1 FROM jobs WHERE id=? AND status='running'", (item["id"],)
            ).fetchone()
            is None
        )

    # On a worker restart the same snapshot and committed cursor resume the job.
    cursor = item["progress"]
    for completed, (number, index, block) in enumerate(work[cursor:], start=cursor + 1):
        if cancelled():
            return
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
        context = {
            "type": project["kind"],
            "project_context": project["context"],
            "tone": project["tone"],
            "audience": project["audience"],
            "source_language": project["source_lang"],
            "target_language": project["target_lang"],
            "previous": neighbour(number - 1, -1),
            "next": neighbour(number - 1, 1),
            "terms": [
                dict(term) for term in terms if contains_term(source, term["source"])
            ],
        }
        if translating:
            rich = block.get("meta", {}).get("rich_source") or source
            prefix = block.get("meta", {}).get("prefix", "")
            if prefix:
                rich = rich[len(prefix) :]
            try:
                output = translate_text(
                    item["model"],
                    context,
                    rich,
                    rich_text=document["format"] == "docx",
                    cancelled=cancelled,
                    thinking=thinking,
                    activity=activity,
                )
            except (ValueError, OSError, RuntimeError) as error:
                raise ValueError(
                    f"Segmento {number}/{len(segments)}: {error}"
                ) from error
            if prefix:
                output = prefix + output.lstrip()
            if block.get("meta", {}).get("newline") and not output.endswith("\n"):
                output += "\n"
            issues = qa(source, output, terms, docx=document["format"] == "docx")
            if (
                "<b>" in rich
                and "<b>" not in output
                or "<i>" in rich
                and "<i>" not in output
            ):
                issues.append(
                    {
                        "type": "formatting",
                        "message": "A ênfase do original pode não ter sido preservada.",
                    }
                )
            patch = {
                "target": output,
                "status": "draft",
                "suggestion": None,
                "qa": issues,
                "memory": memory_matches(
                    db,
                    item["project_id"],
                    source,
                    project["source_lang"],
                    project["target_lang"],
                ),
            }
        else:
            try:
                suggestion = review_text(
                    item["model"],
                    context,
                    source,
                    target,
                    thinking=thinking,
                    activity=activity,
                    cancelled=cancelled,
                )
            except (ValueError, OSError, RuntimeError) as error:
                raise ValueError(
                    f"Segmento {number}/{len(segments)}: {error}"
                ) from error
            if suggestion is not None:
                suggestion["base_target"] = target
                suggestion["base_version"] = block.get("version", 0)
                suggestion["qa"] = qa(
                    source,
                    suggestion["proposed"],
                    terms,
                    docx=document["format"] == "docx",
                )
            patch = {
                "suggestion": suggestion,
                "reviewed_version": block.get("version", 0),
                "status": "edited"
                if status == "edited"
                else ("suggested" if suggestion else "reviewed"),
                "qa": qa(source, target, terms, docx=document["format"] == "docx"),
            }
        if not translating and document["format"] == "docx":
            original = block["meta"]["rich_source"]
            if emphasis_changed(original, target):
                patch["qa"].append(formatting_warning())
            if suggestion and emphasis_changed(original, suggestion["proposed"]):
                suggestion["qa"].append(formatting_warning())
        # Re-read the block after inference while holding the write transaction.
        # Its text, history and progress must become visible together.
        with db:
            db.execute("BEGIN IMMEDIATE")
            if cancelled():
                return
            save_block(db, item["document_id"], block, patch, item)
            db.execute(
                "UPDATE jobs SET progress=?,updated=? WHERE id=?",
                (completed, int(time.time()), item["id"]),
            )
            db.execute(
                "UPDATE job_activity SET segment=0,segment_started=0,phase='',preview='',completed_seconds=completed_seconds+? WHERE job_id=?",
                (time.monotonic() - began, item["id"]),
            )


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
                    for key in ("dismissed", "reason", "actor", "decided_at")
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
    terms = relevant_terms(db, document["project_id"])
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
    if db.execute("PRAGMA user_version").fetchone()[0] != 1:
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
        db.execute(
            "UPDATE jobs SET status='done',updated=? WHERE id=? AND status='running'",
            (int(time.time()), item["id"]),
        )
    except Exception as error:
        with db:
            db.execute("BEGIN IMMEDIATE")
            failed = db.execute(
                "UPDATE jobs SET status='failed',error=?,updated=? WHERE id=? AND status='running'",
                (str(error)[:1000], int(time.time()), item["id"]),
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
