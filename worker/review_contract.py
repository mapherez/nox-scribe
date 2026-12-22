"""Validate model findings before associating them with an editorial version."""

from copy import deepcopy
import json
import uuid

SEVERITY = ("critical", "major", "minor", "preference")
CATEGORIES = ("accuracy", "terminology", "fluency", "style", "locale", "formatting")
FIELDS = {"source_span", "before", "after", "category", "severity", "explanation"}
INSTRUCTIONS = (
    "Compare source and translation. Report only demonstrable problems, including changes to negation, modality, conditions and omissions. "
    "Suggest the smallest correction. Preserve markers and tags. Return exactly one JSON object. "
    'Use {"result":"no_issues"} if correct, {"result":"needs_context","question":"short question in pt-PT"} if uncertain, '
    'or {"result":"issues","issues":[{"source_span":"exact unique substring of source","before":"exact unique substring of translation",'
    '"after":"replacement","category":"accuracy","severity":"major","explanation":"short explanation in pt-PT"}]}. '
    "Each insertion or omission needs an adjacent unique anchor. No overlaps. "
    "Category: " + ", ".join(CATEGORIES) + ". Severity: " + ", ".join(SEVERITY) + ". "
)


def exact(text, span):
    start = text.find(span)
    return bool(span) and start >= 0 and text.find(span, start + 1) == -1


def validate(issues, source, target):
    if not isinstance(issues, list) or not 1 <= len(issues) <= 32:
        raise ValueError("Lista de problemas inválida.")
    spans = []
    for issue in issues:
        if (
            not isinstance(issue, dict)
            or set(issue) != FIELDS
            or any(not isinstance(v, str) or len(v) > 4096 for v in issue.values())
        ):
            raise ValueError("Campos de revisão inválidos.")
        before, after = issue["before"], issue["after"]
        if (
            issue["severity"] not in SEVERITY
            or issue["category"] not in CATEGORIES
            or not 1 <= len(issue["explanation"].strip()) <= 640
            or not before.strip()
            or not issue["source_span"].strip()
            or before == after
            or not target.replace(before, after, 1).strip()
            or not exact(source, issue["source_span"])
            or not exact(target, before)
        ):
            raise ValueError("A correção não corresponde a uma ocorrência única.")
        start = target.index(before)
        if any(start < b and start + len(before) > a for a, b in spans):
            raise ValueError("Correções sobrepostas.")
        spans.append((start, start + len(before)))
    return sorted(issues, key=lambda x: SEVERITY.index(x["severity"]))


def parse(content, source, target):
    data = json.loads(content)
    if isinstance(data, dict):
        if data == {"result": "no_issues"}:
            return [], ""
        if set(data) == {"result", "question"} and data["result"] == "needs_context":
            if (
                isinstance(data["question"], str)
                and 1 <= len(data["question"].strip()) <= 640
            ):
                return [], data["question"].strip()
        if set(data) == {"result", "issues"} and data["result"] == "issues":
            return validate(data["issues"], source, target), ""
    raise ValueError("Formato de revisão inválido.")


def pending(block, findings, job_id):
    target = block["target"]
    version = block.get("version", 0)
    old = deepcopy(block.get("suggestion")) or {}
    items = list(old.get("issues", []))
    if not findings:
        return old or None
    if old.get("proposed") and not items:
        items.append(
            {
                **old,
                "id": uuid.uuid4().hex,
                "before": old.get("base_target", target),
                "after": old["proposed"],
                "base_version": old.get("base_version", version),
            }
        )
    for finding in findings:
        before = finding["before"]
        duplicate = next(
            (
                x
                for x in items
                if x["before"] == before and x["after"] == finding["after"]
            ),
            None,
        )
        if duplicate:
            if duplicate["base_version"] == version:
                continue
            items.remove(duplicate)
        items.append(
            {
                **finding,
                "id": uuid.uuid4().hex,
                "job_id": job_id,
                "base_version": version,
                "proposed": target.replace(before, finding["after"], 1),
            }
        )
    items.sort(
        key=lambda i: (
            SEVERITY.index(i["severity"])
            if i.get("severity") in SEVERITY
            else len(SEVERITY)
        )
    )
    return {**items[0], "base_target": target, "issues": items}
