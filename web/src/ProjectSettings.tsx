import { ProjectMemoryEntries } from "./ProjectMemoryEntries";
import { DeleteItem } from "./Trash";
import { useEffect, useState } from "react";
import { request } from "./api";
import { languagePattern, type Project, type User, type Named } from "./workspace";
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
    if (section === "settings") {
      if (user.Owner)
        request<string[]>("/api/models")
          .then((list) => {
            if (live) setAvailableModels(list);
          })
          .catch(onError);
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
  const newPair =
    project.has_documents &&
    (project.source_lang !== form.source_lang || project.target_lang !== form.target_lang);
  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (newPair) {
        await request("/api/projects", "POST", {
          ...form,
          name: form.name + " · " + form.source_lang + " → " + form.target_lang,
        });
        setForm(project);
      } else await request(`/api/projects/${project.id}`, "PATCH", form);
      await refreshProjects();
      setNotice(
        newPair ? "Novo projeto criado. Podes abri-lo na lista de projetos." : "Perfil guardado.",
      );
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
                    pattern={languagePattern}
                    required
                    title="Por exemplo, en ou pt-PT"
                    value={form.source_lang}
                    onChange={(e) => setForm({ ...form, source_lang: e.target.value })}
                  />
                </label>
                <label>
                  Destino
                  <input
                    disabled={!user.Owner}
                    pattern={languagePattern}
                    required
                    title="Por exemplo, en ou pt-PT"
                    value={form.target_lang}
                    onChange={(e) => setForm({ ...form, target_lang: e.target.value })}
                  />
                </label>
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
              <label>
                Modelo de revisão (opcional)
                <input
                  disabled={!user.Owner}
                  value={form.review_model || ""}
                  list="project-models"
                  onChange={(e) => setForm({ ...form, review_model: e.target.value })}
                  placeholder="Herdar o modelo principal"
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
              {newPair && (
                <p>
                  Este projeto já tem documentos. O novo projeto recebe o perfil e as línguas
                  escolhidas, sem documentos, colaboradores ou recursos partilhados.
                </p>
              )}
              {user.Owner && (
                <button className="button">
                  {newPair ? "Criar projeto para estas línguas" : "Guardar perfil"}
                </button>
              )}
            </form>
          </section>
        </div>
      )}
    </>
  );
}
