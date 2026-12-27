import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { execFileAsync, jj, workspace, local, repository, feature } from "./bookmarks.fixture.js";
import { readBookmarkState, runBookmarkAction } from "./bookmarks.js";
import { runJj } from "./jj.js";
import type { BookmarkAction } from "../shared/bookmarks.js";

test("workspace shortcuts skip an empty @ and exclude immutable/trunk bookmarks", async (t) => {
  const { repo } = await repository(t);
  const state = await readBookmarkState(repo);
  assert.equal(state.usesParent, true);
  assert.equal(state.target.commitId, local(state, "main").targets[0]);
  assert.deepEqual(state.candidates, []);
  const message = await runBookmarkAction(repo, {
    kind: "create",
    name: "topic",
    target: workspace(state),
    publish: false,
  });
  assert.match(message, /locally/);
  assert.equal(local(await readBookmarkState(repo), "topic").targets[0], state.target.commitId);
});

test("colocated mutations export bookmark refs to Git branches", async (t) => {
  const { repo } = await repository(t);
  const state = await readBookmarkState(repo);
  await runBookmarkAction(repo, {
    kind: "create",
    name: "topic",
    target: workspace(state),
    publish: false,
  });
  const current = await readBookmarkState(repo);
  const { stdout } = await execFileAsync("git", ["rev-parse", "--verify", "refs/heads/topic"], {
    cwd: repo,
  });
  assert.equal(stdout.trim(), local(current, "topic").targets[0]);
});

test("Tug advances the nearest branch bookmark and Push does not move it implicitly", async (t) => {
  const { repo } = await repository(t);
  let state = await feature(repo);
  const oldTarget = local(state, "feature").targets[0];
  await jj(repo, "new", "-m", "next work");
  await writeFile(join(repo, "next.txt"), "next\n");
  await jj(repo, "util", "snapshot");
  state = await readBookmarkState(repo);
  await runBookmarkAction(repo, { kind: "push", remote: "origin", subject: workspace(state) });
  assert.equal(local(await readBookmarkState(repo), "feature").targets[0], oldTarget);
  await runBookmarkAction(repo, {
    kind: "tug",
    workingCopyChangeId: state.workingCopy.changeId,
    name: "feature",
  });
  assert.equal(
    local(await readBookmarkState(repo), "feature").targets[0],
    state.workingCopy.commitId,
  );
});

test("ambiguous bookmarks require an explicit choice and never move together", async (t) => {
  const { repo } = await repository(t);
  const state = await feature(repo);
  await jj(repo, "bookmark", "create", "second");
  await jj(repo, "new", "-m", "more");
  await writeFile(join(repo, "more.txt"), "more\n");
  await jj(repo, "util", "snapshot");
  const before = await readBookmarkState(repo);
  assert.deepEqual(before.candidates.sort(), ["feature", "second"]);
  await assert.rejects(
    runBookmarkAction(repo, { kind: "tug", workingCopyChangeId: before.workingCopy.changeId }),
    /More than one/,
  );
  await assert.rejects(
    runBookmarkAction(repo, {
      kind: "push",
      remote: "origin",
      subject: { ...workspace(before), bookmarkName: null, expectedTargets: [] },
    }),
    /More than one/,
  );
  await runBookmarkAction(repo, {
    kind: "push",
    remote: "origin",
    subject: {
      ...workspace(before),
      bookmarkName: "second",
      expectedTargets: local(before, "second").targets,
    },
  });
  const pushed = await readBookmarkState(repo);
  assert.deepEqual(
    pushed.bookmarks.find((entry) => entry.name === "second" && entry.remote === "origin")?.targets,
    local(before, "second").targets,
  );
  assert.equal(
    pushed.bookmarks.some((entry) => entry.name === "feature" && entry.remote === "origin"),
    false,
  );
  await runBookmarkAction(repo, {
    kind: "tug",
    workingCopyChangeId: before.workingCopy.changeId,
    name: "feature",
  });
  const after = await readBookmarkState(repo);
  assert.equal(local(after, "second").targets[0], local(state, "feature").targets[0]);
  assert.equal(local(after, "feature").targets[0], before.workingCopy.commitId);
  await runBookmarkAction(repo, {
    kind: "push",
    remote: "origin",
    subject: workspace(after),
  });
  const final = await readBookmarkState(repo);
  assert.deepEqual(
    final.bookmarks.find((entry) => entry.name === "feature" && entry.remote === "origin")?.targets,
    local(after, "feature").targets,
  );
  assert.deepEqual(
    final.bookmarks.find((entry) => entry.name === "second" && entry.remote === "origin")?.targets,
    local(before, "second").targets,
  );
});

test("tracking/untracking and rename/delete act on exact bookmarks", async (t) => {
  const { repo } = await repository(t);
  const state = await feature(repo);
  await runBookmarkAction(repo, { kind: "push", remote: "origin", subject: workspace(state) });
  await runBookmarkAction(repo, { kind: "untrack", remote: "origin", name: "feature" });
  assert.equal(
    (await readBookmarkState(repo)).bookmarks.find(
      (entry) => entry.name === "feature" && entry.remote === "origin",
    )?.tracked,
    false,
  );
  await runBookmarkAction(repo, { kind: "track", remote: "origin", name: "feature" });
  assert.equal(
    (await readBookmarkState(repo)).bookmarks.find(
      (entry) => entry.name === "feature" && entry.remote === "origin",
    )?.tracked,
    true,
  );
  await runBookmarkAction(repo, {
    kind: "rename",
    name: "feature",
    newName: "renamed",
    expectedTargets: local(await readBookmarkState(repo), "feature").targets,
  });
  const renamed = await readBookmarkState(repo);
  assert.ok(local(renamed, "renamed"));
  await runBookmarkAction(repo, {
    kind: "delete",
    name: "renamed",
    expectedTargets: local(renamed, "renamed").targets,
  });
  assert.equal(
    (await readBookmarkState(repo)).bookmarks.some(
      (entry) => entry.name === "renamed" && entry.remote === null && entry.targets.length > 0,
    ),
    false,
  );
});

test("dialog Tug moves an exact bookmark from another stack to the workspace tip and snapshots dirty work", async (t) => {
  const { repo } = await repository(t);
  await feature(repo);
  await jj(repo, "new", "main", "-m", "other stack");
  await writeFile(join(repo, "other.txt"), "other stack\n");
  await jj(repo, "new");
  const before = await readBookmarkState(repo);
  assert.equal(before.usesParent, true);
  assert.deepEqual(before.candidates, []);
  const action: BookmarkAction = {
    kind: "move",
    name: "feature",
    expectedTargets: local(before, "feature").targets,
    target: workspace(before),
  };
  await runBookmarkAction(repo, action);
  const moved = await readBookmarkState(repo);
  assert.deepEqual(local(moved, "feature").targets, [before.target.commitId]);
  assert.deepEqual(local(moved, "main").targets, local(before, "main").targets);
  assert.equal(moved.workingCopy.changeId, before.workingCopy.changeId);
  await assert.rejects(runBookmarkAction(repo, action), /moved since/);

  await writeFile(join(repo, "dirty.txt"), "pending work\n");
  const dirtyAction: BookmarkAction = {
    ...action,
    expectedTargets: local(moved, "feature").targets,
  };
  await runBookmarkAction(repo, dirtyAction);
  const dirty = await readBookmarkState(repo);
  assert.equal(dirty.usesParent, false);
  assert.deepEqual(local(dirty, "feature").targets, [dirty.workingCopy.commitId]);
  assert.equal(await runJj(repo, ["file", "show", "-r", "feature", "dirty.txt"]), "pending work\n");

  await jj(repo, "new");
  await assert.rejects(runBookmarkAction(repo, dirtyAction), /editing a different change/);
});

test("bookmark actions work without a colocated Git working tree", async (t) => {
  const { repo } = await repository(t, false);
  const state = await feature(repo);
  await runBookmarkAction(repo, { kind: "push", remote: "origin", subject: workspace(state) });
  assert.equal(
    (await readBookmarkState(repo)).bookmarks.find(
      (entry) => entry.name === "feature" && entry.remote === "origin",
    )?.tracked,
    true,
  );
});
