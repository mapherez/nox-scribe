import { Reading } from "./Reading";
import { ExportSheet } from "./ExportSheet";
import { JobProgress } from "./JobControls";
import { SegmentRow } from "./Segments";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { Drafts } from "./drafts";
import {
  counts,
  exportName,
  sectionAt,
  positionKey,
  proposal,
  storeValue,
  wordDiff,
  type Block,
  type Doc,
  type Job,
  type Project,
} from "./workspace";
import { Home, ProjectView } from "./WorkspaceViews";
function storage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  };
}
beforeEach(() => {
  vi.stubGlobal("sessionStorage", storage());
  vi.stubGlobal("localStorage", storage());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const base: Block = {
  id: "b0",
  source: "The supplier may cancel.",
  target: "O fornecedor deve cancelar.",
  status: "draft",
};
it("keeps an edit typed while an autosave is awaiting its acknowledgement", async () => {
  let finish!: (b: Block) => void;
  const first = new Promise<Block>((resolve) => {
    finish = resolve;
  });
  const write = vi
    .fn()
    .mockReturnValueOnce(first)
    .mockResolvedValueOnce({ ...base, target: "segunda", status: "edited" });
  const update = vi.fn();
  const drafts = new Drafts("drafts", update, write);
  drafts.edit(base, "primeira");
  const flushed = drafts.flush();
  await Promise.resolve();
  drafts.edit(base, "segunda");
  finish({ ...base, target: "primeira", status: "edited" });
  expect(await flushed).toBe(true);
  expect(write.mock.calls.map((call) => [call[1].base_target, call[1].target])).toEqual([
    [base.target, "primeira"],
    ["primeira", "segunda"],
  ]);
  expect(drafts.pending).toBe(false);
  expect(sessionStorage.getItem("drafts")).toBeNull();
  drafts.dispose();
});
it("recovers a conflicting draft after a reload and requires a decision before overwriting another version", async () => {
  const personal = "A minha alteração";
  const failed = new Drafts("drafts", vi.fn(), vi.fn().mockRejectedValue(new Error("Conflito")));
  failed.edit(base, personal);
  expect(await failed.flush()).toBe(false);
  failed.dispose();
  const write = vi.fn().mockResolvedValue({ ...base, target: personal, status: "edited" });
  const restored = new Drafts("drafts", vi.fn(), write);
  expect(restored.draft(base.id).value).toBe(personal);
  expect(await restored.flush()).toBe(false);
  expect(write).not.toHaveBeenCalled();
  expect(await restored.retry({ ...base, target: "Edição do colega", status: "edited" })).toBe(
    true,
  );
  expect(write.mock.calls[0][1].base_target).toBe("Edição do colega");
  expect(restored.pending).toBe(false);
  restored.dispose();
});
it("autosaves on idle without confirming the segment", async () => {
  vi.useFakeTimers();
  const write = vi.fn().mockResolvedValue({ ...base, target: "Nova", status: "edited" });
  const drafts = new Drafts("drafts", vi.fn(), write);
  drafts.edit(base, "Nova");
  await vi.advanceTimersByTimeAsync(651);
  expect(write).toHaveBeenCalledWith(base.id, {
    action: "edit",
    target: "Nova",
    base_target: base.target,
    base_status: "draft",
  });
  expect(drafts.pending).toBe(false);
  drafts.dispose();
});
it("counts editorial segments, including old documents with resolved suggestions or protected code", () => {
  const suggestion = { proposed: "pode", category: "", explanation: "", severity: "" };
  const blocks = [
    { ...base, suggestion },
    { ...base, status: "approved", suggestion },
    { ...base, status: "rejected", suggestion },
    { ...base, status: "pending", meta: { kind: "code" } },
    { ...base, status: "protected", source: "\n\n" },
  ];
  expect(counts(blocks)).toEqual({ total: 3, translated: 3, approved: 1, suggestions: 1 });
  expect(proposal(blocks[1])).toBeNull();
  expect(counts([{ ...base, target: "", status: "approved" }]).approved).toBe(0);
  const sections = [
    { id: "a", title: "Introdução", index: 0, end: 2 },
    { id: "b", title: "Método", index: 2, end: 5 },
  ];
  expect(sectionAt(sections, 2)?.title).toBe("Método");
  expect(sectionAt(sections, 5)).toBeUndefined();
});
it("represents both complete versions of a multilingual edit while marking the changed words", () => {
  for (const [a, b] of [
    ["O fornecedor deve cancelar.", "O fornecedor pode cancelar."],
    ["one\n\ntwo 2", "one  plus\ntwo 3"],
    ["你好 / café", "你好 / Café!"],
    ["x ".repeat(600), "y ".repeat(700)],
  ]) {
    const diff = wordDiff(a, b);
    expect(
      diff
        .filter((p) => p.type !== "add")
        .map((p) => p.text)
        .join(""),
    ).toBe(a);
    expect(
      diff
        .filter((p) => p.type !== "remove")
        .map((p) => p.text)
        .join(""),
    ).toBe(b);
  }
  expect(
    wordDiff("O fornecedor deve cancelar.", "O fornecedor pode cancelar.").filter(
      (p) => p.type !== "same",
    ),
  ).toEqual([
    { type: "remove", text: "deve" },
    { type: "add", text: "pode" },
  ]);
});
const project: Project = {
  id: "p",
  name: "Atlas",
  source_lang: "en",
  target_lang: "pt-PT",
  role: "owner",
  audience: "",
  tone: "",
  context: "",
  kind: "technical",
};
const doc: Doc = {
  id: "d",
  project_id: "p",
  name: "Manual de instalação",
  status: "ready",
  mode: "translation",
  format: "docx",
  progress: { total: 32, translated: 18, approved: 3, suggestions: 0 },
};
const shared = {
  intake: { drafts: new Map(), guard: { current: null } },
  user: { Subject: "sam", Email: "sam@example.test", Name: "Sam", Owner: true, RenewLogin: false },
  docs: [doc],
  navigate: vi.fn(),
  refresh: async () => {},
  setError: vi.fn(),
};
it("estimates remaining time from completed segments and suppresses an overdue estimate", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(1000 * 1000));
  const job: Job = {
    id: "j",
    kind: "translate",
    status: "running",
    progress: 2,
    total: 5,
    model: "simulado",
    error: "",
    started: 930,
    segment: 3,
    segment_started: 995,
    completed_seconds: 40,
    phase: "generating",
    preview: "Texto provisório",
    enable_thinking: false,
  };
  const status = (fields: Partial<Job>) =>
    renderToStaticMarkup(<JobProgress job={{ ...job, ...fields }} label="Tradução" />);
  expect(status({})).toContain("Cerca de 55 s para terminar");
  expect(status({ progress: 1 })).not.toContain("para terminar");
  expect(status({ segment_started: 960 })).not.toContain("para terminar");
  expect(status({ kind: "review" })).not.toContain("Texto provisório");
  expect(status({ kind: "review", phase: "review_compact" })).toContain(
    "A pedir apenas as correções",
  );
  expect(status({ kind: "review", phase: "review_part_2_3" })).toContain("Excerto 2 de 3");
  expect(status({ status: "cancelled" })).not.toContain("Texto provisório");
});
it("renders real document progress, scoped resume and read-only project actions", () => {
  storeValue(positionKey("sam"), { project: "p", doc: "d", block: "b17", number: 18 });
  const home = renderToStaticMarkup(<Home {...shared} projects={[project]} projectsOnly={false} />);
  expect(home).toContain("Retomar tradução");
  expect(home).toContain("Segmento 18 de 32");
  const list = renderToStaticMarkup(<ProjectView {...shared} project={project} page={null} />);
  expect(list).toContain("18 de 32 traduzidos");
  expect(list).toContain("Novo documento");
  const read = renderToStaticMarkup(
    <ProjectView {...shared} project={{ ...project, role: "reader" }} page={null} />,
  );
  expect(read).not.toContain("Novo documento");
  expect(read).toContain(doc.name);
  expect(exportName(doc, "pt-PT", "docx", true)).toBe("Manual-de-instalação_pt-PT_rascunho.docx");
});

it("renders an editable translation and a word-level proposal at the normal segment entry point", () => {
  const callbacks = {
    choose: vi.fn(),
    edit: vi.fn(),
    decide: async () => {},
    showMemory: vi.fn(),
    saveExcerpt: vi.fn(),
  };
  const props = {
    ...callbacks,
    project,
    b: base,
    num: 18,
    selected: true,
    value: base.target,
    reader: false,
    locked: false,
    terms: [{ id: "t", source: "supplier", target: "fornecedor", mode: "translate" }],
  };
  const edit = renderToStaticMarkup(<SegmentRow {...props} />);
  expect(edit).toContain('aria-label="Tradução do segmento 18"');
  expect(edit).toContain("supplier → fornecedor");
  const b = {
    ...base,
    status: "suggested",
    suggestion: {
      category: "sentido",
      severity: "alta",
      explanation: "Possibilidade",
      proposed: "O fornecedor pode cancelar.",
    },
  };
  const review = renderToStaticMarkup(<SegmentRow {...props} b={b} />);
  expect(review).toContain("<del>deve</del><ins>pode</ins>");
  expect(review).toContain("Aplicar alteração");
  const damaged = {
    ...b,
    suggestion: { ...b.suggestion, qa: [{ type: "placeholder", message: "Falta uma variável." }] },
  };
  const unsafe = renderToStaticMarkup(<SegmentRow {...props} b={damaged} />);
  expect(unsafe).toContain("Falta uma variável.");
  expect(unsafe).toMatch(/disabled=""[^>]*>Aplicar alteração/);
  const readonly = renderToStaticMarkup(<SegmentRow {...props} b={b} reader />);
  expect(readonly).not.toContain("Aplicar alteração");
  expect(readonly).not.toContain("<textarea");
});
it("offers both import workflows and labels an incomplete approval as a draft on export", () => {
  const intake = renderToStaticMarkup(
    <ProjectView {...shared} project={project} page="new-document" />,
  );
  expect(intake).toContain("Traduzir um original");
  expect(intake).toContain("Rever uma tradução existente");
  expect(intake).toContain("Só importar");
  const props = {
    doc,
    project,
    progress: { total: 50, translated: 50, approved: 38, suggestions: 5 },
    warnings: 0,
    versions: [{ id: "v", format: "docx", filename: "Versão.docx", created: 1 }],
    busy: false,
    formatValue: "docx",
    setFormat: vi.fn(),
    openFilter: vi.fn(),
    onExport: vi.fn(),
  };
  const preflight = renderToStaticMarkup(<ExportSheet {...props} reader={false} />);
  expect(preflight).toContain("Exportar rascunho");
  expect(preflight).toContain("12 por aprovar");
  const ready = renderToStaticMarkup(
    <ExportSheet
      {...props}
      reader={false}
      progress={{ ...props.progress, approved: 50, suggestions: 0 }}
    />,
  );
  expect(ready).toContain("Exportar versão final");
  expect(ready).toContain("Exportar rascunho");
  expect(preflight).toContain("pt-PT_rascunho.docx");
  const reader = renderToStaticMarkup(<ExportSheet {...props} reader />);
  expect(reader).not.toContain("Exportar rascunho");
  expect(reader).toContain("/api/exports/v");
});

it("ignores empty DOCX formatting when counting translations", () => {
  expect(counts([{ ...base, target: "<b></b>", meta: { kind: "docx" } }]).translated).toBe(0);
});

it("reads formatted fragments as prose with no visible navigation labels", () => {
  const part = (id: string, source: string, target: string, path?: string) => ({
    ...base,
    id,
    source,
    target,
    meta: { path },
  });
  const separator = (id: string, source: string) => ({
    ...base,
    id,
    source,
    target: source,
    status: "protected",
  });
  function read(blocks: Block[], format: string) {
    const scope = blocks.filter((b) => b.status !== "protected");
    const html = renderToStaticMarkup(
      <Reading
        blocks={blocks}
        scope={scope}
        format={format}
        language="pt"
        size="normal"
        target={(b) => b.target}
        numbers={new Map(scope.map((b, i) => [b.id, i + 1]))}
        open={vi.fn()}
      />,
    );
    return html.replace(/<\/p>/g, "\n").replace(/<[^>]+>/g, "");
  }
  expect(
    read(
      [
        part("1", "The", "A"),
        separator("2", " **"),
        part("3", "new", "nova"),
        separator("4", "** ["),
        part("5", "rule", "regra"),
        separator("6", "](https://invalid.example)"),
        part("7", ".", "."),
        separator("8", "\n\n"),
        part("9", "End.", "Fim."),
      ],
      "md",
    ),
  ).toBe("A nova regra.\nFim.\n");
  expect(
    read(
      [
        part("1", "The ", "O", "p1"),
        part("2", "new", "novo", "p1"),
        separator("3", " "),
        part("4", "rule.", "regulamento.", "p1"),
        part("5", "End.", "Fim.", "p2"),
      ],
      "docx",
    ),
  ).toBe("O novo regulamento.\nFim.\n");
});
