import { useEffect, useRef, useState } from "react";
import { request } from "./api";
import { Icon, Modal, Notice } from "./ui";
import type { Block } from "./workspace";

function ExcerptField({
  label,
  original,
  value,
  change,
}: {
  label: string;
  original: string;
  value: string;
  change: (s: string) => void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [selection, setSelection] = useState("");
  const valid = !!value.trim() && original.includes(value.trim());
  return (
    <div className="excerpt-field">
      <label>
        {label}
        <textarea
          ref={area}
          rows={3}
          value={value}
          aria-invalid={!valid}
          onSelect={(e) => {
            const el = e.currentTarget;
            setSelection(el.value.slice(el.selectionStart, el.selectionEnd).trim());
          }}
          onChange={(e) => {
            change(e.target.value);
            setSelection("");
          }}
        />
      </label>
      <div className="excerpt-tools">
        <button
          type="button"
          className="text-action"
          disabled={!selection || selection === value.trim()}
          onClick={() => {
            change(selection);
            setSelection("");
            area.current?.focus();
          }}
        >
          Usar seleção
        </button>
        {value !== original && (
          <button
            type="button"
            className="text-action"
            onClick={() => {
              change(original);
              setSelection("");
            }}
          >
            Repor texto
          </button>
        )}
      </div>
      {!valid && (
        <small className="error-text">
          {value.trim()
            ? "Escolhe texto que faça parte deste segmento."
            : "Indica o excerto a guardar."}
        </small>
      )}
    </div>
  );
}

export function MemoryExcerpt({
  block,
  number,
  docx,
  path,
  close,
  done,
}: {
  block: Block;
  number: number;
  docx: boolean;
  path: string;
  close: () => void;
  done: (s: string) => void;
}) {
  const original = block.source.trim();
  const translation = (
    docx
      ? block.target
          .replace(/<\/?[bi]>/g, "")
          .replace(
            /&(lt|gt|amp);/g,
            (entity) => ({ "&lt;": "<", "&gt;": ">", "&amp;": "&" })[entity]!,
          )
      : block.target
  ).trim();
  const [source, setSource] = useState(original),
    [target, setTarget] = useState(translation);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const whole = source.trim() === original && target.trim() === translation;
  const valid =
    !!source.trim() &&
    !!target.trim() &&
    original.includes(source.trim()) &&
    translation.includes(target.trim());
  return (
    <Modal
      title="Guardar na memória do projeto"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="stack excerpt-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!valid || busy) return;
          setBusy(true);
          setError("");
          try {
            const { state } = await request<{ state: string }>(
              path + "/blocks/" + encodeURIComponent(block.id) + "/memory",
              "POST",
              { source: source.trim(), target: target.trim(), base_target: block.target },
            );
            done(
              state === "existing"
                ? "Esta entrada já estava na memória do projeto."
                : state === "restored"
                  ? "Entrada reposta na memória do projeto."
                  : whole
                    ? "Segmento guardado na memória do projeto."
                    : "Excerto guardado na memória do projeto.",
            );
          } catch (err) {
            setError((err as Error).message);
            setBusy(false);
          }
        }}
      >
        <p>
          Segmento {number} · Mantém em cada campo apenas o texto que queres reutilizar. Também
          podes selecionar uma passagem e escolher «Usar seleção».
        </p>
        <fieldset disabled={busy} className="excerpt-fields">
          <ExcerptField label="Original" original={original} value={source} change={setSource} />
          <ExcerptField label="Tradução" original={translation} value={target} change={setTarget} />
        </fieldset>
        {error && <Notice error>{error}</Notice>}
        <div className="actions">
          <button type="button" className="button" disabled={busy} onClick={close}>
            Cancelar
          </button>
          <button className="button primary" disabled={!valid || busy}>
            <Icon name="memory" />
            {busy ? "A guardar…" : whole ? "Guardar segmento inteiro" : "Guardar excerto"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

type Match = { id: string; name: string; source: string; target: string; exact: boolean };
export function SegmentMemory({ path, apply }: { path: string; apply?: (text: string) => void }) {
  const [matches, setMatches] = useState<Match[] | null>(null),
    [error, setError] = useState(""),
    [copied, setCopied] = useState(""),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    request<Match[]>(path)
      .then((items) => {
        if (live) setMatches(items);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [path, attempt]);
  return (
    <>
      {error && (
        <Notice error>
          {error}{" "}
          {matches === null && (
            <button
              className="text-action"
              onClick={() => {
                setError("");
                setAttempt((n) => n + 1);
              }}
            >
              Tentar novamente
            </button>
          )}
        </Notice>
      )}
      {!error && matches === null && <p role="status">A procurar correspondências…</p>}
      {matches?.map((m) => (
        <div className="reference-entry" key={m.id}>
          <small>
            {m.name} · {m.exact ? "Segmento completo" : "Excerto"}
          </small>
          <span>{m.source}</span>
          <strong>{m.target}</strong>
          {m.exact && apply ? (
            <button className="text-action" onClick={() => apply(m.target)}>
              Usar no rascunho
            </button>
          ) : (
            <button
              className="text-action"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(m.target);
                  setError("");
                  setCopied(m.id);
                } catch {
                  setError(
                    "Não foi possível copiar. Podes selecionar o texto da tradução para o copiar.",
                  );
                }
              }}
            >
              {copied === m.id ? "Copiado" : "Copiar tradução"}
            </button>
          )}
        </div>
      ))}
      {matches?.length === 0 && <p className="empty">Sem correspondências para este segmento.</p>}
    </>
  );
}
