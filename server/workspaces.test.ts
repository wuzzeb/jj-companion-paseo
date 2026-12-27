import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginHookRequests, PluginHookContext } from "@getpaseo/plugin/server";
import { nonColocatedWorkspaceKey } from "../shared/workspaces.js";
import {
  archiveWorkspace,
  checkWorkspaceArchive,
  configureCodexAgent,
  createWorkspace,
  jjWorkspaceOptions,
} from "./workspaces.js";
import { runWorktreeLifecycle } from "./lifecycle.js";
import { readCodexWritableRoots } from "./codex-config.js";

const execFileAsync = promisify(execFile);
type PaseoWorkspaceListOptions = NonNullable<
  Parameters<PluginHookContext["paseo"]["workspaces"]["list"]>[0]
>;
const configDirectory = await mkdtemp(join(tmpdir(), "paseo-jj-companion-config-"));
const configPath = join(configDirectory, "config.toml");
await writeFile(configPath, '[user]\nname = "Test"\nemail = "test@example.invalid"\n');
const previousConfig = process.env.JJ_CONFIG;
process.env.JJ_CONFIG = configPath;
after(async () => {
  if (previousConfig === undefined) delete process.env.JJ_CONFIG;
  else process.env.JJ_CONFIG = previousConfig;
  await rm(configDirectory, { recursive: true, force: true });
});

async function jj(cwd: string, ...args: string[]) {
  const { stdout } = await execFileAsync("jj", ["--no-pager", "--color=never", ...args], { cwd });
  return stdout.trim();
}

async function fixture(t: TestContext) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "paseo-jj-companion-test-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repo = join(directory, "My app");
  const workspacesRoot = join(directory, "workspaces");
  await mkdir(repo);
  return { directory, repo, workspacesRoot };
}

async function repository(t: TestContext, colocated = true) {
  const paths = await fixture(t);
  await jj(paths.repo, "git", "init", colocated ? "--colocate" : "--no-colocate");
  await writeFile(join(paths.repo, "base.txt"), "committed\n");
  await mkdir(join(paths.repo, "package"));
  await writeFile(join(paths.repo, "package", "index.txt"), "package content\n");
  await jj(paths.repo, "describe", "-m", "base");
  await jj(paths.repo, "new", "-m", "source changes");
  await writeFile(join(paths.repo, "base.txt"), "uncommitted\n");
  await writeFile(join(paths.repo, "source-only.txt"), "source only\n");
  return paths;
}

function options(repo: string, workspacesRoot: string, projectKind: "git" | "non_git" = "git") {
  return {
    signal: new AbortController().signal,
    workspacesRoot,
    listProjects: async () => ({
      requestId: "test-projects",
      projects: [
        {
          projectId: "project",
          projectDisplayName: "My app",
          projectRootPath: repo,
          projectKind,
        },
      ],
    }),
  };
}

test("Codex roots preserve config and agent roots and include the exact linked Git directory", async (t) => {
  const { directory, repo } = await repository(t);
  const workspace = join(directory, "linked workspace");
  await jj(repo, "workspace", "add", "-r", "@-", workspace);
  const alias = join(directory, "linked-alias");
  await symlink(workspace, alias, process.platform === "win32" ? "junction" : "dir");
  const commonGit = join(repo, ".git");
  const { stdout } = await execFileAsync("git", ["rev-parse", "--absolute-git-dir"], {
    cwd: workspace,
  });
  const request: PluginHookRequests["agent.create.before"] = {
    workspaceId: "workspace",
    config: {
      provider: "codex",
      cwd: join(alias, "package"),
      modeId: "auto",
      model: "test-model",
      providerOptions: {
        approval_policy: "on-request",
        sandbox_workspace_write: {
          writable_roots: ["/agent-cache", commonGit],
          network_access: false,
        },
      },
    },
    env: { CODEX_HOME: "/custom-codex-home" },
    metadata: { "other-plugin.task": { id: "task-1" } },
  };
  const original = structuredClone(request);
  const result = await configureCodexAgent({
    request,
    signal: new AbortController().signal,
    readWritableRoots: async ({ cwd, env }) => {
      assert.equal(cwd, join(workspace, "package"));
      assert.equal(env?.CODEX_HOME, request.env?.CODEX_HOME);
      return ["/pnpm-cache", commonGit];
    },
  });
  assert.deepEqual(request, original);
  assert.deepEqual(result, {
    ...request,
    config: {
      ...request.config,
      providerOptions: {
        ...request.config.providerOptions,
        sandbox_workspace_write: {
          network_access: false,
          writable_roots: [
            "/pnpm-cache",
            commonGit,
            "/agent-cache",
            join(repo, ".jj"),
            await realpath(stdout.trim()),
          ],
        },
      },
    },
  });
});

test("Codex roots support non-colocated and primary jj workspaces", async (t) => {
  const { directory, repo } = await repository(t, false);
  const workspace = join(directory, "linked");
  await jj(repo, "workspace", "add", "-r", "@-", workspace);
  for (const cwd of [repo, workspace]) {
    const result = await configureCodexAgent({
      request: { workspaceId: null, config: { provider: "codex", cwd } },
      signal: new AbortController().signal,
      readWritableRoots: async () => [],
    });
    assert.deepEqual(result.config.providerOptions, {
      sandbox_workspace_write: { writable_roots: [join(repo, ".jj")] },
    });
  }
});

test("Codex hook leaves other providers and ordinary Git repositories untouched", async (t) => {
  const { repo } = await fixture(t);
  await execFileAsync("git", ["init", repo]);
  for (const provider of ["codex", "claude"]) {
    const request = { workspaceId: null, config: { provider, cwd: repo } };
    assert.equal(
      await configureCodexAgent({
        request,
        signal: new AbortController().signal,
        readWritableRoots: async () => assert.fail("Should not read Codex config"),
      }),
      request,
    );
  }
});

test("Codex hook propagates config failures instead of replacing existing roots", async (t) => {
  const { repo } = await repository(t);
  await assert.rejects(
    configureCodexAgent({
      request: { workspaceId: null, config: { provider: "codex", cwd: repo } },
      signal: new AbortController().signal,
      readWritableRoots: async () => {
        throw new Error("config unavailable");
      },
    }),
    /config unavailable/,
  );
});

test("real Codex config/read preserves project cache roots without editing config", async (t) => {
  try {
    await execFileAsync("codex", ["--version"]);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      t.skip("Codex is not installed");
      return;
    }
    throw error;
  }
  const { directory, repo } = await repository(t);
  const codexHome = join(directory, "codex-home");
  const cache = join(directory, "pnpm-cache");
  await mkdir(codexHome);
  await mkdir(cache);
  await mkdir(join(repo, ".codex"));
  await writeFile(
    join(codexHome, "config.toml"),
    `[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"\n`,
  );
  const configPath = join(repo, ".codex", "config.toml");
  const configText = `[sandbox_workspace_write]\nnetwork_access = true\nwritable_roots = [${JSON.stringify(cache)}]\n`;
  await writeFile(configPath, configText);
  const request = {
    workspaceId: null,
    config: { provider: "codex", cwd: repo },
    env: { CODEX_HOME: codexHome },
  };
  const result = await configureCodexAgent({ request, signal: new AbortController().signal });
  assert.deepEqual(result.config.providerOptions, {
    sandbox_workspace_write: { writable_roots: [cache, join(repo, ".jj"), join(repo, ".git")] },
  });
  assert.equal(await readFile(configPath, "utf8"), configText);
  assert.deepEqual(
    await readCodexWritableRoots({
      cwd: repo,
      signal: new AbortController().signal,
      env: { ...process.env, CODEX_HOME: codexHome },
    }),
    [cache],
  );
});

for (const colocated of [true, false]) {
  test(`Local preserves the selected jj working copy without setup (${colocated ? "colocated" : "non-colocated"})`, async (t) => {
    const { directory, repo, workspacesRoot } = await repository(t, colocated);
    const alias = join(directory, "local-alias");
    await symlink(repo, alias, process.platform === "win32" ? "junction" : "dir");
    await writeFile(join(repo, "paseo.json"), JSON.stringify({ worktree: { setup: "exit 7" } }));
    const operation = await jj(repo, "op", "log", "--limit", "1", "--no-graph", "-T", "id");
    for (const path of [repo, join(alias, "package")]) {
      const request: PluginHookRequests["workspace.create.before"] = {
        source: { kind: "directory", path, projectId: "project" },
        title: "Local task",
        workspaceId: "wks_local",
        idempotencyKey: "local-task",
        background: true,
        callerAgentId: "caller-agent",
        firstAgentContext: { prompt: "Use the existing checkout" },
      };
      const original = structuredClone(request);
      const result = await createWorkspace({
        request,
        ...options(repo, workspacesRoot),
        listProjects: async () => assert.fail("Local should not query projects"),
        generateName: () => assert.fail("Local should not allocate a name"),
        writeMarker: async () => assert.fail("Local should not claim ownership"),
      });
      assert.equal(result, request);
      assert.deepEqual(request, original);
    }
    assert.equal(await jj(repo, "op", "log", "--limit", "1", "--no-graph", "-T", "id"), operation);
    assert.equal(await readFile(join(repo, "base.txt"), "utf8"), "uncommitted\n");
    assert.equal(await readFile(join(repo, "source-only.txt"), "utf8"), "source only\n");
    assert.equal(
      await jj(repo, "workspace", "list", "--ignore-working-copy", "-T", 'name ++ "\\n"'),
      "default",
    );
    await assert.rejects(readdir(workspacesRoot), { code: "ENOENT" });
    await assert.rejects(readFile(join(repo, ".jj", "paseo-jj-companion.json")), {
      code: "ENOENT",
    });
  });

  test(`can opt in to jj isolation from Local (${colocated ? "colocated" : "non-colocated"} source)`, async (t) => {
    const { repo, workspacesRoot } = await repository(t, colocated);
    const workspaceOptions = options(repo, workspacesRoot, colocated ? "git" : "non_git");
    assert.deepEqual(
      await jjWorkspaceOptions("project", workspaceOptions.listProjects),
      colocated ? null : { kind: "non-colocated", bookmarks: [] },
    );
    await jj(repo, "bookmark", "create", "main", "-r", "@-");
    const request: PluginHookRequests["workspace.create.before"] = {
      source: { kind: "directory", path: join(repo, "package"), projectId: "project" },
      metadata: {
        [nonColocatedWorkspaceKey]: { name: "main", remote: null },
        "other-plugin.issue": "42",
      },
    };
    const result = await createWorkspace({
      ...workspaceOptions,
      request,
      generateName: () => "quiet-otter",
    });
    const destination = join(workspacesRoot, "My-app-quiet-otter");
    assert.deepEqual(result, {
      title: "quiet-otter",
      source: { kind: "directory", path: join(destination, "package"), projectId: "project" },
      metadata: { "other-plugin.issue": "42" },
    });
    assert.equal(await jj(destination, "workspace", "root", "--name", "quiet-otter"), destination);
    assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
    await assert.rejects(readFile(join(destination, ".git")), { code: "ENOENT" });
    const agent = await configureCodexAgent({
      request: { workspaceId: "workspace", config: { provider: "codex", cwd: destination } },
      signal: workspaceOptions.signal,
      readWritableRoots: async () => [],
    });
    assert.deepEqual(agent.config.providerOptions, {
      sandbox_workspace_write: {
        writable_roots: [join(repo, ".jj"), ...(colocated ? [join(repo, ".git")] : [])],
      },
    });
    await archiveWorkspace(archiveOptions(join(destination, "package"), workspacesRoot));
    await assert.rejects(readdir(destination), { code: "ENOENT" });
  });
}

test("rejects the removed checkout-parents workspace base", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  await assert.rejects(
    createWorkspace({
      request: {
        source: { kind: "directory", path: repo, projectId: "project" },
        metadata: { [nonColocatedWorkspaceKey]: "default" },
      },
      ...options(repo, workspacesRoot),
    }),
    /no longer creates workspaces from a checkout's parents/,
  );
  await assert.rejects(readdir(workspacesRoot), { code: "ENOENT" });
});

test("creates a non-colocated workspace from the selected jj bookmark", async (t) => {
  const { repo, workspacesRoot } = await repository(t, false);
  await jj(repo, "bookmark", "create", "main", "-r", "@-");
  await jj(repo, "new", "-m", "another change");
  const workspaceOptions = options(repo, workspacesRoot, "non_git");
  const main = { name: "main", remote: null };
  assert.deepEqual(await jjWorkspaceOptions("project", workspaceOptions.listProjects), {
    kind: "non-colocated",
    bookmarks: [main],
  });
  const result = await createWorkspace({
    ...workspaceOptions,
    request: {
      source: { kind: "directory", path: repo, projectId: "project" },
      metadata: { [nonColocatedWorkspaceKey]: main },
    },
  });
  assert.equal(result.source.kind, "directory");
  assert.equal(await readFile(join(result.source.path, "base.txt"), "utf8"), "committed\n");
  assert.equal(
    await jj(result.source.path, "log", "--no-graph", "-r", "@-", "-T", "commit_id"),
    await jj(repo, "log", "--no-graph", "-r", "main", "-T", "commit_id"),
  );
});

test("offers a remote bookmark only when it is absent locally or points elsewhere", async (t) => {
  const { directory, repo, workspacesRoot } = await repository(t, false);
  const remote = join(directory, "remote.git");
  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", remote], {
    cwd: directory,
  });
  await jj(repo, "git", "remote", "add", "origin", remote);
  await jj(repo, "bookmark", "create", "main", "-r", "@-");
  await jj(repo, "git", "push", "--bookmark", "main", "--remote", "origin");
  const workspaceOptions = options(repo, workspacesRoot, "non_git");

  // A remote bookmark at the same commit as the local one adds nothing.
  assert.deepEqual(await jjWorkspaceOptions("project", workspaceOptions.listProjects), {
    kind: "non-colocated",
    bookmarks: [{ name: "main", remote: null }],
  });

  // Moving the local bookmark away from its pushed position keeps both options.
  await jj(repo, "new", "-m", "diverged");
  await jj(repo, "bookmark", "move", "--to", "@", "main");
  assert.deepEqual(await jjWorkspaceOptions("project", workspaceOptions.listProjects), {
    kind: "non-colocated",
    bookmarks: [
      { name: "main", remote: null },
      { name: "main", remote: "origin" },
    ],
  });

  // A bookmark that only exists on the remote stays available.
  const clone = join(directory, "clone");
  await execFileAsync("git", ["clone", remote, clone], { cwd: directory });
  await execFileAsync("git", ["checkout", "-b", "dependabot"], { cwd: clone });
  const commit = [
    "-c",
    "commit.gpgsign=false",
    "-c",
    "user.name=Bot",
    "-c",
    "user.email=bot@example.invalid",
  ];
  await execFileAsync("git", [...commit, "commit", "--allow-empty", "-m", "bot"], {
    cwd: clone,
  });
  await execFileAsync("git", ["push", "--set-upstream", "origin", "dependabot"], { cwd: clone });
  await jj(repo, "git", "fetch", "--remote", "origin");
  assert.deepEqual(await jjWorkspaceOptions("project", workspaceOptions.listProjects), {
    kind: "non-colocated",
    bookmarks: [
      { name: "dependabot", remote: "origin" },
      { name: "main", remote: null },
      { name: "main", remote: "origin" },
    ],
  });
});

test("New worktree creates a registered jj workspace from the source parents and uses its name as the title", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  const request: PluginHookRequests["workspace.create.before"] = {
    source: { kind: "worktree", cwd: repo, projectId: "project" },
    title: "A task",
    workspaceId: "wks_0123456789abcdef",
    idempotencyKey: "create-task",
    background: true,
    metadata: { "other-plugin.issue": { id: "issue-1", labels: ["bug"] } },
    callerAgentId: "caller-agent",
    firstAgentContext: { prompt: "Do a task" },
  };
  const result = await createWorkspace({ request, ...options(repo, workspacesRoot) });
  assert.equal(result.source.kind, "directory");
  if (result.source.kind !== "directory") throw new Error("Expected directory source");
  const destination = result.source.path;
  const directoryName = basename(destination);
  const name = directoryName.slice("My-app-".length);
  assert.match(name, /^[a-z]+-[a-z]+$/);
  assert.equal(destination, join(workspacesRoot, `My-app-${name}`));
  assert.equal(result.source.projectId, "project");
  assert.deepEqual({ ...result, source: request.source }, { ...request, title: name });
  assert.equal(request.title, "A task");
  assert.equal(await jj(destination, "root"), destination);
  assert.deepEqual(
    (await jj(repo, "workspace", "list", "-T", 'name ++ "\\n"')).split("\n").sort(),
    ["default", name].sort(),
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(destination, ".jj", "paseo-jj-companion.json"), "utf8")),
    {
      version: 1,
      name,
      directory: destination,
      sourceDirectory: repo,
    },
  );
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
  await assert.rejects(readFile(join(destination, "source-only.txt")), { code: "ENOENT" });
  assert.match(await readFile(join(destination, ".git"), "utf8"), /^gitdir: /);
  const gitRoot = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
    cwd: destination,
  });
  assert.equal(await realpath(gitRoot.stdout.trim()), destination);
  assert.equal(await readFile(join(repo, "base.txt"), "utf8"), "uncommitted\n");
  assert.equal(
    await jj(destination, "log", "--no-graph", "-r", "@-", "-T", "commit_id"),
    await jj(repo, "log", "--no-graph", "-r", "@-", "-T", "commit_id"),
  );
});

test("preserves a subdirectory selected through a symlink in a non-colocated repository", async (t) => {
  const { directory, repo, workspacesRoot } = await repository(t, false);
  const link = join(directory, "repo-link");
  await symlink(repo, link, process.platform === "win32" ? "junction" : "dir");
  const result = await createWorkspace({
    request: { source: { kind: "worktree", cwd: join(link, "package"), projectId: "project" } },
    ...options(repo, workspacesRoot),
  });
  assert.equal(result.source.kind, "directory");
  if (result.source.kind !== "directory") throw new Error("Expected directory source");
  assert.equal(basename(result.source.path), "package");
  assert.equal(await readFile(join(result.source.path, "index.txt"), "utf8"), "package content\n");
  await assert.rejects(readFile(join(result.source.path, "..", ".git")), { code: "ENOENT" });
});

test("converts project-only Worktree requests and uses unique names for concurrent creation", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  const request: PluginHookRequests["workspace.create.before"] = {
    source: { kind: "worktree", projectId: "project", action: "branch-off" },
  };
  const results = await Promise.all([
    createWorkspace({ request, ...options(repo, workspacesRoot) }),
    createWorkspace({ request, ...options(repo, workspacesRoot) }),
  ]);
  const paths = results.map((result) => {
    assert.equal(result.source.kind, "directory");
    if (result.source.kind !== "directory") throw new Error("Expected directory source");
    assert.equal(result.source.projectId, "project");
    assert.equal(result.title, basename(result.source.path).slice("My-app-".length));
    return result.source.path;
  });
  assert.notEqual(paths[0], paths[1]);
  assert.equal((await readdir(workspacesRoot)).length, 2);
  for (const path of paths) assert.equal(await jj(path, "root"), path);
});

test("leaves non-jj requests untouched without querying Paseo or creating directories", async (t) => {
  const { repo, workspacesRoot } = await fixture(t);
  await execFileAsync("git", ["init", repo]);
  for (const source of [
    { kind: "directory" as const, path: repo, projectId: "project" },
    { kind: "worktree" as const, cwd: repo, projectId: "project" },
  ]) {
    const request = { source };
    const result = await createWorkspace({
      request,
      ...options(repo, workspacesRoot),
      listProjects: async () => {
        throw new Error("Unexpected Paseo query");
      },
    });
    assert.equal(result, request);
  }
  await assert.rejects(readdir(workspacesRoot), { code: "ENOENT" });
});

test("rejects Git checkout requests in jj repositories before creating anything", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  await assert.rejects(
    createWorkspace({
      request: { source: { kind: "worktree", cwd: repo, action: "checkout", refName: "main" } },
      ...options(repo, workspacesRoot),
    }),
    /cannot check out Git branches or pull requests/,
  );
  await assert.rejects(readdir(workspacesRoot), { code: "ENOENT" });
});

test("surfaces jj failures instead of falling back to the source directory", async (t) => {
  const { repo, workspacesRoot } = await fixture(t);
  await mkdir(join(repo, ".jj"));
  await assert.rejects(
    createWorkspace({
      request: { source: { kind: "worktree", cwd: repo } },
      ...options(repo, workspacesRoot),
    }),
    /jj|repository/,
  );
  await assert.rejects(readdir(workspacesRoot), { code: "ENOENT" });
});

test("honors an already canceled hook without creating a workspace", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  await assert.rejects(
    createWorkspace({
      request: { source: { kind: "worktree", cwd: repo } },
      ...options(repo, workspacesRoot),
      signal: AbortSignal.abort(),
    }),
    { name: "AbortError" },
  );
  await assert.rejects(readdir(workspacesRoot), { code: "ENOENT" });
});

test("leaves standalone workspace creation to Paseo without resolving a project", async () => {
  const request: PluginHookRequests["workspace.create.before"] = {
    source: { kind: "managed_directory" },
  };
  const result = await createWorkspace({
    request,
    signal: new AbortController().signal,
    listProjects: async () => assert.fail("unexpected project lookup"),
  });
  assert.equal(result, request);
});

function archiveOptions(cwd: string, workspacesRoot: string) {
  return {
    signal: new AbortController().signal,
    workspacesRoot,
    workspace: {
      id: "archived",
      projectId: "project",
      cwd,
      name: null,
      archivedAt: "2026-10-15T00:00:00.000Z",
      untrusted: false,
      metadata: {},
    },
    listWorkspaces: async (_options: PaseoWorkspaceListOptions) => ({
      entries: [],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    }),
  };
}

async function managedWorkspace(t: TestContext, colocated = true) {
  const paths = await repository(t, colocated);
  const result = await createWorkspace({
    request: { source: { kind: "worktree", cwd: paths.repo, projectId: "project" } },
    ...options(paths.repo, paths.workspacesRoot),
  });
  if (result.source.kind !== "directory") throw new Error("Expected directory source");
  return { ...paths, destination: result.source.path };
}

test("archive preview warns only for the last active user of a managed directory", async (t) => {
  const { destination, repo, workspacesRoot } = await managedWorkspace(t, false);
  const base = archiveOptions(destination, workspacesRoot);
  const workspace = { ...base.workspace, archivedAt: null, projectId: null };
  const current = { id: workspace.id, workspaceDirectory: destination };
  const preview = {
    ...base,
    workspace,
    listWorkspaces: async () => ({
      entries: [current],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    }),
  };
  const { warnings } = await checkWorkspaceArchive(preview);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].code, "jj-workspace-removal");
  assert.ok(warnings[0].message.includes(destination));
  assert.match(warnings[0].message, /ignored files/);
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");

  const shared = await checkWorkspaceArchive({
    ...preview,
    listWorkspaces: async () => ({
      entries: [current, { id: "other", workspaceDirectory: join(destination, "package") }],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    }),
  });
  assert.deepEqual(shared.warnings, []);
  const unmanaged = await checkWorkspaceArchive({
    ...preview,
    workspace: { ...workspace, cwd: repo },
  });
  assert.deepEqual(unmanaged.warnings, []);
});

function nodeCommand(script: string): string {
  if (process.platform === "win32") {
    const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
    // Base64 avoids PowerShell/native argument quoting changing the JavaScript source.
    const encoded = Buffer.from(script).toString("base64");
    const evaluate = `eval(Buffer.from('${encoded}','base64').toString())`;
    return `& ${quote(process.execPath)} -e ${quote(evaluate)}`;
  }
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  return `${quote(process.execPath)} -e ${quote(script)}`;
}

for (const colocated of [true, false]) {
  test(`runs repository setup before returning and teardown only on final removal (${colocated ? "colocated" : "non-colocated"})`, async (t) => {
    const { repo, workspacesRoot } = await repository(t, colocated);
    const recordEnvironment = `
      const fs = require('node:fs');
      fs.writeFileSync('setup.json', JSON.stringify({
        cwd: process.cwd(),
        source: process.env.PASEO_SOURCE_CHECKOUT_PATH,
        root: process.env.PASEO_ROOT_PATH,
        workspace: process.env.PASEO_WORKTREE_PATH,
        name: process.env.PASEO_BRANCH_NAME,
      }));
    `;
    const teardown = nodeCommand(`
      const fs = require('node:fs');
      const path = require('node:path');
      const setup = JSON.parse(fs.readFileSync('setup.json', 'utf8'));
      if (setup.workspace !== process.env.PASEO_WORKTREE_PATH ||
          setup.source !== process.env.PASEO_SOURCE_CHECKOUT_PATH ||
          setup.cwd !== process.cwd()) throw new Error('environment changed');
      fs.appendFileSync(path.join(process.env.PASEO_SOURCE_CHECKOUT_PATH, 'teardown.txt'), 'done\\n');
    `);
    await writeFile(
      join(repo, "paseo.json"),
      JSON.stringify({
        worktree: {
          setup: colocated
            ? [
                " ",
                nodeCommand(recordEnvironment),
                nodeCommand("require('node:fs').accessSync('setup.json')"),
                "",
              ]
            : nodeCommand(recordEnvironment),
          teardown: colocated
            ? teardown
            : [nodeCommand("require('node:fs').accessSync('setup.json')"), teardown],
        },
      }),
    );
    await jj(repo, "new", "-m", "lifecycle config is in the parent");
    const result = await createWorkspace({
      request: { source: { kind: "worktree", cwd: join(repo, "package") } },
      ...options(repo, workspacesRoot),
      generateName: () => "quiet-jay",
    });
    if (result.source.kind !== "directory") throw new Error("Expected directory source");
    const destination = join(workspacesRoot, "My-app-quiet-jay");
    assert.equal(result.source.path, join(destination, "package"));
    assert.deepEqual(JSON.parse(await readFile(join(destination, "setup.json"), "utf8")), {
      cwd: destination,
      source: repo,
      root: repo,
      workspace: destination,
      name: "quiet-jay",
    });
    await archiveWorkspace({
      ...archiveOptions(destination, workspacesRoot),
      listWorkspaces: async () => ({
        entries: [{ id: "sibling", workspaceDirectory: join(destination, "package") }],
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      }),
    });
    await assert.rejects(readFile(join(repo, "teardown.txt")), { code: "ENOENT" });
    await Promise.all([
      archiveWorkspace(archiveOptions(destination, workspacesRoot)),
      archiveWorkspace(archiveOptions(destination, workspacesRoot)),
    ]);
    assert.equal(await readFile(join(repo, "teardown.txt"), "utf8"), "done\n");
    await assert.rejects(readdir(destination), { code: "ENOENT" });
  });
}

test("stops failed setup commands and preserves the owned workspace for recovery", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  await writeFile(
    join(repo, "paseo.json"),
    JSON.stringify({
      worktree: {
        setup: [
          nodeCommand("require('node:fs').writeFileSync('started', '')"),
          "exit 7",
          nodeCommand("require('node:fs').writeFileSync('should-not-run', '')"),
        ],
      },
    }),
  );
  await jj(repo, "new", "-m", "lifecycle config is in the parent");
  await assert.rejects(
    createWorkspace({
      request: { source: { kind: "worktree", cwd: repo } },
      ...options(repo, workspacesRoot),
      generateName: () => "failed-jay",
    }),
    /worktree.setup failed/,
  );
  const destination = join(workspacesRoot, "My-app-failed-jay");
  assert.equal(await readFile(join(destination, "started"), "utf8"), "");
  await assert.rejects(readFile(join(destination, "should-not-run")), { code: "ENOENT" });
  assert.equal(await jj(destination, "workspace", "root", "--name", "failed-jay"), destination);
  await readFile(join(destination, ".jj", "paseo-jj-companion.json"));
});

test("teardown failure preserves the workspace and can be retried", async (t) => {
  const { repo, destination, workspacesRoot } = await managedWorkspace(t);
  await writeFile(
    join(destination, "paseo.json"),
    JSON.stringify({ worktree: { teardown: "exit 7" } }),
  );
  await assert.rejects(
    archiveWorkspace(archiveOptions(destination, workspacesRoot)),
    /worktree.teardown failed/,
  );
  assert.equal(await jj(destination, "root"), destination);
  await writeFile(join(destination, "paseo.json"), JSON.stringify({ worktree: { teardown: [] } }));
  await archiveWorkspace(archiveOptions(destination, workspacesRoot));
  await assert.rejects(readdir(destination), { code: "ENOENT" });
  assert.equal(await jj(repo, "workspace", "list", "-T", 'name ++ "\\n"'), "default");
});

test("runs teardown for older ownership markers without a recorded source directory", async (t) => {
  const { repo, destination, workspacesRoot } = await managedWorkspace(t, false);
  const marker = join(destination, ".jj", "paseo-jj-workspace-plugin.json");
  await rename(join(destination, ".jj", "paseo-jj-companion.json"), marker);
  const ownership = JSON.parse(await readFile(marker, "utf8"));
  delete ownership.sourceDirectory;
  await writeFile(marker, JSON.stringify(ownership));
  await writeFile(
    join(destination, "paseo.json"),
    JSON.stringify({
      worktree: {
        teardown: nodeCommand(`
          require('node:fs').writeFileSync(
            require('node:path').join(process.env.PASEO_SOURCE_CHECKOUT_PATH, 'legacy-source.txt'),
            process.env.PASEO_ROOT_PATH);
        `),
      },
    }),
  );
  await archiveWorkspace(archiveOptions(destination, workspacesRoot));
  assert.equal(await readFile(join(repo, "legacy-source.txt"), "utf8"), repo);
});

test("rejects malformed lifecycle configuration instead of skipping setup", async (t) => {
  const { repo } = await fixture(t);
  for (const contents of ["{broken json", JSON.stringify({ worktree: { setup: 42 } })]) {
    await writeFile(join(repo, "paseo.json"), contents);
    await assert.rejects(
      runWorktreeLifecycle({
        phase: "setup",
        directory: repo,
        sourceDirectory: repo,
        name: "quiet-jay",
        signal: AbortSignal.timeout(5_000),
      }),
    );
  }
});

test(
  "cancels a running setup command and its shell children",
  {
    skip: process.platform === "win32" ? "Unix shell and graceful SIGTERM behavior" : false,
  },
  async (t) => {
    const { repo } = await fixture(t);
    const controller = new AbortController();
    const script = `
    const fs = require('node:fs');
    process.once('SIGTERM', () => { fs.writeFileSync('stopped', 'yes'); process.exit(0); });
    fs.writeFileSync('ready', 'yes');
    setInterval(() => {}, 1000);
  `;
    await writeFile(
      join(repo, "paseo.json"),
      JSON.stringify({ worktree: { setup: `${nodeCommand(script)} & wait` } }),
    );
    const running = runWorktreeLifecycle({
      phase: "setup",
      directory: repo,
      sourceDirectory: repo,
      name: "quiet-jay",
      signal: controller.signal,
    });
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await readFile(join(repo, "ready"));
          break;
        } catch (error) {
          if (attempt >= 100) throw error;
          await delay(10);
        }
      }
    } finally {
      controller.abort();
    }
    await assert.rejects(running, { name: "AbortError" });
    for (let attempt = 0; ; attempt++) {
      try {
        assert.equal(await readFile(join(repo, "stopped"), "utf8"), "yes");
        break;
      } catch (error) {
        if (attempt >= 100) throw error;
        await delay(10);
      }
    }
  },
);

test("setup cancellation waits until a command ignoring SIGTERM is terminated", async (t) => {
  const { repo } = await fixture(t);
  const controller = new AbortController();
  await writeFile(
    join(repo, "paseo.json"),
    JSON.stringify({
      worktree: {
        setup: nodeCommand(`
          process.on('SIGTERM', () => {});
          require('node:fs').writeFileSync('ready', String(process.pid));
          setInterval(() => {}, 1000);
        `),
      },
    }),
  );
  const running = runWorktreeLifecycle({
    phase: "setup",
    directory: repo,
    sourceDirectory: repo,
    name: "resistant-jay",
    signal: controller.signal,
  });
  let pid = 0;
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        pid = Number(await readFile(join(repo, "ready"), "utf8"));
        break;
      } catch {
        await delay(20);
      }
    }
    assert.ok(pid > 0, "the command must be ready before cancellation");
  } finally {
    controller.abort();
  }
  await assert.rejects(running, { name: "AbortError" });
  assert.throws(() => process.kill(pid, 0), "the hook must wait for process termination");
});

test("retries name collisions without modifying existing directories or workspace registrations", async (t) => {
  const { directory, repo, workspacesRoot } = await repository(t);
  await mkdir(join(workspacesRoot, "My-app-quiet-otter"), { recursive: true });
  await writeFile(join(workspacesRoot, "My-app-quiet-otter", "keep.txt"), "keep\n");
  await jj(repo, "workspace", "add", "--name", "calm-fox", join(directory, "elsewhere"));
  const names = ["quiet-otter", "calm-fox", "bright-owl"];
  const result = await createWorkspace({
    request: { source: { kind: "worktree", cwd: repo, projectId: "project" } },
    ...options(repo, workspacesRoot),
    generateName: () => {
      const name = names.shift();
      if (!name) throw new Error("Unexpected additional name attempt");
      return name;
    },
  });
  if (result.source.kind !== "directory") throw new Error("Expected directory source");
  assert.equal(basename(result.source.path), "My-app-bright-owl");
  assert.equal(
    await readFile(join(workspacesRoot, "My-app-quiet-otter", "keep.txt"), "utf8"),
    "keep\n",
  );
  assert.equal(
    await jj(repo, "workspace", "root", "--name", "calm-fox"),
    join(directory, "elsewhere"),
  );
});

test("archives legacy workspaces whose jj name includes the project prefix", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  const name = "My-app-quiet-otter";
  const destination = join(workspacesRoot, name);
  await mkdir(workspacesRoot);
  await jj(repo, "workspace", "add", "--name", name, destination);
  await writeFile(
    join(destination, ".jj", "paseo-jj-workspace-plugin.json"),
    JSON.stringify({ version: 1, name, directory: destination }),
  );
  await archiveWorkspace(archiveOptions(destination, workspacesRoot));
  await assert.rejects(readdir(destination), { code: "ENOENT" });
  assert.equal(await jj(repo, "workspace", "list", "-T", 'name ++ "\\n"'), "default");
});

test("refuses cleanup when a short name is registered to another directory", async (t) => {
  const { directory, repo, destination, workspacesRoot } = await managedWorkspace(t);
  const name = basename(destination).slice("My-app-".length).split("-").at(-1)!;
  const elsewhere = join(directory, "elsewhere");
  await jj(repo, "workspace", "add", "--name", name, elsewhere);
  await writeFile(
    join(destination, ".jj", "paseo-jj-companion.json"),
    JSON.stringify({ version: 1, name, directory: destination }),
  );
  await assert.rejects(
    archiveWorkspace(archiveOptions(destination, workspacesRoot)),
    /points elsewhere/,
  );
  assert.equal(await jj(destination, "root"), destination);
  assert.equal(await jj(elsewhere, "root"), elsewhere);
});

for (const colocated of [true, false]) {
  test(`archive snapshots pending changes and removes the jj workspace (${colocated ? "colocated" : "non-colocated"})`, async (t) => {
    const { repo, destination, workspacesRoot } = await managedWorkspace(t, colocated);
    await writeFile(join(destination, "base.txt"), "pending at archive\n");
    const changeId = await jj(destination, "log", "--no-graph", "-r", "@", "-T", "change_id");
    await writeFile(join(destination, "base.txt"), "last unsnapshotted edit\n");
    await archiveWorkspace(archiveOptions(destination, workspacesRoot));
    await assert.rejects(readdir(destination), { code: "ENOENT" });
    assert.equal(await jj(repo, "workspace", "list", "-T", 'name ++ "\\n"'), "default");
    assert.equal(
      await jj(repo, "file", "show", "-r", changeId, "base.txt"),
      "last unsnapshotted edit",
    );
    if (colocated) {
      const gitWorktrees = await execFileAsync("git", ["worktree", "list", "--porcelain"], {
        cwd: repo,
      });
      assert.equal(gitWorktrees.stdout.includes(destination.replaceAll("\\", "/")), false);
    }
    await archiveWorkspace(archiveOptions(destination, workspacesRoot));
    assert.equal(await readFile(join(repo, "base.txt"), "utf8"), "uncommitted\n");
  });
}

test("keeps a shared directory until its last active workspace is archived, including background and later pages", async (t) => {
  const { destination, workspacesRoot } = await managedWorkspace(t);
  const alias = join(workspacesRoot, "alias");
  await symlink(destination, alias, process.platform === "win32" ? "junction" : "dir");
  const calls: PaseoWorkspaceListOptions[] = [];
  await archiveWorkspace({
    ...archiveOptions(destination, workspacesRoot),
    listWorkspaces: async (input) => {
      calls.push(input);
      if (!input.page?.cursor) {
        return {
          entries: [],
          pageInfo: { hasMore: true, nextCursor: "second-page", prevCursor: null },
        };
      }
      return {
        entries: [{ id: "active-background-sibling", workspaceDirectory: join(alias, "package") }],
        pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
      };
    },
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], { includeBackground: true, page: { limit: 200 } });
  assert.equal(calls[1].page?.cursor, "second-page");
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
  await archiveWorkspace({
    ...archiveOptions(join(destination, "package"), workspacesRoot),
    workspace: {
      ...archiveOptions(destination, workspacesRoot).workspace,
      id: "active-background-sibling",
      cwd: join(destination, "package"),
    },
  });
  await assert.rejects(readdir(destination), { code: "ENOENT" });
});

test("does not remove unmarked jj workspaces or directories outside the managed root", async (t) => {
  const { directory, repo, destination, workspacesRoot } = await managedWorkspace(t);
  const unmarked = join(workspacesRoot, "unmarked");
  await jj(repo, "workspace", "add", "--name", "unmarked", unmarked);
  await archiveWorkspace(archiveOptions(unmarked, workspacesRoot));
  assert.equal(await jj(unmarked, "root"), unmarked);
  await archiveWorkspace(archiveOptions(repo, workspacesRoot));
  assert.equal(await readFile(join(repo, "base.txt"), "utf8"), "uncommitted\n");
  await archiveWorkspace(archiveOptions(destination, join(directory, "different-root")));
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
});

test("rejects mismatched ownership even when a valid legacy marker exists", async (t) => {
  const { destination, workspacesRoot } = await managedWorkspace(t);
  await writeFile(
    join(destination, ".jj", "paseo-jj-workspace-plugin.json"),
    await readFile(join(destination, ".jj", "paseo-jj-companion.json")),
  );
  await writeFile(
    join(destination, ".jj", "paseo-jj-companion.json"),
    JSON.stringify({
      version: 1,
      name: "default",
      directory: destination,
    }),
  );
  await assert.rejects(
    archiveWorkspace(archiveOptions(destination, workspacesRoot)),
    /ownership does not match/,
  );
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
});

test("keeps files when the active-workspace check fails, and can retry after a failure", async (t) => {
  const { destination, workspacesRoot } = await managedWorkspace(t);
  await assert.rejects(
    archiveWorkspace({
      ...archiveOptions(destination, workspacesRoot),
      listWorkspaces: async () => {
        throw new Error("Daemon unavailable");
      },
    }),
    /Daemon unavailable/,
  );
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
  await archiveWorkspace(archiveOptions(destination, workspacesRoot));
  await assert.rejects(readdir(destination), { code: "ENOENT" });
});

test("serializes overlapping archive events for the same directory", async (t) => {
  const { destination, workspacesRoot } = await managedWorkspace(t);
  await Promise.all([
    archiveWorkspace(archiveOptions(destination, workspacesRoot)),
    archiveWorkspace(archiveOptions(destination, workspacesRoot)),
  ]);
  await assert.rejects(readdir(destination), { code: "ENOENT" });
});

test("preserves active references to missing subdirectories and cleans up when their last record is archived", async (t) => {
  const { destination, workspacesRoot } = await managedWorkspace(t);
  const missing = join(destination, "package");
  await rm(missing, { recursive: true });
  await archiveWorkspace({
    ...archiveOptions(destination, workspacesRoot),
    listWorkspaces: async () => ({
      entries: [{ id: "sibling", workspaceDirectory: missing }],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    }),
  });
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
  await archiveWorkspace(archiveOptions(missing, workspacesRoot));
  await assert.rejects(readdir(destination), { code: "ENOENT" });
});

test("aborts cleanup if canceled during the active-workspace check", async (t) => {
  const { destination, workspacesRoot } = await managedWorkspace(t);
  const controller = new AbortController();
  await assert.rejects(
    archiveWorkspace({
      ...archiveOptions(destination, workspacesRoot),
      signal: controller.signal,
      listWorkspaces: async () => {
        controller.abort();
        return { entries: [], pageInfo: { hasMore: false, nextCursor: null, prevCursor: null } };
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
});

test("refuses cleanup when pagination cannot prove there are no active references", async (t) => {
  const { destination, workspacesRoot } = await managedWorkspace(t);
  await assert.rejects(
    archiveWorkspace({
      ...archiveOptions(destination, workspacesRoot),
      listWorkspaces: async () => ({
        entries: [],
        pageInfo: { hasMore: true, nextCursor: null, prevCursor: null },
      }),
    }),
    /incomplete workspace listing/,
  );
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
});

test("preserves active references through symlinks even when the working subdirectory is missing", async (t) => {
  const { destination, workspacesRoot } = await managedWorkspace(t);
  const alias = join(workspacesRoot, "alias");
  await symlink(destination, alias, process.platform === "win32" ? "junction" : "dir");
  await rm(join(destination, "package"), { recursive: true });
  await archiveWorkspace({
    ...archiveOptions(destination, workspacesRoot),
    listWorkspaces: async () => ({
      entries: [{ id: "sibling", workspaceDirectory: join(alias, "package") }],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    }),
  });
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
});

test("preserves a workspace restored before its archive event is handled", async (t) => {
  const { destination, workspacesRoot } = await managedWorkspace(t);
  await archiveWorkspace({
    ...archiveOptions(destination, workspacesRoot),
    listWorkspaces: async () => ({
      entries: [{ id: "archived", workspaceDirectory: destination }],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    }),
  });
  assert.equal(await readFile(join(destination, "base.txt"), "utf8"), "committed\n");
});

test("rolls back a new jj workspace if writing its ownership marker fails", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  await assert.rejects(
    createWorkspace({
      request: { source: { kind: "worktree", cwd: repo, projectId: "project" } },
      ...options(repo, workspacesRoot),
      writeMarker: async () => {
        throw new Error("Disk full while writing ownership marker");
      },
    }),
    /Disk full while writing ownership marker/,
  );
  assert.deepEqual(await readdir(workspacesRoot), []);
  assert.equal(await jj(repo, "workspace", "list", "-T", 'name ++ "\\n"'), "default");
  const gitWorktrees = await execFileAsync("git", ["worktree", "list", "--porcelain"], {
    cwd: repo,
  });
  assert.equal(gitWorktrees.stdout.includes(workspacesRoot.replaceAll("\\", "/")), false);
});

test("rolls back a new workspace if creation is canceled after jj workspace add succeeds", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  const controller = new AbortController();
  await assert.rejects(
    createWorkspace({
      request: { source: { kind: "worktree", cwd: repo, projectId: "project" } },
      ...options(repo, workspacesRoot),
      signal: controller.signal,
      writeMarker: async (...args) => {
        await writeFile(...args);
        controller.abort();
      },
    }),
    { name: "AbortError" },
  );
  assert.deepEqual(await readdir(workspacesRoot), []);
  assert.equal(await jj(repo, "workspace", "list", "-T", 'name ++ "\\n"'), "default");
});

test("honors the local and remote Git refs supplied by Paseo's branch picker", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  const base = await jj(repo, "log", "--no-graph", "-r", "@-", "-T", "commit_id");
  const remoteBase = await jj(repo, "log", "--no-graph", "-r", "@", "-T", "commit_id");
  await execFileAsync("git", ["update-ref", "refs/heads/main", base], { cwd: repo });
  await execFileAsync("git", ["update-ref", "refs/remotes/origin/main", remoteBase], { cwd: repo });
  await jj(repo, "new", "-m", "feature parent");
  const sourceParent = await jj(repo, "log", "--no-graph", "-r", "@-", "-T", "commit_id");
  assert.notEqual(sourceParent, base);

  for (const selection of [
    { refName: "refs/heads/main", revision: base, content: "committed\n" },
    { refName: "refs/remotes/origin/main", revision: remoteBase, content: "uncommitted\n" },
    { refName: "main", revision: base, content: "committed\n" },
    { refName: "origin/main", revision: remoteBase, content: "uncommitted\n" },
  ]) {
    const result = await createWorkspace({
      request: {
        source: {
          kind: "worktree",
          cwd: repo,
          projectId: "project",
          action: "branch-off",
          refName: selection.refName,
          baseBranch: "ignored-because-refName-is-supplied",
        },
      },
      ...options(repo, workspacesRoot),
    });
    if (result.source.kind !== "directory") throw new Error("Expected directory source");
    assert.equal(
      await jj(result.source.path, "log", "--no-graph", "-r", "@-", "-T", "commit_id"),
      selection.revision,
    );
    assert.equal(await readFile(join(result.source.path, "base.txt"), "utf8"), selection.content);
  }
});

test("resolves baseBranch through the backing Git store for non-colocated repos", async (t) => {
  const { repo, workspacesRoot } = await repository(t, false);
  const gitRoot = await jj(repo, "git", "root");
  const base = await jj(repo, "log", "--no-graph", "-r", "@-", "-T", "commit_id");
  await execFileAsync(
    "git",
    ["--git-dir", gitRoot, "update-ref", "refs/remotes/origin/main", base],
    { cwd: repo },
  );
  await jj(repo, "new", "-m", "feature parent");
  const result = await createWorkspace({
    request: { source: { kind: "worktree", cwd: repo, baseBranch: "main" } },
    ...options(repo, workspacesRoot),
  });
  if (result.source.kind !== "directory") throw new Error("Expected directory source");
  assert.equal(
    await jj(result.source.path, "log", "--no-graph", "-r", "@-", "-T", "commit_id"),
    base,
  );
});

test("rejects an unknown base without leaving a workspace or falling back to source parents", async (t) => {
  const { repo, workspacesRoot } = await repository(t);
  await assert.rejects(
    createWorkspace({
      request: { source: { kind: "worktree", cwd: repo, refName: "missing-branch" } },
      ...options(repo, workspacesRoot),
    }),
    /Git base branch "missing-branch" was not found locally/,
  );
  await assert.rejects(readdir(workspacesRoot), { code: "ENOENT" });
  assert.equal(await jj(repo, "workspace", "list", "-T", 'name ++ "\\n"'), "default");
});
