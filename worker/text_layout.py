"""Lossless text layout. Protected fragments stay outside editable segments."""

import re
from pathlib import Path

FENCE = re.compile(r"^[ \t]*(`{3,}|~{3,})")
PREFIX = re.compile(r"^[ \t]*(?:(?:#{1,6}|[-*+]|\d+[.)]|>)[ \t]+)*")
TOKEN = re.compile(
    r"(?P<code>(?P<ticks>`+).*?(?P=ticks))"
    r"|(?P<image>!\[[^\]]*\]\([^()]*\))"
    r"|(?P<link>\[(?P<label>[^\]]+)\]\([^()]*\))"
    r"|(?P<delimiter>\||\*{1,3}|_{1,3}|~~|\\.)"
)


def text_blocks(path: Path, fmt: str) -> tuple[list[dict], list[str]]:
    content = path.read_bytes().decode("utf-8")
    blocks = []
    warnings = []

    def add(text, kind="separator", **meta):
        if not text:
            return
        if kind == "separator" and blocks and blocks[-1]["meta"]["kind"] == "separator":
            blocks[-1]["source"] += text
            blocks[-1]["target"] += text
            return
        protected = kind != "text"
        pos = str(len(blocks))
        blocks.append(
            dict(
                id="b" + pos,
                source=text,
                target=text if protected else "",
                status="protected" if protected else "pending",
                meta=dict(kind=kind, path=pos, **meta),
            )
        )

    def prose(text, heading=False):
        if not text.strip():
            add(text)
            return
        add(text[: len(text) - len(text.lstrip())])
        add(text.strip(), "text", **({"heading": True} if heading else {}))
        add(text[len(text.rstrip()) :])

    if content.startswith("\ufeff"):
        add("\ufeff")
        content = content[1:]
    fence = None
    code = []
    for number, line in enumerate(content.splitlines(keepends=True), 1):
        if fmt != "md":
            prose(line)
            continue
        if fence:
            code.append(line)
            if re.fullmatch(
                re.escape(fence[0]) + "{" + str(len(fence)) + ",}", line.strip()
            ):
                add("".join(code), "code")
                fence = None
                code.clear()
            continue
        if match := FENCE.match(line):
            fence = match[1]
            code.append(line)
            continue
        if re.fullmatch(r"[ |:\-\t]+", line.strip()) or re.match(
            r"^\s*(?:={3,}|\*{3,}|_{3,})\s*$", line
        ):
            add(line)
            continue
        prefix = PREFIX.match(line)[0]
        body = line[len(prefix) :]
        if (prefix.startswith(("    ", "\t")) and not prefix.strip()) or re.search(
            r"[`\[\]<>]", TOKEN.sub("", body)
        ):
            warnings.append(
                f"Linha {number} preservada por conter código ou sintaxe Markdown não reconhecida."
            )
            add(line, "code")
            continue
        add(prefix)
        heading = "#" in prefix
        cursor = 0
        for match in TOKEN.finditer(body):
            prose(body[cursor : match.start()], heading)
            if match["label"]:
                add("[")
                prose(match["label"], heading)
                add(match[0][len(match["label"]) + 1 :])
            else:
                add(match[0], "code" if match["code"] else "separator")
            heading = False
            cursor = match.end()
        prose(body[cursor:], heading)
    if code:
        add("".join(code), "code")
        warnings.append("O bloco de código sem delimitador final foi conservado.")
    return blocks, warnings


def render_text(blocks):
    return "".join(block.get("target", "") for block in blocks)
