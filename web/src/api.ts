export async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const init: RequestInit = {
    method,
    credentials: "same-origin",
    headers: method === "GET" ? {} : { "X-Nox-Scribe": "1" },
  };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  const response = await fetch(path, init);
  return await decodeResponse<T>(response);
}

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
async function decodeResponse<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new HttpError(response.status, data.error || `Pedido falhou (${response.status})`);
  return data as T;
}

// Keep only a validator in memory. Unchanged documents do not need to be parsed and redrawn.
export async function readIfChanged<T>(path: string, etag: string) {
  const response = await fetch(path, {
    credentials: "same-origin",
    cache: "no-store",
    headers: etag ? { "If-None-Match": etag } : {},
  });
  if (response.status === 304) return null;
  return { value: await decodeResponse<T>(response), etag: response.headers.get("ETag") || "" };
}
