"""OpenAI-compatible chat transport. Never return raw provider errors to the editor."""

from __future__ import annotations
from collections.abc import Callable
from dataclasses import dataclass, field
import ipaddress
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        raise ValueError("Redirecionamento recusado. Indica o endereço direto da API.")


def model_base_url(raw: str) -> str:
    """Match the API base used for discovery in internal/app/settings.go."""
    raw = raw.strip()
    message = "Confere o URL da API nas Definições da aplicação."
    try:
        parsed = urllib.parse.urlsplit(raw)
        host = parsed.hostname or ""
        port = parsed.port
        if parsed.netloc.startswith("["):
            ipaddress.IPv6Address(host)
            valid_host = re.fullmatch(r"\[[0-9A-Fa-f:.]+\](?::[0-9]+)?", parsed.netloc)
        else:
            valid_host = re.fullmatch(
                r"[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.?(?::[0-9]+)?", parsed.netloc
            )
    except ValueError:
        raise ValueError(message) from None
    path = parsed.path.rstrip("/")
    if (
        not valid_host
        or port == 0
        or parsed.scheme not in {"http", "https"}
        or any(c in raw for c in "?#%")
        or not re.fullmatch(r"[!-~]+", raw)
        or not re.fullmatch(r"(?:/[a-zA-Z0-9._~+-]+)*", path)
        or any(part in (".", "..") for part in path.split("/"))
    ):
        raise ValueError(message)
    return f"{parsed.scheme}://{parsed.netloc}{path or '/v1'}"


@dataclass(frozen=True)
class LocalModel:
    name: str
    base_url: str
    key: str = field(repr=False)

    def request(self, path, data=None):
        base = model_base_url(self.base_url)
        if not self.key or not all(33 <= ord(c) <= 126 for c in self.key):
            raise ValueError("Confere a chave de API nas Definições da aplicação.")
        return urllib.request.Request(
            f"{base}/{path}",
            data,
            headers={
                "Authorization": "Bearer " + self.key,
                "Content-Type": "application/json",
            },
        )

    def verify_response(self, body):
        # Some compatible servers omit this field. Never accept a declared substitution.
        if isinstance(body, dict) and body.get("model") and body["model"] != self.name:
            raise ValueError(
                "O servidor respondeu com um modelo diferente. Confere a configuração do servidor do LLM."
            )

    def check_available(self):
        request = self.request("models")
        opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), NoRedirect
        )
        try:
            with opener.open(request, timeout=20) as response:
                body = json.loads(response.read(1 << 20))
        except urllib.error.HTTPError as error:
            error.close()
            raise completion_error({}, error.code) from error
        except OSError as error:
            raise RuntimeError(
                "Sem resposta do servidor do LLM. Testa a ligação nas Definições."
            ) from error
        except ValueError as error:
            raise ValueError(
                "O servidor do LLM não devolveu uma lista de modelos válida."
            ) from error
        models = body.get("data") if isinstance(body, dict) else None
        if not isinstance(models, list) or not any(
            isinstance(m, dict) and m.get("id") == self.name for m in models
        ):
            raise ValueError(
                "Modelo indisponível. Confere a lista nas Definições da aplicação e retoma a tarefa."
            )


def job_settings(db, review, options):
    # Read once per attempt. Never store the connection or credential in a job.
    config = dict(
        db.execute("""SELECT key,value FROM config WHERE key IN
        ('omlx_base_url','omlx_api_key','default_model','review_model','thinking','review_thinking')""")
    )
    primary = config.get("default_model", "").strip()
    if not primary:
        raise ValueError(
            "Escolhe um modelo nas Definições da aplicação e retoma a tarefa."
        )
    reviewer = config.get("review_model", "").strip() or primary
    initial_key = os.getenv("OMLX_API_KEY", "")
    initial_url = os.getenv("OMLX_BASE_URL") or (
        "http://host.docker.internal:8000/v1" if initial_key else ""
    )
    model = LocalModel(
        reviewer if review else primary,
        config.get("omlx_base_url", initial_url),
        config.get("omlx_api_key", initial_key),
    )
    for key in ("enable_thinking", "review_thinking", "review_model"):
        options.pop(key, None)
    thinking = config.get("review_thinking" if review else "thinking")
    if thinking in ("on", "off"):
        options["enable_thinking"] = thinking == "on"
    return model


class CompletionLimitError(ValueError):
    """The input or output did not fit in one completion."""


class ContextLimitError(CompletionLimitError):
    """The provider rejected the size of the input context."""


def completion_error(body: object, status: int | None = None) -> Exception:
    detail = (
        (body.get("error") or body.get("detail")) if isinstance(body, dict) else None
    )
    code = detail.get("code") if isinstance(detail, dict) else None
    message = detail.get("message") if isinstance(detail, dict) else detail
    text = message.lower() if isinstance(message, str) else ""
    if status in (401, 403):
        return RuntimeError(
            "O servidor do LLM recusou a chave. Confere a chave de API nas Definições."
        )
    if (
        code == "context_length_exceeded"
        or "prompt is too long" in text
        or "context length" in text
    ):
        return ContextLimitError("O pedido excedeu a janela de contexto do modelo.")
    if "out of memory" in text or "insufficient memory" in text:
        return RuntimeError(
            "Falta memória. Fecha outros modelos ou usa um modelo menor."
        )
    if status == 404 or "model not found" in text:
        return RuntimeError(
            "Modelo indisponível. Confere a lista de modelos nas Definições da aplicação."
        )
    if "aborted" in text:
        return RuntimeError("O servidor interrompeu o pedido (Request aborted).")
    return RuntimeError(
        "Erro do servidor do LLM. Testa a ligação e confirma as opções do modelo."
    )


Activity = Callable[[str, str], None]


def stream_events(response):
    data = []
    for raw in response:
        line = raw.decode("utf-8").rstrip("\r\n")
        if line.startswith("data:"):
            data.append(line[5:].lstrip(" "))
        elif not line and data:
            yield "\n".join(data)
            data.clear()
    if data:
        yield "\n".join(data)


def stream_completion(
    response, model: LocalModel, activity: Activity | None, json_output: bool
) -> dict:
    parts = []
    reason = None
    preview = prefix = ""
    for event in stream_events(response):
        if event == "[DONE]":
            break
        try:
            frame = json.loads(event)
        except ValueError as error:
            raise ValueError(
                "O servidor do LLM enviou um evento de streaming incompleto ou inválido."
            ) from error
        if not isinstance(frame, dict):
            raise ValueError(
                "O servidor do LLM enviou um evento de streaming inválido."
            )
        if "error" in frame or "detail" in frame:
            raise completion_error(frame)
        model.verify_response(frame)
        choices = frame.get("choices")
        if not choices:  # Usage and timing frames have no choice.
            continue
        choice = choices[0]
        delta = choice.get("delta") or {}
        if delta.get("refusal"):
            raise ValueError("O modelo recusou o pedido.")
        if delta.get("reasoning_content") and activity:
            activity("processing", "")
        content = delta.get("content")
        if isinstance(content, str) and content:
            parts.append(content)
            if activity:
                # Only expose ordinary translation text. Review JSON and inline
                # reasoning wrappers are handled after the response is complete.
                prefix = (prefix + content).lstrip()[:12]
                preview = (preview + content)[-1200:]
                hidden = (
                    not prefix
                    or prefix.startswith(("{", "<think"))
                    or "<think>".startswith(prefix)
                )
                activity("generating", "" if json_output or hidden else preview)
        if choice.get("finish_reason"):
            reason = choice["finish_reason"]
    if reason is None:
        raise ValueError(
            "A ligação ao servidor do LLM terminou antes de o segmento estar concluído."
        )
    return {
        "choices": [{"finish_reason": reason, "message": {"content": "".join(parts)}}]
    }


def chat(
    model: LocalModel,
    system: str,
    user: str,
    *,
    json_output: bool = False,
    thinking: bool | None = None,
    activity: Activity | None = None,
    json_mode: bool = True,
) -> str:
    payload = {
        "model": model.name,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        "temperature": 0.2,
        "stream": True,
    }
    if thinking is not None:
        payload["chat_template_kwargs"] = {"enable_thinking": thinking}
    if json_output and json_mode:
        payload["response_format"] = {"type": "json_object"}
    request = model.request("chat/completions", json.dumps(payload).encode())
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    if activity:
        activity("waiting", "")
    try:
        with opener.open(
            request, timeout=int(os.getenv("OMLX_TIMEOUT_SECONDS", "600"))
        ) as response:
            media_type = getattr(response, "headers", {}).get("Content-Type", "")
            if media_type.partition(";")[0].strip().lower() == "text/event-stream":
                body = stream_completion(response, model, activity, json_output)
            else:
                body = json.load(response)
    except urllib.error.HTTPError as error:
        with error:
            try:
                body = json.loads(error.read(16384))
            except ValueError:
                body = {}
        if (
            json_mode
            and json_output
            and error.code in (400, 422)
            and "response_format" in str(body).lower()
        ):
            return chat(
                model,
                system,
                user,
                json_output=True,
                thinking=thinking,
                activity=activity,
                json_mode=False,
            )
        raise completion_error(body, error.code) from error
    except (OSError, urllib.error.URLError) as error:
        raise RuntimeError(
            "Sem resposta do servidor do LLM. Confirma o servidor e testa a ligação."
        ) from error
    except json.JSONDecodeError as error:
        raise ValueError(
            "O servidor do LLM devolveu JSON inválido. Confirma a API do LLM."
        ) from error
    if isinstance(body, dict) and ("error" in body or "detail" in body):
        raise completion_error(body)
    model.verify_response(body)
    choices = body.get("choices") if isinstance(body, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ValueError(
            "A resposta do servidor do LLM não contém uma escolha de chat."
        )
    choice = choices[0]
    reason = choice.get("finish_reason")
    if reason == "length":
        raise CompletionLimitError("O limite de tokens interrompeu a resposta.")
    if reason not in (None, "stop"):
        raise ValueError(
            "O servidor do LLM interrompeu a geração. Verifica os limites do modelo."
        )
    message = choice.get("message")
    if not isinstance(message, dict):
        raise ValueError("A resposta do servidor do LLM não contém uma mensagem.")
    if message.get("refusal"):
        raise ValueError("O modelo recusou o pedido.")
    content = message.get("content")
    if isinstance(content, str) and content.lstrip().startswith("<think>"):
        _, end, content = content.partition("</think>")
        if not end:
            content = ""
        content = content.lstrip()
    if not isinstance(content, str) or not content.strip():
        raise ValueError("O servidor do LLM devolveu uma mensagem sem texto final.")
    return content
