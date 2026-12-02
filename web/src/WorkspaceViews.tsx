import { useState, type FormEvent } from "react";
import { request } from "./api";
import { ProjectSettings } from "./ProjectSettings";
import { Icon, Meter, Modal, Search } from "./ui";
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
            <input name="source_lang" defaultValue="en" required />
          </label>
          <label>
            Língua de destino
            <input name="target_lang" defaultValue="pt-PT" required />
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
              onClick={() => navigate(resume.project_id, resume.id)}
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
            <button key={p.id} className="list-link" onClick={() => navigate(p.id)}>
              <Icon name="folder" />
              <strong>{p.name}</strong>
              <span>
                {language(p.source_lang)} → {language(p.target_lang)}
              </span>
              <span>{n === undefined ? "" : n === 1 ? "1 documento" : n + " documentos"}</span>
              <Icon name="chevron" />
            </button>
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
}: Omit<Common, "projects"> & { project: Project; page: string | null }) {
  const [query, setQuery] = useState("");
  const list = (docs || []).filter(
    (d) =>
      d.project_id === project.id && d.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  if (page === "new-document" && project.role !== "reader")
    return <ImportDocument project={project} navigate={navigate} setError={setError} />;
  const tabs = [
    ["", "Documentos"],
    ["project-resources", "Recursos do projeto"],
    ["settings", "Definições e acessos"],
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
        {project.role !== "reader" && (
          <button
            className="button primary"
            onClick={() => navigate(project.id, undefined, "new-document")}
          >
            <Icon name="plus" />
            Novo documento
          </button>
        )}
      </header>
      <nav className="tabs" aria-label="Áreas do projeto">
        {tabs.map(([id, n]) => (
          <button
            key={id}
            aria-current={(page || "") === id ? "page" : undefined}
            onClick={() => navigate(project.id, undefined, id || undefined)}
          >
            {n}
          </button>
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
            {list.map((d) => {
              const p = d.progress || emptyProgress;
              const review = d.mode === "review" || p.translated === p.total || !!p.suggestions;
              const value = review ? p.approved : p.translated;
              return (
                <button key={d.id} className="doc-row" onClick={() => navigate(project.id, d.id)}>
                  <span className="doc-title">
                    <Icon name="file" />
                    <span>
                      <strong>{d.name}</strong>
                      <small>{formatName(d.format)}</small>
                    </span>
                  </span>
                  <span className="state">
                    <Icon
                      name={
                        p.total > 0 && p.approved === p.total ? "check" : review ? "review" : "edit"
                      }
                    />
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
                </button>
              );
            })}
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
type Format = "txt" | "md" | "docx";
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
          {file?.name || "Selecionar ficheiro"}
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
  project,
  navigate,
  setError,
}: {
  project: Project;
  navigate: Navigate;
  setError: ErrorHandler;
}) {
  const [mode, setMode] = useState<"translation" | "review">("translation");
  const [format, setFormat] = useState<Format>("txt");
  const [name, setName] = useState("");
  const [nameEdited, setNameEdited] = useState(false);
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const [original, setOriginal] = useState<File | null>(null);
  const [translation, setTranslation] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const fileFormat = (file: File) => {
    const ext = file.name.split(".").pop()?.toLowerCase();
    return ext === "markdown" ? "md" : ext;
  };
  function pickOriginal(file: File | null) {
    if (!file) {
      setOriginal(null);
      return;
    }
    const f = fileFormat(file);
    if (f !== "txt" && f !== "md" && f !== "docx") {
      setIssue("Escolhe um ficheiro TXT, Markdown ou DOCX.");
      return;
    }
    setIssue("");
    setFormat(f);
    setOriginal(file);
    if (!nameEdited) setName(file.name.replace(/\.[^.]+$/, ""));
  }
  const upload = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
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
    data.set(
      "start",
      ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "only"
        ? "false"
        : "true",
    );
    if (original) data.set("source_file", original);
    else data.set("source_text", source);
    if (mode === "review") {
      if (translation) data.set("target_file", translation);
      else data.set("target_text", target);
    }
    setBusy(true);
    try {
      const created = await request<{ id: string }>(
        "/api/projects/" + project.id + "/documents",
        "POST",
        data,
      );
      navigate(project.id, created.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <header className="page-head">
        <div>
          <button className="crumb" onClick={() => navigate(project.id)}>
            Projetos / {project.name}
          </button>
          <h1>Novo documento</h1>
        </div>
      </header>
      <form className="intake stack" onSubmit={upload}>
        <fieldset className="mode-choice">
          <legend className="sr-only">Tipo de trabalho</legend>
          {(
            [
              ["translation", "Traduzir um original"],
              ["review", "Rever uma tradução existente"],
            ] as const
          ).map(([v, title]) => (
            <label key={v}>
              <input type="radio" name="mode" checked={mode === v} onChange={() => setMode(v)} />
              {title}
            </label>
          ))}
        </fieldset>
        <UploadField
          label="Original"
          file={original}
          text={source}
          format={format}
          onFile={pickOriginal}
          onText={setSource}
        />
        {!original && (
          <label>
            Formato do original
            <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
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
              onFile={setTranslation}
              onText={setTarget}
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
              setName(e.target.value);
              setNameEdited(!!e.target.value);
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
        <div className="actions">
          <button value="start" className="button primary" disabled={busy}>
            {busy
              ? "A importar…"
              : mode === "review"
                ? "Importar e iniciar revisão"
                : "Importar e traduzir"}
          </button>
          <button value="only" className="button" disabled={busy}>
            Só importar
          </button>
        </div>
      </form>
    </>
  );
}
