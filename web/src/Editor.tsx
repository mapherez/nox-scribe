import { Reading } from "./Reading";
import { AlignmentPreview } from "./WorkspaceViews";
import { ExcerptSelection, type ExcerptPick } from "./ExcerptSelection";
import { MemoryExcerpt, SegmentMemory } from "./MemoryExcerpt";
import { UndoTask } from "./UndoTask";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
} from "react";
import { HttpError, request, readIfChanged } from "./api";
import { Diff, SegmentRow } from "./Segments";
import { ExportSheet } from "./ExportSheet";
import { JobProgress, PipelineOptions } from "./JobControls";
import { Drafts } from "./drafts";
import { LanguageField, Icon, Meter, Modal, Notice, RouteLink, Search } from "./ui";
import {
  counts,
  editable,
  language,
  hasTranslation,
  plainDocumentText,
  sectionAt,
  positionKey,
  readingSizeKey,
  proposal,
  readStored,
  storeValue,
  timeLabel,
  type Block,
  type Change,
  type Doc,
  type Job,
  type Navigate,
  type Position,
  type Project,
  type Term,
  type User,
  type Version,
} from "./workspace";

type Filter =
  | "unreviewed"
  | "changed"
  | "divergent"
  | "all"
  | "missing"
  | "pending"
  | "suggestions"
  | "warnings";
type Panel = "reading" | "verify" | "undo" | "export" | "history" | "glossary" | "memory" | null;
export type LeaveGuard = MutableRefObject<(() => Promise<boolean>) | null>;
const jobLabels: Record<string, string> = {
  import: "Importação",
  translate: "Tradução",
  review: "Revisão",
  export: "Exportação",
};
const changeLabels: Record<string, string> = {
  edit: "Editou a tradução",
  confirm_import: "Confirmou a importação",
  save_alignment: "Guardou os pares",
  confirm_languages: "Confirmou as línguas",
  approve: "Aprovou o segmento",
  ai_translate: "Tradução automática",
  ai_review: "Revisão automática",
  undo_translate: "Anulou a tradução automática",
  undo_review: "Anulou a revisão automática",
  apply_suggestion: "Aplicou a proposta",
  accept_suggestion: "Aplicou e aprovou a proposta",
  reject_suggestion: "Manteve a sua versão",
  accept_variation: "Confirmou uma variação intencional",
  dismiss_qa: "Dispensou um aviso",
};
function matches(b: Block, filter: Filter, divergent: Set<string>) {
  switch (filter) {
    case "missing":
      return !hasTranslation(b);
    case "pending":
      return b.status !== "approved" && hasTranslation(b);
    case "suggestions":
      return !!proposal(b);
    case "unreviewed":
      return (
        hasTranslation(b) && (b.reviewed_version == null || b.reviewed_version !== (b.version ?? 0))
      );
    case "changed":
      return b.reviewed_version != null && b.reviewed_version !== (b.version ?? 0);
    case "divergent":
      return divergent.has(b.id);
    case "warnings":
      return !!b.qa?.some((q) => !q.dismissed);
    default:
      return true;
  }
}
export function Editor({
  user,
  project: profile,
  id,
  initialPage,
  navigate,
  guard,
}: {
  user: User;
  project: Project;
  id: string;
  initialPage: string | null;
  navigate: Navigate;
  guard: LeaveGuard;
}) {
  const workspaceRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const project = {
    ...profile,
    source_lang: doc?.source_lang || profile.source_lang,
    target_lang: doc?.target_lang || profile.target_lang,
  };
  const current = useRef<Doc | null>(null);
  const validator = useRef("");
  const [jobs, setJobs] = useState<Job[]>([]);
  const latestJobs = useRef<Job[]>([]);
  const lastFullRead = useRef(0);
  const [exportId, setExportId] = useState("");
  const [versions, setVersions] = useState<Version[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (error)
      workspaceRef.current
        ?.querySelector(":scope > [role=alert]")
        ?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const [loadError, setLoadError] = useState<{ status?: number } | null>(null);
  const [message, setMessage] = useState("");
  const [activeId, setActiveId] = useState("");
  const [pinnedId, setPinnedId] = useState("");
  const [filter, setFilter] = useState<Filter>(
    initialPage === "suggestions" ? "suggestions" : "all",
  );
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState<Panel>(null);
  const [excerptNotice, setExcerptNotice] = useState<{ id: string; text: string } | null>(null);
  const [excerpt, setExcerpt] = useState<{
    block: Block;
    number: number;
    pick?: ExcerptPick;
  } | null>(null);
  const [resourceQuery, setResourceQuery] = useState("");
  const [history, setHistory] = useState<Change[]>([]);
  const [historyFilter, setHistoryFilter] = useState<"all" | "segment">("segment");
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [termRevision, reloadTerms] = useState(0);
  const [terms, setTerms] = useState<Term[]>([]);
  const [combined, setCombined] = useState(false);
  const [sample, setSample] = useState(false);
  const [sectionId, setSectionId] = useState("");
  const [rangeStart, setRangeStart] = useState("1");
  const [rangeEnd, setRangeEnd] = useState("1");
  const [textSize] = useState(() => readStored<string>(readingSizeKey(user.Subject)) || "normal");
  const [format, setFormat] = useState("");

  const [locked, setLocked] = useState(false);
  const lock = useRef(false);
  const live = useRef(true);
  const requestNumber = useRef(0);
  const mutation = useRef(0);
  const initSelection = useRef(false);
  const shouldFocus = useRef(false);
  const reader = project.role === "reader";
  const update = useCallback((b: Block) => {
    if (!live.current || !current.current) return;
    const next = {
      ...current.current,
      blocks: current.current.blocks?.map((old) => (old.id === b.id ? b : old)),
    };
    current.current = next;
    setDoc(next);
  }, []);
  const [drafts] = useState(() => Drafts.forDocument(user.Subject, id, update));
  useSyncExternalStore(drafts.subscribe, drafts.snapshot);
  useEffect(() => {
    if (doc?.name) document.title = doc.name + " · nox-scribe";
  }, [doc?.name]);
  const path = "/api/documents/" + id;
  const refresh = useCallback(
    async (full = true) => {
      const number = ++requestNumber.current,
        epoch = drafts.epoch,
        revision = mutation.current;
      try {
        const j = await request<Job[]>(path + "/jobs");
        if (!live.current || number !== requestNumber.current) return;
        const previous = latestJobs.current;
        const changed =
          j.length !== previous.length ||
          j.some(
            (job, i) =>
              job.id !== previous[i]?.id ||
              job.status !== previous[i]?.status ||
              job.progress !== previous[i]?.progress,
          );
        if (changed || JSON.stringify(j) !== JSON.stringify(previous)) {
          latestJobs.current = j;
          setJobs(j);
        }
        if (!full && !changed && Date.now() - lastFullRead.current < 4000) return;
        const [d, v] = await Promise.all([
          readIfChanged<Doc>(path, validator.current),
          request<Version[]>(path + "/exports"),
        ]);
        if (!live.current || number !== requestNumber.current) return;
        lastFullRead.current = Date.now();
        setVersions(v);
        if (d && revision === mutation.current && epoch === drafts.epoch && !drafts.saving) {
          validator.current = d.etag;
          current.current = d.value;
          setDoc(d.value);
        }
        setLoadError(null);
      } catch (err) {
        if (!live.current || number !== requestNumber.current) return;
        const status = err instanceof HttpError ? err.status : undefined;
        if (!current.current || status === 401 || status === 403 || status === 404) {
          lastFullRead.current = Date.now();
          setLoadError({ status });
          setPanel(null);
          setExcerpt(null);
        } else
          setError("Não foi possível atualizar o documento. Mantivemos a versão que tens aberta.");
      }
    },
    [path, drafts],
  );
  useEffect(() => {
    live.current = true;
    void refresh();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const busy = latestJobs.current.some((j) => j.status === "running" || j.status === "queued");
      if (!document.hidden && (busy || Date.now() - lastFullRead.current >= 4000))
        await refresh(false);
      if (live.current) timer = setTimeout(poll, 750);
    };
    timer = setTimeout(poll, 750);
    const visible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      live.current = false;
      clearTimeout(timer);
      requestNumber.current++;
      document.removeEventListener("visibilitychange", visible);
      drafts.dispose();
    };
  }, [refresh, drafts]);
  const unavailable =
    loadError?.status === 401 || loadError?.status === 403 || loadError?.status === 404;
  useEffect(() => {
    const flush = async () => {
      if (reader || unavailable) return true;
      if (lock.current) return false;
      const ok = await drafts.flush();
      if (!ok) setError("Resolve a edição pendente antes de sair do documento.");
      return ok;
    };
    guard.current = flush;
    const before = (e: BeforeUnloadEvent) => {
      if (!reader && drafts.pending) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    if (!reader && !unavailable && drafts.pending) void drafts.flush();
    return () => {
      if (guard.current === flush) guard.current = null;
      window.removeEventListener("beforeunload", before);
    };
  }, [guard, reader, drafts, unavailable]);
  useEffect(() => {
    let mounted = true;
    request<Term[]>("/api/projects/" + project.id + "/terms?document=" + encodeURIComponent(id))
      .then((x) => {
        if (mounted) setTerms(x);
      })
      .catch((e) => {
        if (mounted) setError(e.message);
      });
    return () => {
      mounted = false;
    };
  }, [id, project.id, termRevision]);
  useEffect(() => {
    let mounted = true;
    setResourceQuery("");
    if (panel === "history") {
      setHistoryLoaded(false);
      request<Change[]>(path + "/history")
        .then((h) => {
          if (mounted) {
            setHistory(h);
            setHistoryLoaded(true);
          }
        })
        .catch((e) => {
          if (mounted) setError(e.message);
        });
    }
    return () => {
      mounted = false;
    };
  }, [panel, path]);
  const segments = useMemo(() => (doc?.blocks || []).filter(editable), [doc?.blocks]);
  const numbers = useMemo(() => new Map(segments.map((b, i) => [b.id, i + 1])), [segments]);
  const progress = useMemo(() => counts(segments), [segments]);
  const sections = doc?.sections;
  const sectionChoices = useMemo(
    () =>
      (sections || []).map((s) => {
        const p = counts(segments.slice(s.index, s.end));
        const canReview = p.total === p.translated && p.approved < p.total;
        let status = p.translated + "/" + p.total + " traduzidos";
        if (p.approved === p.total) status = "Aprovada";
        else if (canReview) status = "Pronta a rever";
        return { ...s, progress: p, canReview, status };
      }),
    [sections, segments],
  );
  const section = sectionChoices.find((s) => s.id === sectionId);
  const customRange = sectionId === "@range";
  const from = Number(rangeStart),
    to = Number(rangeEnd);
  const validRange =
    Number.isInteger(from) &&
    Number.isInteger(to) &&
    from >= 1 &&
    from <= to &&
    to <= segments.length;
  const scoped = useMemo(
    () =>
      customRange
        ? validRange
          ? segments.slice(from - 1, to)
          : []
        : section
          ? segments.slice(section.index, section.end)
          : segments,
    [segments, section, customRange, validRange, from, to],
  );
  const scopeProgress = useMemo(
    () => section?.progress ?? (scoped === segments ? progress : counts(scoped)),
    [section, scoped, segments, progress],
  );
  const divergent = useMemo(
    () => new Set((doc?.consistency || []).filter((g) => !g.accepted).flatMap((g) => g.blocks)),
    [doc?.consistency],
  );
  const visible = useMemo(
    () =>
      scoped.filter(
        (b) =>
          b.id === pinnedId ||
          (matches(b, filter, divergent) &&
            (!query ||
              (b.source + " " + b.target).toLocaleLowerCase().includes(query.toLocaleLowerCase()))),
      ),
    [scoped, filter, query, pinnedId, divergent],
  );
  const active = visible.find((b) => b.id === activeId) || visible[0];
  const visibleIndex = active ? visible.indexOf(active) : -1;
  const hasNextApproval =
    !!active && visible.some((b) => b.id !== active.id && b.status !== "approved");
  const activeNumber = active ? numbers.get(active.id) || 1 : 0;
  const pageSize = 80;
  const firstOnPage = Math.floor(Math.max(0, visibleIndex) / pageSize) * pageSize;
  const pageSegments = visible.slice(firstOnPage, firstOnPage + pageSize);
  const edit = (b: Block, text: string) => {
    setPinnedId(b.id);
    drafts.edit(b, text);
  };
  const choose = (blockId: string, focus = false) => {
    setPinnedId("");
    shouldFocus.current = focus;
    setActiveId(blockId);
  };
  useEffect(() => {
    if (!segments.length || initSelection.current) return;
    initSelection.current = true;
    const last = readStored<Position>(positionKey(user.Subject, id));
    const lastBlock = segments.find((b) => b.id === last?.block);
    const forReview =
      initialPage === "reviews" ? sectionChoices.find((s) => s.canReview) : undefined;
    const first =
      (initialPage === "suggestions" ? segments.find((b) => proposal(b)) : lastBlock) ||
      (forReview && segments[forReview.index]) ||
      segments.find((b) => b.status !== "approved") ||
      segments[0];
    shouldFocus.current = !!lastBlock || initialPage === "suggestions";
    if (
      initialPage !== "suggestions" &&
      last?.section === "@range" &&
      last.range &&
      last.range[0] >= 1 &&
      last.range[0] <= last.range[1] &&
      last.range[1] <= segments.length
    ) {
      setRangeStart(String(last.range[0]));
      setRangeEnd(String(last.range[1]));
      setSectionId("@range");
    } else if (initialPage !== "suggestions" && sections && sections.length > 1) {
      const saved = last?.section;
      const restored =
        saved === "" || sections.some((s) => s.id === saved)
          ? saved
          : sectionAt(sections, segments.indexOf(first))?.id;
      setSectionId(restored || "");
    }
    setActiveId(first.id);
  }, [segments, sections, sectionChoices, user.Subject, id, initialPage]);
  useEffect(() => {
    if (!active || !initSelection.current || !activeId) return;
    const position: Position = {
      project: project.id,
      doc: id,
      block: active.id,
      number: activeNumber,
      section: sectionId,
      range: customRange ? [from, to] : undefined,
    };
    storeValue(positionKey(user.Subject, id), position);
    storeValue(positionKey(user.Subject), position);
    if (shouldFocus.current) {
      shouldFocus.current = false;
      const row = document.getElementById("segment-" + active.id);
      row?.scrollIntoView({ block: "nearest" });
      ((row?.querySelector("textarea:not(:disabled)") as HTMLElement | null) || row)?.focus({
        preventScroll: true,
      });
    }
  }, [
    active?.id,
    activeId,
    activeNumber,
    id,
    project.id,
    user.Subject,
    sectionId,
    customRange,
    from,
    to,
  ]);
  const openSection = (blockId: string) => {
    setSectionId(blockId);
    setFilter("all");
    setQuery("");
    if (blockId === "@range") {
      setRangeStart(String(activeNumber || 1));
      setRangeEnd(String(activeNumber || 1));
      choose(active?.id || segments[0]?.id || "");
    } else choose(blockId || active?.id || segments[0]?.id || "");
  };
  function showSegment(blockId: string) {
    setPanel(null);
    setSectionId("");
    setQuery("");
    setFilter("all");
    choose(blockId, true);
  }
  function showResults() {
    const toolbar = toolbarRef.current;
    if (toolbar && window.scrollY > 0 && toolbar.getBoundingClientRect().top <= 1)
      toolbar.previousElementSibling?.scrollIntoView({ block: "start" });
  }
  const selectFilter = (f: Filter, scope = scoped, focus = false) => {
    setPinnedId("");
    setFilter(f);
    const first = scope.find((b) => matches(b, f, divergent));
    if (first) choose(first.id, focus);
    if (!focus) showResults();
  };
  const writing = async (fn: () => Promise<void>, { saveDrafts = true } = {}) => {
    if (reader || lock.current) return;
    lock.current = true;
    setLocked(true);
    setError("");
    setMessage("");
    try {
      if (saveDrafts && !(await drafts.flush())) {
        setError("A edição ainda não foi guardada. Verifica o rascunho.");
        return;
      }
      await fn();
    } catch (err) {
      setError((err as Error).message);
      await refresh();
    } finally {
      lock.current = false;
      if (live.current) setLocked(false);
    }
  };
  function openExcerpt(blockId: string, pick?: ExcerptPick) {
    void writing(async () => {
      const saved = current.current?.blocks?.find((b) => b.id === blockId);
      if (!saved || !saved.target.trim()) return;
      if (
        pick &&
        !(
          pick.side === "source"
            ? saved.source
            : plainDocumentText(saved.target, doc?.format === "docx")
        ).includes(pick.text)
      ) {
        setError("O texto do segmento mudou. Volta a selecionar o excerto.");
        return;
      }
      setExcerptNotice(null);
      choose(blockId);
      setExcerpt({ block: saved, number: numbers.get(blockId) || 0, pick });
    });
  }
  async function decide(block: Block, action: string, extra: Record<string, unknown> = {}) {
    await writing(async () => {
      const latest = current.current?.blocks?.find((b) => b.id === block.id);
      if (!latest) return;
      const body: Record<string, unknown> = {
        action,
        target: latest.target,
        base_target: latest.target,
        base_version: latest.version,
        base_status: latest.status,
        ...extra,
      };
      if (action === "dismiss_qa") {
        const index =
          latest.qa?.findIndex(
            (q) =>
              (extra.qa_id ? q.id === extra.qa_id : q.message === extra.qa_message) && !q.dismissed,
          ) ?? -1;
        if (index < 0) {
          setMessage("O aviso já foi resolvido.");
          return;
        }
        body.qa_index = index;
      }
      mutation.current++;
      const saved = await request<Block>(path + "/blocks/" + block.id, "PATCH", body);
      mutation.current++;
      update(saved);
      // Keep a resolved proposal at the cursor until the reviewer approves or moves on.
      setPinnedId(action === "approve" ? "" : saved.id);
      if (action !== "approve") setActiveId(saved.id);

      if (action === "approve") {
        const index = visible.findIndex((b) => b.id === block.id);
        const other = [...visible.slice(index + 1), ...visible.slice(0, index)].find(
          (b) => b.status !== "approved",
        );
        if (other) choose(other.id, true);
        setMessage(
          other ? "Segmento aprovado." : "Segmento aprovado. Chegaste ao fim desta seleção.",
        );
      } else
        setMessage(
          action === "apply_suggestion"
            ? "Alteração aplicada ao rascunho."
            : action === "reject_suggestion"
              ? "A tua versão foi mantida."
              : "Aviso dispensado.",
        );
    });
  }
  function start(
    kind: "translate" | "translate_review" | "review" | "export",
    missingOnly = true,
    delivery?: "draft" | "final",
  ) {
    if (kind !== "export" && customRange && !validRange) return;
    void writing(async () => {
      const job = await request<{ id: string }>(path + "/jobs", "POST", {
        kind,
        delivery,
        revision: delivery ? doc?.revision : undefined,
        sample: kind === "translate_review" ? sample : undefined,
        format: format || doc?.format,
        missing_only: kind === "translate" && missingOnly,
        section_id: kind === "export" ? undefined : section?.id,
        range:
          kind !== "export" && customRange
            ? { first_id: scoped[0].id, last_id: scoped[scoped.length - 1].id }
            : undefined,
      });
      if (kind === "export") setExportId(job.id);
      setMessage("");
      await refresh();
    });
  }
  const approve = () => {
    if (
      active &&
      (active.status !== "approved" || !!drafts.draft(active.id)) &&
      !proposal(active) &&
      hasTranslation(active, drafts.draft(active.id)?.value)
    )
      void decide(active, "approve");
  };
  const running =
    jobs.find((j) => j.status === "running") || jobs.find((j) => j.status === "queued");
  const latestExport = jobs.find((j) => j.kind === "export");
  const download = versions.find((v) => v.id === exportId);
  const paused = jobs.find((j) => j.status === "paused");
  const latestTask =
    running ||
    paused ||
    (jobs[0] &&
    ["translate", "review"].includes(jobs[0].kind) &&
    ["done", "cancelled"].includes(jobs[0].status)
      ? jobs[0]
      : undefined);
  const failed = jobs.find(
    (j, i) => j.status === "failed" && !jobs.slice(0, i).some((n) => n.kind === j.kind),
  );
  const canApprove =
    !!active &&
    !locked &&
    (active.status !== "approved" || !!drafts.draft(active.id)) &&
    !proposal(active) &&
    !!hasTranslation(active, drafts.draft(active.id)?.value);
  const ready = doc?.status === "ready";
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !ready) return;
    const measure = () =>
      toolbar.parentElement?.style.setProperty("--toolbar-height", toolbar.offsetHeight + "px");
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [ready]);
  const missing = scopeProgress.total - scopeProgress.translated;
  const reviewStart = missing
    ? scoped.findIndex((b) => hasTranslation(b) && b.status !== "approved")
    : -1;
  let reviewEnd = reviewStart;
  if (reviewStart >= 0)
    while (reviewEnd + 1 < scoped.length && hasTranslation(scoped[reviewEnd + 1])) reviewEnd++;
  const reviewRange =
    reviewStart < 0
      ? null
      : [numbers.get(scoped[reviewStart].id)!, numbers.get(scoped[reviewEnd].id)!];
  const unapproved = scopeProgress.total - scopeProgress.approved;
  const scopeName = section ? "esta secção" : customRange ? "intervalo" : "documento";
  const warnings = segments.filter((b) => b.qa?.some((q) => !q.dismissed)).length;
  const unreviewed = scoped.filter((b) => matches(b, "unreviewed", divergent)).length;
  const hasDrafts =
    doc?.mode === "translation" &&
    scoped.some((b) => hasTranslation(b) && b.status !== "approved" && b.status !== "edited");
  const filterOptions: [Filter, string, number][] = [
    ["all", "Todos", scopeProgress.total],
    ["missing", "Por traduzir", missing],
    ["pending", "Por aprovar", unapproved - missing],
    ["suggestions", "Sugestões", scopeProgress.suggestions],
    ["unreviewed", "Por rever pela IA", unreviewed],
    [
      "changed",
      "Alterados após revisão",
      scoped.filter((b) => matches(b, "changed", divergent)).length,
    ],
    ["divergent", "Divergências", scoped.filter((b) => divergent.has(b.id)).length],
    [
      "warnings",
      "Avisos",
      scoped !== segments ? scoped.filter((b) => b.qa?.some((q) => !q.dismissed)).length : warnings,
    ],
  ];
  const formatValue = format || doc?.format || "docx";
  const draftError = reader ? undefined : drafts.error;
  const failedDraftId = draftError?.[0];
  useEffect(() => {
    if (failedDraftId) void refresh();
  }, [failedDraftId, refresh]);
  const issueBlock = segments.find((b) => b.id === draftError?.[0]);

  const recentHistory = history.filter((h) => historyFilter === "all" || h.block_id === active?.id);
  return (
    <>
      <div
        ref={workspaceRef}
        className="document-workspace"
        data-size={textSize}
        onKeyDown={(e) => {
          if (
            !panel &&
            !reader &&
            (e.ctrlKey || e.metaKey) &&
            e.key === "Enter" &&
            (e.target as HTMLElement).matches(".target-editor") &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            approve();
          }
        }}
      >
        {error && !panel && (
          <Notice error onClose={() => setError("")}>
            {error}
            {user.Owner && /modelo|omlx|chave de api/i.test(error) && (
              <div>
                <RouteLink className="text-action" navigate={navigate} page="settings">
                  Abrir definições do LLM
                </RouteLink>
              </div>
            )}
          </Notice>
        )}
        {loadError ? (
          <section className="empty editor-unavailable">
            <h1>{loadError.status === 401 ? "Sessão expirada" : "Documento indisponível"}</h1>
            <p role="alert">
              {loadError.status === 401
                ? "Volta a entrar para continuar neste documento."
                : loadError.status === 403 || loadError.status === 404
                  ? "O documento pode ter sido movido para o Lixo ou o teu acesso pode ter mudado."
                  : "Não foi possível abrir o documento. Tenta novamente."}
            </p>
            <div className="actions">
              {loadError.status === 401 ? (
                <a
                  className="button"
                  href={
                    "/auth/nox/start?return_to=" +
                    encodeURIComponent(location.pathname + location.search)
                  }
                >
                  Entrar com NoX Login
                </a>
              ) : loadError.status !== 403 && loadError.status !== 404 ? (
                <button className="button" onClick={() => void refresh()}>
                  Tentar novamente
                </button>
              ) : null}
              <RouteLink className="button" project={project.id} navigate={navigate}>
                Ver documentos do projeto
              </RouteLink>
            </div>
          </section>
        ) : !doc ? (
          <p className="empty" role="status">
            A abrir documento…
          </p>
        ) : (
          <>
            <header className="page-head editor-head">
              <div>
                <nav className="crumbs" aria-label="Localização">
                  <RouteLink page="projects" navigate={navigate}>
                    Projetos
                  </RouteLink>
                  <Icon name="chevron" />
                  <RouteLink project={project.id} navigate={navigate}>
                    {project.name}
                  </RouteLink>
                </nav>
                <h1>{doc.name}</h1>
              </div>
              <div className="actions">
                <span className="save-state" role="status">
                  <Icon
                    name={
                      reader ? "book" : draftError ? "warning" : drafts.pending ? "edit" : "check"
                    }
                  />
                  {reader
                    ? "Só leitura"
                    : draftError
                      ? "Falha ao guardar"
                      : drafts.saving
                        ? "A guardar…"
                        : drafts.pending
                          ? "Alterações por guardar"
                          : "Guardado"}
                </span>
                {(ready || versions.length > 0) && (
                  <button
                    className={
                      ready && progress.total && progress.approved === progress.total
                        ? "button primary"
                        : "button"
                    }
                    onClick={() => {
                      setPanel("export");
                      void refresh();
                    }}
                  >
                    <Icon name="download" />
                    {reader ? "Versões" : "Exportar"}
                  </button>
                )}
              </div>
            </header>
            {draftError && issueBlock && (
              <Notice error>
                <strong>Rascunho do segmento {numbers.get(issueBlock.id)}</strong>
                <p>{draftError[1].error}</p>
                <small>Versão guardada</small>
                <p className="preview-text">{issueBlock.target || "Segmento vazio"}</p>
                <small>A tua edição</small>
                <p className="preview-text">{draftError[1].value || "Segmento vazio"}</p>
                <div className="actions">
                  <button className="button" onClick={() => void drafts.retry(issueBlock)}>
                    Guardar a minha edição
                  </button>
                  <button className="text-action" onClick={() => drafts.discard(issueBlock.id)}>
                    Usar a versão guardada
                  </button>
                </div>
              </Notice>
            )}
            {doc.pair_reason && (
              <Notice>
                <strong>Confirma as línguas deste documento</strong>
                <p>{doc.pair_reason}</p>
                {!reader && (
                  <form
                    className="stack"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const data = new FormData(e.currentTarget);
                      void writing(async () => {
                        await request(path + "/languages", "POST", {
                          ...Object.fromEntries(data),
                          revision: doc.revision,
                        });
                        await refresh();
                      });
                    }}
                  >
                    <LanguageField label="Origem" name="source_lang" initial={doc.source_lang} />
                    <LanguageField label="Destino" name="target_lang" initial={doc.target_lang} />
                    <button className="button">Confirmar línguas</button>
                  </form>
                )}
              </Notice>
            )}
            {doc.status === "needs_confirmation" &&
              (doc.blocks?.some((b) => b.meta?.pair_index !== undefined || b.meta?.unmatched) ? (
                <AlignmentPreview
                  key={doc.revision}
                  doc={doc}
                  locked={locked}
                  reader={reader}
                  onConfirm={(pairs, pending) =>
                    void writing(async () => {
                      await request(path + "/confirm", "POST", {
                        pairs,
                        pending,
                        revision: doc.revision,
                      });
                      setMessage(
                        pending ? "Pares guardados para continuar." : "Pares confirmados.",
                      );
                      await refresh();
                    })
                  }
                />
              ) : (
                <Notice>
                  <strong>Partes do documento exigem confirmação</strong>
                  <ul>
                    {doc.warnings?.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                  {!reader && (
                    <button
                      className="button"
                      onClick={() =>
                        void writing(async () => {
                          await request(path + "/confirm", "POST");
                          await refresh();
                        })
                      }
                    >
                      Continuar com estas limitações
                    </button>
                  )}
                </Notice>
              ))}
            {paused && !reader && (
              <Notice>
                Avalia a amostra antes de continuar.
                <div className="actions">
                  {["resume", "cancel"].map((action) => (
                    <button
                      key={action}
                      className="button"
                      disabled={locked || !!running}
                      onClick={() =>
                        void writing(async () => {
                          await request("/api/jobs/" + paused.id + "/" + action, "POST");
                          await refresh();
                        })
                      }
                    >
                      {action === "resume" ? "Continuar pelos restantes" : "Cancelar tarefa"}
                    </button>
                  ))}
                </div>
              </Notice>
            )}
            {failed && (
              <Notice error>
                <strong>
                  {jobLabels[failed.kind]} interrompida{failed.section && " · " + failed.section}
                </strong>
                <p>{failed.error}</p>
                {user.Owner && /modelo|omlx|chave de api/i.test(failed.error) && (
                  <RouteLink className="text-action" navigate={navigate} page="settings">
                    Abrir definições do LLM
                  </RouteLink>
                )}
                {failed.total > 0 && (
                  <small>
                    Segmentos processados · {failed.progress} de {failed.total}
                    {failed.results?.failed ? " · Falhados · " + failed.results.failed : ""}
                    {failed.results?.stale ? " · Desatualizados · " + failed.results.stale : ""}
                  </small>
                )}
                {failed.kind === "import" && !reader && (
                  <button
                    className="button"
                    onClick={() => navigate(project.id, undefined, "new-document")}
                  >
                    Voltar à importação
                  </button>
                )}
                {!reader && ready && (failed.kind === "translate" || failed.kind === "review") && (
                  <div className="actions recovery-actions">
                    {failed.resume_available && (
                      <button
                        className="button"
                        disabled={!!running || locked}
                        onClick={() =>
                          void writing(async () => {
                            await request("/api/jobs/" + failed.id + "/resume", "POST");
                            await refresh();
                          })
                        }
                      >
                        <Icon name="retry" />
                        Retomar tarefa
                      </button>
                    )}
                    {segments.length > 1 && (
                      <button
                        className="text-action"
                        onClick={() => {
                          const firstId = failed.scope_first_id || active?.id || segments[0].id;
                          const first = String(numbers.get(firstId) || 1);
                          openSection("@range");
                          setRangeStart(first);
                          setRangeEnd(first);
                          requestAnimationFrame(() =>
                            document.getElementById("task-range-start")?.focus(),
                          );
                        }}
                      >
                        Escolher um intervalo menor
                      </button>
                    )}
                  </div>
                )}
              </Notice>
            )}
            {ready && (segments.length > 1 || !reader) && (
              <div
                className={"task-controls" + (running ? " is-running" : "")}
                role="group"
                aria-label="Trabalho no documento"
              >
                {segments.length > 1 && (
                  <label className="task-choice scope-choice">
                    <span>Trabalhar em</span>
                    <select value={sectionId} onChange={(e) => openSection(e.target.value)}>
                      <option value="">Documento inteiro</option>
                      {sections && sections.length > 1 && (
                        <optgroup label="Secções">
                          {sectionChoices.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.title} · {s.status}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <option value="@range">Escolher intervalo…</option>
                    </select>
                  </label>
                )}
                {customRange && (
                  <div className="range-fields">
                    <label className="task-choice">
                      Do segmento
                      <input
                        id="task-range-start"
                        type="number"
                        min={1}
                        max={segments.length}
                        value={rangeStart}
                        onChange={(e) => setRangeStart(e.target.value)}
                      />
                    </label>
                    <label className="task-choice">
                      Até ao segmento
                      <input
                        type="number"
                        min={from || 1}
                        max={segments.length}
                        value={rangeEnd}
                        onChange={(e) => setRangeEnd(e.target.value)}
                      />
                    </label>
                  </div>
                )}
                {!reader && !running && !paused && !doc.pair_reason && (
                  <div className="task-actions">
                    {doc.mode === "translation" && missing > 0 && (
                      <>
                        <button
                          className="button primary"
                          disabled={locked}
                          onClick={() => start("translate")}
                        >
                          Traduzir {scopeName}
                        </button>
                        <button
                          className="button"
                          disabled={locked}
                          onClick={() => setCombined(true)}
                        >
                          Traduzir e rever
                        </button>
                      </>
                    )}
                    {reviewRange && (
                      <button
                        className="button"
                        disabled={locked}
                        onClick={() => {
                          openSection("@range");
                          setRangeStart(String(reviewRange[0]));
                          setRangeEnd(String(reviewRange[1]));
                          choose(scoped[reviewStart].id);
                        }}
                      >
                        Selecionar{" "}
                        {reviewRange[0] === reviewRange[1]
                          ? "segmento " + reviewRange[0]
                          : "segmentos " + reviewRange[0] + "–" + reviewRange[1]}{" "}
                        para revisão
                      </button>
                    )}
                    {!missing && (unapproved > 0 || (customRange && !validRange)) && (
                      <button
                        className="button primary"
                        disabled={locked || !!missing || !unapproved}
                        onClick={() => start("review")}
                      >
                        Rever {scopeName}
                      </button>
                    )}
                    {hasDrafts && (
                      <button
                        className="button"
                        disabled={locked}
                        onClick={() => {
                          const where = section
                            ? "da secção «" + section.title + "»"
                            : customRange
                              ? "do intervalo " + from + "–" + to
                              : "do documento inteiro";
                          if (
                            window.confirm(
                              "Voltar a traduzir os rascunhos " +
                                where +
                                "? " +
                                (missing ? "Também serão traduzidos os segmentos em falta. " : "") +
                                "As edições manuais e aprovações serão mantidas.",
                            )
                          )
                            start("translate", false);
                        }}
                      >
                        Voltar a traduzir rascunhos
                      </button>
                    )}
                  </div>
                )}
                <div className="task-secondary">
                  {!reader && (
                    <>
                      <button
                        className="text-action"
                        disabled={locked}
                        onClick={() =>
                          void writing(async () => {
                            validator.current = "";
                            await refresh();
                            setPanel("verify");
                          })
                        }
                      >
                        Ver avisos e divergências
                      </button>
                      <button
                        className="text-action"
                        disabled={!!running || locked}
                        onClick={() => void writing(async () => setPanel("undo"))}
                      >
                        <Icon name="undo" />{" "}
                        {doc.mode === "review" ? "Anular revisão…" : "Anular tradução ou revisão…"}
                      </button>
                    </>
                  )}
                </div>
                {customRange && !validRange && (
                  <p className="scope-help" role="status">
                    Escolhe um intervalo entre 1 e {segments.length}, pela ordem do documento.
                  </p>
                )}
                {!reader &&
                  !running &&
                  !!missing &&
                  (doc.mode === "review" || initialPage === "reviews") && (
                    <p className="scope-help">
                      Para rever, preenche as traduções em falta ou escolhe uma secção ou um
                      intervalo já traduzido.
                    </p>
                  )}
                {!!scopeProgress.total && !unapproved && (
                  <p className="scope-help">
                    {scoped.length === segments.length
                      ? "Todos os segmentos estão aprovados."
                      : "Seleção aprovada."}
                  </p>
                )}
              </div>
            )}
            {download && panel !== "export" && (
              <Notice onClose={() => setExportId("")}>
                <a className="download" href={"/api/exports/" + download.id}>
                  <Icon name="download" />
                  Descarregar {download.filename}
                </a>
              </Notice>
            )}
            {latestTask && (
              <JobProgress
                job={latestTask}
                label={jobLabels[latestTask.kind]}
                cancel={
                  !reader && running && running.kind !== "import"
                    ? () =>
                        void writing(
                          async () => {
                            await request("/api/jobs/" + running.id + "/cancel", "POST");
                            await refresh();
                          },
                          { saveDrafts: false },
                        )
                    : undefined
                }
              />
            )}
            {ready && (
              <>
                <div className="editor-topbar-anchor" />
                <div ref={toolbarRef} className="editor-topbar">
                  <div className="editor-toolbar">
                    <select
                      className="segment-filter"
                      aria-label="Filtrar segmentos"
                      value={filter}
                      onChange={(e) => selectFilter(e.target.value as Filter)}
                    >
                      {filterOptions.map(([key, title, n]) => (
                        <option
                          key={key}
                          value={key}
                          disabled={!n && key !== "all" && key !== filter}
                        >
                          {title} · {n}
                        </option>
                      ))}
                    </select>
                    <Search
                      value={query}
                      onChange={(q) => {
                        setPinnedId("");
                        setQuery(q);
                        showResults();
                      }}
                      label={
                        section
                          ? "Pesquisar na secção"
                          : customRange
                            ? "Pesquisar no intervalo"
                            : "Pesquisar no documento"
                      }
                    />
                    {(filter !== "all" || query) && (
                      <button
                        className="text-action"
                        onClick={() => {
                          setQuery("");
                          selectFilter("all");
                        }}
                      >
                        Limpar filtros
                      </button>
                    )}
                    {!!scopeProgress.suggestions && (
                      <button
                        className="button"
                        onClick={() => {
                          setQuery("");
                          selectFilter("suggestions", scoped, true);
                        }}
                      >
                        {scopeProgress.suggestions === 1
                          ? "Ver 1 sugestão"
                          : "Ver " + scopeProgress.suggestions + " sugestões"}
                      </button>
                    )}
                    <div className="progress-cell">
                      <span>
                        {scopeProgress.translated}/{scopeProgress.total} traduzidos ·{" "}
                        {scopeProgress.approved} aprovados · {scopeProgress.translated - unreviewed}{" "}
                        revistos pela IA
                      </span>
                      <Meter
                        value={scopeProgress.translated}
                        total={scopeProgress.total}
                        label="Segmentos traduzidos"
                      />
                    </div>
                  </div>
                  <div className="editor-controls">
                    <div
                      className="document-tools"
                      role="group"
                      aria-label="Ferramentas do documento"
                    >
                      <button onClick={() => setPanel("reading")}>
                        <Icon name="book" />
                        Leitura corrida
                      </button>
                      <button onClick={() => setPanel("glossary")}>
                        <Icon name="book" />
                        Glossário
                      </button>
                      <button onClick={() => setPanel("memory")}>
                        <Icon name="memory" />
                        Memória
                      </button>
                      <button onClick={() => setPanel("history")}>
                        <Icon name="history" />
                        Histórico
                      </button>
                    </div>
                  </div>
                  <div className="segment-head" aria-hidden="true">
                    <span />
                    <span>Original · {language(project.source_lang)}</span>
                    <span>Tradução · {language(project.target_lang)}</span>
                  </div>
                </div>
                {pageSegments.map((b) => (
                  <SegmentRow
                    key={b.id + (active?.id === b.id ? ":active" : "")}
                    b={b}
                    selected={active?.id === b.id}
                    num={numbers.get(b.id) || 0}
                    value={reader ? b.target : (drafts.draft(b.id)?.value ?? b.target)}
                    reader={reader}
                    locked={locked}
                    project={project}
                    terms={terms}
                    choose={(blockId) => choose(blockId, true)}
                    edit={edit}
                    decide={decide}
                    showMemory={() => setPanel("memory")}
                    excerptNotice={excerptNotice?.id === b.id ? excerptNotice.text : ""}
                    docx={doc.format === "docx"}
                    approve={active?.id === b.id && canApprove ? approve : undefined}
                    advance={hasNextApproval}
                    saveExcerpt={() => openExcerpt(b.id)}
                  />
                ))}
                {!visible.length && (!customRange || validRange) && (
                  <div className="empty">
                    {segments.length
                      ? "Nenhum segmento corresponde a esta seleção."
                      : "O documento contém apenas elementos protegidos."}
                    {segments.length > 0 && (
                      <button
                        className="text-action"
                        onClick={() => {
                          selectFilter("all");
                          setQuery("");
                        }}
                      >
                        Ver todos os segmentos
                      </button>
                    )}
                  </div>
                )}
                {visible.length > pageSize && (
                  <nav className="page-controls" aria-label="Paginação dos segmentos">
                    <button
                      className="button"
                      disabled={!firstOnPage}
                      onClick={() => choose(visible[firstOnPage - pageSize].id, true)}
                    >
                      Anteriores
                    </button>
                    <span>
                      {firstOnPage + 1}–{Math.min(firstOnPage + pageSize, visible.length)} de{" "}
                      {visible.length}
                    </span>
                    <button
                      className="button"
                      disabled={firstOnPage + pageSize >= visible.length}
                      onClick={() => choose(visible[firstOnPage + pageSize].id, true)}
                    >
                      Seguintes
                    </button>
                  </nav>
                )}
                <footer className="editor-footer">
                  <div role="status">{message}</div>
                  {active && (
                    <nav aria-label="Navegar nos segmentos" className="segment-nav">
                      <button
                        className="icon-btn"
                        aria-label="Segmento anterior"
                        title="Segmento anterior"
                        disabled={visibleIndex <= 0}
                        onClick={() => choose(visible[visibleIndex - 1].id, true)}
                      >
                        <Icon name="back" />
                      </button>
                      <form
                        key={activeNumber}
                        onSubmit={(e) => {
                          e.preventDefault();
                          const n = Number(new FormData(e.currentTarget).get("number"));
                          const block = segments[n - 1];
                          if (!block) return;
                          if (!scoped.includes(block)) {
                            if (
                              !window.confirm(
                                "O segmento fica fora da seleção. Passar a trabalhar no documento inteiro?",
                              )
                            ) {
                              e.currentTarget.reset();
                              return;
                            }
                            setSectionId("");
                          }
                          if (!visible.includes(block)) {
                            setQuery("");
                            setFilter("all");
                          }
                          if (active.id === block.id)
                            document
                              .getElementById("segment-" + block.id)
                              ?.scrollIntoView({ block: "center" });
                          else choose(block.id, true);
                        }}
                      >
                        <label>
                          Segmento{" "}
                          <input
                            name="number"
                            aria-label="Número do segmento"
                            type="number"
                            inputMode="numeric"
                            min={1}
                            max={segments.length}
                            defaultValue={activeNumber}
                            required
                          />{" "}
                          de {progress.total}
                        </label>
                        <button className="text-action">Ir</button>
                      </form>
                      <button
                        className="icon-btn"
                        aria-label="Segmento seguinte"
                        title="Segmento seguinte"
                        disabled={visibleIndex >= visible.length - 1}
                        onClick={() => choose(visible[visibleIndex + 1].id, true)}
                      >
                        <Icon name="arrow" />
                      </button>
                    </nav>
                  )}
                  <button
                    className="text-action"
                    onClick={() => {
                      window.scrollTo(0, 0);
                      document.getElementById("content")?.focus({ preventScroll: true });
                    }}
                  >
                    Topo
                  </button>
                </footer>
              </>
            )}
          </>
        )}
      </div>
      {ready && !loadError && !reader && !locked && !panel && !excerpt && (
        <ExcerptSelection root={workspaceRef} choose={openExcerpt} />
      )}
      {excerpt && doc && !reader && (
        <MemoryExcerpt
          glossary={
            user.Owner
              ? {
                  project,
                  terms,
                  updated: () => {
                    reloadTerms((n) => n + 1);
                    void refresh();
                  },
                }
              : undefined
          }
          block={excerpt.block}
          pick={excerpt.pick}
          number={excerpt.number}
          docx={doc.format === "docx"}
          path={path}
          close={() => setExcerpt(null)}
          done={(text) => {
            setExcerptNotice({ id: excerpt.block.id, text });
            setExcerpt(null);
          }}
        />
      )}
      {combined && !reader && (
        <Modal title="Traduzir e rever" onClose={() => setCombined(false)}>
          <div className="stack">
            <p>
              As edições e aprovações são preservadas. A revisão começa quando a seleção estiver
              preenchida.
            </p>
            <PipelineOptions
              sample={sample}
              change={setSample}
              summary={
                (section?.title ||
                  (customRange ? "Segmentos " + from + "–" + to : "Documento inteiro")) +
                " · " +
                missing +
                " por traduzir · " +
                unapproved +
                " a rever"
              }
            />
            <button
              className="button primary"
              disabled={!!running || locked || !unapproved}
              onClick={() => {
                setCombined(false);
                start("translate_review");
              }}
            >
              Iniciar tradução e revisão
            </button>
          </div>
        </Modal>
      )}
      {panel === "undo" && doc && !reader && (
        <UndoTask
          path={path}
          close={() => setPanel(null)}
          onRestored={async () => {
            mutation.current++;
            await refresh();
          }}
        />
      )}
      {panel && panel !== "undo" && doc && (
        <Modal
          title={
            {
              export: reader ? "Versões disponíveis" : "Exportar documento",
              history: "Histórico de alterações",
              reading: "Leitura corrida",
              verify: "Avisos e divergências",
              glossary: "Glossário do projeto",
              memory: "Memória de tradução",
            }[panel]
          }
          onClose={() => setPanel(null)}
        >
          {error && (
            <Notice error onClose={() => setError("")}>
              {error}
            </Notice>
          )}
          {panel === "reading" && (
            <Reading
              blocks={doc.blocks || []}
              scope={scoped}
              format={doc.format}
              language={doc.target_lang || project.target_lang}
              size={textSize}
              numbers={numbers}
              target={(b) => (reader ? b.target : (drafts.draft(b.id)?.value ?? b.target))}
              open={(id) => {
                setPanel(null);
                choose(id, true);
                setPinnedId(id);
              }}
            />
          )}
          {panel === "verify" && (
            <div className="stack">
              <p>
                Verificação local · {segments.length} segmentos · {warnings} com avisos ·{" "}
                {
                  segments.filter(
                    (b) => b.reviewed_version != null && b.reviewed_version === b.version,
                  ).length
                }{" "}
                revistos pela IA na versão atual
              </p>
              {segments
                .filter((b) => b.qa?.some((q) => !q.dismissed))
                .map((b) => (
                  <button key={b.id} className="text-action" onClick={() => showSegment(b.id)}>
                    Segmento {numbers.get(b.id)} ·{" "}
                    {b.qa
                      ?.filter((q) => !q.dismissed)
                      .map((q) => q.message)
                      .join(" · ")}
                  </button>
                ))}
              {!!doc.consistency?.length && <h3>Divergências a conferir</h3>}
              {doc.consistency?.map((group) => (
                <article key={group.id} className="stack">
                  <strong>
                    {group.label}
                    {group.accepted ? " · Variação confirmada" : ""}
                  </strong>
                  {group.blocks.map((blockId) => {
                    const b = segments[(numbers.get(blockId) || 1) - 1];
                    return (
                      <button
                        key={blockId}
                        className="text-action"
                        onClick={() => showSegment(blockId)}
                      >
                        Segmento {numbers.get(blockId)} · {b?.source} → {b?.target}
                      </button>
                    );
                  })}
                  {!reader && !group.accepted && (
                    <form
                      className="stack"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const value = new FormData(e.currentTarget).get("reason");
                        const reason = typeof value === "string" ? value.trim() : "";
                        if (reason)
                          void writing(async () => {
                            await request(path + "/blocks/" + group.blocks[0], "PATCH", {
                              action: "accept_variation",
                              qa_id: group.id,
                              reason,
                            });
                            await refresh();
                          });
                      }}
                    >
                      <label>
                        Motivo da variação
                        <input required name="reason" />
                      </label>
                      <button className="button" disabled={locked}>
                        Manter variação intencional
                      </button>
                    </form>
                  )}
                </article>
              ))}
            </div>
          )}
          {panel === "export" && (
            <ExportSheet
              doc={doc}
              project={project}
              progress={progress}
              download={download}
              reader={reader}
              warnings={warnings}
              versions={versions}
              running={
                latestExport && ["running", "queued"].includes(latestExport.status)
                  ? latestExport
                  : undefined
              }
              failed={latestExport?.status === "failed" ? latestExport : undefined}
              busy={locked || drafts.pending}
              formatValue={formatValue}
              setFormat={setFormat}
              openFilter={(f) => {
                setPanel(null);
                setSectionId("");
                setQuery("");
                selectFilter(f, segments, true);
              }}
              onDeleted={() => void refresh()}
              openBlock={showSegment}
              onExport={(delivery) => start("export", true, delivery)}
            />
          )}
          {panel === "history" && (
            <>
              <label className="stack-label">
                Mostrar
                <select
                  value={historyFilter}
                  onChange={(e) => setHistoryFilter(e.target.value as typeof historyFilter)}
                >
                  <option value="segment">Segmento {activeNumber || "atual"}</option>
                  <option value="all">Todo o documento</option>
                </select>
              </label>
              {recentHistory.map((h, i) => (
                <article className="history-entry" key={i}>
                  <strong>{changeLabels[h.action] || h.action}</strong>
                  <small>
                    Segmento {numbers.get(h.block_id) || h.block_id} ·{" "}
                    {h.actor === user.Subject ? user.Name || user.Email : h.actor_label || h.actor}{" "}
                    · {timeLabel(h.created)}
                  </small>
                  {h.reason && <p>{h.reason}</p>}
                  {h.before !== h.after && (
                    <p className="prose">
                      <Diff before={h.before} after={h.after} />
                    </p>
                  )}
                </article>
              ))}
              {!recentHistory.length && (
                <p className="empty">
                  {historyLoaded ? "Ainda não há alterações nesta seleção." : "A abrir histórico…"}
                </p>
              )}
            </>
          )}
          {panel === "glossary" && (
            <>
              <Search value={resourceQuery} onChange={setResourceQuery} label="Pesquisar termo" />
              {terms
                .filter((t) =>
                  (t.source + " " + t.target)
                    .toLocaleLowerCase()
                    .includes(resourceQuery.toLocaleLowerCase()),
                )
                .map((t) => (
                  <div className="reference-entry" key={t.id}>
                    <b>{t.source}</b>
                    <span>{t.target}</span>
                    <small>
                      {t.name}
                      {t.ambiguous && " · Inativo até confirmares as línguas do termo"}
                    </small>
                  </div>
                ))}
              {!terms.length && (
                <p className="empty">
                  Os glossários associados a este projeto ainda não têm termos.
                </p>
              )}
            </>
          )}
          {panel === "memory" && (
            <>
              <p className="muted">Correspondências para o segmento {activeNumber || "atual"}</p>
              {active && (
                <SegmentMemory
                  key={active.id}
                  path={path + "/blocks/" + encodeURIComponent(active.id) + "/memory"}
                  apply={
                    reader
                      ? undefined
                      : (text) => {
                          edit(active, text);
                          setPanel(null);
                        }
                  }
                />
              )}
            </>
          )}
        </Modal>
      )}
    </>
  );
}
