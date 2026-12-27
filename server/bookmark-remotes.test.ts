import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { execFileAsync, jj, workspace, local, repository, feature } from "./bookmarks.fixture.js";
import { readBookmarkState, runBookmarkAction } from "./bookmarks.js";
import { runJj } from "./jj.js";

test("reports partial Git exports without stopping a publish", async (t) => {
  const { repo, remote } = await repository(t);
  const state = await feature(repo, "topic");
  const target = workspace(state);
  await assert.rejects(
    runBookmarkAction(repo, { kind: "create", name: "topic/nested", target, publish: false }),
    /Created “topic\/nested” locally\.[\s\S]*Git export[\s\S]*topic\/nested@git/,
  );
  assert.equal(
    local(await readBookmarkState(repo), "topic/nested").targets[0],
    state.target.commitId,
  );
  await assert.rejects(
    execFileAsync("git", ["show-ref", "--verify", "refs/heads/topic/nested"], {
      cwd: repo,
    }),
  );

  await assert.rejects(
    runBookmarkAction(repo, {
      kind: "create",
      name: "other",
      target,
      publish: true,
      remote: "origin",
    }),
    /Created and pushed “other” to origin\.[\s\S]*Git export[\s\S]*topic\/nested@git/,
  );
  const { stdout } = await execFileAsync("git", [
    "--git-dir",
    remote,
    "rev-parse",
    "refs/heads/other",
  ]);
  assert.equal(stdout.trim(), state.target.commitId);
});

test("the first push tracks a new local bookmark without a track action", async (t) => {
  const { repo, remote } = await repository(t);
  const state = await feature(repo);
  assert.equal(state.usesParent, false);
  assert.deepEqual(state.candidates, ["feature"]);
  assert.equal(
    state.bookmarks.some((entry) => entry.name === "feature" && entry.remote === "origin"),
    false,
  );
  await runBookmarkAction(repo, { kind: "push", remote: "origin", subject: workspace(state) });
  const pushed = await readBookmarkState(repo);
  assert.equal(
    pushed.bookmarks.find((entry) => entry.name === "feature" && entry.remote === "origin")
      ?.tracked,
    true,
  );
  const { stdout } = await execFileAsync("git", [
    "--git-dir",
    remote,
    "rev-parse",
    "refs/heads/feature",
  ]);
  assert.equal(stdout.trim(), local(pushed, "feature").targets[0]);
});

test("an explicit push tracks a new remote even when another remote is already tracked", async (t) => {
  const { repo, directory } = await repository(t);
  const state = await feature(repo);
  await runBookmarkAction(repo, { kind: "push", remote: "origin", subject: workspace(state) });
  const backup = join(directory, "backup.git");
  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", backup]);
  await jj(repo, "git", "remote", "add", "backup", backup);
  const before = await readBookmarkState(repo);
  await runBookmarkAction(repo, {
    kind: "push",
    remote: "backup",
    subject: {
      kind: "bookmark",
      name: "feature",
      expectedTargets: local(before, "feature").targets,
    },
  });
  const after = await readBookmarkState(repo);
  for (const remote of ["origin", "backup"]) {
    const entry = after.bookmarks.find(
      (bookmark) => bookmark.name === "feature" && bookmark.remote === remote,
    );
    assert.equal(entry?.tracked, true);
    assert.deepEqual(entry?.targets, local(before, "feature").targets);
  }
  const { stdout } = await execFileAsync("git", [
    "--git-dir",
    backup,
    "rev-parse",
    "refs/heads/feature",
  ]);
  assert.equal(stdout.trim(), local(before, "feature").targets[0]);
});

test("create-and-push snapshots dirty work into @ before resolving the target", async (t) => {
  const { repo } = await repository(t);
  const state = await readBookmarkState(repo);
  assert.equal(state.usesParent, true);
  await writeFile(join(repo, "unsnapshotted.txt"), "new work\n");
  // Describe first so jj's normal push validation allows the completed change.
  await jj(repo, "describe", "-m", "new work");
  await writeFile(join(repo, "unsnapshotted.txt"), "more unsnapshotted work\n");
  await runBookmarkAction(repo, {
    kind: "create",
    name: "published",
    target: workspace(state),
    publish: true,
    remote: "origin",
  });
  const result = await readBookmarkState(repo);
  assert.equal(local(result, "published").targets[0], result.workingCopy.commitId);
  assert.equal(
    result.bookmarks.find((entry) => entry.name === "published" && entry.remote === "origin")
      ?.tracked,
    true,
  );
  assert.equal(
    await runJj(repo, ["file", "show", "-r", "published", "unsnapshotted.txt"]),
    "more unsnapshotted work\n",
  );
});

test("tracking a remote-only bookmark creates its local counterpart without moving the workspace", async (t) => {
  const { repo } = await repository(t);
  const state = await feature(repo);
  await runBookmarkAction(repo, { kind: "push", remote: "origin", subject: workspace(state) });
  await jj(repo, "bookmark", "forget", "feature");
  const before = await readBookmarkState(repo);
  assert.equal(
    before.bookmarks.some((bookmark) => bookmark.name === "feature" && bookmark.remote === null),
    false,
  );
  assert.equal(
    before.bookmarks.find((bookmark) => bookmark.name === "feature" && bookmark.remote === "origin")
      ?.tracked,
    false,
  );

  await runBookmarkAction(repo, { kind: "track", name: "feature", remote: "origin" });
  const tracked = await readBookmarkState(repo);
  const remote = tracked.bookmarks.find(
    (bookmark) => bookmark.name === "feature" && bookmark.remote === "origin",
  );
  assert.equal(remote?.tracked, true);
  assert.deepEqual(local(tracked, "feature").targets, remote?.targets);
  assert.deepEqual(local(tracked, "main"), local(before, "main"));
  assert.deepEqual(tracked.workingCopy, before.workingCopy);
});

test("Fetch imports remote updates without rebasing the workspace", async (t) => {
  const { repo, remote } = await repository(t);
  const { stdout: base } = await execFileAsync("git", [
    "--git-dir",
    remote,
    "rev-parse",
    "refs/heads/main",
  ]);
  await execFileAsync("git", [
    "--git-dir",
    remote,
    "update-ref",
    "refs/heads/incoming",
    base.trim(),
  ]);
  const before = await readBookmarkState(repo);
  await runBookmarkAction(repo, { kind: "fetch", remote: "origin" });
  const after = await readBookmarkState(repo);
  assert.equal(after.workingCopy.changeId, before.workingCopy.changeId);
  assert.equal(after.workingCopy.commitId, before.workingCopy.commitId);
  assert.ok(
    after.bookmarks.some((entry) => entry.remote === "origin" && entry.name === "incoming"),
  );
});

test("an explicit push failure keeps the local bookmark and reports the partial result", async (t) => {
  const { repo } = await repository(t);
  const state = await readBookmarkState(repo);
  await writeFile(join(repo, "no-description.txt"), "pending work\n");
  await assert.rejects(
    runBookmarkAction(repo, {
      kind: "create",
      name: "needs-description",
      target: workspace(state),
      publish: true,
      remote: "origin",
    }),
    /Created .* locally, but push failed/,
  );
  assert.ok(local(await readBookmarkState(repo), "needs-description"));
  assert.equal(await readFile(join(repo, "no-description.txt"), "utf8"), "pending work\n");
});

test("push re-tracks an existing untracked remote bookmark", async (t) => {
  const { repo } = await repository(t);
  const state = await feature(repo);
  await runBookmarkAction(repo, { kind: "push", remote: "origin", subject: workspace(state) });
  await runBookmarkAction(repo, { kind: "untrack", remote: "origin", name: "feature" });
  const untracked = await readBookmarkState(repo);
  await runBookmarkAction(repo, {
    kind: "push",
    remote: "origin",
    subject: {
      kind: "bookmark",
      name: "feature",
      expectedTargets: local(untracked, "feature").targets,
    },
  });
  assert.equal(
    (await readBookmarkState(repo)).bookmarks.find(
      (entry) => entry.name === "feature" && entry.remote === "origin",
    )?.tracked,
    true,
  );
});

test("Create & Push requires a remote before creating a local bookmark", async (t) => {
  const { repo } = await repository(t);
  const state = await readBookmarkState(repo);
  await assert.rejects(
    runBookmarkAction(repo, {
      kind: "create",
      name: "missing-remote",
      target: workspace(state),
      publish: true,
    }),
    /Choose an available Git remote/,
  );
  assert.equal(
    (await readBookmarkState(repo)).bookmarks.some((entry) => entry.name === "missing-remote"),
    false,
  );
});

test("tracked remote bookmarks without a target remain valid JSON and do not affect local branch discovery", async (t) => {
  const { repo } = await repository(t);
  const before = await feature(repo);
  await jj(repo, "bookmark", "track", "feature@origin");
  const operation = () => runJj(repo, ["op", "log", "--no-graph", "-n", "1", "-T", "id"]);
  const beforeOperation = await operation();
  const state = await readBookmarkState(repo);
  const remote = state.bookmarks.find(
    (entry) => entry.name === "feature" && entry.remote === "origin",
  );
  assert.ok(remote);
  assert.equal(remote.tracked, true);
  assert.deepEqual(remote.targets, []);
  assert.deepEqual(local(state, "feature").targets, local(before, "feature").targets);
  assert.deepEqual(state.candidates, ["feature"]);
  assert.equal(await operation(), beforeOperation);
});
