import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(readFileSync(new URL("./dev-checks.json", import.meta.url), "utf8"));
process.chdir(root);
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
function run(command, args, cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32" && command === "npm",
  });
  if (result.error || result.status !== 0)
    throw new Error(result.error?.message ?? `${command} failed (${result.status}).`);
}

async function releaseOnlyPush() {
  if (process.stdin.isTTY) return false;
  const refs = readFileSync(0, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "));
  if (!refs.length) return false;
  const sha = git("rev-parse", "HEAD").trim();
  // A multi-ref push can also contain unrelated work. Only bypass local source
  // checks when every pushed ref resolves to this one metadata-only commit.
  if (
    refs.some(
      ([, localSha]) =>
        /^0+$/.test(localSha) || git("rev-parse", `${localSha}^{commit}`).trim() !== sha,
    )
  )
    return false;
  const policy = await import(pathToFileURL(join(root, config.policy)).href);
  return Boolean(policy.releaseRequest(root, sha));
}

async function main() {
  if (process.env.NOX_SKIP_HOOKS === "1") return;
  const mode = process.argv[2];
  if (mode === "commit") {
    const { formatFiles } = await import("./format-files.mjs");
    await formatFiles({ staged: true });
  } else if (mode === "push") {
    if (await releaseOnlyPush()) {
      console.log("Version-only release: GitHub will verify and reuse approved source CI.");
      return;
    }
    run("npm", ["run", "prepush"]);
  } else if (mode === "check" || mode === "format") {
    const { formatFiles } = await import("./format-files.mjs");
    if (mode === "format") await formatFiles();
    else {
      await formatFiles({ check: true });
      for (const task of config.check ?? []) run(task.command, task.args, join(root, task.cwd));
    }
  } else throw new Error("Usage: git-hooks.mjs commit | push | check | format");
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
