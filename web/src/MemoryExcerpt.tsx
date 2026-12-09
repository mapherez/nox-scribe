import type { ExcerptPick } from "./ExcerptSelection";
import { useEffect, useRef, useState } from "react";
import { request } from "./api";
import { Icon, Modal, Notice } from "./ui";
import { plainDocumentText, type Block } from "./workspace";

function ExcerptField({
  label,
  original,
  value,
  change,
  initiallyPicked,
}: {
  label: "Original" | "Tradução";
  original: string;
  value: string;
  change: (s: string) => void;
  initiallyPicked: boolean;
}) {
  const [expanded, setExpanded] = useState(!initiallyPicked);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const area = field.current;
    if (!area) return;
    const selectionChanged = () => {
      const picked = area.value.slice(area.selectionStart, area.selectionEnd).trim();
      if (picked) change(picked);
    };
    area.addEventListener("select", selectionChanged);
    area.addEventListener("selectionchange", selectionChanged);
    return () => {
      area.removeEventListener("select", selectionChanged);
      area.removeEventListener("selectionchange", selectionChanged);
    };
  }, [expanded, change]);
  return (
    <div className="excerpt-field">
      {expanded ? (
        <>
          <label>
            {label}
            <textarea readOnly value={original} rows={3} dir="auto" ref={field} />
          </label>
          <button
            type="button"
            className="text-action"
            onClick={() => {
              change(original);
              setExpanded(false);
            }}
          >
            {label === "Original" ? "Usar original inteiro" : "Usar tradução inteira"}
          </button>
        </>
      ) : (
        <strong>{label}</strong>
      )}
      {value && (
        <div className="excerpt-chosen">
          <Icon name="check" />
          <span dir="auto">{value}</span>
          {!expanded && (
            <button type="button" className="text-action" onClick={() => setExpanded(true)}>
              Alterar seleção
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function MemoryExcerpt({
  block,
  number,
  docx,
  pick,
  path,
  close,
  done,
}: {
  block: Block;
  number: number;
  docx: boolean;
  pick?: ExcerptPick;
  path: string;
  close: () => void;
  done: (s: string) => void;
}) {
  const original = block.source.trim();
  const translation = plainDocumentText(block.target, docx).trim();
  const [source, setSource] = useState(pick?.side === "source" ? pick.text : "");
  const [target, setTarget] = useState(pick?.side === "target" ? pick.text : "");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const whole = (!pick && !source && !target) || (source === original && target === translation);
  const valid =
    whole || (!!source && !!target && original.includes(source) && translation.includes(target));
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
              {
                source: whole ? original : source,
                target: whole ? translation : target,
                base_target: block.target,
              },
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
          Segmento {number} ·{" "}
          {pick?.side === "source"
            ? "Seleciona a tradução que corresponde ao excerto do original."
            : pick?.side === "target"
              ? "Seleciona o original que corresponde ao excerto da tradução."
              : "Seleciona uma passagem em cada língua para guardar o par."}
        </p>
        <fieldset disabled={busy} className="excerpt-fields">
          <ExcerptField
            label="Original"
            original={original}
            value={source}
            change={setSource}
            initiallyPicked={pick?.side === "source"}
          />
          <ExcerptField
            label="Tradução"
            original={translation}
            value={target}
            change={setTarget}
            initiallyPicked={pick?.side === "target"}
          />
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
