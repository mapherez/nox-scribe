import { useEffect, useState, type FormEvent } from "react";
import { request } from "./api";
import { Icon, Modal, Notice, Search } from "./ui";
import {
  readStored,
  readingSizeKey,
  storeValue,
  timeLabel,
  type Project,
  type User,
} from "./workspace";

type Person = {
  email: string;
  name: string;
  last_access: number;
  projects: Record<string, string>;
};

export function People({ user, projects }: { user: User; projects: Project[] }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [email, setEmail] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    request<Person[]>("/api/collaborators")
      .then((items) => {
        if (live) setPeople(items);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [retry]);
  const person = people?.find((p) => p.email === selected);
  const filtered = people?.filter((p) =>
    (p.name + " " + p.email).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  function close() {
    setSelected("");
    setConfirm(false);
    setError("");
    setMessage("");
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const added = await request<Person>("/api/collaborators", "POST", { email });
      setPeople((old) => [...(old || []), added].sort((a, b) => a.email.localeCompare(b.email)));
      setEmail("");
      setSearch("");
      setMessage(
        "Colaborador adicionado à equipa. Atribui-lhe um projeto para poder trabalhar no Scribe.",
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function assign(person: Person, project: string, role: string) {
    setBusy(true);
    setError("");
    setMessage("");
    const path =
      "/api/projects/" +
      encodeURIComponent(project) +
      "/members/" +
      encodeURIComponent(person.email);
    try {
      await request(path, role ? "PUT" : "DELETE", role ? { role } : undefined);
      setPeople(
        (old) =>
          old?.map((p) => {
            if (p.email !== person.email) return p;
            const next = { ...p.projects };
            if (role) next[project] = role;
            else delete next[project];
            return { ...p, projects: next };
          }) || [],
      );
      setMessage("Acesso ao projeto guardado.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove(person: Person) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request("/api/collaborators/" + encodeURIComponent(person.email), "DELETE");
      setPeople((old) => old?.filter((p) => p.email !== person.email) || []);
      close();
      setMessage("Colaborador removido do Scribe.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const feedback = (
    <>
      {error && (
        <Notice error onClose={() => setError("")}>
          {error}
        </Notice>
      )}
      {message && <Notice onClose={() => setMessage("")}>{message}</Notice>}
    </>
  );
  return (
    <>
      <header className="page-head">
        <h1>Colaboradores</h1>
      </header>
      {user.Owner && (
        <section className="invite-panel" aria-labelledby="add-person">
          <div>
            <h2 id="add-person">Adicionar colaborador</h2>
            <p className="muted">
              Usa o email Google da pessoa. Depois de a adicionares à equipa, atribui-lhe os
              projetos. A entrada requer autorização no NoX Login.
            </p>
          </div>
          <form className="invite-form" onSubmit={add}>
            <label>
              Email Google
              <input
                required
                type="email"
                autoComplete="off"
                placeholder="nome@exemplo.pt"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <button className="button primary" disabled={busy || people === null}>
              <Icon name="plus" />
              Adicionar
            </button>
          </form>
        </section>
      )}
      {!person && feedback}
      <div className="section-head">
        <h2>{user.Owner ? "Equipa" : "Equipa dos meus projetos"}</h2>
        <Search label="Pesquisar colaboradores" value={search} onChange={setSearch} />
      </div>
      {people === null ? (
        error ? (
          <button
            className="button"
            onClick={() => {
              setError("");
              setRetry((n) => n + 1);
            }}
          >
            Tentar novamente
          </button>
        ) : (
          <p className="empty" role="status">
            A abrir a lista de colaboradores…
          </p>
        )
      ) : filtered?.length ? (
        <ul className="people-list">
          {filtered.map((p) => (
            <li key={p.email}>
              <span className="avatar" aria-hidden="true">
                {Array.from((p.name || p.email).trim())[0]?.toLocaleUpperCase()}
              </span>
              <div className="person-name">
                <strong>{p.name || p.email}</strong>
                {p.name && <small>{p.email}</small>}
                {user.Owner && (
                  <small>
                    {p.last_access
                      ? "Último acesso ao Scribe · " + timeLabel(p.last_access)
                      : "Ainda sem entrada registada no Scribe"}
                  </small>
                )}
              </div>
              <span className="member-count">
                {Object.keys(p.projects).length === 1
                  ? "1 projeto"
                  : Object.keys(p.projects).length + " projetos"}
              </span>
              {user.Owner && (
                <button
                  className="button"
                  aria-label={"Gerir projetos de " + p.email}
                  onClick={() => {
                    setSelected(p.email);
                    setConfirm(false);
                    setError("");
                    setMessage("");
                  }}
                >
                  Gerir projetos
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">
          {search
            ? "Nenhum colaborador corresponde à pesquisa."
            : user.Owner
              ? "A equipa ainda não tem colaboradores."
              : "Ainda não há colaboradores nos teus projetos."}
        </p>
      )}
      {person && (
        <Modal title="Projetos do colaborador" onClose={close}>
          <div className="person-detail">
            <strong>{person.name || person.email}</strong>
            {person.name && <small>{person.email}</small>}
          </div>
          {feedback}
          <div className="project-access">
            {projects.map((project) => (
              <label key={project.id}>
                {project.name}
                <select
                  aria-label={"Acesso a " + project.name}
                  disabled={busy}
                  value={person.projects[project.id] || ""}
                  onChange={(e) => void assign(person, project.id, e.target.value)}
                >
                  <option value="">Sem acesso</option>
                  <option value="reader">Leitor</option>
                  <option value="editor">Editor</option>
                </select>
              </label>
            ))}
          </div>
          {!projects.length && (
            <p className="empty">Os projetos que criares ficam disponíveis aqui para atribuição.</p>
          )}
          <div className="remove-person">
            {confirm ? (
              <>
                <p>Remover {person.email} do Scribe e retirar todos os seus acessos a projetos?</p>
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => setConfirm(false)}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="button destructive"
                    disabled={busy}
                    onClick={() => void remove(person)}
                  >
                    Confirmar remoção
                  </button>
                </div>
              </>
            ) : (
              <button
                className="text-action destructive"
                disabled={busy}
                onClick={() => setConfirm(true)}
              >
                Remover colaborador do Scribe
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

export function Settings({ user, logout }: { user: User; logout: (choose?: boolean) => void }) {
  const key = readingSizeKey(user.Subject);
  const [size, setSize] = useState(() => readStored<string>(key) || "normal");
  const [model, setModel] = useState("");
  const [reviewModel, setReviewModel] = useState("");
  const [diagnostic, setDiagnostic] = useState<{
    api: boolean;
    reachable: boolean;
    authenticated: boolean;
    available: boolean;
    generation: boolean;
    message: string;
  } | null>(null);
  async function testConnection(value: string) {
    setBusy(true);
    setError("");
    setMessage("");
    setDiagnostic(null);
    try {
      setDiagnostic(
        await request("/api/models/test", "POST", {
          model: value.trim() || defaults?.server_model,
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const [defaults, setDefaults] = useState<{
    model: string;
    server_model: string;
    review_model?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!user.Owner) return;
    let live = true;
    request<{ model: string; server_model: string; review_model?: string }>("/api/settings")
      .then((data) => {
        if (live) {
          setDefaults(data);
          setModel(data.model);
          setReviewModel(data.review_model || "");
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [user.Owner, retry]);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!defaults || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request("/api/settings", "PATCH", {
        model: model.trim(),
        review_model: reviewModel.trim(),
      });
      setDefaults({ ...defaults, model: model.trim(), review_model: reviewModel.trim() });
      setModel(model.trim());
      setMessage("Modelo predefinido guardado.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <header className="page-head">
        <h1>Definições</h1>
      </header>
      {error && (
        <Notice error onClose={() => setError("")}>
          {error}
        </Notice>
      )}
      {message && <Notice onClose={() => setMessage("")}>{message}</Notice>}
      <div className="preferences">
        <section>
          <div>
            <h2>Conta</h2>
            <p className="muted">Sessão atual no NoX Login</p>
          </div>
          <div className="stack">
            <div>
              <strong>{user.Name || user.Email}</strong>
              <small>
                {user.Name && user.Email + " · "}
                {user.Owner ? "Proprietário" : "Colaborador"}
              </small>
            </div>
            <div className="actions">
              <button className="button" onClick={() => logout(true)}>
                Mudar de conta
              </button>
              <button className="button" onClick={() => logout()}>
                Sair
              </button>
            </div>
          </div>
        </section>
        <section>
          <div>
            <h2>Leitura</h2>
            <p className="muted">Preferência deste navegador</p>
          </div>
          <label className="stack-label">
            Tamanho do texto no editor
            <select
              value={size}
              onChange={(e) => {
                setSize(e.target.value);
                storeValue(key, e.target.value);
                setMessage("Preferência de leitura guardada.");
              }}
            >
              <option value="normal">Normal</option>
              <option value="large">Grande</option>
              <option value="larger">Muito grande</option>
            </select>
          </label>
        </section>
        {user.Owner && (
          <section>
            <div>
              <h2>Tradução e revisão</h2>
              <p className="muted">Predefinição para projetos sem modelo próprio</p>
            </div>
            {defaults ? (
              <form className="stack" onSubmit={save}>
                <label>
                  Modelo predefinido
                  <input
                    value={model}
                    placeholder={defaults.server_model || "ID do modelo"}
                    onChange={(e) => setModel(e.target.value)}
                  />
                </label>
                <label>
                  Modelo de revisão
                  <input
                    value={reviewModel}
                    onChange={(e) => setReviewModel(e.target.value)}
                    placeholder="Herdar o modelo principal"
                  />
                </label>
                <small>O teste envia um pedido sintético ao oMLX local, sem documentos.</small>
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void testConnection(model)}
                  >
                    Testar ligação
                  </button>
                  {reviewModel && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => void testConnection(reviewModel)}
                    >
                      Testar revisor
                    </button>
                  )}
                </div>
                {diagnostic && (
                  <div role="status">
                    <p>{diagnostic.message}</p>
                    <small>
                      {[
                        ["API da aplicação", diagnostic.api],
                        ["Servidor", diagnostic.reachable],
                        ["Autenticação", diagnostic.authenticated],
                        ["Modelo", diagnostic.available],
                        ["Geração", diagnostic.generation],
                      ]
                        .map(([label, ok]) => label + " · " + (ok ? "OK" : "por confirmar"))
                        .join(" / ")}
                    </small>
                  </div>
                )}
                <small>
                  {defaults.server_model
                    ? "Com o campo vazio, é usado o modelo do servidor · " + defaults.server_model
                    : "Indica o ID do modelo disponibilizado pelo servidor."}
                </small>
                <div>
                  <button
                    className="button"
                    disabled={
                      busy ||
                      (model.trim() === defaults.model &&
                        reviewModel.trim() === (defaults.review_model || ""))
                    }
                  >
                    Guardar modelo
                  </button>
                </div>
              </form>
            ) : error ? (
              <button
                className="button"
                onClick={() => {
                  setError("");
                  setRetry((n) => n + 1);
                }}
              >
                Tentar novamente
              </button>
            ) : (
              <p role="status">A abrir definições…</p>
            )}
          </section>
        )}
      </div>
    </>
  );
}
