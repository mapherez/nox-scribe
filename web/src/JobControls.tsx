import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Icon, Meter } from "./ui";
import type { Job, Thinking } from "./workspace";

export function ThinkingSelect({
  value,
  onChange,
}: {
  value: Thinking;
  onChange: (value: Thinking) => void;
}) {
  const help = useId();
  return (
    <div className="task-choice">
      <label htmlFor={help + "-select"}>Thinking</label>
      <select
        id={help + "-select"}
        value={value}
        aria-describedby={help}
        onChange={(e) => onChange(e.target.value as Thinking)}
      >
        <option value="default">Predefinição do modelo</option>
        <option value="on">Ativado</option>
        <option value="off">Desativado</option>
      </select>
      <small id={help} className="muted">
        Nos modelos compatíveis, pode melhorar a revisão e aumentar o tempo de resposta.
      </small>
    </div>
  );
}

export function PipelineOptions({
  model,
  reviewModel,
  reviewThinking,
  sample,
  change,
  summary,
}: {
  model: string;
  reviewModel: string;
  reviewThinking: Thinking;
  sample: boolean;
  summary: string;
  change: (v: { reviewModel?: string; reviewThinking?: Thinking; sample?: boolean }) => void;
}) {
  return (
    <div className="stack">
      <small>
        {summary} · Tradução com {model || "o modelo predefinido"}
      </small>
      <label>
        Modelo de revisão
        <input
          value={reviewModel}
          placeholder="Predefinição do projeto"
          onChange={(e) => change({ reviewModel: e.target.value })}
        />
      </label>
      <label>
        Raciocínio na revisão
        <select
          value={reviewThinking}
          onChange={(e) => change({ reviewThinking: e.target.value as Thinking })}
        >
          <option value="default">Predefinição do modelo</option>
          <option value="on">Ativado</option>
          <option value="off">Desativado</option>
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={sample}
          onChange={(e) => change({ sample: e.target.checked })}
        />{" "}
        Parar para avaliar após os primeiros cinco segmentos da primeira fase
      </label>
    </div>
  );
}

const outcomes: Record<string, string> = {
  translated: "Traduzidos",
  preserved: "Mantidos",
  approved: "Já aprovados",
  clear: "Revistos sem propostas",
  issues: "Com propostas",
  context: "Pedem contexto",
  stale: "Desatualizados",
  failed: "Falhados",
  undone: "Anulados",
};

function duration(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return s + " s";
  if (s < 3600) return Math.floor(s / 60) + " min " + (s % 60) + " s";
  return Math.floor(s / 3600) + " h " + Math.floor((s % 3600) / 60) + " min";
}

function phaseLabel(job: Job) {
  if (job.status === "paused") return "Amostra pronta";
  if (job.status === "cancelled") return "Cancelada";
  if (job.status === "done") return "Concluída";
  if (job.status === "queued") return "Em fila";
  if (job.phase === "review_compact")
    return "Limite de tokens atingido · A pedir apenas as correções";
  const part = /^review_part_(\d+)_(\d+)$/.exec(job.phase || "");
  if (part) return "A rever por partes · Excerto " + part[1] + " de " + part[2];
  if (job.phase === "waiting") return "A aguardar o modelo";
  if (job.phase === "processing") return "O modelo está a processar";
  if (job.phase === "generating") return job.kind === "review" ? "A rever" : "A traduzir";
  return "A processar";
}

function estimate(job: Job, now: number) {
  if (job.status !== "running" || job.progress < 2 || !job.completed_seconds) return 0;
  const left = job.total - job.progress;
  const average = job.completed_seconds / job.progress;
  const spent = job.segment_started ? Math.max(0, now - job.segment_started) : 0;
  if (left <= 0 || spent >= average) return 0;
  const seconds = left * average - spent;
  const step = seconds >= 60 ? 30 : 5;
  return Math.ceil(seconds / step) * step;
}

export function JobProgress({
  job,
  label,
  cancel,
}: {
  job: Job;
  label: string;
  cancel?: () => void;
}) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  const previewElement = useRef<HTMLParagraphElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    following.current = true;
  }, [job.id, job.segment]);
  useLayoutEffect(() => {
    const el = previewElement.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [job.id, job.segment, job.preview]);
  const active = job.status === "running";
  useEffect(() => {
    if (!active || !job.started) return;
    setNow(Date.now() / 1000);
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, [active, job.started]);
  const ai = job.kind === "translate" || job.kind === "review";
  const queued = job.status === "queued";
  const remaining = estimate(job, now);
  return (
    <section
      className="job-progress"
      aria-label={"Progresso da tarefa de " + label.toLocaleLowerCase()}
    >
      <div className="job-heading">
        <strong>
          {label}
          {ai && " · " + (job.section || "Documento inteiro")}
        </strong>
        {cancel && (active || queued) && (
          <button className="text-action" onClick={cancel}>
            <Icon name="close" /> Cancelar tarefa
          </button>
        )}
      </div>
      <div className="job-details" role="status">
        <span>
          {phaseLabel(job)}
          {active && !!job.segment && " · Segmento " + job.segment}
        </span>
        {job.total > 0 && (
          <span>
            Segmentos processados · {job.progress} de {job.total}
          </span>
        )}
        {job.parent_job && <span>Revisão após tradução</span>}
        {Object.entries(job.results || {}).map(([key, n]) => (
          <span key={key}>
            {outcomes[key] || key} · {n}
          </span>
        ))}
        {ai && job.total > job.progress && <span>Por processar · {job.total - job.progress}</span>}
        {!!remaining && <span>Cerca de {duration(remaining)} para terminar</span>}
      </div>
      {active && job.total > 0 && <Meter value={job.progress} total={job.total} label={label} />}
      {ai && (active || !!job.completed_seconds || job.enable_thinking != null) && (
        <details
          className="job-more"
          onToggle={(e) => {
            const el = previewElement.current;
            if (e.currentTarget.open && el && following.current) el.scrollTop = el.scrollHeight;
          }}
        >
          <summary>
            <Icon name="chevron" /> Detalhes da tarefa
          </summary>
          <div className="job-details">
            {job.model && <span>Modelo pedido · {job.model}</span>}
            {job.diagnostics?.prompt_version && (
              <span>
                Instruções v{job.diagnostics.prompt_version} · temperatura{" "}
                {job.diagnostics.temperature} ·{" "}
                {job.diagnostics.parameters_confirmed
                  ? "parâmetros confirmados"
                  : "parâmetros sem confirmação do servidor"}
              </span>
            )}
            {active && !!job.started && (
              <span>Tempo decorrido · {duration(now - job.started)}</span>
            )}
            {job.status === "done" && !!job.completed_seconds && (
              <span>
                Tempo de processamento ·{" "}
                {job.completed_seconds < 1 ? "<1 s" : duration(job.completed_seconds)}
              </span>
            )}
            {job.enable_thinking != null && (
              <span>Thinking pedido · {job.enable_thinking ? "Ativado" : "Desativado"}</span>
            )}
          </div>
          {active && job.kind === "translate" && job.preview && (
            <div className="job-preview">
              <small>Tradução em curso · pré-visualização</small>
              <p
                dir="auto"
                ref={previewElement}
                tabIndex={0}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 3;
                }}
              >
                {job.preview}
              </p>
            </div>
          )}
        </details>
      )}
    </section>
  );
}
