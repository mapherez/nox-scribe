import { useEffect, useState } from "react";
import { request } from "./api";
import { Icon, Modal, Notice } from "./ui";
import { timeLabel } from "./workspace";

type Task = {
  id: string;
  kind: "translate" | "review";
  section: string;
  status: string;
  created: number;
};
type Preview = {
  available: number;
  cleared: number;
  protected_examples?: number[];
  protected: number;
  restored: number;
  reason?: string;
  token: string;
};
const count = (n: number) => (n === 1 ? "1 segmento" : n + " segmentos");
const label = (task: Task) => (task.kind === "review" ? "Revisão" : "Tradução");

export function UndoTask({
  path,
  close,
  onRestored,
}: {
  path: string;
  close: () => void;
  onRestored: () => Promise<void>;
}) {
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [job, setJob] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [revision, setRevision] = useState(0);
  const task = tasks?.find((t) => t.id === job);
  useEffect(() => {
    let live = true;
    if (!tasks)
      request<Task[]>(path + "/undo")
        .then((items) => {
          if (live) {
            setTasks(items);
            setJob(items[0]?.id ?? "");
          }
        })
        .catch((e) => {
          if (live) setError(e.message);
        });
    else if (job)
      request<Preview>(path + "/undo/" + encodeURIComponent(job))
        .then((p) => {
          if (live) setPreview(p);
        })
        .catch((e) => {
          if (live) setError(e.message);
        });
    return () => {
      live = false;
    };
  }, [path, tasks, job, revision]);

  async function restore() {
    if (!preview?.available || busy) return;
    setBusy(true);
    setError("");
    setResult("");
    try {
      const data = await request<{ restored: number }>(
        path + "/undo/" + encodeURIComponent(job),
        "POST",
        { token: preview.token },
      );
      setResult(
        data.restored === 0
          ? "Os segmentos disponíveis já tinham sido repostos."
          : data.restored === 1
            ? "1 segmento reposto."
            : data.restored + " segmentos repostos.",
      );
      await onRestored();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPreview(null);
      setBusy(false);
      setRevision((n) => n + 1);
    }
  }
  return (
    <Modal
      title="Anular tradução ou revisão"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="undo-task stack">
        {error && (
          <Notice error>
            {error}{" "}
            <button
              type="button"
              className="text-action"
              disabled={busy}
              onClick={() => {
                setError("");
                setRevision((n) => n + 1);
              }}
            >
              Atualizar
            </button>
          </Notice>
        )}
        {tasks?.length === 0 ? (
          <p>
            Ainda não há traduções ou revisões concluídas neste documento que possam ser anuladas.
          </p>
        ) : (
          tasks && (
            <label>
              Tarefa a anular
              <select
                value={job}
                disabled={busy}
                onChange={(e) => {
                  setJob(e.target.value);
                  setPreview(null);
                  setResult("");
                  setError("");
                }}
              >
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {label(t)} · {t.section || "Documento inteiro"} · {timeLabel(t.created)}
                    {t.status === "failed"
                      ? " · Interrompida"
                      : t.status === "cancelled"
                        ? " · Cancelada"
                        : ""}
                  </option>
                ))}
              </select>
            </label>
          )
        )}
        {(!tasks || (task && !preview)) && !error && !result && (
          <p role="status">A verificar o histórico…</p>
        )}
        {preview && task && (
          <div className="undo-impact">
            {preview.available > 0 ? (
              <>
                <strong>{count(preview.available)} a repor</strong>
                <p>
                  {task.kind === "review"
                    ? "As propostas e o estado destes segmentos voltam ao que eram antes desta revisão."
                    : "O texto e o estado destes segmentos voltam ao que eram antes desta tradução."}
                </p>
                {!!preview.cleared && (
                  <p>
                    {count(preview.cleared)} {preview.cleared === 1 ? "volta" : "voltam"} a ficar
                    por traduzir.
                  </p>
                )}
              </>
            ) : (
              !preview.reason && (
                <strong>
                  {preview.restored > 0 && !preview.protected
                    ? "Tarefa já anulada."
                    : "Sem alterações disponíveis para repor."}
                </strong>
              )
            )}
            {preview.protected > 0 && (
              <p>
                {count(preview.protected)} {preview.protected === 1 ? "preservado" : "preservados"}{" "}
                por haver alterações posteriores ou histórico insuficiente.
                {!!preview.protected_examples?.length && (
                  <small className="undo-numbers">
                    {preview.protected_examples.length === 1 ? "Segmento " : "Segmentos "}
                    {preview.protected_examples.join(", ")}
                    {preview.protected_examples.length < preview.protected ? "…" : ""}
                  </small>
                )}
              </p>
            )}
            {preview.reason && <p>{preview.reason}</p>}
            {preview.restored > 0 && preview.available > 0 && (
              <small>Já repostos · {preview.restored}</small>
            )}
          </div>
        )}
        {result && (
          <p className="undo-success" role="status">
            <Icon name="check" />
            {result}
          </p>
        )}
        <div className="actions">
          <button type="button" className="button" disabled={busy} onClick={close}>
            {result || !preview?.available ? "Fechar" : "Cancelar"}
          </button>
          {task && !!preview?.available && (
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => void restore()}
            >
              <Icon name="undo" />
              {busy ? "A repor…" : task.kind === "review" ? "Anular revisão" : "Anular tradução"}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
