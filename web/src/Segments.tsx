import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./ui";
import {
  decodeDocxEntities,
  language,
  proposal,
  wordDiff,
  type Block,
  type Finding,
  type Project,
  type Term,
} from "./workspace";
const reviewLabels: Record<string, string> = {
  meaning: "Sentido",
  accuracy: "Sentido",
  locale: "Convenções locais",
  formatting: "Formatação",
  preference: "Preferência",
  terminology: "Terminologia",
  fluency: "Fluidez",
  style: "Estilo",
  minor: "Ligeira",
  major: "Grave",
  critical: "Crítica",
};
export function Diff({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => wordDiff(before, after), [before, after]);
  return (
    <span className="diff">
      {parts.map((p, i) =>
        p.type === "add" ? (
          <ins key={i}>{p.text}</ins>
        ) : p.type === "remove" ? (
          <del key={i}>{p.text}</del>
        ) : (
          p.text
        ),
      )}
    </span>
  );
}
function ReviewItem({
  issue,
  b,
  value,
  reader,
  locked,
  decide,
}: {
  issue: Finding;
  b: Block;
  value: string;
  reader: boolean;
  locked: boolean;
  decide: (b: Block, action: string, extra?: Record<string, unknown>) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [editing, setEditing] = useState(false);
  const [replacement, setReplacement] = useState(issue.after);
  const stale = issue.base_version !== (b.version ?? 0) || value !== b.target;
  const serious = ["major", "critical"].includes(issue.severity);
  const protectedChange = issue.qa?.some((q) =>
    ["empty", "structure", "placeholder", "anchor"].includes(q.type),
  );
  const extra = {
    issue_id: issue.id,
    proposal: issue.proposed,
    reason: reason.trim(),
    base_version: b.version ?? 0,
  };
  const contents = (
    <>
      {issue.source_span && (
        <p>
          Original · <q>{issue.source_span}</q>
        </p>
      )}
      <p>{issue.explanation}</p>
      <p>
        <Diff before={issue.before} after={editing ? replacement : issue.after} />
      </p>
      {issue.qa?.map((q, i) => (
        <p key={i}>Na proposta · {q.message}</p>
      ))}
      {stale && (
        <p role="status">
          A versão mudou. Volta a rever o segmento antes de aplicar esta proposta.
        </p>
      )}
      {!reader && (
        <>
          {editing && (
            <label>
              Substituir o trecho por
              <textarea value={replacement} onChange={(e) => setReplacement(e.target.value)} />
            </label>
          )}
          {serious && (
            <label>
              Motivo da rejeição
              <input value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          )}
          <div className="actions">
            <button
              className="button primary"
              disabled={
                locked ||
                stale ||
                (!editing && protectedChange) ||
                (editing && replacement === issue.before)
              }
              onClick={() =>
                void decide(b, "apply_suggestion", {
                  ...extra,
                  replacement: editing ? replacement : undefined,
                  reason: "",
                })
              }
            >
              {editing ? "Aplicar edição" : "Aplicar alteração"}
            </button>
            <button
              className="text-action"
              disabled={locked || stale}
              onClick={() => setEditing(!editing)}
            >
              {editing ? "Cancelar edição" : "Editar proposta"}
            </button>
            <button
              className="text-action"
              disabled={locked || (serious && !reason.trim())}
              onClick={() => void decide(b, "reject_suggestion", extra)}
            >
              Rejeitar proposta
            </button>
          </div>
        </>
      )}
    </>
  );
  const title = [issue.severity, issue.category]
    .filter(Boolean)
    .map((k) => reviewLabels[k] || k)
    .join(" · ");
  return (
    <article className="proposal">
      <strong>{title || "Proposta anterior"}</strong>
      {contents}
    </article>
  );
}

function DocumentText({ text, formatted }: { text: string; formatted: boolean }) {
  if (!formatted) return <>{text}</>;
  // DOCX supports only bold, italic and escaped text. Treat every other tag as text.
  let bold = 0,
    italic = 0;
  return (
    <>
      {text.split(/(<\/?[bi]>)/g).map((part, i) => {
        switch (part) {
          case "<b>":
            bold++;
            return null;
          case "</b>":
            bold = Math.max(0, bold - 1);
            return null;
          case "<i>":
            italic++;
            return null;
          case "</i>":
            italic = Math.max(0, italic - 1);
            return null;
        }
        const plain = decodeDocxEntities(part);
        const content = italic ? <em key={i}>{plain}</em> : plain;
        return bold ? <strong key={i}>{content}</strong> : content;
      })}
    </>
  );
}
function TextEditor({
  value,
  onChange,
  label,
  lang,
  disabled,
  docx,
}: {
  value: string;
  onChange: (s: string) => void;
  label: string;
  lang: string;
  disabled: boolean;
  docx: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const e = ref.current;
    if (e) {
      e.style.height = "auto";
      e.style.height = e.scrollHeight + 3 + "px";
    }
  }, [value]);
  return (
    <textarea
      className="target-editor"
      data-excerpt-side="target"
      data-docx={docx}
      ref={ref}
      lang={lang}
      dir="auto"
      rows={1}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      placeholder="Escrever tradução…"
    />
  );
}
export function SegmentRow({
  b,
  selected,
  num,
  value,
  reader,
  locked,
  project,
  docx,
  terms,
  choose,
  edit,
  decide,
  showMemory,
  saveExcerpt,
  excerptNotice,
  approve,
  advance,
}: {
  b: Block;
  selected: boolean;
  num: number;
  value: string;
  reader: boolean;
  locked: boolean;
  project: Project;
  docx?: boolean;
  terms: Term[];
  choose: (id: string) => void;
  edit: (b: Block, v: string) => void;
  decide: (b: Block, action: string, extra?: Record<string, unknown>) => Promise<void>;
  showMemory: () => void;
  saveExcerpt: () => void;
  excerptNotice?: string;
  approve?: () => void;
  advance?: boolean;
}) {
  const [editingProposal, setEditingProposal] = useState(false);
  const [dismiss, setDismiss] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const suggestion = proposal(b);
  const related = selected
    ? terms.filter((t) => b.source.toLocaleLowerCase().includes(t.source.toLocaleLowerCase()))
    : [];
  const preview = selected && !!suggestion && !suggestion.issues?.length && !editingProposal;
  const warnings = selected
    ? b.qa?.map((q, i) => ({ q, i })).filter(({ q }) => q.type !== "number" || value === b.target)
    : undefined;
  return (
    <section
      id={"segment-" + b.id}
      data-excerpt-block={!reader && !locked && value.trim() && !preview ? b.id : undefined}
      className={"segment" + (selected ? " selected" : "")}
      aria-label={"Segmento " + num}
      tabIndex={-1}
    >
      <button
        className="segment-num"
        aria-label={
          "Selecionar segmento " +
          num +
          (b.status === "approved" ? " · Aprovado" : suggestion ? " · Sugestão pendente" : "")
        }
        onClick={() => choose(b.id)}
      >
        {num}
        {b.status === "approved" && <Icon name="check" />}
        {suggestion && (
          <span className="suggestion-mark">
            <Icon name="suggestion" />
          </span>
        )}
      </button>
      <div className="source prose" lang={project.source_lang}>
        <small className="mobile-label">Original · {language(project.source_lang)}</small>
        <span dir="auto" data-excerpt-side="source">
          <DocumentText text={b.meta?.rich_source ?? b.source} formatted={!!b.meta?.rich_source} />
        </span>
      </div>
      <div className="target">
        <small className="mobile-label">Tradução · {language(project.target_lang)}</small>
        {!selected ? (
          <button
            className={"target-preview prose" + (!value ? " placeholder" : "")}
            aria-label={"Abrir tradução do segmento " + num}
            lang={project.target_lang}
            data-excerpt-side="target"
            onClick={(e) => {
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) return;
              choose(b.id);
            }}
          >
            <DocumentText text={value || "Por traduzir"} formatted={b.meta?.kind === "docx"} />
          </button>
        ) : preview ? (
          <div className="prose" lang={project.target_lang}>
            <Diff before={value} after={suggestion.proposed} />
          </div>
        ) : reader ? (
          <div className="prose" lang={project.target_lang} dir="auto">
            <DocumentText text={value || "Por traduzir"} formatted={b.meta?.kind === "docx"} />
          </div>
        ) : (
          <TextEditor
            value={value}
            onChange={(v) => edit(b, v)}
            disabled={locked}
            docx={!!docx}
            lang={project.target_lang}
            label={"Tradução do segmento " + num}
          />
        )}
        {selected && !reader && !preview && b.meta?.kind === "docx" && /<\/?[bi]>/.test(value) && (
          <small>As marcas de negrito e itálico preservam a formatação do DOCX.</small>
        )}
        {selected && b.review_question && (
          <p className="proposal" role="status">
            Precisa de contexto · {b.review_question}
          </p>
        )}
        {selected &&
          suggestion?.issues?.map((issue) => (
            <ReviewItem
              key={issue.id}
              issue={issue}
              b={b}
              reader={reader}
              value={value}
              locked={locked}
              decide={decide}
            />
          ))}
        {selected && suggestion && !suggestion.issues?.length && (
          <div className="proposal">
            <strong>Alteração proposta</strong>
            <small>
              {[suggestion.category, suggestion.severity]
                .filter((v) => typeof v === "string" && v)
                .map((v) => reviewLabels[v] || v)
                .join(" · ")}
            </small>
            {typeof suggestion.explanation === "string" && <p>{suggestion.explanation}</p>}
            {suggestion.qa?.map((q, i) => (
              <p key={i}>Na proposta · {q.message}</p>
            ))}
            {!reader && (
              <>
                <div className="actions">
                  <button
                    className="button primary"
                    disabled={
                      locked ||
                      suggestion.qa?.some((q) =>
                        ["empty", "structure", "placeholder", "anchor"].includes(q.type),
                      ) ||
                      (suggestion.base_version != null && suggestion.base_version !== b.version) ||
                      value !== (suggestion.base_target ?? b.target)
                    }
                    onClick={() =>
                      void decide(b, "apply_suggestion", {
                        proposal: suggestion.proposed,
                      })
                    }
                  >
                    Aplicar alteração
                  </button>
                  <button
                    className="text-action"
                    disabled={locked}
                    onClick={() =>
                      void decide(b, "reject_suggestion", {
                        proposal: suggestion.proposed,
                      })
                    }
                  >
                    Manter a minha versão
                  </button>
                  <button
                    className="text-action"
                    onClick={() => setEditingProposal(!editingProposal)}
                  >
                    {editingProposal ? "Comparar" : "Editar"}
                  </button>
                </div>
                {((suggestion.base_version != null && suggestion.base_version !== b.version) ||
                  value !== (suggestion.base_target ?? b.target)) && (
                  <p>O texto mudou desde esta proposta. Podes comparar e editar a tua versão.</p>
                )}
              </>
            )}
          </div>
        )}
        {selected && !!related.length && (
          <div className="hints">
            <Icon name="book" />
            <strong>Glossário</strong>
            <span>
              {related
                .map(
                  (t) =>
                    t.source +
                    (t.ambiguous
                      ? " · confirma as línguas no glossário"
                      : (t.mode === "forbidden" ? " · evitar " : " → ") + t.target),
                )
                .join(" · ")}
            </span>
          </div>
        )}
        {selected && !!b.memory?.length && (
          <button className="text-action" onClick={showMemory}>
            Ver correspondências na memória
            {b.memory
              .filter((m) => m.conflict)
              .map((m) => (
                <span key={m.id}>
                  {" "}
                  · {m.name} diverge do glossário («{m.target}»)
                </span>
              ))}
          </button>
        )}
        {!!warnings?.length && (
          <div className="quality">
            {warnings.map(({ q, i }) => (
              <div key={q.type + "-" + i}>
                <div>
                  <Icon name="warning" />
                  <span>
                    {q.type === "number"
                      ? q.message.replace(
                          /^number: original /,
                          "Verifica os números na tradução guardada. Original ",
                        )
                      : q.message}
                    {q.dismissed && " · Dispensado: " + q.reason}
                  </span>
                  {!q.dismissed &&
                    !reader &&
                    !["empty", "structure", "placeholder", "anchor"].includes(q.type) && (
                      <button
                        className="text-action"
                        onClick={() => {
                          setDismiss(i);
                          setReason("");
                        }}
                      >
                        Dispensar
                      </button>
                    )}
                </div>
                {!q.dismissed && dismiss === i && (
                  <form
                    className="stack"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (reason.trim())
                        void decide(b, "dismiss_qa", {
                          qa_id: q.id,
                          qa_message: q.message,
                          reason,
                        });
                    }}
                  >
                    <label>
                      Justificação
                      <input
                        autoFocus
                        required
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </label>
                    <div className="actions">
                      <button className="button" disabled={locked}>
                        Guardar justificação
                      </button>
                      <button
                        type="button"
                        className="text-action"
                        onClick={() => setDismiss(null)}
                      >
                        Cancelar
                      </button>
                    </div>
                  </form>
                )}
              </div>
            ))}
          </div>
        )}
        {selected && !reader && !!value.trim() && !preview && (
          <div className="actions segment-actions">
            {approve && (
              <button
                className="button primary"
                aria-keyshortcuts="Control+Enter Meta+Enter"
                onClick={approve}
              >
                {advance ? "Aprovar e avançar" : "Aprovar"} <kbd>⌘ / Ctrl ↵</kbd>
              </button>
            )}
            {b.status === "approved" && !approve && <small>Aprovado</small>}
            <button
              type="button"
              className="button excerpt-open"
              disabled={locked}
              title="Escolher um excerto do original e da tradução para reutilizar."
              onClick={saveExcerpt}
            >
              <Icon name="memory" />
              Guardar na memória…
            </button>
            {selected && excerptNotice && (
              <p className="excerpt-success" role="status">
                <Icon name="check" />
                {excerptNotice}
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
