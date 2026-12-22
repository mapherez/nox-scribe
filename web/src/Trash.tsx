import { createContext, useContext, useEffect, useState } from "react";
import { request } from "./api";
import { Icon, Modal, Notice, Search } from "./ui";
import { timeLabel } from "./workspace";

const names = {
  project: "Projeto",
  document: "Documento",
  export: "Ficheiro exportado",
  memory: "Memória",
  entry: "Entrada de memória",
  glossary: "Glossário",
  term: "Termo de glossário",
};
type Kind = keyof typeof names;
type Item = {
  kind: Kind;
  id: string;
  name: string;
  created?: number;
  counts?: Record<string, number>;
  shared?: string[];
  shared_entries?: number;
  files?: number;
  uses?: number;
  terms?: number;
};
type TrashList = { items: Item[]; snapshot: string };
const endpoint = (item: Item) => "/api/trash/" + item.kind + "/" + encodeURIComponent(item.id);
export const TrashFeedback = createContext<(message: string) => void>(() => {});

function Confirm({
  item,
  permanent = false,
  close,
  done,
  before,
}: {
  item: Item;
  permanent?: boolean;
  close: () => void;
  done: () => void;
  before?: () => Promise<boolean>;
}) {
  const [detail, setDetail] = useState<Item | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const feedback = useContext(TrashFeedback);
  useEffect(() => {
    let live = true;
    request<Item>(endpoint(item))
      .then((v) => {
        if (live) setDetail(v);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [item.kind, item.id]);
  const action = permanent ? "Eliminar definitivamente" : "Mover para o Lixo";
  async function submit() {
    if (!detail || busy) return;
    setBusy(true);
    setError("");
    try {
      if (before && !(await before()))
        throw new Error("Guarda ou resolve a edição pendente antes de eliminar.");
      const result = await request<{ message?: string } | undefined>(
        endpoint(item),
        permanent ? "DELETE" : "POST",
      );
      feedback(
        result?.message ||
          "«" +
            item.name +
            "» " +
            (permanent ? "foi eliminado definitivamente." : "foi movido para o Lixo."),
      );
      close();
      done();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal
      title={action}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="stack trash-confirm">
        <strong>{item.name}</strong>
        {!detail && !error && <p role="status">A verificar o conteúdo…</p>}
        {detail && (
          <>
            {detail.kind === "project" && (
              <p>Documentos incluídos · {detail.counts?.document || 0}</p>
            )}
            {detail.kind === "project" &&
              (detail.counts?.memory || 0) + (detail.counts?.glossary || 0) > 0 && (
                <p>
                  Coleções próprias incluídas ·{" "}
                  {(detail.counts?.memory || 0) + (detail.counts?.glossary || 0)}
                </p>
              )}
            {detail.files != null && <p>Ficheiros incluídos · {detail.files}</p>}
            {detail.kind === "memory" && <p>Entradas incluídas · {detail.counts?.entry || 0}</p>}
            {detail.terms != null && <p>Termos incluídos · {detail.terms}</p>}
            {detail.uses != null && <p>Projetos que utilizam esta coleção · {detail.uses}</p>}
            {!!detail.shared_entries && (
              <p>Excertos partilhados que permanecem noutras memórias · {detail.shared_entries}</p>
            )}
            {!!detail.shared?.length && (
              <p>Recursos que continuam disponíveis · {detail.shared.join(", ")}</p>
            )}
            <p>
              {permanent ? "Esta ação é definitiva." : "Podes restaurar este item no Lixo."}{" "}
              {["project", "document"].includes(item.kind) &&
                !permanent &&
                "As tarefas em curso serão canceladas."}
            </p>
          </>
        )}
        {error && <Notice error>{error}</Notice>}
        <div className="actions">
          <button className="button" disabled={busy} onClick={close}>
            Cancelar
          </button>
          <button
            className={permanent ? "button danger" : "button primary"}
            disabled={!detail || busy}
            onClick={() => void submit()}
          >
            {busy ? "A eliminar…" : action}
          </button>
        </div>
      </div>
    </Modal>
  );
}
export function DeleteItem({
  kind,
  label = "Eliminar",
  iconOnly = false,
  id,
  name,
  done = () => {},
  before,
}: {
  kind: Kind;
  label?: string;
  iconOnly?: boolean;
  id: string;
  name: string;
  done?: () => void;
  before?: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const summary =
    (kind === "entry" || kind === "term") && name.length > 160 ? name.slice(0, 157) + "…" : name;
  return (
    <>
      <button
        type="button"
        className={iconOnly ? "delete-item icon-btn" : "delete-item"}
        aria-label={label + " " + summary}
        title={iconOnly ? label : undefined}
        onClick={() => setOpen(true)}
      >
        <Icon name="trash" />
        {!iconOnly && label}
      </button>
      {open && (
        <Confirm
          item={{ kind, id, name: summary }}
          close={() => setOpen(false)}
          done={done}
          before={before}
        />
      )}
    </>
  );
}

export function Trash({ refresh }: { refresh: () => Promise<void> }) {
  const [list, setList] = useState<TrashList | null>(null);
  const items = list?.items,
    snapshot = list?.snapshot;
  const [confirmAll, setConfirmAll] = useState(false);
  const [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [chosen, setChosen] = useState<Item | null>(null),
    [busy, setBusy] = useState(""),
    [query, setQuery] = useState("");
  const feedback = useContext(TrashFeedback);
  useEffect(() => {
    let live = true;
    request<TrashList>("/api/trash?snapshot=1")
      .then((v) => {
        if (live) setList(v);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [revision]);
  const update = () => {
    setList((current) => current && { ...current, snapshot: "" });
    setRevision((v) => v + 1);
    void refresh().catch((e) => setError(e.message));
  };
  async function empty() {
    if (busy || !snapshot) return;
    setError("");
    setBusy("all");
    try {
      const result = await request<{ message?: string } | undefined>("/api/trash", "DELETE", {
        snapshot,
      });
      feedback(result?.message || "Lixo esvaziado.");
      setList({ items: [], snapshot: "" });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
      setConfirmAll(false);
      setQuery("");
      update();
    }
  }
  async function restore(i: Item) {
    setError("");
    setBusy(endpoint(i));
    try {
      await request(endpoint(i) + "/restore", "POST");
      feedback("«" + i.name + "» foi restaurado.");
      update();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  const visible = items?.filter((i) =>
    (i.name + " " + names[i.kind]).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <>
      <header className="page-head">
        <h1>Lixo</h1>
        {!!items?.length && (
          <button
            className="button destructive"
            disabled={!!busy || !snapshot}
            onClick={() => setConfirmAll(true)}
          >
            <Icon name="trash" />
            Apagar tudo
          </button>
        )}
        {!!items?.length && <Search value={query} onChange={setQuery} label="Pesquisar no Lixo" />}
      </header>
      {error && (
        <Notice error onClose={() => setError("")}>
          {error}
        </Notice>
      )}
      {visible?.map((i) => (
        <article className="trash-row" key={endpoint(i)}>
          <div>
            <strong>{i.name}</strong>
            <small>
              {names[i.kind]} · {timeLabel(i.created!)}
            </small>
          </div>
          <div className="actions">
            <button className="button" disabled={!!busy} onClick={() => void restore(i)}>
              {busy === endpoint(i) ? "A restaurar…" : "Restaurar"}
            </button>
            <button className="delete-item" onClick={() => setChosen(i)}>
              Eliminar definitivamente
            </button>
          </div>
        </article>
      ))}
      {!visible?.length && !error && (
        <p className="empty">
          {!items
            ? "A abrir o Lixo…"
            : query
              ? "Nenhum item corresponde à pesquisa."
              : "O Lixo está vazio."}
        </p>
      )}
      {confirmAll && items && (
        <Modal
          title="Apagar todo o Lixo?"
          onClose={() => {
            if (!busy) setConfirmAll(false);
          }}
        >
          <div className="stack">
            <p>
              Vais apagar definitivamente {items.length === 1 ? "1 item" : items.length + " itens"}{" "}
              do Lixo e os respetivos ficheiros. Esta ação é irreversível.
            </p>
            {visible?.length !== items.length && <p>Inclui os itens ocultos pela pesquisa.</p>}
            <div className="actions">
              <button className="button" disabled={!!busy} onClick={() => setConfirmAll(false)}>
                Cancelar
              </button>
              <button className="button danger" disabled={!!busy} onClick={() => void empty()}>
                {busy ? "A apagar…" : "Apagar tudo"}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {chosen && <Confirm item={chosen} permanent close={() => setChosen(null)} done={update} />}
    </>
  );
}
