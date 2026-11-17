import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ciApproved, findApprovedCI, releaseRequest, versionTag } from "./release-policy.mjs";
import { prepareRelease, release } from "./release.mjs";

function command(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "nox-scribe-release-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const remote = join(temp, "remote.git");
  const root = join(temp, "work");
  mkdirSync(root);
  command(temp, "init", "--bare", remote);
  command(root, "init", "-b", "main");
  command(root, "config", "user.name", "Release Test");
  command(root, "config", "user.email", "release@example.test");
  command(root, "remote", "add", "origin", remote);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "nox-scribe", version: "0.1.0", private: true }) + "\n",
  );
  writeFileSync(join(root, "source.txt"), "source");
  command(root, "add", ".");
  command(root, "commit", "-m", "source");
  command(root, "push", "-u", "origin", "main");
  return root;
}

test("versions reject build metadata and malformed SemVer", () => {
  assert.equal(versionTag("0.2.0-rc.1"), "v0.2.0-rc.1");
  for (const value of ["1.2", "1.02.0", "1.2.3+build", "1.2.3\n"])
    assert.throws(() => versionTag(value));
});

test("release creates only a version commit and an annotated tag", (t) => {
  const root = fixture(t);
  const sourceSha = command(root, "rev-parse", "HEAD");
  assert.equal(prepareRelease("0.2.0", { cwd: root, repository: root }).head, sourceSha);
  const result = release("0.2.0", { cwd: root, repository: root });
  assert.equal(result.tag, "v0.2.0");
  assert.deepEqual(
    releaseRequest(root, result.releaseSha, { requireTag: true, expectedTag: result.tag }),
    { tag: result.tag, sourceSha },
  );
  assert.equal(
    command(root, "ls-remote", "origin", `refs/tags/${result.tag}`).split(/\s+/)[0],
    command(root, "rev-parse", `refs/tags/${result.tag}`),
  );
  assert.equal(command(root, "status", "--porcelain"), "");
});

test("dirty source and unpushed source are refused before editing the version", (t) => {
  const root = fixture(t);
  writeFileSync(join(root, "extra.txt"), "local");
  assert.throws(
    () => prepareRelease("0.2.0", { cwd: root, repository: root }),
    /alterações locais/,
  );
  rmSync(join(root, "extra.txt"));
  writeFileSync(join(root, "source.txt"), "new source");
  command(root, "add", "source.txt");
  command(root, "commit", "-m", "unpublished");
  assert.throws(
    () => prepareRelease("0.2.0", { cwd: root, repository: root }),
    /publicado em origin/,
  );
});

test("release request refuses a source change disguised as a version bump", (t) => {
  const root = fixture(t);
  const manifest = { name: "nox-scribe", version: "0.2.0", private: false };
  writeFileSync(join(root, "package.json"), JSON.stringify(manifest) + "\n");
  command(root, "add", "package.json");
  command(root, "commit", "-m", "chore: release v0.2.0", "-m", "NoX-Scribe-Release: v0.2.0");
  assert.throws(() => releaseRequest(root, command(root, "rev-parse", "HEAD")), /outros campos/);
});

test("CI evidence requires the two successful jobs from the exact source push", async () => {
  const sourceSha = "a".repeat(40);
  const run = {
    id: 42,
    head_sha: sourceSha,
    event: "push",
    status: "completed",
    conclusion: "success",
    head_repository: { full_name: "example/nox-scribe" },
    path: ".github/workflows/ci.yml@refs/heads/main",
  };
  const jobs = ["Source validation", "CI approved"].map((name) => ({
    name,
    status: "completed",
    conclusion: "success",
  }));
  assert.equal(ciApproved(run, jobs, sourceSha, "example/nox-scribe"), true);
  assert.equal(ciApproved(run, jobs.slice(0, 1), sourceSha, "example/nox-scribe"), false);
  const github = {
    paginate: async (endpoint) => (endpoint === "runs" ? [run] : jobs),
    rest: { actions: { listWorkflowRuns: "runs", listJobsForWorkflowRun: "jobs" } },
  };
  assert.equal(
    await findApprovedCI({ github, owner: "example", repo: "nox-scribe", sourceSha }),
    42,
  );
  await assert.rejects(
    findApprovedCI({
      github: {
        ...github,
        paginate: async (endpoint) => (endpoint === "runs" ? [run] : jobs.slice(0, 1)),
      },
      owner: "example",
      repo: "nox-scribe",
      sourceSha,
    }),
    /não tem um CI/,
  );
  let listed = 0;
  const delayed = {
    ...github,
    paginate: async (endpoint) => (endpoint === "runs" ? (++listed === 1 ? [] : [run]) : jobs),
  };
  let waits = 0;
  assert.equal(
    await findApprovedCI({
      github: delayed,
      owner: "example",
      repo: "nox-scribe",
      sourceSha,
      sleep: async () => {
        waits++;
      },
      attempts: 2,
    }),
    42,
  );
  assert.equal(waits, 1);
});
