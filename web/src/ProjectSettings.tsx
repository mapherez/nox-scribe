import type { LeaveGuard } from "./Editor";
import { LanguageField, RouteLink, useUnsavedChanges } from "./ui";
import { ProjectMemoryEntries } from "./ProjectMemoryEntries";
import { DeleteItem } from "./Trash";
import { useEffect, useState } from "react";
import { request } from "./api";
import { type Navigate, type Project, type User, type Named } from "./workspace";
export function ProjectSettings({
  project,
  user,
  section,
  refreshProjects,
  guard,
  navigate,
  setError,
}: {
  project: Project;
  user: User;
  section: "resources" | "settings";
  guard: LeaveGuard;
  navigate: Navigate;
  refreshProjects: () => Promise<void>;
  setError: (s: string) => void;
}) {
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState(project);
  const [issue, setIssue] = useState("");
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState("");
  const [reset, setReset] = useState(0);
  const dirty = (Object.keys(form) as (keyof Project)[]).some(
    (key) => key !== "has_documents" && form[key] !== project[key],
  );
  useUnsavedChanges(guard, user.Owner && dirty, saving);
  const [glossaries, setGlossaries] = useState<Named[]>([]);
  const [memories, setMemories] = useState<Named[]>([]);
  const [attached, setAttached] = useState<{ glossaries: string[]; memories: string[] }>({
    glossaries: [],
    memories: [],
  });
  const localMemory = attached.memories.includes("project-" + project.id);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((v) => v + 1);
  useEffect(() => {
    let live = true;
    const onError = (err: Error) => {
      if (live) setError(err.message);
    };
    if (section === "resources") {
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
  const newPair =
    project.has_documents &&
    (project.source_lang !== form.source_lang || project.target_lang !== form.target_lang);
  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !dirty || !user.Owner) return;
    setSaving(true);
    setNotice("");
    setIssue("");
    setCreated("");
    try {
      if (newPair) {
        const next = await request<Project>("/api/projects", "POST", {
          ...form,
          name: form.name + " · " + form.source_lang + " → " + form.target_lang,
        });
        setForm(project);
        setReset((n) => n + 1);
        setCreated(next.id);
      } else await request(`/api/projects/${project.id}`, "PATCH", form);
      await refreshProjects();
      setNotice(newPair ? "Novo projeto criado." : "Perfil guardado.");
    } catch (err) {
      setIssue((err as Error).message);
    } finally {
      setSaving(false);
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
      {section === "resources" ? (
        <section className="panel settings">
          <h2>Recursos do projeto</h2>
          {user.Owner && (
            <p className="muted">
              Marca os recursos que queres usar neste projeto. As alterações são guardadas de
              imediato.
            </p>
          )}
          <h3>Glossários</h3>
          {user.Owner && (
            <RouteLink className="text-action" navigate={navigate} page="glossaries">
              Gerir glossários
            </RouteLink>
          )}
          {!glossaries.length && <p className="empty">Sem glossários disponíveis.</p>}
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
          {user.Owner && (
            <RouteLink className="text-action" navigate={navigate} page="memories">
              Gerir memórias
            </RouteLink>
          )}
          {!memories.length && !localMemory && <p className="empty">Sem memórias disponíveis.</p>}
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
          {localMemory && (
            <div className="trash-row">
              <strong>Memória do projeto</strong>
              {user.Owner && (
                <DeleteItem
                  kind="memory"
                  id={"project-" + project.id}
                  name={project.name + " — projeto"}
                  done={refresh}
                />
              )}
            </div>
          )}
          {user.Owner && localMemory && (
            <ProjectMemoryEntries key={project.id} project={project.id} memories={memories} />
          )}
        </section>
      ) : (
        <div className="profile-form">
          <section className="panel">
            <h2>Perfil de tradução</h2>
            <form
              key={reset}
              className="stack"
              onSubmit={saveProfile}
              onChange={() => {
                setIssue("");
                setNotice("");
                setCreated("");
              }}
            >
              <label>
                Nome
                <input
                  disabled={!user.Owner}
                  required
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
                <LanguageField
                  label="Origem"
                  name="source_lang"
                  initial={form.source_lang}
                  disabled={!user.Owner}
                  onChange={(source_lang) => setForm({ ...form, source_lang })}
                />
                <LanguageField
                  label="Destino"
                  name="target_lang"
                  initial={form.target_lang}
                  disabled={!user.Owner}
                  onChange={(target_lang) => setForm({ ...form, target_lang })}
                />
              </div>
              <label>
                Contexto e instruções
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
                Forma de tratamento
                <input
                  disabled={!user.Owner}
                  placeholder="Por exemplo, tratar por tu"
                  value={form.address || ""}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                />
              </label>
              <label>
                Ortografia
                <input
                  disabled={!user.Owner}
                  placeholder="Por exemplo, Acordo Ortográfico de 1990"
                  value={form.spelling || ""}
                  onChange={(e) => setForm({ ...form, spelling: e.target.value })}
                />
              </label>
              {newPair && (
                <p>
                  Este projeto já tem documentos. O novo projeto recebe o perfil e as línguas
                  escolhidas, sem documentos, colaboradores ou recursos partilhados.
                </p>
              )}
              {user.Owner && (
                <div className="actions">
                  <button className="button primary" disabled={saving || !dirty}>
                    {saving
                      ? "A guardar…"
                      : newPair
                        ? "Criar projeto para estas línguas"
                        : "Guardar perfil"}
                  </button>
                  {dirty && (
                    <button
                      className="button"
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setForm(project);
                        setReset((n) => n + 1);
                        setNotice("");
                        setIssue("");
                        setCreated("");
                      }}
                    >
                      Descartar alterações
                    </button>
                  )}
                  {!dirty && notice && <p role="status">{notice}</p>}
                  {issue && <p role="alert">{issue}</p>}
                  {created && (
                    <RouteLink className="text-action" navigate={navigate} project={created}>
                      Abrir novo projeto
                    </RouteLink>
                  )}
                </div>
              )}
            </form>
          </section>
        </div>
      )}
    </>
  );
}
