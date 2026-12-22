import { DeleteItem } from "./Trash";
import { useEffect, useState, type FormEvent } from "react";
import { request } from "./api";
import { Icon, MemoryPagination, Modal, Notice, Search, type EntriesPage } from "./ui";
import { languagePattern, language, type Named, type Term, type Project } from "./workspace";
type Example = { document: string; number: number; source: string; target: string };
type Entry = Term & { source_lang?: string; target_lang?: string };
export function Resources({
  setError,
  projects,
  kind,
}: {
  setError: (s: string) => void;
  projects: Project[];
  kind: "glossaries" | "memories";
}) {
  const [catalog, setCatalog] = useState<Named[]>([]);
  const [id, setId] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [entryPage, setEntryPage] = useState<EntriesPage<Entry> | null>(null);
  const [selectedTerm, setSelectedTerm] = useState("");
  const [example, setExample] = useState<Example | null>(null);
  const [dialog, setDialog] = useState<"collection" | "term" | null>(null);
  const [rule, setRule] = useState("translate");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [issue, setIssue] = useState("");
  const glossary = kind === "glossaries";
  const current = catalog.find((c) => c.id === id);
  const project = projects.find((p) => "project-" + p.id === id);
  useEffect(() => {
    let alive = true;
    request<Named[]>("/api/" + kind)
      .then((items) => {
        if (alive) {
          setCatalog(items);
          setId((old) => (items.some((i) => i.id === old) ? old : items[0]?.id || ""));
        }
      })
      .catch((e) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [kind, revision]);
  const serverQuery = glossary ? "" : query;
  useEffect(() => {
    let alive = true;
    setLoaded(false);
    setEntries([]);
    if (!id) {
      setLoaded(true);
      return;
    }
    const path =
      "/api/" +
      kind +
      "/" +
      id +
      (glossary
        ? "/terms"
        : "/entries?" + new URLSearchParams({ q: serverQuery, page: String(page) }));
    request<Entry[] | EntriesPage<Entry>>(path)
      .then((items) => {
        if (alive) {
          setEntries(Array.isArray(items) ? items : items.entries);
          setEntryPage(Array.isArray(items) ? null : items);
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (alive) {
          setLoaded(true);
          setError(e.message);
        }
      });
    return () => {
      alive = false;
    };
  }, [id, kind, glossary, serverQuery, page, revision]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setIssue("");
    const form = new FormData(e.currentTarget);
    try {
      if (dialog === "collection") {
        const item = await request<Named>("/api/" + kind, "POST", { name: form.get("name") });
        setId(item.id);
      } else {
        const alternatives = form.get("alternatives");
        await request("/api/glossaries/" + id + "/terms", "POST", {
          source: form.get("source"),
          target: form.get("target") || "",
          mode: rule,
          source_lang: form.get("source_lang"),
          target_lang: form.get("target_lang"),
          alternatives: (typeof alternatives === "string" ? alternatives : "")
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
        });
      }
      setDialog(null);
      setRevision((x) => x + 1);
    } catch (err) {
      setIssue((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const filtered = glossary
    ? entries.filter((e) =>
        (e.source + " " + e.target).toLocaleLowerCase().includes(query.toLocaleLowerCase()),
      )
    : entries;
  const termId = glossary
    ? (filtered.find((e) => e.id === selectedTerm) || filtered[0])?.id
    : undefined;
  useEffect(() => {
    let live = true;
    setExample(null);
    if (termId && id)
      request<Example | undefined>("/api/glossaries/" + id + "/terms/" + termId + "/example")
        .then((x) => {
          if (live) setExample(x || null);
        })
        .catch((e) => {
          if (live) setError(e.message);
        });
    return () => {
      live = false;
    };
  }, [termId, id]);
  const open = (d: typeof dialog) => {
    setIssue("");
    setRule("translate");
    setDialog(d);
  };
  return (
    <>
      <header className="page-head">
        <h1>{glossary ? "Glossários" : "Memórias de tradução"}</h1>
        <button className="button" onClick={() => open("collection")}>
          <Icon name="plus" />
          {glossary ? "Novo glossário" : "Nova memória"}
        </button>
      </header>
      {!!catalog.length && (
        <div className="collection-bar">
          <label>
            {glossary ? "Glossário" : "Memória"}
            <select
              value={id}
              onChange={(e) => {
                setId(e.target.value);
                setQuery("");
                setPage(1);
              }}
            >
              {catalog.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {current && (
        <>
          <div className="section-head resource-head">
            <h2>{current.name}</h2>
            <div className="actions">
              <DeleteItem
                kind={glossary ? "glossary" : "memory"}
                id={id}
                name={current.name}
                iconOnly
                done={() => {
                  setId("");
                  setEntries([]);
                  setRevision((v) => v + 1);
                }}
              />
              <Search
                value={query}
                onChange={(value) => {
                  setQuery(value);
                  setPage(1);
                }}
                label={glossary ? "Pesquisar termo" : "Pesquisar traduções"}
              />
              {glossary && (
                <button className="button primary" onClick={() => open("term")}>
                  Adicionar termo
                </button>
              )}
            </div>
          </div>
          <div className="table-scroll resource-table">
            <table role="table">
              <thead>
                <tr>
                  <th>Original{project && " · " + language(project.source_lang)}</th>
                  <th>Tradução{project && " · " + language(project.target_lang)}</th>
                  <th>{glossary ? "Regra" : "Línguas"}</th>
                  {
                    <th>
                      <span className="sr-only">Ações</span>
                    </th>
                  }
                </tr>
              </thead>
              <tbody role="rowgroup">
                {filtered.map((e) => (
                  <tr
                    role="row"
                    key={e.id}
                    className={termId === e.id ? "selected-term" : undefined}
                  >
                    <td role="cell">
                      <span className="resource-field-label" aria-hidden="true">
                        Original
                      </span>
                      {glossary ? (
                        <button
                          aria-pressed={termId === e.id}
                          className="term-select"
                          onClick={() => setSelectedTerm(e.id)}
                        >
                          {e.source}
                        </button>
                      ) : (
                        e.source
                      )}
                    </td>
                    <td role="cell">
                      <span className="resource-field-label" aria-hidden="true">
                        Tradução
                      </span>
                      <span dir="auto">{e.target}</span>
                    </td>
                    <td role="cell" className="meta">
                      {glossary
                        ? e.mode === "preserve"
                          ? "Manter original"
                          : e.mode === "mandatory"
                            ? "Obrigatório"
                            : e.mode === "forbidden"
                              ? "Proibido"
                              : "Tradução preferida"
                        : e.source_lang && e.target_lang
                          ? language(e.source_lang) + " → " + language(e.target_lang)
                          : ""}
                      {glossary && (
                        <small>
                          {e.source_lang
                            ? e.source_lang + " → " + e.target_lang
                            : "Par por confirmar"}{" "}
                          · v{e.version || 1}
                        </small>
                      )}
                      {!!e.alternatives?.length && (
                        <small>Alternativas: {e.alternatives.join(", ")}</small>
                      )}
                    </td>
                    <td role="cell" className="resource-row-action">
                      <DeleteItem
                        kind={glossary ? "term" : "entry"}
                        id={e.id}
                        name={e.source}
                        iconOnly
                        done={() => setRevision((v) => v + 1)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {loaded && !glossary && entryPage && (
            <MemoryPagination result={entryPage} change={setPage} />
          )}
          {glossary && example && (
            <section className="example">
              <h3>Exemplo no documento</h3>
              <div className="grid two">
                <p className="prose">{example.source}</p>
                <p className="prose">{example.target}</p>
              </div>
              <small>
                {example.document} · Segmento {example.number}
              </small>
            </section>
          )}
          {!filtered.length && (
            <p className="empty">
              {!loaded
                ? "A abrir…"
                : query
                  ? "Sem resultados para esta pesquisa."
                  : glossary
                    ? "Este glossário ainda não tem termos."
                    : "Em Recursos associados, escolhe as entradas do projeto que queres partilhar nesta memória."}
            </p>
          )}
        </>
      )}
      {!current && !catalog.length && (
        <p className="empty">
          {glossary
            ? "Cria um glossário para reunir a tua terminologia."
            : "Cria uma memória para reutilizar excertos guardados entre projetos."}
        </p>
      )}
      {dialog && (
        <Modal
          title={
            dialog === "term" ? "Adicionar termo" : glossary ? "Novo glossário" : "Nova memória"
          }
          onClose={() => setDialog(null)}
        >
          <form className="stack" onSubmit={submit}>
            {dialog === "collection" ? (
              <label>
                Nome
                <input name="name" required autoFocus />
              </label>
            ) : (
              <>
                <label>
                  Expressão original
                  <input name="source" required autoFocus />
                </label>
                <label>
                  Língua de origem
                  <input
                    name="source_lang"
                    pattern={languagePattern}
                    required
                    placeholder="en"
                    defaultValue={project?.source_lang}
                  />
                </label>
                <label>
                  Língua de destino
                  <input
                    name="target_lang"
                    pattern={languagePattern}
                    required
                    placeholder="pt-PT"
                    defaultValue={project?.target_lang}
                  />
                </label>
                <label>
                  Regra
                  <select value={rule} onChange={(e) => setRule(e.target.value)}>
                    <option value="translate">Tradução preferida</option>
                    <option value="mandatory">Tradução obrigatória</option>
                    <option value="forbidden">Tradução proibida</option>
                    <option value="preserve">Manter original</option>
                  </select>
                </label>
                {rule !== "preserve" && (
                  <>
                    <label>
                      {rule === "forbidden"
                        ? "Termo proibido"
                        : rule === "mandatory"
                          ? "Termo obrigatório"
                          : "Tradução preferida"}
                      <input name="target" required />
                    </label>
                    {rule !== "forbidden" && (
                      <label>
                        Alternativas admitidas, separadas por vírgulas
                        <input name="alternatives" />
                      </label>
                    )}
                  </>
                )}
              </>
            )}
            {issue && <Notice error>{issue}</Notice>}
            <button disabled={busy} className="button primary">
              {dialog === "term" ? "Adicionar termo" : "Criar"}
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}
