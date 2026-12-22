import { DeleteItem } from "./Trash";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { LeaveGuard } from "./Editor";
import { request } from "./api";
import { ProjectSettings } from "./ProjectSettings";
import { PipelineOptions, ThinkingSelect } from "./JobControls";
import { Icon, Meter, Modal, RouteLink, Search } from "./ui";
import {
  docState,
  emptyProgress,
  formatName,
  language,
  languagePattern,
  positionKey,
  profileKinds,
  readStored,
  type Doc,
  type Navigate,
  type Position,
  type Project,
  type Thinking,
  type User,
} from "./workspace";
type ErrorHandler = (s: string) => void;
type Common = {
  user: User;
  projects: Project[];
  docs: Doc[] | null;
  navigate: Navigate;
  refresh: () => Promise<void>;
  setError: ErrorHandler;
};
function useListState(field: "query" | "scope") {
  const [value, setValue] = useState<string>(
    () => globalThis.history?.state?.scribeList?.[field] ?? "",
  );
  const change = (next: string) => {
    const state = history.state;
    history.replaceState({ ...state, scribeList: { ...state?.scribeList, [field]: next } }, "");
    setValue(next);
  };
  return [value, change] as const;
}
function ProjectForm({
  navigate,
  onClose,
  refresh,
}: {
  navigate: Navigate;
  onClose: () => void;
  refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setIssue("");
    try {
      const fields = Object.fromEntries(new FormData(e.currentTarget));
      const p = await request<Project>("/api/projects", "POST", fields);
      await refresh();
      onClose();
      navigate(p.id);
    } catch (err) {
      setIssue((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Novo projeto" onClose={onClose}>
      <form className="stack" onSubmit={create}>
        <label>
          Nome do projeto
          <input name="name" required autoFocus />
        </label>
        <div className="grid two">
          <label>
            Língua de origem
            <input name="source_lang" pattern={languagePattern} defaultValue="en" required />
          </label>
          <label>
            Língua de destino
            <input name="target_lang" pattern={languagePattern} defaultValue="pt-PT" required />
          </label>
        </div>
        <label>
          Perfil de tradução
          <select name="kind">
            {Object.entries(profileKinds).map(([v, n]) => (
              <option key={v} value={v}>
                {n}
              </option>
            ))}
          </select>
        </label>
        {issue && (
          <p role="alert" className="error-text">
            {issue}
          </p>
        )}
        <div className="actions">
          <button type="button" className="button" onClick={onClose}>
            Cancelar
          </button>
          <button className="button primary" disabled={busy}>
            Criar projeto
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function Home({
  user,
  projects,
  docs,
  navigate,
  refresh,
  setError,
  projectsOnly,
}: Common & { projectsOnly: boolean }) {
  const [create, setCreate] = useState(false);
  const last = readStored<Position>(positionKey(user.Subject));
  const resume = docs?.find((d) => d.id === last?.doc && projectFor(d));
  function projectFor(d: Doc) {
    return projects.find((p) => p.id === d.project_id);
  }
  const pending = (docs || []).filter((d) => !!d.progress?.suggestions);
  return (
    <>
      <header className="page-head">
        <h1>{projectsOnly ? "Projetos" : "Área de trabalho"}</h1>
        {user.Owner && (
          <button className="button" onClick={() => setCreate(true)}>
            <Icon name="plus" />
            Novo projeto
          </button>
        )}
      </header>
      {!projectsOnly && resume && last && (
        <section className="home-section">
          <h2>Retomar trabalho</h2>
          <div className="resume">
            <Icon name="file" />
            <div>
              <h3>{resume.name}</h3>
              <p>
                {projectFor(resume)?.name} · Segmento {last.number} de {resume.progress?.total}
              </p>
              <Meter
                value={resume.progress?.translated || 0}
                total={resume.progress?.total || 0}
                label="Segmentos traduzidos"
              />
            </div>
            <button
              className="button primary"
              onClick={() =>
                navigate(
                  resume.project_id,
                  resume.id,
                  resume.mode === "review" || resume.progress?.suggestions
                    ? "reviews"
                    : "translations",
                )
              }
            >
              Retomar{" "}
              {resume.mode === "review" || resume.progress?.suggestions ? "revisão" : "tradução"}
              <Icon name="arrow" />
            </button>
          </div>
        </section>
      )}
      {!projectsOnly && !!pending.length && (
        <section className="home-section">
          <h2>A precisar de revisão</h2>
          {pending.map((d) => (
            <button
              key={d.id}
              className="list-link"
              onClick={() => navigate(d.project_id, d.id, "suggestions")}
            >
              <Icon name="review" />
              <strong>{d.name}</strong>
              <span>{projectFor(d)?.name}</span>
              <span>{d.progress?.suggestions} por decidir</span>
              <Icon name="arrow" />
            </button>
          ))}
        </section>
      )}
      <section className="home-section">
        {!projectsOnly && <h2>Projetos</h2>}
        {projects.map((p) => {
          const n = docs?.filter((d) => d.project_id === p.id).length;
          return (
            <div className="deletable-row" key={p.id}>
              <button className="list-link" onClick={() => navigate(p.id)}>
                <Icon name="folder" />
                <strong>{p.name}</strong>
                <span>
                  {language(p.source_lang)} → {language(p.target_lang)}
                </span>
                <span>{n === undefined ? "" : n === 1 ? "1 documento" : n + " documentos"}</span>
                <Icon name="chevron" />
              </button>
              {user.Owner && (
                <DeleteItem
                  kind="project"
                  id={p.id}
                  name={p.name}
                  done={() => void refresh().catch((e) => setError(e.message))}
                />
              )}
            </div>
          );
        })}
        {!projects.length && (
          <p className="empty">
            {user.Owner
              ? "Cria o primeiro projeto para importar um documento."
              : "Ainda não tens projetos atribuídos."}
          </p>
        )}
      </section>
      {create && (
        <ProjectForm navigate={navigate} onClose={() => setCreate(false)} refresh={refresh} />
      )}
    </>
  );
}
export function ProjectView({
  project,
  user,
  docs,
  navigate,
  page,
  refresh,
  setError,
  intake,
}: Omit<Common, "projects"> & { project: Project; page: string | null; intake: Intake }) {
  const [query, setQuery] = useListState("query");
  const list = (docs || []).filter(
    (d) =>
      d.project_id === project.id && d.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  if (page === "new-document" && project.role !== "reader")
    return <ImportDocument project={project} navigate={navigate} intake={intake} />;
  const tabs = [
    ["", "Documentos"],
    ["project-resources", "Recursos associados"],
    ["settings", "Perfil de tradução"],
  ];
  return (
    <>
      <header className="page-head">
        <div>
          <button className="crumb" onClick={() => navigate(undefined, undefined, "projects")}>
            Projetos
          </button>
          <h1>{project.name}</h1>
          <p>
            {language(project.source_lang)} → {language(project.target_lang)}
          </p>
        </div>
        <div className="actions">
          {user.Owner && (
            <DeleteItem
              kind="project"
              id={project.id}
              name={project.name}
              done={() => {
                navigate(undefined, undefined, "projects");
                void refresh().catch((e) => setError(e.message));
              }}
            />
          )}
          {project.role !== "reader" && (
            <button
              className="button primary"
              onClick={() => navigate(project.id, undefined, "new-document")}
            >
              <Icon name="plus" />
              Novo documento
            </button>
          )}
        </div>
      </header>
      <nav className="tabs" aria-label="Áreas do projeto">
        {tabs.map(([id, n]) => (
          <RouteLink
            key={id}
            navigate={navigate}
            project={project.id}
            page={id || undefined}
            current={(page || "") === id}
          >
            {n}
          </RouteLink>
        ))}
      </nav>
      {page === "settings" || page === "project-resources" ? (
        <ProjectSettings
          key={page}
          project={project}
          user={user}
          section={page === "settings" ? "settings" : "resources"}
          refreshProjects={refresh}
          setError={setError}
        />
      ) : (
        <>
          <div className="toolbar">
            <Search value={query} onChange={setQuery} label="Pesquisar documentos" />
          </div>
          <div className="doc-list">
            <div className="doc-row list-head">
              <span>Documento</span>
              <span>Estado</span>
              <span>Progresso</span>
            </div>
            {list.map((d) => (
              <div className="deletable-row" key={d.id}>
                <DocumentRow doc={d} navigate={navigate} />
                {project.role !== "reader" && (
                  <DeleteItem kind="document" id={d.id} name={d.name} />
                )}
              </div>
            ))}
          </div>
          {!list.length && (
            <p className="empty">
              {!docs
                ? "A abrir documentos…"
                : query
                  ? "Nenhum documento corresponde à pesquisa."
                  : "Ainda não há documentos neste projeto."}
            </p>
          )}
        </>
      )}
    </>
  );
}
function DocumentRow({
  doc: d,
  navigate,
  projectName,
  page,
}: {
  doc: Doc;
  navigate: Navigate;
  projectName?: string;
  page?: string;
}) {
  const p = d.progress || emptyProgress;
  const review =
    d.mode === "review" || (p.total > 0 && p.translated === p.total) || !!p.suggestions;
  const value = review ? p.approved : p.translated;
  return (
    <RouteLink
      className="doc-row"
      navigate={navigate}
      project={d.project_id}
      doc={d.id}
      page={page}
    >
      <span className="doc-title">
        <Icon name="file" />
        <span>
          <strong>{d.name}</strong>
          <small>{[projectName, formatName(d.format)].filter(Boolean).join(" · ")}</small>
        </span>
      </span>
      <span className="state">
        <Icon name={p.total > 0 && p.approved === p.total ? "check" : review ? "review" : "edit"} />
        {docState(d)}
      </span>
      <span className="progress-cell">
        {p.total > 0 && (
          <>
            {value} de {p.total} {review ? "aprovados" : "traduzidos"}
            <Meter
              value={value}
              total={p.total}
              label={review ? "Segmentos aprovados" : "Segmentos traduzidos"}
            />
          </>
        )}
      </span>
      <Icon name="chevron" />
    </RouteLink>
  );
}
export function WorkQueue({
  mode,
  projects,
  docs,
  navigate,
  user,
}: Pick<Common, "projects" | "docs" | "navigate" | "user"> & { mode: "translation" | "review" }) {
  const [query, setQuery] = useListState("query");
  const [scope, setScope] = useListState("scope");
  const review = mode === "review",
    page = review ? "reviews" : "translations";
  const list = (docs || []).filter((d) => {
    const p = d.progress || emptyProgress;
    const inQueue = review
      ? d.mode === "review" || p.suggestions > 0 || p.translated > 0
      : d.mode === "translation";
    return (
      inQueue &&
      (!scope || scope === d.project_id) &&
      d.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
    );
  });
  const canImport = projects.some((p) => p.role !== "reader");
  return (
    <>
      <header className="page-head">
        <h1>{review ? "Revisão" : "Tradução"}</h1>
        {canImport && (
          <RouteLink
            className="button primary"
            navigate={navigate}
            page={review ? "new-review" : "new-translation"}
          >
            <Icon name="plus" />
            {review ? "Nova revisão" : "Nova tradução"}
          </RouteLink>
        )}
      </header>
      <div className="toolbar queue-filters">
        <Search value={query} onChange={setQuery} label="Pesquisar documentos" />
        <label>
          <span id="queue-project-label">Projeto</span>
          <select
            aria-labelledby="queue-project-label"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="">Todos os projetos</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="doc-list">
        <div className="doc-row list-head">
          <span>Documento</span>
          <span>Estado</span>
          <span>Progresso</span>
        </div>
        {list.map((d) => (
          <DocumentRow
            key={d.id}
            doc={d}
            navigate={navigate}
            page={page}
            projectName={projects.find((p) => p.id === d.project_id)?.name}
          />
        ))}
      </div>
      {!list.length && (
        <div className="empty">
          <p>
            {!docs
              ? "A abrir documentos…"
              : query || scope
                ? "Nenhum documento corresponde à pesquisa."
                : review
                  ? "Ainda não há traduções para rever."
                  : "Ainda não há documentos para traduzir."}
          </p>
          {docs && !projects.length && (
            <RouteLink className="crumb" navigate={navigate} page="projects">
              {user.Owner
                ? "Abrir Projetos para criar o primeiro projeto"
                : "Ver projetos atribuídos"}
            </RouteLink>
          )}
        </div>
      )}
    </>
  );
}
export function NewWork({
  mode,
  projects,
  navigate,
  intake,
}: Pick<Common, "projects" | "navigate"> & { mode: "translation" | "review"; intake: Intake }) {
  const writable = projects.filter((p) => p.role !== "reader");
  if (!writable.length)
    return (
      <>
        <header className="page-head">
          <h1>{mode === "review" ? "Nova revisão" : "Nova tradução"}</h1>
        </header>
        <p className="empty">Precisas de um projeto com permissão de edição.</p>
        <RouteLink className="button" navigate={navigate} page="projects">
          Ver projetos
        </RouteLink>
      </>
    );
  return (
    <ImportDocument
      project={writable[0]}
      projects={writable}
      initialMode={mode}
      navigate={navigate}
      intake={intake}
    />
  );
}
type Format = "txt" | "md" | "docx";
export type ImportDraft = {
  mode: "translation" | "review";
  thinking: Thinking;
  whole: boolean;
  pipeline?: boolean;
  reviewModel?: string;
  reviewThinking?: Thinking;
  sample?: boolean;
  projectId: string;
  format: Format;
  name: string;
  nameEdited: boolean;
  source: string;
  target: string;
  original: File | null;
  translation: File | null;
};
type Intake = { drafts: Map<string, ImportDraft>; guard: LeaveGuard };
function UploadField({
  label,
  file,
  text,
  format,
  onFile,
  onText,
}: {
  label: string;
  file: File | null;
  text: string;
  format: Format;
  onFile: (f: File | null) => void;
  onText: (s: string) => void;
}) {
  return (
    <fieldset className="upload-field">
      <legend>{label}</legend>
      <label className="file-pick">
        <Icon name="file" />
        <span>
          <span>{file?.name || "Selecionar ficheiro"}</span>
          <small>
            {file ? formatName(file.name.split(".").pop() || "") : "DOCX, TXT ou Markdown"}
          </small>
        </span>
        <span className="text-action">{file ? "Substituir" : "Procurar"}</span>
        <input
          aria-label={label + " · escolher ficheiro"}
          type="file"
          accept=".docx,.txt,.md,.markdown"
          onChange={(e) => {
            const value = e.target.files?.[0];
            if (value) onFile(value);
            e.target.value = "";
          }}
        />
      </label>
      {file ? (
        <button type="button" className="text-action" onClick={() => onFile(null)}>
          Retirar ficheiro
        </button>
      ) : (
        format !== "docx" && (
          <label className="stack-label">
            Ou colar texto
            <textarea
              aria-label={label + " em texto"}
              value={text}
              onChange={(e) => onText(e.target.value)}
              rows={3}
            />
          </label>
        )
      )}
    </fieldset>
  );
}
function ImportDocument({
  project: initialProject,
  projects,
  initialMode,
  navigate,
  intake: { drafts, guard },
}: {
  project: Project;
  projects?: Project[];
  initialMode?: "translation" | "review";
  navigate: Navigate;
  intake: Intake;
}) {
  const key = initialMode || initialProject.id;
  const [draft, setDraft] = useState<ImportDraft>(
    () =>
      drafts.get(key) ?? {
        mode: initialMode || "translation",
        thinking: "default",
        whole: false,
        projectId: initialProject.id,
        format: "txt",
        name: "",
        nameEdited: false,
        source: "",
        target: "",
        original: null,
        translation: null,
      },
  );
  const {
    mode,
    thinking,
    whole,
    projectId,
    format,
    name,
    nameEdited,
    source,
    target,
    original,
    translation,
  } = draft;
  const change = (values: Partial<ImportDraft>) => setDraft((old) => ({ ...old, ...values }));
  const project = projects?.find((p) => p.id === projectId) || initialProject;
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const uploading = useRef(false);
  useLayoutEffect(() => {
    if (name || source || target || original || translation) drafts.set(key, draft);
    else drafts.delete(key);
  }, [draft, drafts, key, name, source, target, original, translation]);
  useLayoutEffect(() => {
    const canLeave = async () => !uploading.current;
    guard.current = canLeave;
    return () => {
      if (guard.current === canLeave) guard.current = null;
    };
  }, [guard]);
  const fileFormat = (file: File) => {
    const ext = file.name.split(".").pop()?.toLowerCase();
    return ext === "markdown" ? "md" : ext;
  };
  function pickOriginal(file: File | null) {
    if (!file) {
      change({ original: null });
      return;
    }
    const f = fileFormat(file);
    if (f !== "txt" && f !== "md" && f !== "docx") {
      setIssue("Escolhe um ficheiro TXT, Markdown ou DOCX.");
      return;
    }
    setIssue("");
    change({
      format: f,
      original: file,
      name: nameEdited ? name : file.name.replace(/\.[^.]+$/, ""),
    });
  }
  const upload = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (uploading.current) return;
    setIssue("");
    if (!original && (!source.trim() || format === "docx")) {
      setIssue("Adiciona o original para continuar.");
      return;
    }
    if (
      mode === "review" &&
      ((!translation && (!target.trim() || format === "docx")) ||
        (translation && fileFormat(translation) !== format))
    ) {
      setIssue("Adiciona uma tradução no mesmo formato do original.");
      return;
    }
    const data = new FormData();
    data.set(
      "name",
      name.trim() || source.trim().split(/\r?\n/)[0]?.slice(0, 75) || "Novo documento",
    );
    data.set("mode", mode);
    data.set("format", format);
    data.set("start", String(whole));
    if (whole && mode === "translation" && draft.pipeline) {
      data.set("pipeline", "true");
      data.set("review_model", draft.reviewModel ?? project.review_model ?? "");
      if (draft.reviewThinking && draft.reviewThinking !== "default")
        data.set("review_thinking", String(draft.reviewThinking === "on"));
      if (draft.sample) data.set("sample", "true");
    }
    if (whole && thinking !== "default") data.set("enable_thinking", String(thinking === "on"));
    if (original) data.set("source_file", original);
    else data.set("source_text", source);
    if (mode === "review") {
      if (translation) data.set("target_file", translation);
      else data.set("target_text", target);
    }
    uploading.current = true;
    setBusy(true);
    try {
      const created = await request<{ id: string }>(
        "/api/projects/" + project.id + "/documents",
        "POST",
        data,
      );
      drafts.delete(key);
      uploading.current = false;
      navigate(project.id, created.id, mode === "review" ? "reviews" : "translations");
    } catch (err) {
      setIssue((err as Error).message);
    } finally {
      uploading.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      <header className="page-head">
        <div>
          {initialMode ? (
            <RouteLink
              className="crumb"
              navigate={navigate}
              page={mode === "review" ? "reviews" : "translations"}
            >
              {mode === "review" ? "Revisão" : "Tradução"}
            </RouteLink>
          ) : (
            <RouteLink className="crumb" navigate={navigate} project={project.id}>
              {project.name}
            </RouteLink>
          )}
          <h1>
            {initialMode
              ? mode === "review"
                ? "Nova revisão"
                : "Nova tradução"
              : "Novo documento"}
          </h1>
        </div>
      </header>
      <form className="intake stack" onSubmit={upload}>
        {projects && (
          <label>
            Projeto
            <select value={project.id} onChange={(e) => change({ projectId: e.target.value })}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!initialMode && (
          <fieldset className="mode-choice">
            <legend className="sr-only">Tipo de trabalho</legend>
            {(
              [
                ["translation", "Traduzir um original"],
                ["review", "Rever uma tradução existente"],
              ] as const
            ).map(([v, title]) => (
              <label key={v}>
                <input
                  type="radio"
                  name="mode"
                  checked={mode === v}
                  onChange={() => change({ mode: v })}
                />
                {title}
              </label>
            ))}
          </fieldset>
        )}
        <UploadField
          label="Original"
          file={original}
          text={source}
          format={format}
          onFile={pickOriginal}
          onText={(source) => change({ source })}
        />
        {!original && (
          <label>
            Formato do original
            <select value={format} onChange={(e) => change({ format: e.target.value as Format })}>
              <option value="txt">TXT</option>
              <option value="md">Markdown</option>
              <option value="docx">DOCX</option>
            </select>
          </label>
        )}
        {mode === "review" && (
          <>
            <UploadField
              label="Tradução existente"
              file={translation}
              text={target}
              format={format}
              onFile={(translation) => change({ translation })}
              onText={(target) => change({ target })}
            />
            <p className="muted">
              O original e a tradução devem ter os parágrafos e as tabelas na mesma ordem.
            </p>
          </>
        )}
        <label>
          Nome do documento
          <input
            value={name}
            onChange={(e) => {
              change({ name: e.target.value, nameEdited: !!e.target.value });
            }}
          />
        </label>
        <div className="language-pair">
          <span>
            <small>Origem</small>
            {language(project.source_lang)}
          </span>
          <Icon name="arrow" />
          <span>
            <small>Destino</small>
            {language(project.target_lang)}
          </span>
        </div>
        {issue && (
          <p className="error-text" role="alert">
            {issue}
          </p>
        )}
        <details>
          <summary>
            Perfil · {profileKinds[project.kind]} · {project.source_lang} → {project.target_lang}
          </summary>
          <p>Público · {project.audience || "Geral"}</p>
          <p>Tom · {project.tone || "Natural"}</p>
          <p>Tratamento · {project.address || "Conforme o original"}</p>
          <p>Ortografia · {project.spelling || language(project.target_lang)}</p>
          <p>Instruções · {project.context || "Sem instruções adicionais"}</p>
        </details>
        <fieldset className="intake-task">
          <legend>Depois de importar</legend>
          <label>
            <input
              type="radio"
              name="scope"
              checked={!whole}
              onChange={() => change({ whole: false })}
            />{" "}
            Escolher secções no editor
          </label>
          <label>
            <input
              type="radio"
              name="scope"
              checked={whole && (!draft.pipeline || mode === "review")}
              onChange={() => change({ whole: true, pipeline: false })}
            />
            {mode === "review" ? "Rever o documento inteiro" : "Traduzir o documento inteiro"}
          </label>
          {mode === "translation" && (
            <label>
              <input
                type="radio"
                name="scope"
                checked={whole && !!draft.pipeline}
                onChange={() => change({ whole: true, pipeline: true })}
              />{" "}
              Traduzir e rever
            </label>
          )}
          {mode === "translation" && whole && draft.pipeline && (
            <PipelineOptions
              model={project.model}
              reviewModel={draft.reviewModel ?? project.review_model ?? ""}
              reviewThinking={draft.reviewThinking || "default"}
              sample={!!draft.sample}
              change={change}
              summary="Documento inteiro · contagem após a importação"
            />
          )}
          {whole && (
            <ThinkingSelect value={thinking} onChange={(thinking) => change({ thinking })} />
          )}
        </fieldset>
        <div className="actions">
          <button className="button primary" disabled={busy}>
            {busy
              ? "A importar…"
              : !whole
                ? "Só importar"
                : mode === "review"
                  ? "Importar e iniciar revisão"
                  : draft.pipeline
                    ? "Importar, traduzir e rever"
                    : "Importar e traduzir"}
          </button>
        </div>
      </form>
    </>
  );
}

export function AlignmentPreview({
  doc,
  reader,
  locked,
  onConfirm,
}: {
  doc: Doc;
  reader: boolean;
  locked: boolean;
  onConfirm: (pairs: number[], pending: boolean) => void;
}) {
  const targets = doc.blocks?.filter((b) => b.meta?.pair_index !== undefined) ?? [];
  const originals =
    doc.blocks?.filter(
      (b) =>
        b.meta?.unmatched === "source" || (b.meta?.pair_index !== undefined && !b.meta.unmatched),
    ) ?? [];
  const [pairs, setPairs] = useState(() => targets.map((b) => b.meta?.pair_index ?? -1));
  const selected = new Set(pairs);
  const complete =
    originals.length === targets.length && !selected.has(-1) && selected.size === targets.length;
  function assign(i: number, source: number) {
    const next = pairs.slice();
    const old = next.indexOf(source);
    if (old >= 0 && source >= 0) next[old] = next[i];
    next[i] = source;
    setPairs(next);
  }
  return (
    <section className="panel stack">
      <h2>Comparar original e tradução</h2>
      <p>
        Confere cada par. Ao trocar os originais, a tradução mantém a ordem do ficheiro importado.
      </p>
      {doc.warnings?.map((warning, i) => (
        <p key={i}>{warning}</p>
      ))}
      {targets.map((target, i) => {
        const source = originals[pairs[i]];
        const different =
          source &&
          (!!source.meta?.heading !== !!target.meta?.target_heading ||
            source.source.match(/\d+/g)?.join() !== target.target.match(/\d+/g)?.join() ||
            Math.max(source.source.length, target.target.length) >
              2 * Math.min(source.source.length, target.target.length) ||
            (doc.format === "docx" && source.meta?.source_path !== target.meta?.path));
        return (
          <article className="stack alignment-pair" key={target.id}>
            <strong>
              Par {i + 1}
              {different ? " · Confere o título, a estrutura, os números ou a extensão" : ""}
            </strong>
            <div className="grid two">
              <p lang={doc.source_lang}>{source?.source || "Sem original associado"}</p>
              <p lang={doc.target_lang}>{target.target}</p>
            </div>
            {!reader && (
              <div className="actions">
                <label>
                  Original para o par {i + 1}
                  <input
                    type="number"
                    min={1}
                    max={originals.length}
                    value={source ? pairs[i] + 1 : ""}
                    placeholder="Lacuna"
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (Number.isInteger(n) && n >= 0 && n <= originals.length) assign(i, n - 1);
                    }}
                  />
                </label>
                {i + 1 < targets.length && (
                  <button
                    className="text-action"
                    disabled={locked || !originals[pairs[i + 1]]}
                    onClick={() => assign(i, pairs[i + 1])}
                  >
                    Trocar com o par seguinte
                  </button>
                )}
                <button
                  className="text-action"
                  disabled={locked || !source}
                  onClick={() => assign(i, -1)}
                >
                  Assinalar lacuna
                </button>
              </div>
            )}
          </article>
        );
      })}
      {originals.map(
        (b, i) =>
          !selected.has(i) && (
            <p key={b.id}>
              Original {i + 1} sem par · {b.source}
            </p>
          ),
      )}
      {!reader && (
        <div className="actions">
          <button className="button" disabled={locked} onClick={() => onConfirm(pairs, true)}>
            Guardar para continuar
          </button>
          <button
            className="button primary"
            disabled={!complete || locked}
            onClick={() => onConfirm(pairs, false)}
          >
            Confirmar pares e limitações
          </button>
        </div>
      )}
    </section>
  );
}
