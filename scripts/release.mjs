import { readFileSync, writeFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { git, versionTag } from "./release-policy.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function prepareRelease(
  version,
  { cwd = process.cwd(), repository = root, run = git } = {},
) {
  const tag = versionTag(version);
  if (
    realpathSync(cwd) !== realpathSync(repository) ||
    realpathSync(run(repository, "rev-parse", "--show-toplevel")) !== realpathSync(repository)
  ) {
    throw new Error("Executa npm run release na raiz do repositório nox-scribe.");
  }
  if (run(repository, "status", "--porcelain=v1", "--untracked-files=all")) {
    throw new Error("Há alterações locais. Faz commit e push antes da release.");
  }
  const branch = run(repository, "symbolic-ref", "--quiet", "--short", "HEAD");
  if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith("-"))
    throw new Error("Branch inválido para release.");
  const head = run(repository, "rev-parse", "HEAD");
  const remoteHead = run(
    repository,
    "ls-remote",
    "--heads",
    "origin",
    `refs/heads/${branch}`,
  ).split(/\s+/)[0];
  if (remoteHead !== head)
    throw new Error("O commit atual tem de estar publicado em origin antes da release.");
  run(repository, "var", "GIT_AUTHOR_IDENT");
  run(repository, "var", "GIT_COMMITTER_IDENT");
  if (
    run(repository, "tag", "--list", tag) ||
    run(repository, "ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`)
  ) {
    throw new Error(`A tag ${tag} já existe.`);
  }
  const path = join(repository, "package.json");
  const original = readFileSync(path, "utf8");
  const manifest = JSON.parse(original);
  if (manifest.name !== "nox-scribe" || manifest.version === tag.slice(1)) {
    throw new Error("package.json inválido ou versão já utilizada.");
  }
  versionTag(manifest.version);
  return { tag, branch, head, path, original, manifest };
}

export function release(version, options = {}) {
  const repository = options.repository ?? root;
  const run = options.run ?? git;
  const state = prepareRelease(version, { ...options, repository, run });
  const { tag, branch, head, path, original, manifest } = state;
  manifest.version = tag.slice(1);
  const newline = original.includes("\r\n") ? "\r\n" : "\n";
  const updated =
    JSON.stringify(manifest, null, 2).replaceAll("\n", newline) +
    (original.endsWith("\n") ? newline : "");
  let committed = false;
  let tagged = false;
  try {
    writeFileSync(path, updated);
    if (
      run(repository, "diff", "--name-only") !== "package.json" ||
      run(repository, "diff", "--cached", "--name-only")
    ) {
      throw new Error("O repositório mudou durante a preparação da release.");
    }
    run(repository, "add", "--", "package.json");
    run(repository, "commit", "-m", `chore: release ${tag}`, "-m", `NoX-Scribe-Release: ${tag}`);
    committed = true;
    const releaseSha = run(repository, "rev-parse", "HEAD");
    if (
      run(repository, "rev-parse", "HEAD^") !== head ||
      run(repository, "status", "--porcelain=v1", "--untracked-files=all")
    ) {
      throw new Error("O commit da release foi criado, mas o repositório mudou.");
    }
    run(repository, "tag", "-a", tag, "-m", `Release ${tag}`, releaseSha);
    tagged = true;
    run(
      repository,
      "push",
      "--atomic",
      "origin",
      `HEAD:refs/heads/${branch}`,
      `refs/tags/${tag}:refs/tags/${tag}`,
    );
    return { tag, releaseSha };
  } catch (error) {
    if (!committed && run(repository, "rev-parse", "HEAD") === head) {
      writeFileSync(path, original);
      run(repository, "restore", "--staged", "--", "package.json");
      throw new Error(
        `${error.message}\nA versão original foi reposta; não foi criado um commit de release.`,
      );
    }
    throw new Error(
      `${error.message}\nO commit${tagged ? ` e a tag ${tag}` : ""} ficaram locais. Inspeciona-os antes de repetir o push atómico.`,
    );
  }
}

async function main() {
  let version = process.argv[2];
  if (process.argv.length > 3) throw new Error("Uso: npm run release -- X.Y.Z");
  if (!version) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      version = await prompt.question("Nova versão (X.Y.Z): ");
    } finally {
      prompt.close();
    }
  }
  if (!version?.trim()) throw new Error("Release cancelada.");
  const result = release(version.trim());
  console.log(
    `Commit e tag ${result.tag} publicados. O workflow Release validará o CI anterior antes de publicar a imagem.`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
