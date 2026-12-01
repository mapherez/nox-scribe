import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { request } from "./api";
import "./style.css";

type User = { Subject: string; Email: string; Name: string; Owner: boolean; RenewLogin: boolean };
type Project = {
  id: string;
  name: string;
  kind: string;
  context: string;
  tone: string;
  audience: string;
  source_lang: string;
  target_lang: string;
  model: string;
  role: string;
};
type QA = { type: string; message: string; dismissed?: boolean; reason?: string };
type Block = {
  id: string;
  source: string;
  target: string;
  status: string;
  suggestion?: { category: string; severity: string; explanation: string; proposed: string } | null;
  qa?: QA[];
  memory?: { id: string; target: string; name: string; origin_document: string }[];
  meta?: Record<string, unknown>;
};
type Document = {
  id: string;
  project_id: string;
  name: string;
  format: string;
  mode: string;
  status: string;
  blocks?: Block[];
  warnings?: string[];
};
type Job = {
  id: string;
  kind: string;
  status: string;
  progress: number;
  total: number;
  error: string;
  model: string;
};
type Named = { id: string; name: string };

function useLocation() {
  const [location, setLocation] = useState(() => new URLSearchParams(window.location.search));
  function navigate(project?: string, document?: string, page?: string) {
    const next = new URLSearchParams();
    if (project) next.set("project", project);
    if (document) next.set("document", document);
    if (page) next.set("page", page);
    history.pushState({}, "", "/" + (next.toString() ? "?" + next : ""));
    setLocation(next);
  }
  useEffect(() => {
    const cb = () => setLocation(new URLSearchParams(window.location.search));
    window.addEventListener("popstate", cb);
    return () => window.removeEventListener("popstate", cb);
  }, []);
  return {
    projectId: location.get("project"),
    documentId: location.get("document"),
    page: location.get("page"),
    navigate,
  };
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const { projectId, documentId, page, navigate } = useLocation();
  const refreshProjects = () =>
    request<Project[]>("/api/projects")
      .then(setProjects)
      .catch((e) => setError(e.message));
  useEffect(() => {
    request<User>("/api/me")
      .then((u) => {
        if (u.RenewLogin) {
          window.location.href =
            "/auth/nox/start?return_to=" +
            encodeURIComponent(window.location.pathname + window.location.search);
          return;
        }
        setUser(u);
        void refreshProjects();
      })
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);
  if (loading)
    return (
      <div className="center">
        <div className="brand">
          nox<span>·</span>scribe
        </div>
        <p>A abrir...</p>
      </div>
    );
  if (!user)
    return (
      <div className="center">
        <div className="brand">
          nox<span>·</span>scribe
        </div>
        <h1>Tradução cuidada, no teu Mac.</h1>
        <p>Projetos, terminologia e revisão com modelos locais.</p>
        <a className="button primary" href="/auth/nox/start">
          Entrar com NoX Login
        </a>
      </div>
    );
  const selected = projects.find((p) => p.id === projectId);
  return (
    <div className="app">
      <aside className="sidebar">
        <button className="brand brand-button" onClick={() => navigate()}>
          nox<span>·</span>scribe
        </button>
        <div className="side-label">ESPAÇO DE TRABALHO</div>
        <button className={!projectId && !page ? "nav active" : "nav"} onClick={() => navigate()}>
          Projetos
        </button>
        <button
          className={page === "resources" ? "nav active" : "nav"}
          onClick={() => navigate(undefined, undefined, "resources")}
        >
          Glossários e memórias
        </button>
        <div className="side-label">PROJETOS</div>
        {projects.map((p) => (
          <button
            key={p.id}
            className={projectId === p.id ? "nav active" : "nav"}
            onClick={() => navigate(p.id)}
          >
            {p.name}
          </button>
        ))}
        <div className="side-bottom">
          <span>{user.Email}</span>
          <button
            onClick={async () => {
              try {
                await request("/api/logout", "POST");
                location.reload();
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Sair
          </button>
        </div>
      </aside>
      <main className="main">
        {error && (
          <div className="alert error" onClick={() => setError("")}>
            {error} <span>×</span>
          </div>
        )}
        {page === "resources" ? (
          <Resources setError={setError} />
        ) : documentId && selected ? (
          <DocumentView
            project={selected}
            id={documentId}
            navigate={navigate}
            setError={setError}
          />
        ) : selected ? (
          <ProjectView
            project={selected}
            user={user}
            navigate={navigate}
            refreshProjects={refreshProjects}
            setError={setError}
          />
        ) : (
          <Dashboard
            projects={projects}
            user={user}
            navigate={navigate}
            refresh={refreshProjects}
            setError={setError}
          />
        )}
      </main>
    </div>
  );
}

function Dashboard({
  projects,
  user,
  navigate,
  refresh,
  setError,
}: {
  projects: Project[];
  user: User;
  navigate: (p?: string) => void;
  refresh: () => Promise<void>;
  setError: (s: string) => void;
}) {
  const [form, setForm] = useState({
    name: "",
    kind: "general",
    context: "",
    tone: "",
    audience: "",
    source_lang: "en",
    target_lang: "pt-PT",
    model: "",
  });
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const p = await request<Project>("/api/projects", "POST", form);
      await refresh();
      navigate(p.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <>
      <header className="page-head">
        <div>
          <div className="eyebrow">NOX SCRIBE</div>
          <h1>Projetos</h1>
          <p>Tradução e revisão com controlo sobre cada decisão.</p>
        </div>
      </header>
      <div className="grid two">
        <section className="panel">
          <h2>Os teus projetos</h2>
          {projects.length ? (
            projects.map((p) => (
              <button className="project-card" key={p.id} onClick={() => navigate(p.id)}>
                <strong>{p.name}</strong>
                <span>
                  {p.source_lang} → {p.target_lang} · {p.kind}
                </span>
              </button>
            ))
          ) : (
            <p className="muted">Ainda não há projetos.</p>
          )}
        </section>
        {user.Owner && (
          <section className="panel">
            <h2>Novo projeto</h2>
            <form onSubmit={create} className="stack">
              <label>
                Nome
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </label>
              <div className="grid two compact">
                <label>
                  Origem
                  <input
                    required
                    value={form.source_lang}
                    onChange={(e) => setForm({ ...form, source_lang: e.target.value })}
                  />
                </label>
                <label>
                  Destino
                  <input
                    required
                    value={form.target_lang}
                    onChange={(e) => setForm({ ...form, target_lang: e.target.value })}
                  />
                </label>
              </div>
              <label>
                Tipo
                <select
                  value={form.kind}
                  onChange={(e) => setForm({ ...form, kind: e.target.value })}
                >
                  <option value="general">Geral</option>
                  <option value="literary">Literária</option>
                  <option value="marketing">Marketing</option>
                  <option value="scientific">Científica</option>
                  <option value="technical">Técnica</option>
                </select>
              </label>
              <button className="button primary">Criar projeto</button>
            </form>
          </section>
        )}
      </div>
    </>
  );
}

function ProjectView({
  project,
  user,
  navigate,
  refreshProjects,
  setError,
}: {
  project: Project;
  user: User;
  navigate: (p?: string, d?: string) => void;
  refreshProjects: () => void;
  setError: (s: string) => void;
}) {
  const [documents, setDocuments] = useState<Document[]>([]);
  const [form, setForm] = useState(project);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [mode, setMode] = useState<"translation" | "review">("translation");
  const [format, setFormat] = useState("txt");
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [targetFile, setTargetFile] = useState<File | null>(null);
  const [members, setMembers] = useState<{ email: string; role: string }[]>([]);
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState("editor");
  const [glossaries, setGlossaries] = useState<Named[]>([]);
  const [memories, setMemories] = useState<Named[]>([]);
  const [attached, setAttached] = useState<{ glossaries: string[]; memories: string[] }>({
    glossaries: [],
    memories: [],
  });
  const [projectEntries, setProjectEntries] = useState<
    { id: string; source: string; target: string }[]
  >([]);
  const [promoteTo, setPromoteTo] = useState("");
  const [projectSearch, setProjectSearch] = useState("");
  const refresh = () => {
    request<Document[]>(`/api/projects/${project.id}/documents`)
      .then(setDocuments)
      .catch((e) => setError(e.message));
    request<{ email: string; role: string }[]>(`/api/projects/${project.id}/members`)
      .then(setMembers)
      .catch(() => {});
    request<{ glossaries: string[]; memories: string[] }>(`/api/projects/${project.id}/resources`)
      .then(setAttached)
      .catch(() => {});
    if (user.Owner)
      request<typeof projectEntries>(
        `/api/memories/project-${project.id}/entries?q=${encodeURIComponent(projectSearch)}`,
      )
        .then(setProjectEntries)
        .catch(() => {});
  };
  useEffect(() => {
    setForm(project);
    refresh();
    request<Named[]>("/api/glossaries")
      .then(setGlossaries)
      .catch((e) => setError(e.message));
    request<Named[]>("/api/memories")
      .then(setMemories)
      .catch((e) => setError(e.message));
    request<string[]>("/api/models")
      .then(setAvailableModels)
      .catch(() => {});
  }, [project.id]);
  useEffect(() => {
    const timer = setInterval(refresh, 4000);
    return () => clearInterval(timer);
  }, [project.id, projectSearch]);
  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await request(`/api/projects/${project.id}`, "PATCH", form);
      refreshProjects();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const upload = async (e: React.FormEvent) => {
    e.preventDefault();
    const data = new FormData();
    data.set("name", name || "Novo documento");
    data.set("mode", mode);
    data.set("format", format);
    if (sourceFile) data.set("source_file", sourceFile);
    else data.set("source_text", source);
    if (mode === "review") {
      if (targetFile) data.set("target_file", targetFile);
      else data.set("target_text", target);
    }
    try {
      const created = await request<{ id: string }>(
        `/api/projects/${project.id}/documents`,
        "POST",
        data,
      );
      refresh();
      navigate(project.id, created.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const addMember = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await request(
        `/api/projects/${project.id}/members/${encodeURIComponent(memberEmail)}`,
        "PUT",
        { role: memberRole },
      );
      setMemberEmail("");
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const toggle = async (kind: "glossaries" | "memories", id: string) => {
    const joined = attached[kind].includes(id);
    try {
      await request(`/api/projects/${project.id}/${kind}/${id}`, joined ? "DELETE" : "PUT");
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <>
      <header className="page-head">
        <div>
          <button className="back" onClick={() => navigate()}>
            ← Projetos
          </button>
          <div className="eyebrow">
            {project.source_lang} → {project.target_lang} · {project.kind}
          </div>
          <h1>{project.name}</h1>
        </div>
      </header>
      <div className="grid two">
        <section className="panel">
          <h2>Documentos</h2>
          {documents.length ? (
            documents.map((d) => (
              <button
                className="project-card"
                key={d.id}
                onClick={() => navigate(project.id, d.id)}
              >
                <strong>{d.name}</strong>
                <span>
                  {d.mode === "translation" ? "Tradução" : "Revisão"} · {d.format.toUpperCase()} ·{" "}
                  {d.status}
                </span>
              </button>
            ))
          ) : (
            <p className="muted">Cria um documento para começar.</p>
          )}
        </section>
        {project.role !== "reader" && (
          <section className="panel">
            <h2>Novo documento</h2>
            <form className="stack" onSubmit={upload}>
              <div className="segmented">
                <button
                  type="button"
                  className={mode === "translation" ? "chosen" : ""}
                  onClick={() => setMode("translation")}
                >
                  Traduzir
                </button>
                <button
                  type="button"
                  className={mode === "review" ? "chosen" : ""}
                  onClick={() => setMode("review")}
                >
                  Rever
                </button>
              </div>
              <label>
                Nome
                <input value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                Formato
                <select
                  value={format}
                  onChange={(e) => {
                    setFormat(e.target.value);
                    setSourceFile(null);
                    setTargetFile(null);
                  }}
                >
                  <option value="txt">TXT</option>
                  <option value="md">Markdown</option>
                  <option value="docx">DOCX</option>
                </select>
              </label>
              <label>
                Original
                <textarea
                  rows={5}
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  placeholder="Cola aqui o texto original"
                  disabled={!!sourceFile}
                />
              </label>
              <label>
                Ou ficheiro original
                <input
                  type="file"
                  accept={format === "docx" ? ".docx" : format === "md" ? ".md" : ".txt"}
                  onChange={(e) => setSourceFile(e.target.files?.[0] || null)}
                />
              </label>
              {mode === "review" && (
                <>
                  <label>
                    Tradução
                    <textarea
                      rows={5}
                      value={target}
                      onChange={(e) => setTarget(e.target.value)}
                      placeholder="Cola aqui a tradução"
                      disabled={!!targetFile}
                    />
                  </label>
                  <label>
                    Ou ficheiro traduzido
                    <input
                      type="file"
                      accept={format === "docx" ? ".docx" : format === "md" ? ".md" : ".txt"}
                      onChange={(e) => setTargetFile(e.target.files?.[0] || null)}
                    />
                  </label>
                </>
              )}
              <button className="button primary">Importar</button>
            </form>
          </section>
        )}
      </div>
      <div className="grid two below">
        <section className="panel">
          <h2>Perfil de tradução</h2>
          <form className="stack" onSubmit={saveProfile}>
            <label>
              Nome
              <input
                disabled={!user.Owner}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label>
              Tipo
              <select
                disabled={!user.Owner}
                value={form.kind}
                onChange={(e) => setForm({ ...form, kind: e.target.value })}
              >
                <option value="general">Geral</option>
                <option value="literary">Literária</option>
                <option value="marketing">Marketing</option>
                <option value="scientific">Científica</option>
                <option value="technical">Técnica</option>
              </select>
            </label>
            <div className="grid two compact">
              <label>
                Origem
                <input
                  disabled={!user.Owner}
                  value={form.source_lang}
                  onChange={(e) => setForm({ ...form, source_lang: e.target.value })}
                />
              </label>
              <label>
                Destino
                <input
                  disabled={!user.Owner}
                  value={form.target_lang}
                  onChange={(e) => setForm({ ...form, target_lang: e.target.value })}
                />
              </label>
            </div>
            <label>
              Contexto
              <textarea
                disabled={!user.Owner}
                value={form.context}
                onChange={(e) => setForm({ ...form, context: e.target.value })}
              />
            </label>
            <label>
              Tom
              <input
                disabled={!user.Owner}
                value={form.tone}
                onChange={(e) => setForm({ ...form, tone: e.target.value })}
              />
            </label>
            <label>
              Público
              <input
                disabled={!user.Owner}
                value={form.audience}
                onChange={(e) => setForm({ ...form, audience: e.target.value })}
              />
            </label>
            <label>
              Modelo (opcional)
              <input
                disabled={!user.Owner}
                value={form.model}
                onChange={(e) => setForm({ ...form, model: e.target.value })}
                placeholder="ID no oMLX"
                list="project-models"
              />
              <datalist id="project-models">
                {availableModels.map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
            </label>
            {user.Owner && <button className="button">Guardar perfil</button>}
          </form>
        </section>
        <section className="panel">
          <h2>Recursos e acesso</h2>
          <h3>Glossários</h3>
          {glossaries.map((g) => (
            <label className="check" key={g.id}>
              <input
                type="checkbox"
                disabled={!user.Owner}
                checked={attached.glossaries.includes(g.id)}
                onChange={() => toggle("glossaries", g.id)}
              />
              {g.name}
            </label>
          ))}
          <h3>Memórias</h3>
          {memories.map((m) => (
            <label className="check" key={m.id}>
              <input
                type="checkbox"
                disabled={!user.Owner}
                checked={attached.memories.includes(m.id)}
                onChange={() => toggle("memories", m.id)}
              />
              {m.name}
            </label>
          ))}
          <p className="muted">A memória deste projeto é sempre utilizada.</p>
          {user.Owner && projectEntries.length > 0 && (
            <>
              <h3>Promover traduções aprovadas</h3>
              <input
                placeholder="Pesquisar no projeto"
                value={projectSearch}
                onChange={(e) => setProjectSearch(e.target.value)}
              />
              <select value={promoteTo} onChange={(e) => setPromoteTo(e.target.value)}>
                <option value="">Escolhe uma memória partilhada</option>
                {memories.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              {projectEntries.slice(0, 20).map((entry) => (
                <div className="entry" key={entry.id}>
                  <strong>{entry.source}</strong>
                  <span>{entry.target}</span>
                  <button
                    disabled={!promoteTo}
                    onClick={async () => {
                      try {
                        await request(`/api/memories/${promoteTo}/entries`, "POST", {
                          entry_id: entry.id,
                        });
                      } catch (e) {
                        setError((e as Error).message);
                      }
                    }}
                  >
                    Promover
                  </button>
                </div>
              ))}
            </>
          )}
          <h3>Colaboradores</h3>
          {members.map((m) => (
            <div className="member" key={m.email}>
              <span>
                {m.email} · {m.role}
              </span>
              {user.Owner && (
                <button
                  onClick={async () => {
                    await request(
                      `/api/projects/${project.id}/members/${encodeURIComponent(m.email)}`,
                      "DELETE",
                    );
                    refresh();
                  }}
                >
                  Remover
                </button>
              )}
            </div>
          ))}
          {user.Owner && (
            <form className="stack" onSubmit={addMember}>
              <input
                type="email"
                required
                placeholder="email@exemplo.com"
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
              />
              <select value={memberRole} onChange={(e) => setMemberRole(e.target.value)}>
                <option value="editor">Editor</option>
                <option value="reader">Leitor</option>
              </select>
              <button className="button">Atribuir projeto</button>
              <p className="muted">A conta tem primeiro de ser autorizada no nox-auth.</p>
            </form>
          )}
        </section>
      </div>
    </>
  );
}

function DocumentView({
  project,
  id,
  navigate,
  setError,
}: {
  project: Project;
  id: string;
  navigate: (p?: string, d?: string) => void;
  setError: (s: string) => void;
}) {
  const [document, setDocument] = useState<Document | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [exports, setExports] = useState<{ id: string; format: string; created: number }[]>([]);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [format, setFormat] = useState("docx");
  const [model, setModel] = useState("");
  const [history, setHistory] = useState<
    { block_id: string; action: string; before: string; after: string; created: number }[]
  >([]);
  const [showHistory, setShowHistory] = useState(false);
  const dirty = useRef(new Set<string>());
  const refresh = () => {
    request<Document>(`/api/documents/${id}`)
      .then((d) => {
        setDocument(d);
        setDrafts((old) => {
          const next = { ...old };
          d.blocks?.forEach((b) => {
            if (!dirty.current.has(b.id)) next[b.id] = b.target;
          });
          return next;
        });
      })
      .catch((e) => setError(e.message));
    request<Job[]>(`/api/documents/${id}/jobs`)
      .then(setJobs)
      .catch(() => {});
    request<typeof exports>(`/api/documents/${id}/exports`)
      .then(setExports)
      .catch(() => {});
  };
  useEffect(() => {
    setDocument(null);
    setDrafts({});
    dirty.current.clear();
    refresh();
    request<string[]>("/api/models")
      .then(setAvailableModels)
      .catch(() => {});
  }, [id]);
  useEffect(() => {
    const timer = setInterval(refresh, 2500);
    return () => clearInterval(timer);
  }, [id]);
  const action = async (
    blockId: string,
    kind: string,
    target: string,
    extra: Record<string, unknown> = {},
  ) => {
    try {
      await request(`/api/documents/${id}/blocks/${blockId}`, "PATCH", {
        action: kind,
        target,
        ...extra,
      });
      dirty.current.delete(blockId);
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const start = async (kind: string) => {
    try {
      await request(`/api/documents/${id}/jobs`, "POST", { kind, model, format });
      refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  if (!document) return <p>A abrir documento...</p>;
  const active = jobs.find((j) => j.status === "running" || j.status === "queued");
  const failed = jobs.find(
    (job, index) =>
      job.status === "failed" && !jobs.slice(0, index).some((newer) => newer.kind === job.kind),
  );
  return (
    <>
      <header className="page-head">
        <div>
          <button className="back" onClick={() => navigate(project.id)}>
            ← {project.name}
          </button>
          <div className="eyebrow">
            {document.mode === "translation" ? "TRADUÇÃO" : "REVISÃO"} ·{" "}
            {document.format.toUpperCase()}
          </div>
          <h1>{document.name}</h1>
          <p>
            {document.blocks?.length || 0} segmentos · {document.status}
          </p>
        </div>
        <div className="head-actions">
          {document.status === "ready" && project.role !== "reader" && (
            <>
              <input
                className="model-input"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={project.model || "Modelo padrão"}
                list="job-models"
              />
              <datalist id="job-models">
                {availableModels.map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
              <button
                className="button primary"
                onClick={() => start(document.mode === "translation" ? "translate" : "review")}
              >
                {document.mode === "translation" ? "Traduzir" : "Rever"}
              </button>
              {document.mode === "translation" && (
                <button className="button" onClick={() => start("review")}>
                  Rever tradução
                </button>
              )}
            </>
          )}
        </div>
      </header>
      {document.status === "needs_confirmation" && (
        <div className="alert">
          <strong>Partes do DOCX não processadas</strong>
          <ul>
            {document.warnings?.map((warning, i) => (
              <li key={i}>{warning}</li>
            ))}
          </ul>
          <button
            className="button"
            onClick={async () => {
              try {
                await request(`/api/documents/${id}/confirm`, "POST");
                refresh();
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Continuar com estas limitações
          </button>
        </div>
      )}
      {failed && (
        <div className="alert error">
          Falha em {failed.kind}: {failed.error}
        </div>
      )}
      {active && (
        <div className="progress">
          <div>
            <strong>{active.kind}</strong>
            <span>
              {active.progress}/{active.total || "…"}
            </span>
            <button
              onClick={async () => {
                await request(`/api/jobs/${active.id}/cancel`, "POST");
                refresh();
              }}
            >
              Cancelar
            </button>
          </div>
          <div className="bar">
            <span
              style={{ width: `${active.total ? (100 * active.progress) / active.total : 5}%` }}
            />
          </div>
        </div>
      )}
      <div className="document-tools">
        <div>
          <strong>Segmentos</strong>
          <span> Edita, aceita ou rejeita cada proposta.</span>
        </div>
        <div className="export-tools">
          <select value={format} onChange={(e) => setFormat(e.target.value)}>
            <option value="docx">DOCX</option>
            <option value="txt">TXT</option>
            <option value="md">Markdown</option>
          </select>
          <button
            className="button"
            disabled={document.status !== "ready"}
            onClick={() => start("export")}
          >
            Criar exportação
          </button>
          <button
            className="button ghost"
            onClick={async () => {
              if (!showHistory) setHistory(await request(`/api/documents/${id}/history`));
              setShowHistory(!showHistory);
            }}
          >
            Histórico
          </button>
        </div>
      </div>
      {showHistory && (
        <section className="panel history">
          <h2>Alterações</h2>
          {history.length ? (
            history.map((h, i) => (
              <p key={i}>
                <strong>{h.block_id}</strong> · {h.action} ·{" "}
                {new Date(h.created * 1000).toLocaleString("pt-PT")}
              </p>
            ))
          ) : (
            <p className="muted">Ainda não há alterações manuais.</p>
          )}
        </section>
      )}
      {exports.length > 0 && (
        <div className="downloads">
          {exports.map((e) => (
            <a key={e.id} href={`/api/exports/${e.id}`}>
              Descarregar {e.format.toUpperCase()} ·{" "}
              {new Date(e.created * 1000).toLocaleString("pt-PT")}
            </a>
          ))}
        </div>
      )}
      <div className="blocks">
        {document.blocks?.map((b, index) => (
          <section className="block-card" key={b.id}>
            <div className="block-head">
              <span>#{index + 1}</span>
              <span className={"badge " + b.status}>{b.status}</span>
            </div>
            <div className="grid two">
              <div>
                <div className="column-label">ORIGINAL</div>
                <div className="source-text">{b.source}</div>
              </div>
              <div>
                <div className="column-label">
                  {document.mode === "translation" ? "TRADUÇÃO" : "TEXTO REVISTO"}
                </div>
                <textarea
                  rows={Math.max(4, Math.min(14, (drafts[b.id] || "").split("\n").length + 3))}
                  value={drafts[b.id] ?? b.target}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value === b.target) dirty.current.delete(b.id);
                    else dirty.current.add(b.id);
                    setDrafts({ ...drafts, [b.id]: value });
                  }}
                  disabled={project.role === "reader" || b.status === "protected"}
                />
                <div className="block-actions">
                  {project.role !== "reader" && b.status !== "protected" && (
                    <>
                      <button onClick={() => action(b.id, "edit", drafts[b.id] ?? b.target)}>
                        Guardar
                      </button>
                      <button
                        className="primary-text"
                        onClick={() => action(b.id, "approve", drafts[b.id] ?? b.target)}
                      >
                        Aprovar
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
            {b.suggestion && (
              <div className="suggestion">
                <strong>
                  Sugestão · {b.suggestion.category} · {b.suggestion.severity}
                </strong>
                <p>{b.suggestion.explanation}</p>
                <blockquote>{b.suggestion.proposed}</blockquote>
                {project.role !== "reader" && (
                  <div className="row">
                    <button
                      className="button small"
                      onClick={() => action(b.id, "accept_suggestion", b.target)}
                    >
                      Aceitar
                    </button>
                    <button
                      className="button small ghost"
                      onClick={() => action(b.id, "reject_suggestion", b.target)}
                    >
                      Rejeitar
                    </button>
                  </div>
                )}
              </div>
            )}
            {!!b.memory?.length && (
              <div className="memory-hits">
                <strong>Memória de tradução</strong>
                {b.memory.map((m) => (
                  <div key={m.id}>
                    <span>
                      {m.target} <small>· {m.name}</small>
                    </span>
                    {project.role !== "reader" && (
                      <button
                        onClick={() => {
                          setDrafts({ ...drafts, [b.id]: m.target });
                          void action(b.id, "edit", m.target);
                        }}
                      >
                        Usar
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {!!b.qa?.length && (
              <div className="qa">
                {b.qa.map((q, i) => (
                  <div key={i} className={q.dismissed ? "dismissed" : ""}>
                    <span>
                      ⚑ {q.message}
                      {q.dismissed && ` · dispensado: ${q.reason}`}
                    </span>
                    {!q.dismissed && project.role !== "reader" && (
                      <button
                        onClick={() => {
                          const reason = prompt("Porque é que este aviso não se aplica?");
                          if (reason?.trim())
                            void action(b.id, "dismiss_qa", b.target, { qa_index: i, reason });
                        }}
                      >
                        Dispensar
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

function Resources({ setError }: { setError: (s: string) => void }) {
  const [glossaries, setGlossaries] = useState<Named[]>([]);
  const [memories, setMemories] = useState<Named[]>([]);
  const [selected, setSelected] = useState<Named | null>(null);
  const [kind, setKind] = useState<"glossary" | "memory">("glossary");
  const [entries, setEntries] = useState<Record<string, unknown>[]>([]);
  const [memorySearch, setMemorySearch] = useState("");
  const [name, setName] = useState("");
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const [mode, setMode] = useState("translate");
  const [alternatives, setAlternatives] = useState("");
  const refresh = () => {
    request<Named[]>("/api/glossaries")
      .then(setGlossaries)
      .catch((e) => setError(e.message));
    request<Named[]>("/api/memories")
      .then(setMemories)
      .catch((e) => setError(e.message));
  };
  useEffect(refresh, []);
  useEffect(() => {
    if (!selected) return;
    request<Record<string, unknown>[]>(
      kind === "glossary"
        ? `/api/glossaries/${selected.id}/terms`
        : `/api/memories/${selected.id}/entries?q=${encodeURIComponent(memorySearch)}`,
    )
      .then(setEntries)
      .catch((e) => setError(e.message));
  }, [selected, kind, memorySearch]);
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const item = await request<Named>(
        kind === "glossary" ? "/api/glossaries" : "/api/memories",
        "POST",
        { name },
      );
      setName("");
      refresh();
      setSelected(item);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    try {
      await request(`/api/glossaries/${selected.id}/terms`, "POST", {
        source,
        target,
        mode,
        alternatives: alternatives
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
      });
      setSource("");
      setTarget("");
      setAlternatives("");
      setEntries(await request(`/api/glossaries/${selected.id}/terms`));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <>
      <header className="page-head">
        <div>
          <div className="eyebrow">RECURSOS</div>
          <h1>Glossários e memórias</h1>
          <p>Terminologia e traduções aprovadas para reutilizar entre projetos.</p>
        </div>
      </header>
      <div className="grid resource-layout">
        <section className="panel">
          <div className="segmented">
            <button
              className={kind === "glossary" ? "chosen" : ""}
              onClick={() => {
                setKind("glossary");
                setSelected(null);
              }}
            >
              Glossários
            </button>
            <button
              className={kind === "memory" ? "chosen" : ""}
              onClick={() => {
                setKind("memory");
                setSelected(null);
              }}
            >
              Memórias
            </button>
          </div>
          <div className="stack top">
            {(kind === "glossary" ? glossaries : memories).map((x) => (
              <button key={x.id} className="project-card" onClick={() => setSelected(x)}>
                {x.name}
              </button>
            ))}
          </div>
          <form className="stack top" onSubmit={create}>
            <label>
              Novo {kind === "glossary" ? "glossário" : "conjunto de memória"}
              <input required value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <button className="button primary">Criar</button>
          </form>
        </section>
        <section className="panel">
          <h2>{selected?.name || "Seleciona um recurso"}</h2>
          {selected && (
            <>
              {kind === "glossary" && (
                <form className="stack" onSubmit={add}>
                  <label>
                    Expressão original
                    <input required value={source} onChange={(e) => setSource(e.target.value)} />
                  </label>
                  <label>
                    Tradução preferida
                    <input
                      required={mode === "translate"}
                      value={target}
                      onChange={(e) => setTarget(e.target.value)}
                      disabled={mode === "preserve"}
                    />
                  </label>
                  <label>
                    Alternativas admitidas, separadas por vírgulas
                    <input
                      value={alternatives}
                      onChange={(e) => setAlternatives(e.target.value)}
                      disabled={mode === "preserve"}
                    />
                  </label>
                  <label>
                    Regra
                    <select value={mode} onChange={(e) => setMode(e.target.value)}>
                      <option value="translate">Traduzir</option>
                      <option value="preserve">Manter expressão</option>
                    </select>
                  </label>
                  <button className="button">Adicionar termo</button>
                </form>
              )}
              {kind === "memory" && (
                <>
                  <p className="muted">
                    As entradas são promovidas a partir de traduções aprovadas num projeto.
                  </p>
                  <input
                    placeholder="Pesquisar traduções"
                    value={memorySearch}
                    onChange={(e) => setMemorySearch(e.target.value)}
                  />
                </>
              )}
              <div className="top">
                {entries.map((entry, index) => (
                  <div className="entry" key={index}>
                    <strong>{String(entry.source)}</strong>
                    <span>{String(entry.target)}</span>
                    {kind === "glossary" && (
                      <button
                        onClick={async () => {
                          await request(
                            `/api/glossaries/${selected.id}/terms/${String(entry.id)}`,
                            "DELETE",
                          );
                          setEntries(await request(`/api/glossaries/${selected.id}/terms`));
                        }}
                      >
                        Remover
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
