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
];

async function fixture(browser, owner = true) {
  const people = [
    {
      email: "leonor@example.test",
      name: "Leonor Silva",
      last_access: 1795824000,
      projects: { atlas: "reader" },
    },
  ];
  const context = await browser.newContext({ serviceWorkers: "block", locale: "pt-PT" });
  const unexpected = [];
  let model = "";
  await context.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    const method = req.method();
    if (url.origin === origin) {
      const file = assets.get(path);
      if (file) return route.fulfill(file);
      if (path === "/favicon.ico") return route.fulfill({ status: 204 });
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
          model = req.postDataJSON().model;
          return route.fulfill({ status: 204 });
        }
        return route.fulfill({ json: { model, server_model: "modelo-editorial" } });
      }
      if (
        ["/api/projects/atlas/terms", "/api/glossaries", "/api/memories", "/api/models"].includes(
          path,
        ) ||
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
  await t.test("desktop rail and left drawer link directly to the same eight screens", async () => {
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
          await page.locator("#primary-navigation [aria-current=page]").getAttribute("aria-label"),
          sections[index],
        );
        await layout(page);
      }
      await page.getByLabel("Tamanho do texto no editor").selectOption("large");
      const model = page.getByLabel("Modelo predefinido");
      await model.fill("modelo-equipa");
      await page.getByRole("button", { name: "Guardar modelo" }).click();
      await page.getByText("Modelo predefinido guardado.").waitFor();
      await page.reload();
      assert.equal(await model.inputValue(), "modelo-equipa");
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
  });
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
        await row.getByText("Sem acesso registado no Scribe").waitFor();
        assert.equal(new URL(page.url()).search, "?page=people");
        assert.deepEqual(unexpected, []);
      } finally {
        await context.close();
      }
    },
  );
  await t.test("readers keep the navigation and only see authorized actions", async () => {
    const { context, page, unexpected } = await fixture(browser, false);
    try {
      await page.goto(origin + "/?project=atlas&document=report&page=reviews");
      await page.getByRole("heading", { level: 1, name: "Relatório de tradução" }).waitFor();
      await layout(page);
      const nav = page.getByRole("navigation", { name: "Navegação principal" });
      await nav.getByRole("link", { name: "Colaboradores" }).click();
      await page.getByText("Leonor Silva", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Adicionar", exact: true }).count(), 0);
      await nav.getByRole("link", { name: "Definições" }).click();
      await page.getByRole("button", { name: "Mudar de conta" }).waitFor();
      assert.equal(await page.getByText("Modelo predefinido", { exact: true }).count(), 0);
      assert.deepEqual(unexpected, []);
    } finally {
      await context.close();
    }
  });
});
