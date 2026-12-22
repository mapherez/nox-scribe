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
  download,
  running,
  failed,
  busy,
  formatValue,
  setFormat,
  openFilter,
  onDeleted,
  onExport,
  openBlock,
}: {
  doc: Doc;
  project: Project;
  progress: Progress;
  reader: boolean;
  warnings: number;
  versions: Version[];
  download?: Version;
  running?: Job;
  failed?: Job;
  busy: boolean;
  formatValue: string;
  setFormat: (value: string) => void;
  openFilter: (filter: "missing" | "pending" | "suggestions" | "warnings") => void;
  onDeleted?: () => void;
  onExport: (delivery: "draft" | "final") => void;
  openBlock?: (id: string) => void;
}) {
  const [removed, setRemoved] = useState("");
  const first = doc.blockers?.find((b) => b.block_id);
  const locked = doc.status !== "ready" || busy || running?.kind === "export";
  const draftBlocked = doc.blockers?.some((b) => ["empty", "structure", "anchor"].includes(b.code));
  const lang = doc.target_lang || project.target_lang;
  const missing = progress.total - progress.translated,
    unapproved = progress.total - progress.approved;
  return (
    <div className="stack">
      <h3>{doc.name}</h3>
      {download && (
        <Notice>
          <a className="button primary" href={"/api/exports/" + download.id}>
            <Icon name="download" />
            Descarregar {download.filename}
          </a>
        </Notice>
      )}
      {!reader && (
        <>
          <div className="export-checks">
            <strong>Documento inteiro</strong>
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
                {progress.suggestions === 1
                  ? "1 sugestão por decidir"
                  : progress.suggestions + " sugestões por decidir"}
              </button>
            )}
            {!!warnings && (
              <button
                className="text-action"
                onClick={() => {
                  openFilter("warnings");
                }}
              >
                {warnings === 1 ? "1 segmento com avisos" : warnings + " segmentos com avisos"}
              </button>
            )}
          </div>
          {!missing && (
            <>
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
              {doc.warnings?.map((warning, i) => (
                <p key={i}>{warning}</p>
              ))}
              {doc.format !== formatValue && (
                <p>
                  A conversão pode perder estilos, ligações, notas e outros elementos do formato
                  original. Confere a cópia antes da entrega.
                </p>
              )}
              <label>
                Nome do rascunho
                <output>{exportName(doc, lang, formatValue, true)}</output>
              </label>
            </>
          )}
          {doc.pair_reason && <p>Confirma as línguas antes da entrega final.</p>}
          {first && !missing && (
            <button className="text-action" onClick={() => openBlock?.(first.block_id)}>
              Abrir primeiro impedimento · {first.message}
            </button>
          )}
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
            <>
              <button
                className={unapproved || first || doc.pair_reason ? "button primary" : "button"}
                disabled={locked || draftBlocked}
                onClick={() => onExport("draft")}
              >
                Exportar rascunho
              </button>
              {unapproved > 0 && (
                <p className="muted">
                  Para exportar a versão final, aprova todos os segmentos e resolve os avisos que
                  impedem a entrega.
                </p>
              )}
              <label>
                Nome da versão final<output>{exportName(doc, lang, formatValue, false)}</output>
              </label>
              <button
                className={unapproved || first || doc.pair_reason ? "button" : "button primary"}
                disabled={locked || !!unapproved || !!doc.blockers?.length || !!doc.pair_reason}
                onClick={() => onExport("final")}
              >
                Exportar versão final
              </button>
            </>
          )}
          {running?.kind === "export" && <p role="status">A preparar o ficheiro…</p>}
          {failed?.kind === "export" && <Notice error>{failed.error}</Notice>}
        </>
      )}
      <h3>Ficheiros disponíveis</h3>
      {removed && <p role="status">{removed} foi movido para o Lixo.</p>}
      {versions.map((v) => (
        <div className="trash-row" key={v.id}>
          <div>
            {v.id === download?.id ? (
              <>
                <strong>{v.filename}</strong>
                <small>{timeLabel(v.created)}</small>
              </>
            ) : (
              <a className="download" href={"/api/exports/" + v.id}>
                <Icon name="download" />
                <span>
                  Descarregar {v.filename}
                  <small>{timeLabel(v.created)}</small>
                </span>
              </a>
            )}
            {v.summary ? (
              <details>
                <summary>
                  {v.summary.delivery === "final" ? "Versão final" : "Rascunho"} ·{" "}
                  {v.summary.source_lang} → {v.summary.target_lang} · revisão {v.summary.revision}
                </summary>
                <p>
                  {v.summary.approved} de {v.summary.total} aprovados · {v.summary.reviewed}{" "}
                  revistos pela IA · {v.summary.pending} avisos pendentes
                </p>
                {v.summary.exceptions.map((q, i) => (
                  <p key={i}>
                    {q.block_id} · {q.actor} · {q.reason}
                  </p>
                ))}
                {v.summary.exclusions.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </details>
            ) : (
              <small>Exportação antiga · línguas e verificações por confirmar</small>
            )}
          </div>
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
