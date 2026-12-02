import { useEffect, useState } from "react";
import { request } from "./api";
import type { Project, User, Named } from "./workspace";
export function ProjectSettings({
  project,
  user,
  section,
  refreshProjects,
  setError,
}: {
  project: Project;
  user: User;
  section: "resources" | "settings";
  refreshProjects: () => Promise<void>;
  setError: (s: string) => void;
}) {
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState(project);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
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
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((v) => v + 1);
  useEffect(() => {
    let live = true;
    const onError = (err: Error) => {
      if (live) setError(err.message);
    };
    if (section === "settings") {
      request<typeof members>("/api/projects/" + project.id + "/members")
        .then((list) => {
          if (live) setMembers(list);
        })
        .catch(onError);
      if (user.Owner)
        request<string[]>("/api/models")
          .then((list) => {
            if (live) setAvailableModels(list);
          })
          .catch(() => {});
    } else {
      Promise.all([
        request<typeof attached & { names: { glossaries: Named[]; memories: Named[] } }>(
          "/api/projects/" + project.id + "/resources",
        ),
        user.Owner ? request<Named[]>("/api/glossaries") : Promise.resolve([]),
        user.Owner ? request<Named[]>("/api/memories") : Promise.resolve([]),
      ])
        .then(([links, g, m]) => {
          if (live) {
            setAttached(links);
            setGlossaries(user.Owner ? g : links.names.glossaries);
            setMemories(
              user.Owner
                ? m
                : links.names.memories.filter((item) => item.id !== "project-" + project.id),
            );
          }
        })
        .catch(onError);
    }
    return () => {
      live = false;
    };
  }, [section, project.id, user.Owner, revision]);
  useEffect(() => {
    let live = true;
    if (section === "resources" && user.Owner)
      request<typeof projectEntries>(
        "/api/memories/project-" + project.id + "/entries?q=" + encodeURIComponent(projectSearch),
      )
        .then((list) => {
          if (live) setProjectEntries(list);
        })
        .catch((err) => {
          if (live) setError(err.message);
        });
    return () => {
      live = false;
    };
  }, [section, user.Owner, project.id, projectSearch, revision]);
  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await request(`/api/projects/${project.id}`, "PATCH", form);
      await refreshProjects();
      setNotice("Perfil guardado.");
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
      {notice && <p role="status">{notice}</p>}
      {section === "resources" ? (
        <section className="panel settings">
          <h2>Recursos do projeto</h2> <h3>Glossários</h3>
          {glossaries.map((g) => (
            <label className="check" key={g.id}>
              <input
                type="checkbox"
                disabled={!user.Owner || g.id === "project-" + project.id}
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
          {user.Owner && (
            <>
              <h3>Promover traduções aprovadas</h3>
              <input
                aria-label="Pesquisar traduções aprovadas"
                placeholder="Pesquisar no projeto"
                value={projectSearch}
                onChange={(e) => setProjectSearch(e.target.value)}
              />
              <select
                aria-label="Memória partilhada"
                value={promoteTo}
                onChange={(e) => setPromoteTo(e.target.value)}
              >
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
                        setNotice("Tradução adicionada à memória partilhada.");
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
        </section>
      ) : (
        <div className="settings-grid">
          {" "}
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
            {" "}
            <h3>Colaboradores</h3>
            {members.map((m) => (
              <div className="member" key={m.email}>
                <span>
                  {m.email} · {m.role === "reader" ? "Leitor" : "Editor"}
                </span>
                {user.Owner && (
                  <button
                    onClick={async () => {
                      try {
                        await request(
                          `/api/projects/${project.id}/members/${encodeURIComponent(m.email)}`,
                          "DELETE",
                        );
                        refresh();
                      } catch (err) {
                        setError((err as Error).message);
                      }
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
                  aria-label="Email do colaborador"
                  type="email"
                  required
                  placeholder="email@exemplo.com"
                  value={memberEmail}
                  onChange={(e) => setMemberEmail(e.target.value)}
                />
                <select
                  aria-label="Permissão do colaborador"
                  value={memberRole}
                  onChange={(e) => setMemberRole(e.target.value)}
                >
                  <option value="editor">Editor</option>
                  <option value="reader">Leitor</option>
                </select>
                <button className="button">Atribuir projeto</button>
                <p className="muted">A conta tem primeiro de ser autorizada no nox-auth.</p>
              </form>
            )}
          </section>
        </div>
      )}
    </>
  );
}
