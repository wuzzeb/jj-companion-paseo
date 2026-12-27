import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createBookmarkOperations } from "./bookmark-operations.js";
import { execFileAsync, jj, workspace, local, repository, feature } from "./bookmarks.fixture.js";
import { readBookmarkState, runBookmarkAction } from "./bookmarks.js";
import { runJj } from "./jj.js";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { BookmarkAction, BookmarkOperation } from "../shared/bookmarks.js";

function watchOperation(
  service: ReturnType<typeof createBookmarkOperations>,
  workspaceId: string,
  operationId: string,
) {
  const events: BookmarkOperation[] = [];
  const done = service.watch(
    { workspaceId, operationId },
    {
      signal: AbortSignal.timeout(10_000),
      push: async (event) => {
        events.push(event);
      },
    },
  );
  return { events, done };
}

test("queued operations serialize across sibling workspaces and scope their status to the caller", async (t) => {
  const { repo, directory } = await repository(t);
  const sibling = join(directory, "sibling");
  await jj(repo, "workspace", "add", "--name", "sibling", "-r", "main", sibling);
  const service = createBookmarkOperations();
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  t.after(async () => {
    releaseFirst();
    await service.dispose();
  });
  let firstReads = 0;
  const context = {
    paseo: {
      workspaces: {
        ref: (id: string) => ({
          refresh: async () => {
            if (id === "first" && ++firstReads === 2) await firstGate;
            return { workspaceDirectory: id === "first" ? repo : sibling };
          },
        }),
      },
    },
  } as unknown as PluginHandlerContext;
  const initial = await readBookmarkState(repo);
  const first = await service.start(
    {
      workspaceId: "first",
      action: { kind: "create", name: "queued", target: workspace(initial), publish: false },
    },
    context,
  );
  assert.ok(["queued", "running"].includes(first.status));
  const second = await service.start(
    {
      workspaceId: "second",
      action: {
        kind: "rename",
        name: "queued",
        newName: "after-queue",
        expectedTargets: [initial.target.commitId],
      },
    },
    context,
  );
  assert.throws(() => watchOperation(service, "first", second.id), /unavailable/);
  const watched = watchOperation(service, "second", second.id);
  let releaseSlow!: () => void;
  const slowGate = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  const slowEvents: BookmarkOperation[] = [];
  const slow = service.watch(
    { workspaceId: "second", operationId: second.id },
    {
      signal: AbortSignal.timeout(10_000),
      push: async (event) => {
        slowEvents.push(event);
        if (slowEvents.length === 1) await slowGate;
      },
    },
  );
  releaseFirst();
  await watched.done;
  assert.deepEqual(
    slowEvents.map((event) => event.status),
    ["queued"],
  );
  releaseSlow();
  await slow;
  assert.deepEqual(slowEvents, watched.events);
  const result = watched.events.at(-1)!;
  assert.equal(result.status, "succeeded", result.message);
  assert.deepEqual(
    watched.events.map((event) => event.status),
    ["queued", "running", "succeeded"],
  );
  // Late subscribers and reconnects receive the terminal state without replaying the job.
  const reconnected = watchOperation(service, "first", first.id);
  await reconnected.done;
  assert.deepEqual(
    reconnected.events.map((event) => event.status),
    ["succeeded"],
  );
  assert.equal(first.status, "queued", "published snapshots must not mutate");
  assert.ok(local(await readBookmarkState(repo), "after-queue"));
});

test("operation subscriptions detach independently and transport errors do not fail the job", async (t) => {
  const { repo } = await repository(t);
  const service = createBookmarkOperations();
  t.after(() => service.dispose());
  const context = {
    paseo: { workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: repo }) }) } },
  } as unknown as PluginHandlerContext;
  const initial = await readBookmarkState(repo);
  const operation = await service.start(
    {
      workspaceId: "test",
      action: {
        kind: "create",
        name: "survives-disconnect",
        target: workspace(initial),
        publish: false,
      },
    },
    context,
  );
  const controller = new AbortController();
  const disconnected: BookmarkOperation[] = [];
  const detached = service.watch(
    { workspaceId: "test", operationId: operation.id },
    {
      signal: controller.signal,
      push: async (event) => {
        disconnected.push(event);
        controller.abort();
      },
    },
  );
  const broken = service.watch(
    { workspaceId: "test", operationId: operation.id },
    {
      signal: AbortSignal.timeout(10_000),
      push: async () => {
        throw new Error("Connection lost");
      },
    },
  );
  const rejected = assert.rejects(broken, /Connection lost/);
  const watched = watchOperation(service, "test", operation.id);
  await Promise.all([detached, rejected, watched.done]);
  assert.equal(disconnected.length, 1);
  assert.equal(watched.events.at(-1)?.status, "succeeded");
  assert.ok(local(await readBookmarkState(repo), "survives-disconnect"));
});

test("operation subscriptions replay failures and handle idle and aborted listeners", async (t) => {
  const { repo } = await repository(t);
  const service = createBookmarkOperations();
  t.after(() => service.dispose());
  const context = {
    paseo: { workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: repo }) }) } },
  } as unknown as PluginHandlerContext;
  const operation = await service.start(
    { workspaceId: "test", action: { kind: "fetch", remote: "missing" } },
    context,
  );
  const watched = watchOperation(service, "test", operation.id);
  await watched.done;
  const failure = watched.events.at(-1)!;
  assert.equal(failure.status, "failed");
  assert.match(failure.message, /remote/i);
  const replay = watchOperation(service, "test", operation.id);
  await replay.done;
  assert.deepEqual(replay.events, [failure]);
  const push = async () => {
    assert.fail("Idle and aborted subscriptions must not send events");
  };
  await service.watch(
    { workspaceId: "test", operationId: null },
    { signal: new AbortController().signal, push },
  );
  await service.watch(
    { workspaceId: "test", operationId: operation.id },
    { signal: AbortSignal.abort(), push },
  );
  assert.throws(() => watchOperation(service, "test", "unknown"), /unavailable/);
});

test("bookmark RPCs read and update only the selected child repository", async (t) => {
  const { repo } = await repository(t);
  const child = join(repo, "child");
  await mkdir(child);
  await jj(child, "git", "init", "--no-colocate");
  await jj(child, "describe", "-m", "child change");
  const service = createBookmarkOperations();
  t.after(() => service.dispose());
  const context = {
    paseo: { workspaces: { ref: () => ({ refresh: async () => ({ workspaceDirectory: repo }) }) } },
  } as unknown as PluginHandlerContext;
  const state = await service.state({ workspaceId: "test", repository: "child" }, context);
  assert.ok(state);
  const root = await service.state({ workspaceId: "test" }, context);
  assert.notEqual(state.workingCopy.changeId, root?.workingCopy.changeId);
  const started = await service.start(
    {
      workspaceId: "test",
      repository: "child",
      action: { kind: "create", name: "child-only", target: workspace(state), publish: false },
    },
    context,
  );
  const watched = watchOperation(service, "test", started.id);
  await watched.done;
  const result = watched.events.at(-1)!;
  assert.equal(result.status, "succeeded", result.message);
  assert.ok(local(await readBookmarkState(child), "child-only"));
  assert.equal(
    (await readBookmarkState(repo)).bookmarks.some((bookmark) => bookmark.name === "child-only"),
    false,
  );
  await assert.rejects(
    service.state({ workspaceId: "test", repository: "missing" }, context),
    /Repository is unavailable/,
  );
  await assert.rejects(
    service.start(
      { workspaceId: "test", repository: "missing", action: { kind: "fetch", remote: "origin" } },
      context,
    ),
    /Repository is unavailable/,
  );
});

test("explicit moves allow backwards/sideways movement but reject stale sources", async (t) => {
  const { repo } = await repository(t);
  const state = await feature(repo);
  const bookmark = local(state, "feature");
  const main = local(state, "main").targets[0];
  const [changeId] = (
    await runJj(repo, ["log", "--no-graph", "-r", main, "-T", "change_id"])
  ).split("\n");
  const action: BookmarkAction = {
    kind: "move",
    name: "feature",
    expectedTargets: bookmark.targets,
    target: { kind: "change", commitId: main, changeId },
  };
  await runBookmarkAction(repo, action);
  assert.equal(local(await readBookmarkState(repo), "feature").targets[0], main);
  await assert.rejects(runBookmarkAction(repo, action), /moved since/);
});

test("workspace actions reject a changed checkout and push rejects a moved source", async (t) => {
  const { repo } = await repository(t);
  const original = await feature(repo);
  await jj(repo, "new", "-m", "different change");
  await assert.rejects(
    runBookmarkAction(repo, { kind: "tug", workingCopyChangeId: original.workingCopy.changeId }),
    /different change/,
  );
  const current = await readBookmarkState(repo);
  await jj(repo, "bookmark", "move", "feature", "--to", "@");
  await assert.rejects(
    runBookmarkAction(repo, { kind: "push", subject: workspace(current), remote: "origin" }),
    /moved since/,
  );
});

for (const kind of ["push", "move", "rename", "delete"] as const) {
  test(`${kind} rejects a Git bookmark move imported by the action's snapshot`, async (t) => {
    const { repo, remote } = await repository(t);
    const original = await feature(repo);
    await jj(repo, "new", "-m", "unreviewed descendant");
    await writeFile(join(repo, "feature.txt"), "unreviewed\n");
    await jj(repo, "util", "snapshot");
    const current = await readBookmarkState(repo);
    await execFileAsync("git", ["update-ref", "refs/heads/feature", current.workingCopy.commitId], {
      cwd: repo,
    });
    // Read-only state has not imported Git's update yet.
    const expectedTargets = local(original, "feature").targets;
    assert.deepEqual(local(await readBookmarkState(repo), "feature").targets, expectedTargets);
    const action: BookmarkAction =
      kind === "push"
        ? {
            kind,
            subject: { kind: "bookmark", name: "feature", expectedTargets },
            remote: "origin",
          }
        : kind === "move"
          ? { kind, name: "feature", expectedTargets, target: workspace(current) }
          : kind === "rename"
            ? { kind, name: "feature", expectedTargets, newName: "renamed" }
            : { kind, name: "feature", expectedTargets };
    await assert.rejects(runBookmarkAction(repo, action), /moved since it was displayed/);
    assert.deepEqual(local(await readBookmarkState(repo), "feature").targets, [
      current.workingCopy.commitId,
    ]);
    await assert.rejects(
      execFileAsync("git", ["--git-dir", remote, "show-ref", "--verify", "refs/heads/feature"]),
      { code: 128 },
    );
  });
}

test("push accepts the working-copy rewrite caused by snapshotting pending edits", async (t) => {
  const { repo, remote } = await repository(t);
  const original = await feature(repo);
  await writeFile(join(repo, "feature.txt"), "pending edits\n");
  await runBookmarkAction(repo, { kind: "push", subject: workspace(original), remote: "origin" });
  const current = await readBookmarkState(repo);
  const target = local(current, "feature").targets[0];
  assert.notEqual(target, local(original, "feature").targets[0]);
  assert.equal(current.workingCopy.changeId, original.workingCopy.changeId);
  const { stdout } = await execFileAsync("git", [
    "--git-dir",
    remote,
    "show",
    "refs/heads/feature:feature.txt",
  ]);
  assert.equal(stdout, "pending edits\n");
});

test("workspace actions reject a Git checkout imported by the action's snapshot", async (t) => {
  const { repo } = await repository(t);
  const original = await feature(repo);
  await execFileAsync("git", ["checkout", "--force", "--detach", "feature"], { cwd: repo });
  await assert.rejects(
    runBookmarkAction(repo, {
      kind: "tug",
      name: "feature",
      workingCopyChangeId: original.workingCopy.changeId,
    }),
    /editing a different change/,
  );
  assert.deepEqual(
    local(await readBookmarkState(repo), "feature").targets,
    local(original, "feature").targets,
  );
});

test("an abandoned drop target is rejected instead of moving a bookmark to hidden history", async (t) => {
  const { repo } = await repository(t);
  const original = await feature(repo);
  await jj(repo, "new", "-m", "temporary target");
  const target = (await readBookmarkState(repo)).workingCopy;
  await jj(repo, "abandon", "@");
  await assert.rejects(
    runBookmarkAction(repo, {
      kind: "move",
      name: "feature",
      expectedTargets: local(original, "feature").targets,
      target: { kind: "change", ...target },
    }),
    /rewritten or abandoned/,
  );
  assert.deepEqual(
    local(await readBookmarkState(repo), "feature").targets,
    local(original, "feature").targets,
  );
});
