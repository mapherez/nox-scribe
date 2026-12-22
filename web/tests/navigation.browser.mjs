import assert from "node:assert/strict";
import { readFile, readdir, mkdir } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "playwright-core";

// Load the production HTML/CSS/JS from disk. Every browser request is fulfilled in memory.
const origin = "https://scribe.invalid";
const root = new URL("../dist/", import.meta.url);
const assets = new Map([
  ["/", { body: await readFile(new URL("index.html", root)), contentType: "text/html" }],
]);
for (const name of await readdir(new URL("assets/", root))) {
  if (name.endsWith(".js") || name.endsWith(".css"))
    assets.set("/assets/" + name, {
      body: await readFile(new URL("assets/" + name, root)),
      contentType: name.endsWith(".js") ? "text/javascript" : "text/css",
    });
}
const project = {
  id: "atlas",
  name: "Atlas editorial",
  kind: "technical",
  context: "",
  tone: "",
  audience: "",
  source_lang: "en",
  target_lang: "pt-PT",
  model: "",
  role: "owner",
};
const original = {
  id: "manual",
  project_id: project.id,
  name: "Guia de instalação",
  status: "ready",
  mode: "translation",
  format: "docx",
  progress: { total: 2, translated: 1, approved: 0, suggestions: 0 },
  blocks: [
    {
      id: "s1",
      source: "Installation guide",
      target: "Guia de instalação",
      status: "edited",
      meta: { heading: true },
    },
    { id: "s2", source: "Select a language to continue.", target: "", status: "pending" },
  ],
};
const review = { ...original, id: "report", name: "Relatório de tradução", mode: "review" };
const sections = [
  "Início",
  "Projetos",
  "Tradução",
  "Revisão",
  "Glossários",
  "Memórias",
  "Colaboradores",
  "Definições",
  "Lixo",
];

async function fixture(browser, owner = true, contextOptions = {}) {
  const people = [
    {
      email: "leonor@example.test",
      name: "Leonor Silva",
      last_access: 1795824000,
      projects: { atlas: "reader" },
    },
  ];
  const context = await browser.newContext({
    serviceWorkers: "block",
    locale: "pt-PT",
    ...contextOptions,
  });
  const unexpected = [];
  let settings = {
    base_url: "",
    has_api_key: false,
    model: "",
    review_model: "",
    thinking: "default",
    review_thinking: "default",
  };
  await context.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    const method = req.method();
    if (url.origin === origin) {
      const file = assets.get(path);
      if (file) return route.fulfill(file);
      if (path === "/favicon.ico") return route.fulfill({ status: 204 });
      if (path === "/api/trash") return route.fulfill({ json: { items: [], snapshot: "empty" } });
      if (path === "/api/me")
        return route.fulfill({
          json: {
            Subject: "sample",
            Name: "Inês Costa",
            Email: "ines@example.test",
            Owner: owner,
            RenewLogin: false,
          },
        });
      if (path === "/api/projects")
        return route.fulfill({ json: [{ ...project, role: owner ? "owner" : "reader" }] });
      if (path === "/api/documents" || path === "/api/projects/atlas/documents")
        return route.fulfill({ json: [original, review] });
      if (path === "/api/documents/manual" || path === "/api/documents/report")
        return route.fulfill({ json: path.endsWith("manual") ? original : review });
      if (path === "/api/collaborators" && method === "GET") return route.fulfill({ json: people });
      if (path === "/api/collaborators" && method === "POST") {
        assert(owner);
        const p = { email: req.postDataJSON().email, name: "", last_access: 0, projects: {} };
        people.push(p);
        return route.fulfill({ status: 201, json: p });
      }
      if (path.startsWith("/api/projects/atlas/members/") && method === "PUT") {
        assert(owner);
        const p = people.find((c) => c.email === decodeURIComponent(path.split("/").at(-1)));
        assert(p);
        p.projects.atlas = req.postDataJSON().role;
        return route.fulfill({ json: { role: p.projects.atlas } });
      }
      if (path === "/api/settings") {
        assert(owner);
        if (method === "PATCH") {
          const { api_key, ...data } = req.postDataJSON();
          assert.equal(api_key, "synthetic");
          settings = { ...data, has_api_key: true };
          return route.fulfill({ status: 204 });
        }
        return route.fulfill({ json: settings });
      }
      if (path === "/api/models") {
        assert(owner);
        assert.equal(method, "POST");
        const data = req.postDataJSON();
        assert.equal(data.base_url, "https://llm.example.test/equipa/v1");
        assert.equal(data.api_key, settings.has_api_key ? undefined : "synthetic");
        return route.fulfill({ json: ["primeiro", "modelo-equipa", "revisor"] });
      }
      if (
        ["/api/projects/atlas/terms", "/api/glossaries", "/api/memories"].includes(path) ||
        /^\/api\/documents\/(manual|report)\/(jobs|exports|history)$/.test(path)
      )
        return route.fulfill({ json: [] });
    }
    unexpected.push(method + " " + url.href);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  page.on("pageerror", (error) => unexpected.push(error.message));
  return { context, page, unexpected };
}
const narrow = (page) => page.viewportSize().width <= 960;
const menu = (page) => page.getByRole("button", { name: "Abrir menu de navegação" });
async function openNavigation(page) {
  if (narrow(page)) {
    if (!(await page.locator("#navigation-drawer").evaluate((el) => el.open)))
      await menu(page).click();
    await page.waitForFunction(() => {
      const d = document.querySelector("#navigation-drawer");
      return d?.open && Math.abs(d.getBoundingClientRect().left) < 1;
    });
  }
  const nav = page.getByRole("navigation", { name: "Navegação principal" });
  await nav.getByRole("link").first().waitFor({ state: "visible" });
  return nav;
}
async function closed(page) {
  await page.waitForFunction(
    () =>
      !history.state?.scribeMenu &&
      !document.querySelector("#navigation-drawer")?.open &&
      document.documentElement.style.overflow !== "hidden",
  );
}
async function follow(page, name) {
  const nav = await openNavigation(page);
  await nav.getByRole("link", { name, exact: true }).click();
  if (narrow(page)) await closed(page);
}
async function layout(page) {
  if (narrow(page)) {
    assert.equal(await menu(page).getAttribute("aria-expanded"), "false");
    assert.equal(await page.getByRole("navigation", { name: "Navegação principal" }).count(), 0);
    const bar = await page.locator(".mobile-bar").boundingBox(),
      button = await menu(page).boundingBox();
    assert(bar.height <= 56 && button.width >= 44 && button.x < 16);
  }
  const nav = await openNavigation(page);
  assert.deepEqual(await nav.getByRole("link").allTextContents(), sections);
  assert.equal(await nav.locator("[aria-current=page]").count(), 1);
  for (const link of await nav.getByRole("link").all()) {
    await link.scrollIntoViewIfNeeded();
    assert(
      await link.evaluate((a) => {
        const b = a.getBoundingClientRect(),
          container = a.parentElement.getBoundingClientRect();
        return (
          b.left >= container.left - 1 &&
          b.right <= container.right + 1 &&
          b.height >= 36 &&
          a.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
        );
      }),
      await link.textContent(),
    );
  }
  if (narrow(page)) {
    const bounds = await page.getByRole("dialog", { name: "Menu de navegação" }).boundingBox();
    assert(bounds.x < 1 && bounds.y < 1 && bounds.width <= page.viewportSize().width - 48);
    await page.getByRole("button", { name: "Fechar menu" }).click();
    await closed(page);
  } else {
    const control = await page
        .getByRole("button", { name: "Recolher barra lateral" })
        .boundingBox(),
      rail = await page.locator(".sidebar").boundingBox();
    assert(control.x >= rail.x && control.x + control.width <= rail.x + rail.width);
  }
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  );
}
async function capture(page, name) {
  if (process.env.NOX_UI_CAPTURE_DIR) {
    await mkdir(process.env.NOX_UI_CAPTURE_DIR, { recursive: true });
    await page.mouse.move(0, 0);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await page.screenshot({
      path: process.env.NOX_UI_CAPTURE_DIR + "/" + name + ".png",
      animations: "disabled",
    });
  }
}
test("navigation remains usable across workspace, document and administration screens", async (t) => {
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    chromiumSandbox: true,
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
  });
  t.after(() => browser.close());
  await t.test(
    "desktop home starts work, names languages and keeps the selected project",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        const second = {
          ...project,
          id: "book",
          name: "Romance",
          source_lang: "fr",
          target_lang: "en",
        };
        await page.route("**/api/projects", (route) => route.fulfill({ json: [project, second] }));
        await page.goto(origin + "/");
        await page.getByRole("link", { name: /Guia de instalação/ }).waitFor();
        assert.equal(await page.getByRole("button", { name: /Eliminar/ }).count(), 0);
        await page.getByRole("button", { name: "Novo projeto" }).click();
        const dlg = page.getByRole("dialog");
        await dlg.getByLabel("Língua de origem").selectOption("fr");
        await dlg.getByLabel("Língua de destino").selectOption("custom");
        await dlg.getByLabel("Código da língua").fill("fr-CA");
        assert.deepEqual(
          await dlg.locator("form").evaluate((form) => {
            const data = new FormData(form);
            return [data.get("source_lang"), data.get("target_lang")];
          }),
          ["fr", "fr-CA"],
        );
        await dlg.getByRole("button", { name: "Cancelar" }).click();
        await follow(page, "Tradução");
        await page.getByRole("combobox", { name: "Projeto", exact: true }).selectOption("book");
        await page.getByRole("link", { name: "Nova tradução" }).click();
        assert.equal(
          await page.getByRole("combobox", { name: "Projeto", exact: true }).inputValue(),
          "book",
        );
        await page.getByLabel("Original · escolher ficheiro").setInputFiles({
          name: "Amostra.docx",
          mimeType: "application/octet-stream",
          buffer: Buffer.from("placeholder"),
        });
        await page.getByRole("button", { name: "Retirar ficheiro" }).click();
        await page.getByLabel("Original em texto").fill("Bonjour");
        assert.equal(await page.getByLabel("Nome do documento").inputValue(), "");
        await page.getByRole("button", { name: "Voltar", exact: true }).click();
        await page.goBack();
        assert.equal(await page.getByLabel("Original em texto").inputValue(), "Bonjour");
        page.once("dialog", (d) => d.accept());
        await page.getByRole("button", { name: "Limpar formulário" }).click();
        assert.equal(await page.getByLabel("Original em texto").inputValue(), "");
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test(
    "desktop editor jumps between pages, filters translated work and keeps approval beside the text",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        const blocks = Array.from({ length: 165 }, (_, i) => ({
          id: "s" + i,
          source: "Source " + i,
          target: i < 160 ? "Texto " + i : "",
          status: i < 160 ? "draft" : "pending",
        }));
        await page.route("**/api/documents/manual", (route) =>
          route.fulfill({ json: { ...original, blocks } }),
        );
        const decisions = [];
        await page.route("**/api/documents/manual/blocks/*", (route) => {
          const id = route.request().url().split("/").at(-1);
          const block = blocks.find((b) => b.id === id);
          decisions.push([id, route.request().postDataJSON().action]);
          block.status = "approved";
          return route.fulfill({ json: block });
        });
        await page.goto(origin + "/?project=atlas&document=manual&page=translations");
        const number = page.getByLabel("Número do segmento");
        await number.fill("126");
        await number.press("Enter");
        const row = page.locator("#segment-s125");
        const approve = row.getByRole("button", { name: /Aprovar e avançar/ });
        await approve.waitFor();
        assert(
          await approve.evaluate((el) => {
            const b = el.getBoundingClientRect();
            return (
              b.top > document.querySelector(".editor-topbar").getBoundingClientRect().bottom &&
              b.bottom <= document.querySelector(".editor-footer").getBoundingClientRect().top
            );
          }),
        );
        await page.getByRole("button", { name: "Segmento anterior" }).click();
        await page.getByRole("button", { name: "Segmento seguinte" }).click();
        await row.getByRole("textbox").press("Control+Enter");
        await page.locator("#segment-s126 textarea").waitFor();
        assert.deepEqual(decisions, [["s125", "approve"]]);
        const search = page.getByRole("searchbox");
        await search.fill("Source 15");
        await page.waitForFunction(
          () =>
            document.querySelector(".segment")?.getBoundingClientRect().top >=
            document.querySelector(".editor-topbar").getBoundingClientRect().bottom - 1,
        );
        await page.getByRole("button", { name: "Limpar filtros" }).click();
        const filter = page.getByLabel("Filtrar segmentos");
        assert.match(await filter.locator('option[value="pending"]').innerText(), /159/);
        await filter.selectOption("missing");
        assert.equal(await page.locator(".segment").count(), 5);
        assert.equal(await page.getByRole("button", { name: /Aprovar/ }).count(), 0);
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test(
    "desktop review selects only translated passages and asks before leaving the range",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        await page.goto(origin + "/?project=atlas&document=manual&page=reviews");
        await page.getByRole("button", { name: "Selecionar segmento 1 para revisão" }).click();
        assert.equal(await page.getByLabel("Do segmento", { exact: true }).inputValue(), "1");
        assert.equal(await page.getByLabel("Até ao segmento").inputValue(), "1");
        assert(await page.getByRole("button", { name: "Rever intervalo" }).isEnabled());
        const number = page.getByLabel("Número do segmento");
        page.once("dialog", (d) => d.dismiss());
        await number.fill("2");
        await number.press("Enter");
        assert.equal(await page.getByLabel("Trabalhar em").inputValue(), "@range");
        assert.equal(await number.inputValue(), "1");
        await page.getByRole("button", { name: "Exportar", exact: true }).click();
        await page.getByRole("button", { name: "Ver segmentos por traduzir" }).click();
        assert.equal(await page.getByLabel("Filtrar segmentos").inputValue(), "missing");
        assert.equal(await number.inputValue(), "2");
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test("desktop settings protect unsaved changes and offer a way back", async () => {
    const { context, page, unexpected } = await fixture(browser);
    try {
      await page.goto(origin + "/?project=atlas&page=settings");
      await page.getByLabel("Tom", { exact: true }).fill("Formal");
      page.once("dialog", (d) => d.dismiss());
      await follow(page, "Início");
      assert.equal(await page.getByLabel("Tom", { exact: true }).inputValue(), "Formal");
      await page.getByRole("button", { name: "Descartar alterações" }).click();
      assert.equal(await page.getByLabel("Tom", { exact: true }).inputValue(), "");
      await follow(page, "Definições");
      await page.getByLabel("Chave de API").fill("synthetic");
      page.once("dialog", (d) => d.dismiss());
      await follow(page, "Projetos");
      await page.getByText("Alterações por guardar").waitFor();
      await page.getByRole("button", { name: "Descartar alterações" }).click();
      assert.equal(await page.getByLabel("Chave de API").inputValue(), "");
      await follow(page, "Projetos");
      await page.getByRole("heading", { level: 1, name: "Projetos" }).waitFor();
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });
  await t.test("desktop first project can be created directly from an empty queue", async () => {
    const { context, page, unexpected } = await fixture(browser);
    try {
      let created;
      await page.route("**/api/projects", (route) => {
        if (route.request().method() === "POST") {
          created = { ...project, ...route.request().postDataJSON() };
          return route.fulfill({ status: 201, json: created });
        }
        return route.fulfill({ json: created ? [created] : [] });
      });
      await page.goto(origin + "/?page=translations");
      await page.getByRole("button", { name: "Novo projeto" }).click();
      await page.getByLabel("Nome do projeto").fill("Manual técnico");
      await page.getByLabel("Língua de origem").selectOption("de");
      await page.getByRole("button", { name: "Criar projeto" }).click();
      await page.getByRole("heading", { name: "Manual técnico" }).waitFor();
      assert.equal(created.source_lang, "de");
      assert.equal(created.target_lang, "pt-PT");
      await page.getByRole("button", { name: "Novo documento" }).click();
      await page.getByLabel("Original em texto").waitFor();
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });
  await t.test("desktop queue status filters persist on return and clear together", async () => {
    const { context, page, unexpected } = await fixture(browser);
    try {
      await page.goto(origin + "/?page=translations");
      const status = page.getByRole("combobox", { name: "Estado" });
      await status.selectOption("translated");
      await page.getByText("Nenhum documento corresponde à pesquisa.").waitFor();
      await status.selectOption("missing");
      await page.getByRole("link", { name: /Guia de instalação/ }).click();
      await page.getByRole("button", { name: "Traduzir documento" }).waitFor();
      await page.goBack();
      assert.equal(await status.inputValue(), "missing");
      await page.getByRole("button", { name: "Limpar filtros" }).click();
      assert.equal(await status.inputValue(), "");
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });
  await t.test(
    "desktop settings save a remote API and require a new key after a server change",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        await page.goto(origin + "/?page=settings");
        const address = page.getByLabel("URL base da API");
        const key = page.getByLabel("Chave de API");
        const model = page.getByRole("combobox", { name: "Modelo de tradução", exact: true });
        await address.fill("https://llm.example.test/equipa/v1");
        await key.fill("synthetic");
        await page.getByRole("button", { name: "Carregar modelos" }).click();
        await model.selectOption("modelo-equipa");
        await page.getByRole("button", { name: "Guardar configuração" }).click();
        await page.getByText("Configuração guardada para todos os projetos.").waitFor();
        await page.reload();
        assert.equal(await model.inputValue(), "modelo-equipa");
        assert.equal(await address.inputValue(), "https://llm.example.test/equipa/v1");
        await address.fill("http://192.168.1.50:8000");
        assert.equal(await model.count(), 0);
        assert.equal(await key.inputValue(), "");
        assert(await page.getByRole("button", { name: "Carregar modelos" }).isDisabled());
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test(
    "desktop fresh settings have no endpoint, sample address or model discovery",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        const discovery = [];
        page.on("request", (r) => {
          if (r.url().includes("/api/models")) discovery.push(r.url());
        });
        await page.goto(origin + "/?page=settings");
        const address = page.getByLabel("URL base da API");
        assert.equal(await address.inputValue(), "");
        assert.equal(await address.getAttribute("placeholder"), null);
        assert.equal(await page.getByLabel("Chave de API").inputValue(), "");
        assert.doesNotMatch(await page.locator("main").innerText(), /https?:\/\//i);
        assert.equal(await page.getByRole("combobox", { name: "Modelo de tradução" }).count(), 0);
        assert(await page.getByRole("button", { name: "Carregar modelos" }).isDisabled());
        await page.getByLabel("Chave de API").fill("synthetic");
        assert(await page.getByRole("button", { name: "Carregar modelos" }).isDisabled());
        assert.deepEqual(discovery, []);
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test("external review waits for a verified one-to-one pairing", async () => {
    const { context, page, unexpected } = await fixture(browser);
    try {
      const doc = {
        ...review,
        status: "needs_confirmation",
        revision: 9,
        blocks: [
          { id: "a", source: "One.", target: "Dois.", status: "pending", meta: { pair_index: 0 } },
          { id: "b", source: "Two.", target: "Um.", status: "pending", meta: { pair_index: 1 } },
        ],
      };
      await page.route("**/api/documents/report", (route) => route.fulfill({ json: doc }));
      let decision;
      await page.route("**/api/documents/report/confirm", (route) => {
        decision = route.request().postDataJSON();
        doc.status = "ready";
        return route.fulfill({ status: 204 });
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(origin + "/?project=atlas&document=report&page=reviews");
      await page.getByRole("button", { name: "Trocar com o par seguinte" }).click();
      const confirmation = page.getByRole("button", { name: "Confirmar pares e limitações" });
      await confirmation.click();
      await confirmation.waitFor({ state: "hidden" });
      assert.deepEqual(decision.pairs, [1, 0]);
      assert.equal(decision.revision, 9);
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });
  await t.test(
    "export requires a deliberate choice of delivery type and document revision",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        const doc = {
          ...original,
          revision: 7,
          blocks: [{ ...original.blocks[0], status: "approved" }],
        };
        const choices = [];
        await page.route("**/api/documents/manual/exports", (route) =>
          route.fulfill({
            json:
              choices.length === 2
                ? [{ id: "export", filename: "Guia.docx", created: 1795824000, format: "docx" }]
                : [],
          }),
        );
        await page.route("**/api/documents/manual", (route) => route.fulfill({ json: doc }));
        await page.route("**/api/documents/manual/jobs", (route) => {
          if (route.request().method() === "POST") {
            const body = route.request().postDataJSON();
            choices.push([body.delivery, body.revision]);
            return route.fulfill({ status: 201, json: { id: "export" } });
          }
          return route.fulfill({ json: [] });
        });
        await page.goto(origin + "/?project=atlas&document=manual&page=translations");
        await page.getByRole("button", { name: "Exportar", exact: true }).click();
        await page.getByRole("button", { name: "Exportar rascunho" }).click();
        await Promise.all([
          page.waitForResponse(
            (response) =>
              response.url().endsWith("/jobs") && response.request().method() === "POST",
          ),
          page.getByRole("button", { name: "Exportar versão final" }).click(),
        ]);
        const download = page
          .getByRole("dialog")
          .getByRole("link", { name: "Descarregar Guia.docx", exact: true });
        assert.equal(await download.getAttribute("href"), "/api/exports/export");
        assert.deepEqual(choices, [
          ["draft", 7],
          ["final", 7],
        ]);
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test(
    "desktop rail and left drawer link directly to the same workspace screens",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        await page.goto(origin + "/?page=people");
        await page.getByText("Leonor Silva", { exact: true }).waitFor();
        for (const [width, height] of [
          [1440, 900],
          [1024, 760],
          [961, 640],
          [960, 640],
          [844, 390],
          [768, 640],
          [760, 640],
          [390, 844],
          [320, 568],
        ]) {
          await page.setViewportSize({ width, height });
          await page.reload();
          await page.getByText("Leonor Silva", { exact: true }).waitFor();
          await layout(page);
          if (width === 1440) await capture(page, "colaboradores-desktop");
          if (width === 390) {
            await capture(page, "colaboradores-telemovel");
            await openNavigation(page);
            await capture(page, "menu-telemovel");
            await page.keyboard.press("Escape");
            await closed(page);
          }
        }
        const nav = page.getByRole("navigation", { name: "Navegação principal" });
        for (const [index, heading] of [
          "Área de trabalho",
          "Projetos",
          "Tradução",
          "Revisão",
          "Glossários",
          "Memórias de tradução",
          "Colaboradores",
          "Definições",
        ].entries()) {
          await follow(page, sections[index]);
          await page.getByRole("heading", { level: 1, name: heading, exact: true }).waitFor();
          assert.equal(
            await page
              .locator("#primary-navigation [aria-current=page]")
              .getAttribute("aria-label"),
            sections[index],
          );
          await layout(page);
        }
        await page.getByLabel("Tamanho do texto no editor").selectOption("large");
        const model = page.getByRole("combobox", { name: "Modelo de tradução", exact: true });
        const key = page.getByLabel("Chave de API");
        const load = page.getByRole("button", { name: "Carregar modelos" });
        const save = page.getByRole("button", { name: "Guardar configuração" });
        await page.getByLabel("URL base da API").fill("https://llm.example.test/equipa/v1");
        assert.equal(await model.count(), 0);
        assert(await load.isDisabled());
        await key.fill("synthetic");
        await load.click();
        assert.equal(await model.inputValue(), "");
        assert(await save.isDisabled());
        await model.selectOption("modelo-equipa");
        await page
          .getByRole("combobox", { name: "Modelo de revisão", exact: true })
          .selectOption("revisor");
        await page.getByLabel("Raciocínio na tradução").selectOption("off");
        await layout(page);
        await save.click();
        await page.getByText("Configuração guardada para todos os projetos.").waitFor();
        assert.equal(await key.inputValue(), "");
        await page.reload();
        assert.equal(await model.inputValue(), "modelo-equipa");
        assert.equal(
          await page.getByRole("combobox", { name: "Modelo de revisão", exact: true }).inputValue(),
          "revisor",
        );
        assert.equal(await page.getByLabel("Raciocínio na tradução").inputValue(), "off");
        await page.route("**/api/models", (route) => route.fulfill({ json: ["outro"] }));
        await page.getByRole("button", { name: "Atualizar modelos" }).click();
        await page.getByText(/Modelo indisponível/).waitFor();
        assert(await save.isDisabled());
        assert.equal(await model.inputValue(), "modelo-equipa");
        await page.getByLabel("URL base da API").fill("http://localhost:9000/v1");
        assert.equal(await model.count(), 0);
        assert(await load.isDisabled());
        page.once("dialog", (dialog) => dialog.dismiss());
        await follow(page, "Tradução");
        await page.getByText("Alterações por guardar").waitFor();
        page.once("dialog", (dialog) => dialog.accept());
        await follow(page, "Tradução");
        await page.getByRole("link", { name: /Guia de instalação/ }).click();
        await page.getByRole("heading", { level: 1, name: "Guia de instalação" }).waitFor();
        assert.equal(await page.locator(".document-workspace").getAttribute("data-size"), "large");
        await layout(page);
        await page.setViewportSize({ width: 1440, height: 900 });
        await layout(page);
        await capture(page, "editor-desktop");
        await page.getByRole("button", { name: "Histórico", exact: true }).click();
        await page.getByRole("dialog", { name: "Histórico de alterações" }).waitFor();
        await page.keyboard.press("Escape");
        await nav.getByRole("link", { name: "Colaboradores" }).click();
        await page.goBack();
        await page.getByRole("heading", { level: 1, name: "Guia de instalação" }).waitFor();
        assert.equal(await nav.locator("[aria-current=page]").innerText(), "Tradução");
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test(
    "drawer closes on Escape, backdrop and Back, restores focus and stays coherent across breakpoints",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(origin + "/?page=settings");
        await menu(page).waitFor();
        await menu(page).focus();
        await page.keyboard.press("Enter");
        const dlg = page.getByRole("dialog", { name: "Menu de navegação" });
        await dlg.waitFor();
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press("Tab");
          assert(
            await dlg.evaluate(
              (d) => d.contains(document.activeElement) || document.activeElement === document.body,
            ),
          );
        }
        await page.keyboard.press("Escape");
        await closed(page);
        assert(await menu(page).evaluate((el) => document.activeElement === el));
        await openNavigation(page);
        await page.mouse.click(375, 200);
        await closed(page);
        await openNavigation(page);
        await page.goBack();
        await closed(page);
        assert.equal(new URL(page.url()).search, "?page=settings");
        await openNavigation(page);
        await follow(page, "Colaboradores");
        await page.getByRole("heading", { level: 1, name: "Colaboradores" }).waitFor();
        await page.goBack();
        await page.getByRole("heading", { level: 1, name: "Definições" }).waitFor();
        await closed(page);
        await openNavigation(page);
        await page.setViewportSize({ width: 1100, height: 760 });
        await closed(page);
        const rail = page.locator(".sidebar");
        await page.getByRole("button", { name: "Recolher barra lateral" }).click();
        assert((await rail.boundingBox()).width < 90);
        await page.reload();
        await page.getByRole("button", { name: "Expandir barra lateral" }).click();
        assert((await rail.boundingBox()).width > 190);
        await layout(page);
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test(
    "create a collaborator and assign a project directly from the directory",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        await page.goto(origin + "/?page=people");
        await page.getByLabel("Email Google").fill("nova@example.test");
        await page.getByRole("button", { name: "Adicionar", exact: true }).click();
        await page.getByRole("button", { name: "Gerir projetos de nova@example.test" }).click();
        const dlg = page.getByRole("dialog");
        await dlg.getByLabel("Acesso a Atlas editorial").selectOption("editor");
        await dlg.getByText("Acesso ao projeto guardado.").waitFor();
        await page.keyboard.press("Escape");
        await page.reload();
        const row = page.getByRole("listitem").filter({ hasText: "nova@example.test" });
        await row.getByText("1 projeto", { exact: true }).waitFor();
        await row.getByText("Ainda sem entrada registada no Scribe").waitFor();
        assert.equal(new URL(page.url()).search, "?page=people");
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test(
    "select sections, see live progress and review a translated section of an unfinished document",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        const doc = {
          ...original,
          sections: [
            { id: "a", title: "Instalação", index: 0, end: 2 },
            { id: "b", title: "Contas", index: 2, end: 4 },
          ],
          blocks: [
            { id: "a", source: "Installation", target: "Instalação", status: "approved" },
            { id: "a1", source: "Plug it in.", target: "", status: "pending" },
            { id: "b", source: "Accounts", target: "Contas", status: "draft" },
            { id: "b1", source: "Create a user.", target: "Cria um utilizador.", status: "edited" },
          ],
        };
        const posted = [];
        let job;
        await page.route("**/api/documents/manual", (route) => route.fulfill({ json: doc }));
        await page.route("**/api/documents/manual/jobs", (route) => {
          if (route.request().method() === "POST") {
            const body = route.request().postDataJSON();
            posted.push(body);
            job = {
              id: "t1",
              kind: body.kind,
              section: body.section_id === "a" ? "Instalação" : "Contas",
              enable_thinking: body.enable_thinking,
              status: "running",
              progress: 0,
              total: body.kind === "review" ? 2 : 1,
              started: Math.floor(Date.now() / 1000) - 5,
              phase: "generating",
              segment: body.section_id === "a" ? 2 : 3,
              preview: body.kind === "review" ? '{"issue":true}' : "Liga",
              model: "simulado",
            };
            return route.fulfill({ status: 201, json: { id: job.id } });
          }
          return route.fulfill({ json: job ? [job] : [] });
        });
        await page.route("**/api/jobs/t1/cancel", (route) => {
          job.status = "cancelled";
          job.preview = "";
          return route.fulfill({ status: 204 });
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(origin + "/?project=atlas&document=manual&page=translations");
        const scope = page.getByLabel("Trabalhar em"),
          thinking = page.getByRole("combobox", { name: "Thinking" });
        await page.getByRole("button", { name: "Traduzir esta secção" }).waitFor();
        assert.equal(await scope.inputValue(), "a");
        assert.equal(await page.locator(".segment").count(), 2);
        await scope.selectOption("");
        assert.equal(await page.getByRole("button", { name: "Rever documento" }).count(), 0);
        await scope.selectOption("b");
        assert.equal(await thinking.count(), 0);
        assert.equal(await page.getByRole("button", { name: "Opções", exact: true }).count(), 0);
        assert.equal(
          await page.getByRole("combobox", { name: "Modelo de tradução", exact: true }).count(),
          0,
        );
        await page.getByRole("button", { name: "Rever esta secção" }).click();
        await page.getByText("A rever · Segmento 3").waitFor();
        assert.equal(posted[0].section_id, "b");
        assert.equal("enable_thinking" in posted[0], false);
        assert.equal(await page.locator(".job-preview").count(), 0);
        await page.getByRole("button", { name: "Cancelar tarefa" }).click();
        await page.getByText("Cancelada", { exact: true }).waitFor();

        await scope.selectOption("a");

        await page.getByRole("button", { name: "Traduzir esta secção" }).click();
        await page.getByText("Detalhes da tarefa", { exact: true }).click();
        await page.locator(".job-preview p").getByText("Liga", { exact: true }).waitFor();
        job.preview = "Liga o cabo";
        await page.getByText("Liga o cabo", { exact: true }).waitFor();
        assert.equal(posted[1].section_id, "a");
        assert.equal("enable_thinking" in posted[1], false);
        assert.equal("model" in posted[1], false);
        assert.equal(posted[1].missing_only, true);
        assert.equal(await page.locator("#segment-a1 .target-preview").innerText(), "Por traduzir");
        await capture(page, "traducao-por-seccao");
        await page.reload();
        await page.getByText("Detalhes da tarefa", { exact: true }).click();
        await page.getByText("Liga o cabo", { exact: true }).waitFor();
        assert.equal(await scope.inputValue(), "a");
        doc.blocks[1] = { ...doc.blocks[1], target: "Liga o cabo.", status: "draft" };
        Object.assign(job, { status: "done", progress: 1, completed_seconds: 4, preview: "" });
        await page.getByText("Concluída", { exact: true }).waitFor();
        await page.locator("#segment-a1").getByText("Liga o cabo.", { exact: true }).waitFor();
        assert.equal(await page.locator(".job-preview").count(), 0);

        await scope.selectOption("@range");
        await page.getByLabel("Do segmento", { exact: true }).fill("4");
        assert(await page.getByRole("button", { name: "Rever intervalo" }).isDisabled());
        await page.getByLabel("Até ao segmento").fill("4");
        await page.getByRole("button", { name: "Rever intervalo" }).click();
        await page.getByRole("button", { name: "Cancelar tarefa" }).waitFor();
        assert.deepEqual(posted[2].range, { first_id: "b1", last_id: "b1" });
        assert.equal("section_id" in posted[2], false);
        assert.equal("enable_thinking" in posted[2], false);
        await page.setViewportSize({ width: 320, height: 568 });
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
          ),
        );
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test(
    "import opens the section editor by default and leaves model selection to the app",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        const imports = [];
        await page.route("**/api/projects/atlas/documents", async (route) => {
          const req = route.request();
          if (req.method() !== "POST") return route.fallback();
          const form = await new Response(req.postDataBuffer(), {
            headers: { "Content-Type": req.headers()["content-type"] },
          }).formData();
          imports.push(Object.fromEntries(form));
          return route.fulfill({ status: 201, json: { id: "manual" } });
        });
        await page.goto(origin + "/?page=new-translation");
        await page.getByLabel("Original em texto").fill("First.\n\nSecond.");
        assert(await page.getByRole("radio", { name: "Escolher secções no editor" }).isChecked());
        await page.getByRole("button", { name: "Só importar" }).click();
        await page.getByRole("heading", { name: original.name }).waitFor();
        assert.equal(imports[0].start, "false");
        assert.equal("enable_thinking" in imports[0], false);
        await page.goto(origin + "/?page=new-review");
        await page.getByLabel("Original em texto").fill("An account.");
        await page.getByRole("textbox", { name: /tradução.*em texto/i }).fill("Uma conta.");
        await page.getByRole("radio", { name: "Rever o documento inteiro" }).check();
        assert.equal(await page.getByRole("combobox", { name: "Thinking" }).count(), 0);
        await page.getByRole("button", { name: "Importar e iniciar revisão" }).click();
        await page.getByRole("heading", { name: original.name }).waitFor();
        assert.equal(imports[1].start, "true");
        assert.equal(imports[1].mode, "review");
        assert.equal("enable_thinking" in imports[1], false);
        await page.goto(origin + "/?page=new-translation");
        await page.getByLabel("Original em texto").fill("One.\n\nTwo.");
        await page.getByRole("radio", { name: "Traduzir e rever" }).check();
        assert.equal(
          await page.getByRole("combobox", { name: "Modelo de revisão", exact: true }).count(),
          0,
        );
        assert.equal(await page.getByLabel("Raciocínio na revisão").count(), 0);
        await page.getByRole("button", { name: "Importar, traduzir e rever" }).click();
        await page.getByRole("heading", { name: original.name }).waitFor();
        assert.equal(imports[2].pipeline, "true");
        assert.equal("review_model" in imports[2], false);
        assert.equal("review_thinking" in imports[2], false);
        let requested;
        await page.route("**/api/documents/manual/jobs", (route) => {
          if (route.request().method() === "POST") {
            requested = route.request().postDataJSON();
            return route.fulfill({ status: 201, json: { id: "combined" } });
          }
          return route.fulfill({ json: [] });
        });
        await page.getByRole("button", { name: "Traduzir e rever", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Traduzir e rever" });
        await dialog.waitFor();
        assert.equal(await dialog.getByLabel("Modelo de tradução").count(), 0);
        assert.equal(await dialog.getByLabel("Modelo de revisão").count(), 0);
        await dialog.getByLabel("Parar para avaliar", { exact: false }).check();
        await Promise.all([
          page.waitForResponse((r) => r.url().endsWith("/jobs") && r.request().method() === "POST"),
          dialog.getByRole("button", { name: "Iniciar tradução e revisão" }).click(),
        ]);
        assert.equal(requested.kind, "translate_review");
        assert.equal("model" in requested, false);
        assert.equal("review_model" in requested, false);
        assert.equal(requested.sample, true);
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test(
    "bulk delete confirms all rows even with a search and allows cancellation",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        const rows = Array.from({ length: 250 }, (_, i) => ({
          kind: "document",
          id: String(i),
          name: "Livro " + i,
          created: 1795824000,
        }));
        let calls = 0;
        await page.route("**/api/trash?snapshot=1", (route) =>
          route.fulfill({
            json: { items: calls ? [] : rows, snapshot: calls ? "empty" : "v1" },
            headers: { ETag: 'W/"v1"' },
          }),
        );
        await page.route("**/api/trash", (route) => {
          assert.equal(route.request().method(), "DELETE");
          assert.deepEqual(route.request().postDataJSON(), { snapshot: "v1" });
          calls++;
          return route.fulfill({ status: 204 });
        });
        await page.goto(origin + "/?page=trash");
        await page.getByLabel("Pesquisar no Lixo").fill("Livro 249");
        const open = page.locator(".page-head").getByRole("button", { name: "Apagar tudo" });
        await open.click();
        const dialog = page.getByRole("dialog");
        await dialog.getByText(/250 itens/).waitFor();
        await dialog.getByText(/ocultos/).waitFor();
        await dialog.getByRole("button", { name: "Cancelar" }).click();
        assert.equal(calls, 0);
        await open.click();
        await dialog.getByRole("button", { name: "Apagar tudo" }).click();
        await page.getByText("O Lixo está vazio.").waitFor();
        assert.equal(calls, 1);
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test(
    "desktop bulk delete without ETag requires fresh confirmation after a change",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      try {
        const rows = ["Primeiro", "Mais recente"].map((name) => ({
          kind: "document",
          id: name,
          name,
          created: 1795824000,
        }));
        const sent = [];
        await page.route("**/api/trash?snapshot=1", (route) =>
          route.fulfill({
            json: {
              items: sent.length === 2 ? [] : rows.slice(0, sent.length + 1),
              snapshot: "v" + sent.length,
            },
          }),
        );
        await page.route("**/api/trash", (route) => {
          sent.push(route.request().postDataJSON().snapshot);
          if (sent.length === 1)
            return route.fulfill({ status: 409, json: { error: "O conteúdo do Lixo mudou." } });
          return route.fulfill({ status: 204 });
        });
        await page.goto(origin + "/?page=trash");
        const open = page.locator(".page-head").getByRole("button", { name: "Apagar tudo" });
        const dialog = page.getByRole("dialog");
        const confirm = dialog.getByRole("button", { name: "Apagar tudo" });
        await open.click();
        await dialog.getByText(/1 item/).waitFor();
        await confirm.click();
        await page.getByText("O conteúdo do Lixo mudou.").waitFor();
        await page.getByText("Mais recente").waitFor();
        assert.equal(await dialog.count(), 0);
        assert.deepEqual(sent, ["v0"]);
        await open.click();
        await dialog.getByText(/2 itens/).waitFor();
        await confirm.click();
        await page.getByText("O Lixo está vazio.").waitFor();
        assert.deepEqual(sent, ["v0", "v1"]);
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test("delete, restore and permanently delete from the mobile workspace", async () => {
    const { context, page, unexpected } = await fixture(browser);
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      const item = { kind: "document", id: "manual", name: original.name, created: 1795824000 };
      let state = "active";
      await page.route("**/api/projects/atlas/documents", (route) =>
        route.fulfill({ json: state === "active" ? [original] : [] }),
      );
      await page.route("**/api/trash?snapshot=1", (route) =>
        route.fulfill({ json: { items: state === "trash" ? [item] : [], snapshot: state } }),
      );
      await page.route("**/api/trash/document/manual", (route) => {
        const m = route.request().method();
        if (m === "GET")
          return route.fulfill({ json: { ...item, files: 1, counts: { document: 1 } } });
        assert.equal(state, m === "POST" ? "active" : "trash");
        state = m === "POST" ? "trash" : "gone";
        return route.fulfill({ status: 204 });
      });
      await page.route("**/api/trash/document/manual/restore", (route) => {
        state = "active";
        return route.fulfill({ status: 204 });
      });
      const move = async () => {
        await page.goto(origin + "/?project=atlas");
        await page.getByRole("button", { name: "Eliminar " + original.name, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Mover para o Lixo" });
        await dialog.getByText("Ficheiros incluídos · 1").waitFor();
        await capture(page, "eliminar-documento-telemovel");
        await dialog.getByRole("button", { name: "Mover para o Lixo" }).click();
        await page.getByRole("button", { name: "Abrir Lixo" }).click();
        await page.getByRole("heading", { name: "Lixo" }).waitFor();
      };
      await move();
      await page.getByRole("button", { name: "Restaurar", exact: true }).waitFor();
      await capture(page, "lixo-telemovel");
      await page.getByRole("button", { name: "Restaurar", exact: true }).click();
      await page.getByText("O Lixo está vazio.").waitFor();
      await move();
      await page.getByRole("button", { name: "Eliminar definitivamente" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
      assert.equal(state, "trash");
      await page.getByRole("button", { name: "Eliminar definitivamente" }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Eliminar definitivamente" })
        .click();
      await page.getByText("O Lixo está vazio.").waitFor();
      assert.equal(state, "gone");
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });
  await t.test(
    "project memory checkboxes reflect the destination and confirm reversible changes",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      const shared = new Set(["editorial"]);
      let reject = false,
        release;
      let pending;
      function hold() {
        pending = new Promise((resolve) => {
          release = resolve;
        });
      }
      const mutations = [];
      try {
        await page.route("**/api/projects/atlas/resources", (route) =>
          route.fulfill({
            json: {
              memories: ["project-atlas"],
              glossaries: [],
              names: { memories: [], glossaries: [] },
            },
          }),
        );
        await page.route("**/api/memories", (route) =>
          route.fulfill({
            json: [
              { id: "editorial", name: "Editorial" },
              { id: "manuals", name: "Manuais" },
            ],
          }),
        );
        await page.route("**/api/memories/project-atlas/entries?**", (route) => {
          const dest = new URL(route.request().url()).searchParams.get("destination");
          return route.fulfill({
            json: {
              entries: [
                {
                  id: "e1",
                  source: "Contents",
                  target: "Índice",
                  source_lang: "en",
                  target_lang: "pt",
                  origin_document: "manual",
                  ...(dest ? { promoted: shared.has(dest) } : {}),
                },
              ],
              page: 1,
              page_size: 20,
              total: 1,
            },
          });
        });
        await page.route("**/promotions/e1", async (route) => {
          const dest = new URL(route.request().url()).pathname.split("/")[3];
          const method = route.request().method();
          mutations.push([method, dest]);
          if (reject) {
            reject = false;
            return route.fulfill({ status: 503, json: { error: "unavailable" } });
          }
          await pending;
          if (method === "PUT") shared.add(dest);
          else shared.delete(dest);
          return route.fulfill({ json: { promoted: shared.has(dest) } });
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(origin + "/?project=atlas&page=project-resources");
        const section = page.getByRole("region", {
          name: "Partilhar entradas da memória do projeto",
        });
        const select = section.getByRole("combobox");
        const box = section.getByRole("checkbox");
        await box.waitFor();
        assert(await box.isDisabled());
        await select.selectOption("editorial");
        await section.locator("input:checked").waitFor();
        await box.hover();
        await section.getByRole("tooltip").filter({ hasText: "Retirar de «Editorial»" }).waitFor();
        await box.focus();
        await box.press("Escape");
        await section.getByRole("tooltip").waitFor({ state: "hidden" });
        hold();
        await box.press("Space");
        await section.getByText("A retirar…", { exact: true }).waitFor();
        assert(await box.isChecked());
        release();
        await section.getByText("Retirada de «Editorial».", { exact: true }).waitFor();
        assert(!(await box.isChecked()));
        await select.selectOption("manuals");
        await section
          .getByRole("checkbox", { name: "Partilhar «Contents» em «Manuais»" })
          .waitFor();
        const emulation = await context.newCDPSession(page);
        await emulation.send("Emulation.setTouchEmulationEnabled", {
          enabled: true,
          maxTouchPoints: 1,
        });
        async function tapCheckbox() {
          await box.scrollIntoViewIfNeeded();
          const rect = await box.boundingBox();
          await emulation.send("Input.dispatchTouchEvent", {
            type: "touchStart",
            touchPoints: [{ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }],
          });
          await emulation.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        }
        reject = true;
        await tapCheckbox();
        await section
          .getByText("Não foi possível confirmar a alteração. Tenta novamente.")
          .waitFor();
        assert(!(await box.isChecked()));
        hold();
        await tapCheckbox();
        await section.getByText("A guardar…", { exact: true }).waitFor();
        release();
        await section.getByText("Guardada em «Manuais».", { exact: true }).waitFor();
        assert(await box.isChecked());
        await capture(page, "partilhar-traducao-telemovel");
        await page.reload();
        await section.locator("input:checked").waitFor();
        assert.equal(await select.inputValue(), "manuals");
        await select.selectOption("editorial");
        await section
          .getByRole("checkbox", { name: "Partilhar «Contents» em «Editorial»" })
          .waitFor();
        assert(!(await box.isChecked()));
        assert.deepEqual(mutations, [
          ["DELETE", "editorial"],
          ["PUT", "manuals"],
          ["PUT", "manuals"],
        ]);
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );

  await t.test("undo shows the scope and preserves later edits on mobile", async () => {
    const { context, page, unexpected } = await fixture(browser);
    let restored = false,
      attempts = 0;
    try {
      await page.route("**/api/documents/manual/undo", (route) =>
        route.fulfill({
          json: [
            {
              id: "review",
              kind: "review",
              section: "Introdução",
              status: "done",
              created: 1795824001,
            },
            {
              id: "tr",
              kind: "translate",
              section: "Capítulo 1",
              status: "cancelled",
              created: 1795824000,
            },
          ],
        }),
      );
      await page.route("**/api/documents/manual/undo/review", (route) =>
        route.fulfill({
          json: { available: 0, protected: 0, cleared: 0, restored: 1, token: "already" },
        }),
      );
      await page.route("**/api/documents/manual/undo/tr", (route) => {
        if (route.request().method() === "POST") {
          assert.equal(route.request().postDataJSON().token, attempts === 0 ? "old" : "fresh");
          if (++attempts === 1)
            return route.fulfill({
              status: 409,
              json: { error: "O documento mudou. Confirma a pré-visualização atualizada." },
            });
          restored = true;
          return route.fulfill({ json: { restored: 1 } });
        }
        const available = restored ? 0 : attempts === 0 ? 2 : 1;
        return route.fulfill({
          json: {
            available,
            cleared: available,
            protected: attempts ? 1 : 0,
            protected_examples: attempts ? [2] : [],
            restored: restored ? 1 : 0,
            token: attempts ? "fresh" : "old",
          },
        });
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(origin + "/?project=atlas&document=manual&page=translations");
      assert.equal(await page.getByText("Mais ações", { exact: true }).count(), 0);
      const open = page.getByRole("button", { name: "Anular tradução ou revisão…" });
      await open.click();
      const dlg = page.getByRole("dialog", { name: "Anular tradução ou revisão" });
      await dlg.getByText("Tarefa já anulada.").waitFor();
      await dlg.getByLabel("Tarefa a anular").selectOption("tr");
      await dlg.getByText("2 segmentos voltam a ficar por traduzir.").waitFor();
      await dlg.getByRole("button", { name: "Cancelar" }).click();
      assert.equal(attempts, 0);
      await open.click();
      await dlg.getByLabel("Tarefa a anular").selectOption("tr");
      const submit = dlg.getByRole("button", { name: "Anular tradução", exact: true });
      await submit.click();
      await dlg.getByText("1 segmento a repor").waitFor();
      await dlg.getByText("Segmento 2", { exact: true }).waitFor();
      await submit.click();
      await dlg.getByRole("status").filter({ hasText: "1 segmento reposto." }).waitFor();
      assert.equal(attempts, 2);
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });

  await t.test(
    "saving a bilingual excerpt is explicit, reversible before saving and independent of approval",
    async () => {
      const { context, page, unexpected } = await fixture(browser);
      const entries = [];
      try {
        await page.route("**/api/documents/manual/blocks/s1/memory", (route) => {
          if (route.request().method() === "GET")
            return route.fulfill({
              json: entries.map((e) => ({ ...e, name: "Atlas", exact: false, id: "entry" })),
            });
          const data = route.request().postDataJSON();
          assert.equal(data.base_target, "Guia de instalação");
          const exists = entries.length > 0;
          if (!exists) entries.push({ source: data.source, target: data.target });
          return route.fulfill({ json: { id: "entry", state: exists ? "existing" : "created" } });
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(origin + "/?project=atlas&document=manual&page=translations");
        const open = page.getByRole("button", { name: "Guardar na memória…" });
        await open.click();
        const dlg = page.getByRole("dialog", { name: "Guardar na memória do projeto" });
        await dlg.getByRole("button", { name: "Guardar segmento inteiro" }).waitFor();
        await dlg.getByRole("button", { name: "Cancelar" }).click();
        assert.equal(entries.length, 0);
        const bubble = page.getByRole("button", { name: "Adicionar à memória", exact: true });
        const translation = page.getByRole("textbox", { name: "Tradução do segmento 1" });
        await translation.focus();
        await translation.evaluate((el) => el.setSelectionRange(0, 0));
        for (let i = 0; i < 4; i++) await translation.press("Shift+ArrowRight");
        await bubble.waitFor();
        await translation.press("Escape");
        await bubble.waitFor({ state: "hidden" });
        await translation.press("Shift+ArrowLeft");
        await bubble.waitFor();
        // Move the selection and send Tab before the floating action has repainted.
        await translation.evaluate((el) => {
          el.setSelectionRange(0, 4);
          el.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Tab",
              bubbles: true,
              cancelable: true,
            }),
          );
        });
        assert(await bubble.evaluate((el) => el === document.activeElement));
        await bubble.press("Enter");
        await dlg.getByText("Guia", { exact: true }).waitFor();
        assert(
          await dlg.getByRole("button", { name: "Guardar excerto", exact: true }).isDisabled(),
        );
        await dlg.getByRole("button", { name: "Cancelar" }).click();
        assert.equal(entries.length, 0);

        const originalText = page.locator("#segment-s1 [data-excerpt-side=source]");
        await dlg.waitFor({ state: "detached" });
        await originalText.hover();
        const bounds = await originalText.evaluate((el) => {
          const range = document.createRange(),
            node = el.firstChild;
          range.setStart(node, 0);
          range.setEnd(node, 12);
          const r = range.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        });
        await page.mouse.move(bounds.x + 0.5, bounds.y + bounds.h / 2);
        await page.mouse.down();
        await page.mouse.move(bounds.x + bounds.w - 0.4, bounds.y + bounds.h / 2, { steps: 10 });
        await page.mouse.up();
        assert.equal(await page.evaluate(() => window.getSelection().toString()), "Installation");
        await bubble.waitFor();
        const pos = await bubble.boundingBox();
        assert(pos.x >= 0 && pos.x + pos.width <= 390);
        assert(Math.abs(pos.y + pos.height - bounds.y) < 18);
        await capture(page, "adicionar-selecao-memoria");
        await bubble.click();
        await dlg.getByText("Installation", { exact: true }).waitFor();
        const target = dlg.getByRole("textbox", { name: "Tradução" });
        const save = dlg.getByRole("button", { name: "Guardar excerto" });
        assert(await save.isDisabled());
        await target.focus();
        await target.evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
        for (let i = 0; i < "instalação".length; i++) await target.press("Shift+ArrowLeft");
        assert.equal(
          await target.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)),
          "instalação",
        );
        await dlg.getByText("instalação", { exact: true }).waitFor();
        await capture(page, "confirmar-par-memoria");
        await save.click();
        await page.getByText("Excerto guardado na memória do projeto.", { exact: true }).waitFor();
        assert.deepEqual(entries, [{ source: "Installation", target: "instalação" }]);
        await page.getByRole("button", { name: "Memória", exact: true }).click();
        const memory = page.getByRole("dialog", { name: "Memória de tradução" });
        await memory.getByText("instalação", { exact: true }).waitFor();
        await memory.getByRole("button", { name: "Copiar tradução" }).waitFor();
        assert.equal(await memory.getByRole("button", { name: "Usar no rascunho" }).count(), 0);
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test("read a section and decide one anchored finding", async () => {
    const { context, page, unexpected } = await fixture(browser);
    try {
      const issue = {
        id: "one",
        before: "Guia",
        after: "Manual",
        source_span: "guide",
        category: "accuracy",
        severity: "major",
        explanation: "Sentido diferente.",
        proposed: "Manual de instalação",
        base_version: 0,
      };
      const block = {
        ...original.blocks[0],
        version: 0,
        status: "suggested",
        suggestion: { ...issue, issues: [issue] },
      };
      await page.route("**/api/documents/manual", (route) =>
        route.fulfill({ json: { ...original, blocks: [block] } }),
      );
      await page.route("**/api/documents/manual/blocks/s1", (route) => {
        const body = route.request().postDataJSON();
        assert.equal(body.issue_id, "one");
        assert.equal(body.action, "apply_suggestion");
        return route.fulfill({
          json: {
            ...block,
            status: "edited",
            target: issue.proposed,
            version: 1,
            suggestion: null,
          },
        });
      });
      await page.goto(origin + "/?project=atlas&document=manual&page=translations");
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 840 });
        await page.getByRole("button", { name: "Leitura corrida" }).click({ timeout: 3000 });
        const reading = page.getByRole("dialog", { name: "Leitura corrida" });
        await reading.getByText("Guia de instalação", { exact: true }).waitFor();
        assert.equal(await reading.getByText(/Voltar ao segmento/).count(), 0);
        const passage = reading.getByRole("link", { name: "Guia de instalação" });
        assert.equal(await passage.getAttribute("title"), "Voltar ao segmento 1");
        await passage.hover();
        assert.equal(
          await passage.evaluate((e) => getComputedStyle(e).textDecorationLine),
          "underline",
        );
        if (width === 1440) await passage.press("Enter");
        else await passage.click();
        await reading.waitFor({ state: "detached" });
      }
      await page.getByText("Sentido diferente.").waitFor();
      await page.getByRole("button", { name: "Aplicar alteração" }).click();
      await page.getByText("Alteração aplicada ao rascunho.").waitFor();
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });
  await t.test("owner can validate a memory and create a scoped project rule", async () => {
    const { context, page, unexpected } = await fixture(browser);
    const bodies = [];
    try {
      for (const path of ["documents/manual/blocks/s1/memory", "glossaries/project-atlas/terms"]) {
        await page.route("**/api/" + path, (route) => {
          bodies.push(route.request().postDataJSON());
          return route.fulfill({ json: { id: "saved", state: "created" } });
        });
      }
      await page.goto(origin + "/?project=atlas&document=manual&page=translations");
      const open = page.getByRole("button", { name: "Guardar na memória…" });
      await open.click();
      const dlg = page.getByRole("dialog");
      const check = dlg.getByRole("checkbox", { name: /Validar para reutilização/ });
      assert.equal(await check.isChecked(), false);
      await check.check();
      await dlg.getByRole("button", { name: "Guardar segmento inteiro" }).click();
      await page.getByText("Excerto validado para reutilização.").waitFor();
      assert.equal(bodies[0].validate, true);
      await open.click();
      await dlg.getByLabel("Guardar em").selectOption("term");
      await dlg.getByLabel("Regra").selectOption("mandatory");
      await dlg.getByLabel("Alternativas").fill("Guia, Manual");
      await dlg.getByRole("button", { name: "Criar termo" }).click();
      await page.getByText("Termo criado no glossário do projeto.").waitFor();
      assert.deepEqual(bodies[1], {
        source: "Installation guide",
        target: "Guia de instalação",
        mode: "mandatory",
        source_lang: "en",
        target_lang: "pt-PT",
        alternatives: ["Guia", "Manual"],
      });
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });
  await t.test(
    "tapping the contextual action preserves the selected excerpt on a touch viewport",
    async () => {
      const { context, page, unexpected } = await fixture(browser, true, {
        hasTouch: true,
        isMobile: true,
        viewport: { width: 390, height: 844 },
      });
      const entries = [];
      try {
        await page.route("**/api/documents/manual/blocks/s1/memory", (route) => {
          if (route.request().method() === "GET") return route.fulfill({ json: [] });
          entries.push(route.request().postDataJSON());
          return route.fulfill({ json: { id: "entry", state: "created" } });
        });
        await page.goto(origin + "/?project=atlas&document=manual&page=translations");
        const original = page.locator("#segment-s1 [data-excerpt-side=source]");
        await original.tap({ trial: true });
        const bottom = await original.evaluate((el) => {
          const range = document.createRange();
          range.setStart(el.firstChild, 0);
          range.setEnd(el.firstChild, "Installation".length);
          // A mobile OS normally supplies this selection after the user adjusts its handles.
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          return range.getBoundingClientRect().bottom;
        });
        const action = page.getByRole("button", { name: "Adicionar à memória", exact: true });
        await action.waitFor();
        const bounds = await action.boundingBox();
        assert(bounds.y >= bottom && bounds.y <= bottom + 12);
        await action.tap();
        const dialog = page.getByRole("dialog", { name: "Guardar na memória do projeto" });
        await dialog.getByText("Installation", { exact: true }).waitFor();
        const target = dialog.getByRole("textbox", { name: "Tradução" });
        await target.tap();
        await target.evaluate((el) => el.setSelectionRange("Guia de ".length, el.value.length));
        await dialog.getByText("instalação", { exact: true }).waitFor();
        await dialog.getByRole("button", { name: "Guardar excerto" }).tap();
        await page.getByText("Excerto guardado na memória do projeto.", { exact: true }).waitFor();
        assert.deepEqual(entries, [
          { source: "Installation", target: "instalação", base_target: "Guia de instalação" },
        ]);
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test("import source, files and queue filters survive back navigation", async () => {
    const { context, page, unexpected } = await fixture(browser);
    try {
      await page.goto(origin + "/?page=new-review");
      await page.getByLabel("Original em texto").fill("A paragraph ready to review.");
      await page.getByLabel("Tradução existente · escolher ficheiro").setInputFiles({
        name: "texto-revisto.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Um parágrafo para rever."),
      });
      await page.getByRole("link", { name: "Projetos", exact: true }).click();
      await page.getByRole("heading", { name: "Projetos", exact: true }).waitFor();
      await page.goBack();
      assert.equal(
        await page.getByLabel("Original em texto").inputValue(),
        "A paragraph ready to review.",
      );
      await page.getByText("texto-revisto.txt", { exact: true }).waitFor();

      let returning = false;
      await page.route("**/api/documents", async (route) => {
        if (returning) await new Promise((resolve) => setTimeout(resolve, 150));
        return route.fulfill({
          json: [
            ...Array.from({ length: 22 }, (_, i) => ({
              ...original,
              id: "sample-" + i,
              name: "Procedimento de instalação " + (i + 1),
            })),
            original,
          ],
        });
      });
      await page
        .getByRole("navigation", { name: "Navegação principal" })
        .getByRole("link", { name: "Tradução", exact: true })
        .click();
      const filter = page.getByRole("searchbox", { name: "Pesquisar documentos" });
      await filter.fill("instalação");
      await page.getByRole("combobox", { name: "Projeto", exact: true }).selectOption("atlas");
      const manual = page.getByRole("link", { name: /Guia de instalação/ });
      await manual.scrollIntoViewIfNeeded();
      const listPosition = await page.evaluate(() => window.scrollY);
      assert(listPosition > 0);
      await manual.click();
      await page.getByRole("heading", { name: "Guia de instalação", exact: true }).waitFor();
      returning = true;
      await page.goBack();
      assert.equal(await filter.inputValue(), "instalação");
      assert.equal(
        await page.getByRole("combobox", { name: "Projeto", exact: true }).inputValue(),
        "atlas",
      );
      await page.waitForFunction((y) => Math.abs(window.scrollY - y) <= 1, listPosition);
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });

  await t.test("mobile resources reflow and a failed review can resume", async () => {
    const { context, page, unexpected } = await fixture(browser);
    try {
      let discarded = false;
      const term = {
        id: "t1",
        source: "Emergency shutdown procedure",
        target: "Procedimento de paragem de emergência",
        mode: "translate",
        alternatives: ["Desligamento de emergência"],
      };
      await page.route("**/api/glossaries", (route) =>
        route.fulfill({ json: [{ id: "g1", name: "Terminologia técnica" }] }),
      );
      await page.route("**/api/glossaries/g1/terms", (route) =>
        route.fulfill({ json: discarded ? [] : [term] }),
      );
      await page.route("**/api/glossaries/g1/terms/t1/example", (route) =>
        route.fulfill({ status: 204 }),
      );
      await page.route("**/api/trash/term/t1", (route) => {
        if (route.request().method() === "GET")
          return route.fulfill({ json: { kind: "term", name: term.source } });
        discarded = true;
        return route.fulfill({ status: 204 });
      });
      await page.setViewportSize({ width: 320, height: 568 });
      await page.goto(origin + "/?page=glossaries");
      const remove = page.getByRole("button", { name: "Eliminar " + term.source });
      await remove.waitFor();
      await layout(page);
      await capture(page, "auditoria-glossario-320");
      await remove.click();
      await page
        .getByRole("dialog", { name: "Mover para o Lixo" })
        .getByRole("button", { name: "Mover para o Lixo" })
        .click();
      await page.getByText("Este glossário ainda não tem termos.").waitFor();
      assert(discarded);

      await page.route("**/api/memories", (route) =>
        route.fulfill({ json: [{ id: "editorial", name: "Editorial" }] }),
      );
      await page.route("**/api/memories/editorial/entries?**", (route) => {
        const n = Number(new URL(route.request().url()).searchParams.get("page"));
        return route.fulfill({
          json: {
            entries: [{ id: "e" + n, source: "Manual " + n, target: "Manual de operações " + n }],
            page: n,
            page_size: 20,
            total: 105,
          },
        });
      });
      await page.goto(origin + "/?page=memories");
      await page.getByText("1–20 de 105 entradas", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Página seguinte" }).click();
      await page.getByText("21–40 de 105 entradas", { exact: true }).waitFor();
      await page.getByText("Manual de operações 2", { exact: true }).waitFor();
      await layout(page);

      const job = {
        id: "rev",
        kind: "review",
        status: "failed",
        progress: 1,
        total: 2,
        error: "Limite atingido.",
        resume_available: true,
        scope_first_id: "s1",
      };
      await page.route("**/api/documents/report/jobs", (route) => route.fulfill({ json: [job] }));
      await page.route("**/api/jobs/rev/resume", (route) => {
        job.status = "queued";
        return route.fulfill({ status: 204 });
      });
      await page.goto(origin + "/?project=atlas&document=report&page=reviews");
      await page.getByRole("button", { name: "Escolher um intervalo menor" }).click();
      assert.equal(await page.getByLabel("Do segmento", { exact: true }).inputValue(), "1");
      await page.getByRole("button", { name: "Retomar tarefa" }).click();
      await page.getByText("Em fila", { exact: true }).waitFor();
      await page.route("**/api/documents/missing/jobs", (route) =>
        route.fulfill({ status: 404, json: { error: "document unavailable" } }),
      );
      await page.route("**/api/documents/missing/blocks/s1", (route) =>
        route.fulfill({ status: 404, json: { error: "document unavailable" } }),
      );
      const draftKey = "scribe:drafts:sample:missing";
      await page.evaluate((key) => {
        sessionStorage.setItem(
          key,
          JSON.stringify({
            s1: { base: "Texto anterior", status: "edited", value: "Edição por guardar" },
          }),
        );
      }, draftKey);
      await page.goto(origin + "/?project=atlas&document=missing");
      await page.getByRole("heading", { name: "Documento indisponível" }).waitFor();
      await page.getByRole("link", { name: "Ver documentos do projeto" }).click();
      await page.getByRole("heading", { name: "Atlas editorial" }).waitFor();
      assert.match(
        await page.evaluate((key) => sessionStorage.getItem(key), draftKey),
        /Edição por guardar/,
      );
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });

  await t.test("readers keep the navigation and only see authorized actions", async () => {
    const { context, page, unexpected } = await fixture(browser, false);
    try {
      await page.goto(origin + "/?project=atlas&document=report&page=reviews");
      await page.getByRole("heading", { level: 1, name: "Relatório de tradução" }).waitFor();
      assert.equal(await page.getByRole("combobox", { name: "Thinking" }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "Rever documento" }).count(), 0);
      await layout(page);
      const nav = page.getByRole("navigation", { name: "Navegação principal" });
      await nav.getByRole("link", { name: "Colaboradores" }).click();
      await page.getByText("Leonor Silva", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Adicionar", exact: true }).count(), 0);
      await nav.getByRole("link", { name: "Definições" }).click();
      await page.getByRole("button", { name: "Sair" }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Mudar de conta" }).count(), 0);
      assert.equal(await page.getByText("Servidor do LLM", { exact: true }).count(), 0);
      let logouts = 0;
      await page.route("**/api/logout", (route) => {
        assert.equal(route.request().method(), "POST");
        logouts++;
        return route.fulfill({ status: 204 });
      });
      await page.route("**/api/me", (route) => route.fulfill({ status: 401, json: {} }));
      await page.getByRole("button", { name: "Sair" }).click();
      const choose = page.getByRole("link", { name: "Escolher outra conta Google" });
      await choose.waitFor();
      assert.match(await choose.getAttribute("href"), /account=choose/);
      assert.equal(logouts, 1);
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });
});
