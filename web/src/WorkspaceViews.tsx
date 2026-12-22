import { DeleteItem } from "./Trash";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { LeaveGuard } from "./Editor";
import { request } from "./api";
import { ProjectSettings } from "./ProjectSettings";
import { PipelineOptions } from "./JobControls";
import { LanguageField, Icon, Meter, Modal, RouteLink, Search } from "./ui";
import {
  docState,
  emptyProgress,
  formatName,
  language,
  positionKey,
  profileKinds,
  readStored,
  type Doc,
  type Navigate,
  type Position,
  type Project,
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
function useListState(field: "query" | "scope" | "status") {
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
    <Modal
      title="Novo projeto"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form className="stack" onSubmit={create}>
        <label>
          Nome do projeto
          <input
            name="name"
            required
            pattern=".*\S.*"
            title="Indica um nome para o projeto."
            autoFocus
          />
        </label>
        <div className="grid two">
          <LanguageField label="Língua de origem" name="source_lang" initial="en" />
          <LanguageField label="Língua de destino" name="target_lang" initial="pt-PT" />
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
          <button type="button" disabled={busy} className="button" onClick={onClose}>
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
  const [query, setQuery] = useListState("query");
  const last = readStored<Position>(positionKey(user.Subject));
  const resume = docs?.find((d) => d.id === last?.doc && projectFor(d));
  function projectFor(d: Doc) {
    return projects.find((p) => p.id === d.project_id);
  }
  const pending = (docs || []).filter((d) => !!d.progress?.suggestions && d.id !== resume?.id);
  const recent = docs
    ?.filter((d) => d.id !== resume?.id && !d.progress?.suggestions && projectFor(d))
    .slice(0, 5);
  const canStart = !projectsOnly && projects.some((p) => p.role !== "reader");
  const matches = projects.filter((p) =>
    p.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <>
      <header className="page-head">
        <h1>{projectsOnly ? "Projetos" : "Área de trabalho"}</h1>
        <div className="actions">
          {canStart && (
            <>
              <RouteLink className="button primary" navigate={navigate} page="new-translation">
                <Icon name="plus" />
                Nova tradução
              </RouteLink>
              <RouteLink className="button" navigate={navigate} page="new-review">
                <Icon name="review" />
                Nova revisão
              </RouteLink>
            </>
          )}
          {user.Owner && (
            <button
              className={canStart ? "button" : "button primary"}
              onClick={() => setCreate(true)}
            >
              <Icon name="plus" /> Novo projeto
            </button>
          )}
        </div>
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
                {!!resume.progress?.suggestions && (
                  <small>{resume.progress.suggestions} por decidir</small>
                )}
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
      {!projectsOnly && !!recent?.length && (
        <section className="home-section">
          <h2>Últimos documentos importados</h2>
          {recent.map((d) => (
            <DocumentRow
              key={d.id}
              doc={d}
              navigate={navigate}
              projectName={projectFor(d)?.name}
              page={d.mode === "review" ? "reviews" : "translations"}
            />
          ))}
        </section>
      )}
      {!docs && !projectsOnly && !!projects.length && (
        <p role="status" className="empty">
          A abrir documentos…
        </p>
      )}
      {(projectsOnly || !projects.length || docs?.length === 0) && (
        <section className="home-section">
          {!projectsOnly && projects.length > 0 && <h2>Projetos</h2>}
          {projectsOnly && !!projects.length && (
            <div className="toolbar">
              <Search label="Pesquisar projetos" value={query} onChange={setQuery} />
            </div>
          )}
          {projectsOnly && !!projects.length && !matches.length && (
            <p className="empty">Nenhum projeto corresponde à pesquisa.</p>
          )}
          {matches.map((p) => {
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
                {projectsOnly && user.Owner && (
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
      )}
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
      d.project_id === project.id &&
      d.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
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
          guard={intake.guard}
          navigate={navigate}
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
    d.mode === "review" ||
    (page !== "translations" &&
      (page === "reviews" || !!p.suggestions || (p.total > 0 && p.translated === p.total)));
  const state =
    d.status !== "ready" || !p.total || p.approved === p.total
      ? docState(d)
      : page === "translations" && p.translated === p.total
        ? "Traduzido"
        : review && p.suggestions
          ? p.suggestions === 1
            ? "1 sugestão"
            : p.suggestions + " sugestões"
          : review && p.translated < p.total
            ? "Tradução parcial"
            : docState(d);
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
        {state}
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
  refresh,
}: Pick<Common, "projects" | "docs" | "navigate" | "user" | "refresh"> & {
  mode: "translation" | "review";
}) {
  const [query, setQuery] = useListState("query");
  const [selectedProject, setScope] = useListState("scope");
  const scope = projects.some((p) => p.id === selectedProject) ? selectedProject : "";
  const [status, setStatus] = useListState("status");
  const [create, setCreate] = useState(false);
  const review = mode === "review",
    page = review ? "reviews" : "translations";
  if (!projects.length)
    return (
      <>
        <header className="page-head">
          <h1>{review ? "Revisão" : "Tradução"}</h1>
          {user.Owner && (
            <button className="button primary" onClick={() => setCreate(true)}>
              <Icon name="plus" />
              Novo projeto
            </button>
          )}
        </header>
        <p className="empty">
          {user.Owner
            ? "Cria um projeto para escolher as línguas e importar o primeiro documento."
            : "Ainda não tens projetos atribuídos."}
        </p>
        {create && (
          <ProjectForm navigate={navigate} onClose={() => setCreate(false)} refresh={refresh} />
        )}
      </>
    );
  const list = (docs || []).filter((d) => {
    const p = d.progress || emptyProgress;
    const inQueue = review
      ? d.mode === "review" || p.suggestions > 0 || p.translated > 0
      : d.mode === "translation";
    const matchesStatus =
      !status ||
      (status === "import" && (d.status === "import_error" || d.status === "needs_confirmation")) ||
      (d.status === "ready" &&
        ((status === "missing" && p.translated < p.total) ||
          (status === "translated" && p.total > 0 && p.translated === p.total) ||
          (status === "pending" && p.translated > p.approved) ||
          (status === "suggestions" && p.suggestions > 0) ||
          (status === "approved" && p.total > 0 && p.approved === p.total)));
    return (
      inQueue &&
      matchesStatus &&
      (!scope || scope === d.project_id) &&
      d.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
    );
  });
  const canImport = projects.some((p) => p.role !== "reader" && (!scope || scope === p.id));
  return (
    <>
      <header className="page-head">
        <h1>{review ? "Revisão" : "Tradução"}</h1>
        {canImport && (
          <RouteLink
            className="button primary"
            navigate={navigate}
            project={scope || undefined}
            page={review ? "new-review" : "new-translation"}
          >
            <Icon name="plus" />
            {review ? "Nova revisão" : "Nova tradução"}
          </RouteLink>
        )}
      </header>
      {review && canImport && (
        <p className="queue-info">
          Abre um documento para rever a tradução ou usa <strong>Nova revisão</strong> para importar
          o original e uma tradução existente.
        </p>
      )}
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
        <label>
          Estado
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Todos os estados</option>
            {review ? (
              <>
                <option value="suggestions">Com sugestões</option>
                <option value="pending">Por aprovar</option>
                <option value="approved">Aprovados</option>
              </>
            ) : (
              <>
                <option value="missing">Por traduzir</option>
                <option value="translated">Traduzidos</option>
              </>
            )}
            <option value="import">Importação por resolver</option>
          </select>
        </label>
        {(scope || query || status) && (
          <button
            className="text-action"
            onClick={() => {
              setScope("");
              setStatus("");
              setQuery("");
            }}
          >
            Limpar filtros
          </button>
        )}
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
              : query || scope || status
                ? "Nenhum documento corresponde à pesquisa."
                : review
                  ? "Ainda não há traduções para rever."
                  : "Ainda não há documentos para traduzir."}
          </p>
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
  selected,
}: Pick<Common, "projects" | "navigate"> & {
  selected?: string;
  mode: "translation" | "review";
  intake: Intake;
}) {
  const writable = projects.filter((p) => p.role !== "reader");
  if (!writable.length || (selected && !writable.some((p) => p.id === selected)))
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
      key={selected}
      project={writable.find((p) => p.id === selected) || writable[0]}
      selected={selected}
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
  whole: boolean;
  pipeline?: boolean;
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
  selected,
  navigate,
  intake: { drafts, guard },
}: {
  project: Project;
  projects?: Project[];
  initialMode?: "translation" | "review";
  selected?: string;
  navigate: Navigate;
  intake: Intake;
}) {
  const key = initialMode ? initialMode + ":" + (selected || "") : initialProject.id;
  const [draft, setDraft] = useState<ImportDraft>(
    () =>
      drafts.get(key) ?? {
        mode: initialMode || "translation",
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
  const needsProject = !!projects && project.id !== projectId;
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
      setIssue("");
      change({
        original: null,
        format: format === "docx" ? "txt" : format,
        name: nameEdited ? name : "",
      });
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
  const documentName = (
    <label>
      Nome do documento (opcional)
      <input
        placeholder={original?.name || "Usar a primeira linha"}
        value={name}
        onChange={(e) => {
          change({ name: e.target.value, nameEdited: !!e.target.value });
        }}
      />
    </label>
  );
  const upload = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (uploading.current || needsProject) return;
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
      name.trim() ||
        original?.name.replace(/\.[^.]+$/, "") ||
        source.trim().split(/\r?\n/)[0]?.slice(0, 75) ||
        "Novo documento",
    );
    data.set("mode", mode);
    data.set("format", format);
    data.set("start", String(whole));
    if (whole && mode === "translation" && draft.pipeline) {
      data.set("pipeline", "true");
      if (draft.sample) data.set("sample", "true");
    }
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
            <select
              required
              value={needsProject ? "" : project.id}
              onChange={(e) => change({ projectId: e.target.value })}
            >
              {needsProject && (
                <option value="" disabled>
                  Projeto indisponível. Escolhe outro projeto.
                </option>
              )}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!needsProject && (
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
            <span>
              <small>Perfil</small>
              {profileKinds[project.kind]}
            </span>
          </div>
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
        {original && documentName}
        {!original && (
          <div className="grid two intake-fields">
            <label>
              Formato do texto
              <select value={format} onChange={(e) => change({ format: e.target.value as Format })}>
                <option value="txt">TXT</option>
                <option value="md">Markdown</option>
              </select>
            </label>
            {documentName}
          </div>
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
        {issue && (
          <p className="error-text" role="alert">
            {issue}
          </p>
        )}
        {!needsProject &&
          (project.audience ||
            project.tone ||
            project.address ||
            project.spelling ||
            project.context) && (
            <details>
              <summary>Instruções do projeto</summary>
              {project.audience && <p>Público · {project.audience}</p>}
              {project.tone && <p>Tom · {project.tone}</p>}
              {project.address && <p>Tratamento · {project.address}</p>}
              {project.spelling && <p>Ortografia · {project.spelling}</p>}
              {project.context && <p>{project.context}</p>}
            </details>
          )}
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
              sample={!!draft.sample}
              change={(sample) => change({ sample })}
              summary="Documento inteiro · contagem após a importação"
            />
          )}
        </fieldset>
        <div className="actions">
          <button className="button primary" disabled={busy || needsProject}>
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
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => {
              if (initialMode)
                navigate(undefined, undefined, mode === "review" ? "reviews" : "translations");
              else navigate(project.id);
            }}
          >
            Voltar
          </button>
          {(original || source || translation || target || name) && (
            <button
              type="button"
              className="text-action"
              disabled={busy}
              onClick={() => {
                if (!window.confirm("Limpar os ficheiros e o texto desta importação?")) return;
                setIssue("");
                change({
                  name: "",
                  nameEdited: false,
                  source: "",
                  target: "",
                  format: "txt",
                  original: null,
                  translation: null,
                });
              }}
            >
              Limpar formulário
            </button>
          )}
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
