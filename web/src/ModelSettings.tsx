import type { LeaveGuard } from "./Editor";
import { useEffect, useState } from "react";
import { request } from "./api";
import { Notice, useUnsavedChanges } from "./ui";
import type { Thinking } from "./workspace";

type Settings = {
  base_url: string;
  has_api_key: boolean;
  model: string;
  review_model: string;
  thinking: Thinking;
  review_thinking: Thinking;
};

type Diagnostic = {
  api: boolean;
  reachable: boolean;
  authenticated: boolean;
  available: boolean;
  generation: boolean;
  message: string;
};

function PhaseSettings({
  review = false,
  models,
  value,
  thinking,
  busy,
  choose,
  reason,
}: {
  review?: boolean;
  models: string[];
  value: string;
  thinking: Thinking;
  busy: boolean;
  choose: (v: string) => void;
  reason: (v: Thinking) => void;
}) {
  const phase = review ? "revisão" : "tradução";
  return (
    <>
      <label>
        Modelo de {phase}
        <select disabled={busy} value={value} onChange={(e) => choose(e.target.value)}>
          <option value="" disabled={!review}>
            {review ? "Usar o mesmo da tradução" : "Escolhe um modelo"}
          </option>
          {value && !models.includes(value) && (
            <option disabled value={value}>
              {value} · indisponível
            </option>
          )}
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </label>
      <label>
        Raciocínio na {phase}
        <select
          disabled={busy}
          value={thinking}
          onChange={(e) => reason(e.target.value as Thinking)}
        >
          <option value="default">Predefinição do modelo</option>
          <option value="on">Ativado</option>
          <option value="off">Desativado</option>
        </select>
      </label>
    </>
  );
}

export function ModelSettings({ guard }: { guard: LeaveGuard }) {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [retry, setRetry] = useState(0);
  const [diagnostic, setDiagnostic] = useState<Diagnostic | null>(null);

  useEffect(() => {
    let live = true;
    async function open() {
      try {
        const data = await request<Settings>("/api/settings");
        if (!live) return;
        setSaved(data);
        setForm(data);
        if (data.has_api_key) {
          setBusy(true);
          const list = await request<string[]>("/api/models", "POST", { base_url: data.base_url });
          if (live) setModels(list);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      } finally {
        if (live) setBusy(false);
      }
    }
    void open();
    return () => {
      live = false;
    };
  }, [retry]);

  function edit(fields: Partial<Settings>) {
    setForm((current) => current && { ...current, ...fields });
    setDiagnostic(null);
    setMessage("");
    setError("");
  }

  const dirty =
    !!key ||
    !!(
      form &&
      saved &&
      (Object.keys(form) as (keyof Settings)[]).some((field) => form[field] !== saved[field])
    );
  useUnsavedChanges(guard, dirty, busy && dirty);
  const url = form?.base_url.trim() || "";
  const reuseKey = saved?.has_api_key && url === saved.base_url;
  const connected = !!url && (!!key.trim() || reuseKey);
  const valid =
    !!form &&
    models?.includes(form.model) &&
    (!form.review_model || models.includes(form.review_model));
  async function run(action: "load" | "test" | "save", model?: string) {
    if (!form || !connected || busy) return;
    const connection = { base_url: url, api_key: key.trim() || undefined };
    setBusy(true);
    setError("");
    setMessage("");
    setDiagnostic(null);
    try {
      if (action === "load") {
        setModels(null);
        setModels(await request<string[]>("/api/models", "POST", connection));
      } else if (action === "test") {
        setDiagnostic(
          await request<Diagnostic>("/api/models/test", "POST", { ...connection, model }),
        );
      } else if (valid) {
        const { model, review_model, thinking, review_thinking } = form;
        await request("/api/settings", "PATCH", {
          ...connection,
          model,
          review_model,
          thinking,
          review_thinking,
        });
        const updated = { ...form, base_url: url, has_api_key: true };
        setSaved(updated);
        setForm(updated);
        setKey("");
        setMessage("Configuração guardada para todos os projetos.");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <div>
        <h2>Servidor do LLM</h2>
        <p className="muted">Tradução e revisão em todos os projetos</p>
      </div>
      <div className="stack">
        {form ? (
          <>
            {dirty && (
              <div className="actions">
                <small role="status">Alterações por guardar</small>
                <button
                  type="button"
                  className="text-action"
                  disabled={busy}
                  onClick={() => {
                    setForm(saved);
                    setModels(null);
                    setKey("");
                    setError("");
                    setMessage("");
                    setDiagnostic(null);
                    setRetry((v) => v + 1);
                  }}
                >
                  Descartar alterações
                </button>
              </div>
            )}
            <label>
              URL base da API
              <input
                type="url"
                disabled={busy}
                value={form.base_url}
                placeholder="https://llm.exemplo.pt/v1"
                onChange={(e) => {
                  setModels(null);
                  setKey("");
                  edit({ base_url: e.target.value, model: "", review_model: "" });
                }}
              />
            </label>
            <small>
              Usa o IP ou nome do servidor acessível a partir do Scribe. Por exemplo,
              <code> http://192.168.1.50:8000/v1</code>. Se indicares só o servidor, o Scribe
              acrescenta /v1. Se houver um caminho, indica a base completa da API.
            </small>
            {url && (
              <small>
                Os textos de tradução e revisão serão enviados para este servidor.{" "}
                {/^http:/i.test(url) &&
                  "Em HTTP, a chave e os textos circulam sem cifragem. Prefere HTTPS."}
              </small>
            )}
            <label>
              Chave de API
              <input
                type="password"
                autoComplete="new-password"
                value={key}
                disabled={busy}
                placeholder={
                  reuseKey
                    ? "Chave configurada · deixa em branco para manter"
                    : "Introduz a chave do servidor"
                }
                onChange={(e) => {
                  setKey(e.target.value);
                  setModels(null);
                  edit({});
                }}
              />
            </label>
            <div className="actions">
              <button
                className={models ? "button" : "button primary"}
                disabled={!connected || busy}
                onClick={() => void run("load")}
              >
                {models ? "Atualizar modelos" : "Carregar modelos"}
              </button>
            </div>
            {!models && !busy && saved?.model && (
              <small>
                Modelo em uso · {saved.model}
                {saved.review_model && " · Revisão · " + saved.review_model}
              </small>
            )}
            {busy && <small role="status">A contactar o servidor do LLM…</small>}
            {models?.length === 0 && (
              <p role="alert">
                O servidor não apresentou modelos. Carrega um modelo e atualiza a lista.
              </p>
            )}
            {models && models.length > 0 && (
              <>
                <PhaseSettings
                  models={models}
                  busy={busy}
                  value={form.model}
                  thinking={form.thinking}
                  choose={(model) => edit({ model })}
                  reason={(thinking) => edit({ thinking })}
                />
                <PhaseSettings
                  review
                  models={models}
                  busy={busy}
                  value={form.review_model}
                  thinking={form.review_thinking}
                  choose={(review_model) => edit({ review_model })}
                  reason={(review_thinking) => edit({ review_thinking })}
                />
                {((form.model && !models.includes(form.model)) ||
                  (form.review_model && !models.includes(form.review_model))) && (
                  <p role="alert">Modelo indisponível. Atualiza a lista ou escolhe outro modelo.</p>
                )}
                <small>O teste envia um pedido de exemplo sem documentos.</small>
                <div className="actions">
                  <button
                    className="button"
                    disabled={busy || !models.includes(form.model)}
                    onClick={() => void run("test", form.model)}
                  >
                    Testar ligação
                  </button>
                  {form.review_model && (
                    <button
                      className="button"
                      disabled={busy || !models.includes(form.review_model)}
                      onClick={() => void run("test", form.review_model)}
                    >
                      Testar revisor
                    </button>
                  )}
                </div>
                {diagnostic && (
                  <div role="status">
                    <p>{diagnostic.message}</p>
                    <small>
                      {[
                        ["API da aplicação", diagnostic.api],
                        ["Servidor", diagnostic.reachable],
                        ["Autenticação", diagnostic.authenticated],
                        ["Modelo", diagnostic.available],
                        ["Geração", diagnostic.generation],
                      ]
                        .map(([label, ok]) => label + " · " + (ok ? "OK" : "por confirmar"))
                        .join(" / ")}
                    </small>
                  </div>
                )}
                <div>
                  <button
                    className="button primary"
                    disabled={busy || !valid}
                    onClick={() => void run("save")}
                  >
                    Guardar configuração
                  </button>
                </div>
              </>
            )}
          </>
        ) : error ? (
          <button
            className="button"
            onClick={() => {
              setError("");
              setRetry((n) => n + 1);
            }}
          >
            Tentar novamente
          </button>
        ) : (
          <p role="status">A abrir definições…</p>
        )}
        {error && (
          <Notice error onClose={() => setError("")}>
            {error}
          </Notice>
        )}
        {message && <Notice onClose={() => setMessage("")}>{message}</Notice>}
      </div>
    </section>
  );
}
