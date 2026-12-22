"""Local-only oMLX chat transport. Never return raw provider errors to the editor."""

from __future__ import annotations
from collections.abc import Callable
import json
import os
import urllib.error
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        raise ValueError("oMLX returned a redirect; external inference is refused")


def local_model_url() -> str:
    value = os.getenv("OMLX_BASE_URL", "http://host.docker.internal:8000/v1").rstrip(
        "/"
    )
    parsed = urllib.parse.urlparse(value)
    if (
        parsed.username is not None
        or parsed.query
        or parsed.fragment
        or parsed.scheme != "http"
        or parsed.hostname
        not in {
            "host.docker.internal",
            "localhost",
            "127.0.0.1",
        }
    ):
        raise ValueError("OMLX_BASE_URL must point to the local Mac host")
    return value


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
        return RuntimeError("O oMLX recusou a chave. Confere OMLX_API_KEY.")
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
            "Modelo indisponível. Confere o identificador do modelo carregado."
        )
    if "aborted" in text:
        return RuntimeError("O servidor interrompeu o pedido (Request aborted).")
    return RuntimeError("Erro do oMLX. Testa a ligação e confirma as opções do modelo.")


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


def stream_completion(response, activity: Activity | None, json_output: bool) -> dict:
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
                "O oMLX enviou um evento de streaming incompleto ou inválido."
            ) from error
        if not isinstance(frame, dict):
            raise ValueError("O oMLX enviou um evento de streaming inválido.")
        if "error" in frame or "detail" in frame:
            raise completion_error(frame)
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
            "A ligação ao oMLX terminou antes de o segmento estar concluído."
        )
    return {
        "choices": [{"finish_reason": reason, "message": {"content": "".join(parts)}}]
    }


def chat(
    model: str,
    system: str,
    user: str,
    *,
    json_output: bool = False,
    thinking: bool | None = None,
    activity: Activity | None = None,
    json_mode: bool = True,
) -> str:
    endpoint = local_model_url() + "/chat/completions"
    payload = {
        "model": model,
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
    headers = {"Content-Type": "application/json"}
    if key := os.getenv("OMLX_API_KEY"):
        headers["Authorization"] = "Bearer " + key
    elif urllib.parse.urlparse(endpoint).hostname == "host.docker.internal":
        raise ValueError("OMLX_API_KEY is required for the Docker-to-host connection")
    request = urllib.request.Request(
        endpoint, json.dumps(payload).encode(), headers=headers, method="POST"
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect)
    if activity:
        activity("waiting", "")
    try:
        with opener.open(
            request, timeout=int(os.getenv("OMLX_TIMEOUT_SECONDS", "600"))
        ) as response:
            media_type = getattr(response, "headers", {}).get("Content-Type", "")
            if media_type.partition(";")[0].strip().lower() == "text/event-stream":
                body = stream_completion(response, activity, json_output)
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
            "Sem resposta do oMLX. Confirma o servidor e testa a ligação."
        ) from error
    except json.JSONDecodeError as error:
        raise ValueError(
            "O oMLX devolveu JSON inválido. Confirma a API local."
        ) from error
    if isinstance(body, dict) and ("error" in body or "detail" in body):
        raise completion_error(body)
    choices = body.get("choices") if isinstance(body, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ValueError("A resposta do oMLX não contém uma escolha de chat.")
    choice = choices[0]
    reason = choice.get("finish_reason")
    if reason == "length":
        raise CompletionLimitError("O limite de tokens interrompeu a resposta.")
    if reason not in (None, "stop"):
        raise ValueError("O oMLX interrompeu a geração. Verifica os limites do modelo.")
    message = choice.get("message")
    if not isinstance(message, dict):
        raise ValueError("A resposta do oMLX não contém uma mensagem.")
    if message.get("refusal"):
        raise ValueError("O modelo recusou o pedido.")
    content = message.get("content")
    if isinstance(content, str) and content.lstrip().startswith("<think>"):
        _, end, content = content.partition("</think>")
        if not end:
            content = ""
        content = content.lstrip()
    if not isinstance(content, str) or not content.strip():
        raise ValueError("O oMLX devolveu uma mensagem sem texto final.")
    return content
