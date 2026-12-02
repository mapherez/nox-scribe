import { afterEach, expect, it, vi } from "vite-plus/test";
import { request, readIfChanged } from "./api";

afterEach(() => vi.unstubAllGlobals());

it("sends JSON mutations with the local anti-CSRF header and same-origin credentials", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ id: "p1" }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(
    request<{ id: string }>("/api/projects", "POST", { name: "Livro" }),
  ).resolves.toEqual({ id: "p1" });
  expect(fetchMock).toHaveBeenCalledWith("/api/projects", {
    method: "POST",
    credentials: "same-origin",
    headers: { "X-Nox-Scribe": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Livro" }),
  });
});

it("keeps the multipart boundary under the browser control", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  const body = new FormData();
  body.set("source_text", "Hello");
  await expect(request<void>("/api/documents", "POST", body)).resolves.toBeUndefined();
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  expect(init.body).toBe(body);
  expect(init.headers).toEqual({ "X-Nox-Scribe": "1" });
});

it("shows an API error instead of treating a failed request as success", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: "document unavailable" }), { status: 404 }),
      ),
  );
  await expect(request("/api/documents/missing")).rejects.toThrow("document unavailable");
});

it("keeps polling validators in memory and accepts an unchanged document without a JSON payload", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response('{"id":"d"}', { headers: { ETag: '"1"' } }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }));
  vi.stubGlobal("fetch", fetchMock);
  const doc = await readIfChanged<{ id: string }>("/api/documents/d", "");
  expect(doc?.value.id).toBe("d");
  expect(await readIfChanged("/api/documents/d", doc!.etag)).toBeNull();
  expect(fetchMock.mock.calls[1][1]).toMatchObject({
    cache: "no-store",
    headers: { "If-None-Match": '"1"' },
  });
});
