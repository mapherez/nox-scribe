import { useEffect, useId, useRef, useState } from "react";
import { request } from "./api";
import { DeleteItem } from "./Trash";
import { readStored, storeValue, type Named } from "./workspace";

type Entry = {
  id: string;
  source: string;
  target: string;
  source_lang: string;
  target_lang: string;
  promoted?: boolean;
};

export function ProjectMemoryEntries({
  project,
  memories,
}: {
  project: string;
  memories: Named[];
}) {
  const preference = "scribe:promotion-destination:" + project;
  const [chosen, setChosen] = useState(() => readStored<string>(preference, true) ?? "");
  const destination =
    memories.find((m) => m.id === chosen) ?? (memories.length === 1 ? memories[0] : undefined);
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState<{ entry: string; text: string; error?: boolean } | null>(
    null,
  );
  const [dismissedHint, setDismissedHint] = useState("");
  const [pageSize, setPageSize] = useState(20);
  const params = new URLSearchParams({ q: query });
  if (destination) params.set("destination", destination.id);
  const url = "/api/memories/project-" + encodeURIComponent(project) + "/entries?" + params;
  const [result, setResult] = useState<{ url: string; entries?: Entry[]; error?: string } | null>(
    null,
  );
  const inFlight = useRef(false);
  const prefix = useId();
  useEffect(() => {
    let current = true;
    request<Entry[]>(url)
      .then((entries) => {
        if (current) setResult({ url, entries });
      })
      .catch(() => {
        if (current) setResult({ url, error: "Não foi possível carregar as entradas da memória." });
      });
    return () => {
      current = false;
    };
  }, [url, revision]);
  const entries = result?.url === url ? result.entries : undefined;
  async function toggle(entry: Entry) {
    if (!destination || inFlight.current || entry.promoted === undefined) return;
    inFlight.current = true;
    setBusy(entry.id);
    setFeedback(null);
    try {
      const { promoted } = await request<{ promoted: boolean }>(
        "/api/memories/" +
          encodeURIComponent(destination.id) +
          "/promotions/" +
          encodeURIComponent(entry.id),
        entry.promoted ? "DELETE" : "PUT",
      );
      setResult((current) => {
        if (current?.url !== url || !current.entries) return current;
        return {
          ...current,
          entries: current.entries.map((item) =>
            item.id === entry.id ? { ...item, promoted } : item,
          ),
        };
      });
      setFeedback({
        entry: entry.id,
        text: promoted
          ? "Guardada em «" + destination.name + "»."
          : "Retirada de «" + destination.name + "».",
      });
    } catch {
      setFeedback({
        entry: entry.id,
        error: true,
        text: "Não foi possível confirmar a alteração. Tenta novamente.",
      });
    } finally {
      setRevision((n) => n + 1);
      inFlight.current = false;
      setBusy("");
    }
  }
  function changeFilter() {
    setFeedback(null);
    setPageSize(20);
  }
  return (
    <section className="promotion-section" aria-labelledby={prefix + "-heading"}>
      <h3 id={prefix + "-heading"}>Partilhar entradas da memória do projeto</h3>
      <p className="promotion-help">
        {!memories.length
          ? "Cria uma memória partilhada em Memórias para poderes guardar traduções."
          : "Marca para guardar na memória escolhida. Desmarca para retirar a cópia. O original fica no projeto."}
      </p>
      <div className="promotion-filters">
        <label>
          Memória partilhada
          <select
            value={destination?.id ?? ""}
            disabled={!memories.length || !!busy}
            onChange={(e) => {
              changeFilter();
              setChosen(e.target.value);
              storeValue(preference, e.target.value, true);
            }}
          >
            {!destination && (
              <option value="">
                {memories.length ? "Escolher memória…" : "Sem memórias partilhadas"}
              </option>
            )}
            {memories.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Pesquisar entradas da memória
          <input
            value={query}
            disabled={!!busy}
            placeholder="Original ou tradução"
            onChange={(e) => {
              changeFilter();
              setQuery(e.target.value);
            }}
          />
        </label>
      </div>
      {!entries ? (
        result?.url === url && result.error ? (
          <p role="alert">
            {result.error}{" "}
            <button type="button" className="button" onClick={() => setRevision((n) => n + 1)}>
              Tentar novamente
            </button>
          </p>
        ) : (
          <p role="status">A carregar traduções…</p>
        )
      ) : entries.length === 0 ? (
        <p>
          {query
            ? "Nenhuma tradução corresponde à pesquisa."
            : "No editor, usa «Guardar na memória…» para escolher o primeiro excerto."}
        </p>
      ) : (
        <>
          <ul className="promotion-list">
            {entries.slice(0, pageSize).map((entry) => {
              const target = destination?.name;
              const pending = busy === entry.id;
              const checked = entry.promoted === true;
              const hint = target
                ? checked
                  ? "Retirar de «" + target + "». O original fica no projeto."
                  : "Guardar esta tradução em «" + target + "»."
                : "Escolhe uma memória partilhada acima.";
              const hintID = prefix + "-hint-" + entry.id;
              return (
                <li key={entry.id}>
                  <div className="promotion-pair">
                    <strong lang={entry.source_lang}>{entry.source}</strong>
                    <p lang={entry.target_lang}>{entry.target}</p>
                  </div>
                  <div className="promotion-actions">
                    <div
                      className="promotion-control"
                      data-dismissed={dismissedHint === entry.id}
                      onMouseEnter={() => setDismissedHint("")}
                      onFocus={() => setDismissedHint("")}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setDismissedHint(entry.id);
                      }}
                    >
                      <label className="promotion-check" data-checked={checked}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!destination || entry.promoted === undefined}
                          aria-disabled={!!busy || !destination || entry.promoted === undefined}
                          aria-label={
                            "Partilhar «" +
                            entry.source +
                            "»" +
                            (target ? " em «" + target + "»" : "")
                          }
                          aria-describedby={hintID}
                          onChange={() => toggle(entry)}
                        />
                        {pending
                          ? checked
                            ? "A retirar…"
                            : "A guardar…"
                          : checked
                            ? "Partilhada"
                            : "Partilhar"}
                      </label>
                      <span id={hintID} role="tooltip" className="promotion-hint">
                        {hint}
                      </span>
                    </div>
                    <DeleteItem
                      kind="entry"
                      label="Eliminar do projeto"
                      id={entry.id}
                      name={entry.source}
                      done={() => setRevision((n) => n + 1)}
                    />
                  </div>
                  <div
                    role="status"
                    className={
                      feedback?.error ? "promotion-feedback error-text" : "promotion-feedback"
                    }
                  >
                    {pending
                      ? "A atualizar a memória…"
                      : feedback?.entry === entry.id
                        ? feedback.text
                        : ""}
                  </div>
                </li>
              );
            })}
          </ul>
          {entries.length > pageSize && (
            <button type="button" className="button" onClick={() => setPageSize((n) => n + 20)}>
              Mostrar mais traduções
            </button>
          )}
          {entries.length === 100 && pageSize >= 100 && (
            <p className="promotion-help">
              A mostrar os primeiros 100 resultados. Usa a pesquisa para encontrar outras traduções.
            </p>
          )}
        </>
      )}
    </section>
  );
}
