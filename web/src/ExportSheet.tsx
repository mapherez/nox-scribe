import { useState } from "react";
import { DeleteItem } from "./Trash";
import { Icon, Notice } from "./ui";
import {
  formatName,
  exportName,
  timeLabel,
  type Doc,
  type Project,
  type Progress,
  type Job,
  type Version,
} from "./workspace";
export function ExportSheet({
  doc,
  project,
  progress,
  reader,
  warnings,
  versions,
  running,
  failed,
  busy,
  formatValue,
  setFormat,
  openFilter,
  onDeleted,
  onExport,
}: {
  doc: Doc;
  project: Project;
  progress: Progress;
  reader: boolean;
  warnings: number;
  versions: Version[];
  running?: Job;
  failed?: Job;
  busy: boolean;
  formatValue: string;
  setFormat: (value: string) => void;
  openFilter: (filter: "missing" | "pending" | "suggestions" | "warnings") => void;
  onDeleted?: () => void;
  onExport: () => void;
}) {
  const [removed, setRemoved] = useState("");
  const missing = progress.total - progress.translated,
    unapproved = progress.total - progress.approved;
  return (
    <div className="stack">
      <h3>{doc.name}</h3>
      {!reader && (
        <>
          <div className="export-checks">
            <p>
              {progress.translated} de {progress.total} segmentos traduzidos
            </p>
            <p>
              {progress.approved} de {progress.total} segmentos aprovados
            </p>
            {unapproved > 0 && !missing && (
              <button
                className="text-action"
                onClick={() => {
                  openFilter("pending");
                }}
              >
                {unapproved} por aprovar · Abrir segmentos
              </button>
            )}
            {!!progress.suggestions && (
              <button
                className="text-action"
                onClick={() => {
                  openFilter("suggestions");
                }}
              >
                {progress.suggestions} sugestões por decidir
              </button>
            )}
            {!!warnings && (
              <button
                className="text-action"
                onClick={() => {
                  openFilter("warnings");
                }}
              >
                {warnings} segmentos com avisos
              </button>
            )}
          </div>
          <label>
            Formato
            <select value={formatValue} onChange={(e) => setFormat(e.target.value)}>
              {["docx", "md", "txt"].map((f) => (
                <option key={f} value={f}>
                  {formatName(f)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Nome do ficheiro
            <output>{exportName(doc, project.target_lang, formatValue, !!unapproved)}</output>
          </label>
          {missing > 0 ? (
            <div className="export-blocked">
              <p>
                {missing === 1
                  ? "Falta traduzir 1 segmento para exportar."
                  : "Faltam traduzir " + missing + " segmentos para exportar."}
              </p>
              <button className="text-action" onClick={() => openFilter("missing")}>
                Ver segmentos por traduzir <Icon name="arrow" />
              </button>
            </div>
          ) : (
            <button
              className="button primary"
              disabled={doc.status !== "ready" || busy || running?.kind === "export"}
              onClick={onExport}
            >
              {unapproved ? "Exportar rascunho" : "Exportar documento"}
            </button>
          )}
          {running?.kind === "export" && <p role="status">A preparar o ficheiro…</p>}
          {failed?.kind === "export" && <Notice error>{failed.error}</Notice>}
        </>
      )}
      <h3>Ficheiros disponíveis</h3>
      {removed && <p role="status">{removed} foi movido para o Lixo.</p>}
      {versions.map((v) => (
        <div className="trash-row" key={v.id}>
          <a className="download" href={"/api/exports/" + v.id}>
            <Icon name="download" />
            <span>
              {v.filename}
              <small>{timeLabel(v.created)}</small>
            </span>
          </a>
          {!reader && (
            <DeleteItem
              kind="export"
              id={v.id}
              name={v.filename}
              done={() => {
                setRemoved(v.filename);
                onDeleted?.();
              }}
            />
          )}
        </div>
      ))}
      {!versions.length && <p className="muted">Ainda não há exportações deste documento.</p>}
    </div>
  );
}
