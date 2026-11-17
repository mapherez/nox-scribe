import { execFileSync } from "node:child_process";

const semver =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/;
const shaPattern = /^[a-f0-9]{40}$/;

export function versionTag(input) {
  const version = input?.startsWith("v") ? input.slice(1) : input;
  if (
    typeof version !== "string" ||
    !semver.test(version) ||
    /\s/.test(version) ||
    `v${version}`.length > 128
  ) {
    throw new Error("Versão inválida. Usa X.Y.Z ou X.Y.Z-prerelease, sem metadados +.");
  }
  return `v${version}`;
}

export function git(root, ...args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function releaseRequest(root, revision, { requireTag = false, expectedTag = "" } = {}) {
  if (!shaPattern.test(revision)) throw new Error("Commit inválido.");
  const message = git(root, "show", "-s", "--format=%B", revision);
  const marker = message.split("\n").filter((line) => line.startsWith("NoX-Scribe-Release:"));
  if (!marker.length) return null;
  if (marker.length !== 1) throw new Error("Pedido de release ambíguo.");
  const tag = marker[0].slice("NoX-Scribe-Release: ".length);
  if (
    marker[0] !== `NoX-Scribe-Release: ${tag}` ||
    versionTag(tag) !== tag ||
    message.split("\n")[0] !== `chore: release ${tag}` ||
    (expectedTag && expectedTag !== tag)
  ) {
    throw new Error("Marcador ou versão da release inválidos.");
  }
  const parents = git(root, "show", "-s", "--format=%P", revision).split(" ").filter(Boolean);
  if (parents.length !== 1) throw new Error("A release precisa de um único commit anterior.");
  const files = git(root, "diff-tree", "--no-commit-id", "--name-only", "-r", revision).split("\n");
  if (files.length !== 1 || files[0] !== "package.json")
    throw new Error("A release só pode alterar a versão em package.json.");
  const before = JSON.parse(git(root, "show", `${parents[0]}:package.json`));
  const after = JSON.parse(git(root, "show", `${revision}:package.json`));
  if (before.version === after.version || after.version !== tag.slice(1))
    throw new Error("A versão do commit não corresponde à tag.");
  delete before.version;
  delete after.version;
  if (JSON.stringify(before) !== JSON.stringify(after))
    throw new Error("O commit da release alterou outros campos.");
  if (requireTag) {
    if (
      git(root, "cat-file", "-t", `refs/tags/${tag}`) !== "tag" ||
      git(root, "rev-parse", `refs/tags/${tag}^{commit}`) !== revision ||
      git(root, "for-each-ref", "--format=%(contents)", `refs/tags/${tag}`) !== `Release ${tag}`
    ) {
      throw new Error("A tag anotada não corresponde ao commit da release.");
    }
  }
  return { tag, sourceSha: parents[0] };
}

export function ciApproved(run, jobs, sourceSha, repository) {
  if (
    run.head_sha !== sourceSha ||
    run.event !== "push" ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    run.head_repository?.full_name !== repository ||
    run.path?.split("@")[0] !== ".github/workflows/ci.yml"
  )
    return false;
  return ["Source validation", "CI approved"].every((name) => {
    const matching = jobs.filter((job) => job.name === name);
    return (
      matching.length === 1 &&
      matching[0].status === "completed" &&
      matching[0].conclusion === "success"
    );
  });
}

export async function findApprovedCI({
  github,
  owner,
  repo,
  sourceSha,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = 60,
}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const runs = await github.paginate(github.rest.actions.listWorkflowRuns, {
      owner,
      repo,
      workflow_id: "ci.yml",
      head_sha: sourceSha,
      event: "push",
      per_page: 100,
    });
    let pending = runs.length === 0;
    for (const run of runs) {
      if (
        run.head_sha !== sourceSha ||
        run.event !== "push" ||
        run.head_repository?.full_name !== `${owner}/${repo}`
      )
        continue;
      if (run.status !== "completed") {
        pending = true;
        continue;
      }
      if (run.conclusion !== "success") continue;
      const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRun, {
        owner,
        repo,
        run_id: run.id,
        filter: "latest",
        per_page: 100,
      });
      if (ciApproved(run, jobs, sourceSha, `${owner}/${repo}`)) return run.id;
    }
    if (!pending || attempt === attempts - 1) break;
    await sleep(15000);
  }
  throw new Error(
    `O commit ${sourceSha} não tem um CI de push aprovado. A release foi parada antes do build; corrige o CI e cria um novo pedido de release.`,
  );
}

if (process.argv[1]?.endsWith("/release-policy.mjs")) {
  try {
    const [command, revision, tag] = process.argv.slice(2);
    if (command === "classify") {
      const request = releaseRequest(process.cwd(), revision);
      console.log(request ? "release" : "full");
    } else if (command === "verify") {
      const request = releaseRequest(process.cwd(), revision, {
        requireTag: true,
        expectedTag: tag,
      });
      if (!request) throw new Error("A tag não corresponde a um pedido de release.");
      console.log(JSON.stringify(request));
    } else throw new Error("Uso: release-policy.mjs classify SHA | verify SHA TAG");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
