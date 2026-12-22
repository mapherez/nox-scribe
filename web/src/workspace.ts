export type User = {
  Subject: string;
  Email: string;
  Name: string;
  Owner: boolean;
  RenewLogin: boolean;
};
export const languagePattern = "[a-zA-Z]{2,3}(-[a-zA-Z]{4})?(-([a-zA-Z]{2}|[0-9]{3}))?";
export type Project = {
  review_model?: string;
  has_documents?: boolean;
  id: string;
  name: string;
  kind: string;
  context: string;
  address?: string;
  spelling?: string;
  tone: string;
  audience: string;
  source_lang: string;
  target_lang: string;
  model: string;
  role: string;
};
export type Named = { id: string; name: string };
export type Term = {
  glossary_id?: string;
  version?: number;
  ambiguous?: boolean;
  id: string;
  source: string;
  target: string;
  mode: string;
  name?: string;
  alternatives?: string[];
};
type QA = { id?: string; type: string; message: string; dismissed?: boolean; reason?: string };
export type Finding = {
  id: string;
  job_id?: string;
  base_version: number;
  before: string;
  after: string;
  source_span?: string;
  explanation: string;
  severity: string;
  category: string;
  proposed: string;
  qa?: QA[];
};
export type Block = {
  review_question?: string;
  review_job?: string;
  version?: number;
  reviewed_version?: number;
  id: string;
  source: string;
  target: string;
  status: string;
  suggestion?: {
    issues?: Finding[];
    category: string;
    severity: string;
    explanation: string;
    proposed: string;
    qa?: QA[];
    base_target?: string;
    base_version?: number;
  } | null;
  qa?: QA[];
  memory?: {
    conflict?: boolean;
    id: string;
    target: string;
    name: string;
    origin_document: string;
  }[];
  meta?: {
    pair_index?: number;
    unmatched?: "source" | "target";
    path?: string;
    source_path?: string;
    target_heading?: boolean;
    kind?: string;
    heading?: boolean;
    prefix?: string;
    rich_source?: string;
  };
};
export type Progress = { total: number; translated: number; approved: number; suggestions: number };
export type DocumentSection = { id: string; title: string; index: number; end: number };
export type Thinking = "default" | "on" | "off";
export type Doc = {
  revision?: number;
  source_lang?: string;
  target_lang?: string;
  pair_reason?: string;
  consistency?: { id: string; label: string; blocks: string[]; accepted?: boolean }[];
  divergences?: string[][];
  blockers?: { code: string; block_id: string; message: string; action: string }[];
  id: string;
  project_id: string;
  name: string;
  format: string;
  mode: string;
  status: string;
  blocks?: Block[];
  sections?: DocumentSection[];
  warnings?: string[];
  progress?: Progress;
};
export type Job = {
  diagnostics?: {
    prompt_version?: number;
    temperature?: number;
    parameters_confirmed?: boolean;
    error_class?: string;
  };
  parent_job?: string;
  results?: Record<string, number>;
  id: string;
  kind: string;
  status: string;
  progress: number;
  total: number;
  error: string;
  model: string;
  section?: string;
  started?: number;
  segment?: number;
  segment_started?: number;
  phase?: string;
  preview?: string;
  completed_seconds?: number;
  enable_thinking?: boolean;
  scope_first_id?: string;
  resume_available?: boolean;
};
export type Version = {
  summary?: {
    source_lang: string;
    target_lang: string;
    revision: number;
    delivery: string;
    total: number;
    approved: number;
    reviewed: number;
    exceptions: { block_id: string; actor: string; reason: string }[];
    pending: number;
    exclusions: string[];
  } | null;
  id: string;
  format: string;
  created: number;
  filename: string;
};
export type Change = {
  reason?: string;
  block_id: string;
  actor: string;
  actor_label?: string;
  action: string;
  before: string;
  after: string;
  created: number;
};
export type Navigate = (project?: string, doc?: string, page?: string) => void;
export function routeHref(project?: string, doc?: string, page?: string) {
  const params = new URLSearchParams();
  if (project) params.set("project", project);
  if (doc) params.set("document", doc);
  if (page) params.set("page", page);
  return params.size ? "/?" + params.toString() : "/";
}
export const readingSizeKey = (subject: string) =>
  "scribe:reading-size:" + encodeURIComponent(subject);
export const emptyProgress: Progress = { total: 0, translated: 0, approved: 0, suggestions: 0 };
export const profileKinds: Record<string, string> = {
  general: "Geral",
  literary: "Literária",
  marketing: "Marketing",
  scientific: "Científica",
  technical: "Técnica",
};
const langNames = new Intl.DisplayNames(["pt-PT"], {
  type: "language",
  languageDisplay: "standard",
  fallback: "none",
});
export function language(code: string) {
  try {
    const name = langNames.of(code) || code;
    return name.charAt(0).toLocaleUpperCase("pt-PT") + name.slice(1);
  } catch {
    return code;
  }
}
export function formatName(format: string) {
  return format === "md" ? "Markdown" : format.toUpperCase();
}
const docxEntities = { "&lt;": "<", "&gt;": ">", "&amp;": "&" };

export function decodeDocxEntities(text: string) {
  return text.replace(
    /&(?:lt|gt|amp);/g,
    (entity) => docxEntities[entity as keyof typeof docxEntities],
  );
}

export function plainDocumentText(text: string, docx: boolean) {
  return docx ? decodeDocxEntities(text.replace(/<\/?[bi]>/g, "")) : text;
}

export function editable(b: Block) {
  return (
    !!b.source.trim() &&
    b.status !== "protected" &&
    b.meta?.kind !== "separator" &&
    b.meta?.kind !== "code"
  );
}
export function proposal(b: Block) {
  return b.status !== "approved" &&
    b.status !== "rejected" &&
    typeof b.suggestion?.proposed === "string" &&
    b.suggestion.proposed.trim()
    ? b.suggestion
    : null;
}
export function hasTranslation(b: Block, value = b.target) {
  return !!plainDocumentText(value, b.meta?.kind === "docx").trim();
}
export function counts(blocks: Block[]): Progress {
  const result = { ...emptyProgress };
  for (const b of blocks) {
    if (!editable(b)) continue;
    result.total++;
    if (hasTranslation(b)) result.translated++;
    if (b.status === "approved" && hasTranslation(b)) result.approved++;
    if (proposal(b)) result.suggestions++;
  }
  return result;
}
export function docState(d: Doc, p = d.progress || emptyProgress) {
  if (d.status === "importing") return "A importar";
  if (d.status === "needs_confirmation") return "Confirmar importação";
  if (d.status === "import_error") return "Falha na importação";
  if (p.total && p.approved === p.total) return "Aprovado";
  if (d.mode === "review" || p.suggestions > 0) return "Em revisão";
  if (p.total && p.translated === p.total) return "Por aprovar";
  return "Em tradução";
}
export function readStored<T>(key: string, session = false): T | null {
  try {
    return JSON.parse((session ? sessionStorage : localStorage).getItem(key) || "null") as T | null;
  } catch {
    return null;
  }
}
export function storeValue(key: string, value: unknown, session = false) {
  try {
    const storage = session ? sessionStorage : localStorage;
    if (value == null) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    /* Storage is optional when unavailable in private browsing. */
  }
}
export type Position = {
  project: string;
  doc: string;
  block: string;
  number: number;
  section?: string;
  range?: [number, number];
};
export const positionKey = (user: string, doc = "") =>
  "scribe:position:" + encodeURIComponent(user) + ":" + doc;
export const timeLabel = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short" });
type Part = { type: "same" | "add" | "remove"; text: string };
export function wordDiff(before: string, after: string): Part[] {
  const tokens = (value: string) => value.match(/[\p{L}\p{M}\p{N}]+|\s+|[^\s]/gu) || [];
  const a = tokens(before),
    b = tokens(after),
    parts: Part[] = [];
  const emit = (type: Part["type"], text: string) => {
    if (!text) return;
    const last = parts.at(-1);
    if (last?.type === type) last.text += text;
    else parts.push({ type, text });
  };
  let start = 0,
    ae = a.length,
    be = b.length;
  while (start < ae && start < be && a[start] === b[start]) start++;
  while (ae > start && be > start && a[ae - 1] === b[be - 1]) {
    ae--;
    be--;
  }
  emit("same", a.slice(0, start).join(""));
  const n = ae - start,
    m = be - start;
  if (!n || !m || n * m > 100000) {
    emit("remove", a.slice(start, ae).join(""));
    emit("add", b.slice(start, be).join(""));
  } else {
    const rows = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        rows[i][j] =
          a[start + i] === b[start + j]
            ? 1 + rows[i + 1][j + 1]
            : Math.max(rows[i + 1][j], rows[i][j + 1]);
    let i = 0,
      j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {
        emit("same", a[start + i]);
        i++;
        j++;
      } else if (i < n && (j === m || rows[i + 1][j] >= rows[i][j + 1])) {
        emit("remove", a[start + i++]);
      } else emit("add", b[start + j++]);
    }
  }
  emit("same", a.slice(ae).join(""));
  return parts;
}
export function sectionAt(sections: DocumentSection[], index: number) {
  return sections.find((s) => s.index <= index && index < s.end);
}
export function exportName(doc: Doc, lang: string, format: string, draft: boolean) {
  const encoder = new TextEncoder();
  const part = (s: string, max: number) => {
    const slug = s.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || "Documento";
    let result = "",
      length = 0;
    for (const c of slug) {
      length += encoder.encode(c).length;
      if (length > max) break;
      result += c;
    }
    return result;
  };
  return part(doc.name, 155) + "_" + part(lang, 40) + (draft ? "_rascunho" : "") + "." + format;
}
