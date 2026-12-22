"""Lossless text layout. Protected fragments stay outside editable segments."""

import re
from bisect import bisect_left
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
    return join_wrapped_lines(blocks), warnings


def render_text(blocks):
    return "".join(
        rewrap(b["source"], b.get("target", ""))
        if b.get("meta", {}).get("wrapped")
        else b.get("target", "")
        for b in blocks
    )


# A physical line break in prose is not necessarily a sentence boundary.
LIST_START = re.compile(r"^(?:[-*+•–—]|\d+[.)]|#{1,6}|>)\s")
SENTENCE_END = re.compile(r"""[.!?。！？:]["'»”’)]*$""")
WRAP = re.compile(r"\r\n|\n|\r")


def soft_break(left, gap, right):
    return (
        WRAP.fullmatch(gap) is not None
        and not left.get("meta", {}).get("heading")
        and not right.get("meta", {}).get("heading")
        and not SENTENCE_END.search(left["source"].rstrip())
        and not LIST_START.match(right["source"])
        and not LIST_START.match(left["source"])
        and not left["source"].isupper()
        and not right["source"].isupper()
        and not (left["source"].istitle() and right["source"][:1].isupper())
    )


def join_wrapped_lines(blocks):
    # Keep the source bytes and physical line endings for export. Only join
    # ordinary prose, never list markers, table delimiters or code.
    result = []
    for block in blocks:
        if (
            block["meta"]["kind"] == "text"
            and len(result) >= 2
            and result[-2]["meta"]["kind"] == "text"
            and len(result[-2]["source"]) < 6000
            and result[-1]["meta"]["kind"] == "separator"
            and soft_break(result[-2], result[-1]["source"], block)
        ):
            gap = result.pop()["source"]
            previous = result[-1]
            previous["source"] += gap + block["source"]
            previous["meta"]["wrapped"] = True
        else:
            result.append(block)
    return result


def rewrap(source, target):
    """Restore the original line endings near proportional word boundaries."""
    breaks = list(WRAP.finditer(source))
    if not breaks or WRAP.search(target):
        return target
    spaces = [m.start() for m in re.finditer(r"(?<=\S) (?=\S)", target)]
    if not spaces:
        return target
    offset = first = 0
    pieces = []
    for n, match in enumerate(breaks):
        if first == len(spaces):
            break
        last = max(first, len(spaces) - (len(breaks) - n))
        ideal = match.start() * len(target) / len(source)
        index = bisect_left(spaces, ideal, first, last)
        if index > first and ideal - spaces[index - 1] <= spaces[index] - ideal:
            index -= 1
        pos = spaces[index]
        pieces.extend((target[offset:pos], match.group()))
        offset = pos + 1
        first = index + 1
    return "".join(pieces) + target[offset:]


def passage_gap(blocks, previous, current, fmt):
    """Return the visible join, or None for a separate paragraph or cell."""
    left_index, left = previous
    right_index, right = current
    a, b = left.get("meta", {}), right.get("meta", {})
    if b.get("heading") or a.get("prefix") or b.get("prefix"):
        return None
    if fmt == "docx":
        if a.get("path") and a.get("source_path", a["path"]) == b.get(
            "source_path", b.get("path")
        ):
            padding = "".join(
                x["source"]
                for x in blocks[left_index + 1 : right_index]
                if x["source"].isspace() and x.get("meta", {}).get("path") == a["path"]
            )
            return padding + b.get("source_before", b.get("before", ""))
        return None
    gap = blocks[left_index + 1 : right_index]
    if not gap or any(
        x.get("meta", {}).get("kind") not in ("separator", "code") for x in gap
    ):
        return None
    raw = "".join(x["source"] for x in gap)
    if soft_break(left, raw, right):
        return " "
    if fmt != "md" or WRAP.search(raw) or "|" in raw:
        return None
    # Never place literal code or link destinations in a translation prompt.
    return "".join(
        "…"
        if x["meta"]["kind"] == "code"
        else re.sub(r"\]\([^)]*\)|[\[\]*_~]", "", x["source"])
        for x in gap
    )
