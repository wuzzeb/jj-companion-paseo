import { lstat, mkdir, readFile, realpath, rmdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import type {
  PluginHookRequests,
  PluginArchiveWarning,
  PluginHookContext,
  PluginHookWorkspace,
} from "@getpaseo/plugin/server";
import {
  nonColocatedWorkspaceKey,
  bookmarkBaseSchema,
  type WorkspaceBookmarkBase,
} from "../shared/workspaces.js";
import { listBookmarks } from "./bookmarks.js";
import { createNameId } from "./names.js";
import { runWorktreeLifecycle } from "./lifecycle.js";
import { readCodexWritableRoots } from "./codex-config.js";
import { findJjRoot, hasGitCheckout, sharedRepositoryPath } from "./repository.js";
import { runSubprocess } from "./subprocess.js";

const ownershipSchema = z
  .object({
    version: z.literal(1),
    name: z.string().min(1),
    directory: z.string().min(1),
    sourceDirectory: z.string().min(1).optional(),
  })
  .strict();
const markerName = "paseo-jj-companion.json";
// Workspaces created before the rename remain owned by this plugin.
const legacyMarkerName = "paseo-jj-workspace-plugin.json";
type WorkspaceRequest = PluginHookRequests["workspace.create.before"];
type ListProjects = PluginHookContext["paseo"]["projects"]["list"];
type ListWorkspaces = PluginHookContext["paseo"]["workspaces"]["list"];
type WorkspaceListResult = Awaited<ReturnType<ListWorkspaces>>;
type WorkspacePage = Pick<WorkspaceListResult, "pageInfo"> & {
  readonly entries: ReadonlyArray<
    Pick<WorkspaceListResult["entries"][number], "id" | "workspaceDirectory">
  >;
};
type WorkspaceListOptions = NonNullable<Parameters<ListWorkspaces>[0]>;

interface CreateWorkspaceOptions {
  readonly request: WorkspaceRequest;
  readonly signal: AbortSignal;
  readonly listProjects: ListProjects;
  readonly workspacesRoot?: string;
  readonly generateName?: () => string;
  readonly writeMarker?: typeof writeFile;
}

interface ArchiveWorkspaceOptions {
  readonly workspace: PluginHookWorkspace;
  readonly signal: AbortSignal;
  readonly listWorkspaces: (options: WorkspaceListOptions) => Promise<WorkspacePage>;
  readonly workspacesRoot?: string;
}

function defaultWorkspacesRoot(): string {
  return join(homedir(), "projects", "paseo-workspaces");
}

function expandHome(path: string): string {
  if (path === "~") return homedir();
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

function hasCode(error: unknown, code: string | number): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function optionalRealpath(path: string): Promise<string | null> {
  try {
    return await realpath(expandHome(path));
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
}

async function getProject(projectId: string, listProjects: ListProjects) {
  const { projects } = await listProjects();
  return projects.find((project) => project.projectId === projectId);
}

export async function jjWorkspaceOptions(projectId: string, listProjects: ListProjects) {
  const project = await getProject(projectId, listProjects);
  // Paseo already supplies isolation and base controls for Git projects.
  if (!project || project.projectKind === "git") return null;
  const directory = await optionalRealpath(project.projectRootPath);
  const root = directory && (await findJjRoot(directory));
  if (!root || (await hasGitCheckout(root))) return null;

  const bookmarks = await listBookmarks(root).then((entries) =>
    entries.filter((bookmark) => !bookmark.conflict && bookmark.targets.length === 1),
  );
  const localTargets = new Map<string, string>(
    bookmarks
      .filter((bookmark) => bookmark.remote === null)
      .map(({ name, targets }) => [name, targets[0]]),
  );
  return {
    kind: "non-colocated" as const,
    // A remote bookmark at the same commit as a local one adds nothing; keep only
    // remotes that are absent locally or have moved elsewhere.
    bookmarks: bookmarks
      .filter(
        ({ name, remote, targets }) => remote === null || localTargets.get(name) !== targets[0],
      )
      .map(({ name, remote }) => ({ name, remote })),
  };
}

async function resolveWorkspacePath(path: string): Promise<string> {
  const absolute = resolve(expandHome(path));
  const canonical = await optionalRealpath(absolute);
  if (canonical) return canonical;
  const parent = dirname(absolute);
  if (parent === absolute) return absolute;
  return join(await resolveWorkspacePath(parent), basename(absolute));
}

async function jj(cwd: string, signal: AbortSignal, ...args: string[]): Promise<string> {
  signal.throwIfAborted();
  const stdout = await runSubprocess(
    "jj",
    ["--no-pager", "--color=never", "--config=ui.interactive=false", ...args],
    {
      cwd,
      signal,
      timeoutMs: 25_000,
      maxOutputBytes: 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    },
  );
  return stdout.trim();
}

async function removeWorkspaceDirectory(
  directory: string,
  name: string,
  signal: AbortSignal,
): Promise<void> {
  // Windows cannot delete a process's current directory. Select the workspace
  // explicitly while running jj from its parent, including during rollback.
  await jj(dirname(directory), signal, "--repository", directory, "workspace", "remove", name);
  try {
    await lstat(directory);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return;
    throw error;
  }
  // jj only warns if deleting the directory fails after unregistering it.
  throw new Error(
    `jj workspace ${name} was unregistered, but ${directory} could not be removed. Close processes using it and remove the directory manually.`,
  );
}

export async function configureCodexAgent({
  request,
  signal,
  readWritableRoots = readCodexWritableRoots,
}: {
  readonly request: PluginHookRequests["agent.create.before"];
  readonly signal: AbortSignal;
  readonly readWritableRoots?: typeof readCodexWritableRoots;
}): Promise<PluginHookRequests["agent.create.before"]> {
  signal.throwIfAborted();
  if (request.config.provider !== "codex") return request;
  const cwd = await realpath(expandHome(request.config.cwd));
  const root = await findJjRoot(cwd);
  if (!root) return request;

  const repo = await sharedRepositoryPath(root);
  const sharedRoot = dirname(repo);
  const roots = [sharedRoot];
  if (await hasGitCheckout(root)) {
    const stdout = await runSubprocess(
      "git",
      [
        "--no-optional-locks",
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
        "--git-dir",
      ],
      { cwd: root, signal, timeoutMs: 25_000, maxOutputBytes: 1024 * 1024 },
    );
    for (const path of stdout.trim().split("\n")) roots.push(await realpath(path));
  } else {
    // A workspace without .git can still share a Git store outside .jj.
    const gitRoot = await jj(root, signal, "git", "root", "--ignore-working-copy").catch(
      (error: unknown) => {
        if (
          error instanceof Error &&
          hasCode(error, 1) &&
          error.message === "Error: The repo is not backed by a Git repo"
        )
          return null;
        throw error;
      },
    );
    if (gitRoot) {
      const backingStore = await realpath(gitRoot);
      if (!contains(sharedRoot, backingStore)) roots.push(backingStore);
    }
  }

  const options = request.config.providerOptions;
  const workspaceWrite = z
    .object({ writable_roots: z.array(z.string()).optional() })
    .passthrough()
    .optional()
    .parse(options?.sandbox_workspace_write);
  const configured = await readWritableRoots({
    cwd,
    signal,
    env: { ...process.env, ...request.env },
  });
  return {
    ...request,
    config: {
      ...request.config,
      providerOptions: {
        ...options,
        sandbox_workspace_write: {
          ...workspaceWrite,
          writable_roots: [
            ...new Set([...configured, ...(workspaceWrite?.writable_roots ?? []), ...roots]),
          ],
        },
      },
    },
  };
}

async function resolveBaseRevision(
  jjRoot: string,
  signal: AbortSignal,
  base: string,
): Promise<string> {
  const gitRoot = await jj(jjRoot, signal, "git", "root", "--ignore-working-copy");
  const refs = base.startsWith("refs/")
    ? [base]
    : [`refs/heads/${base}`, `refs/remotes/${base}`, `refs/remotes/origin/${base}`];
  for (const ref of refs) {
    signal.throwIfAborted();
    try {
      const stdout = await runSubprocess(
        "git",
        [
          "--git-dir",
          gitRoot,
          "rev-parse",
          "--verify",
          "--quiet",
          "--end-of-options",
          `${ref}^{commit}`,
        ],
        { cwd: jjRoot, signal, timeoutMs: 25_000, maxOutputBytes: 1024 * 1024 },
      );
      return stdout.trim();
    } catch (error) {
      if (!hasCode(error, 1)) throw error;
    }
  }
  throw new Error(
    `Git base branch ${JSON.stringify(base)} was not found locally. Fetch or create it before creating the workspace.`,
  );
}

async function resolveBookmarkBase(root: string, base: WorkspaceBookmarkBase, signal: AbortSignal) {
  const bookmarks = await listBookmarks(root, { signal });
  const bookmark = bookmarks.find(
    ({ name, remote }) => name === base.name && remote === base.remote,
  );
  if (!bookmark || bookmark.conflict || bookmark.targets.length !== 1) {
    const label = base.remote ? `${base.name}@${base.remote}` : base.name;
    throw new Error(`jj bookmark “${label}” must resolve to a single change. Choose another base.`);
  }
  return bookmark.targets[0];
}

async function reserveDirectory(
  root: string,
  projectName: string,
  existingNames: Set<string>,
  generateName: () => string,
) {
  for (let attempt = 0; attempt < 32; attempt++) {
    const name = generateName();
    if (existingNames.has(name)) continue;
    const directory = join(root, `${projectName}-${name}`);
    try {
      await mkdir(directory);
      return { name, directory };
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
    }
  }
  throw new Error("Could not find an unused jj workspace name after 32 attempts.");
}

const workspaceMutations = new Map<string, Promise<void>>();

// Concurrent workspace mutations can race while jj updates the shared Git packed refs.
async function mutateWorkspace<T>(root: string, run: () => Promise<T>): Promise<T> {
  const repository = await sharedRepositoryPath(root);
  const result = (workspaceMutations.get(repository) ?? Promise.resolve()).then(run);
  const tail = result.then(
    () => {},
    () => {},
  );
  workspaceMutations.set(repository, tail);
  try {
    return await result;
  } finally {
    if (workspaceMutations.get(repository) === tail) workspaceMutations.delete(repository);
  }
}

export async function createWorkspace({
  request,
  signal,
  listProjects,
  workspacesRoot = defaultWorkspacesRoot(),
  generateName = createNameId,
  writeMarker = writeFile,
}: CreateWorkspaceOptions): Promise<WorkspaceRequest> {
  signal.throwIfAborted();
  const source = request.source;
  if (source.kind === "managed_directory") return request;
  const { projectId } = source;
  const { [nonColocatedWorkspaceKey]: selection, ...metadata } = request.metadata ?? {};
  if (selection === "default") {
    throw new Error(
      "jj Companion no longer creates workspaces from a checkout's parents. Choose a jj bookmark, or Local to use the existing checkout.",
    );
  }
  const nonColocated = bookmarkBaseSchema.optional().parse(selection);
  if (source.kind === "directory" && !nonColocated) return request;

  const sourcePath = source.kind === "directory" ? source.path : source.cwd;
  async function requireSourceProject() {
    if (!projectId) return undefined;
    const project = await getProject(projectId, listProjects);
    if (!project) throw new Error(`Unknown Paseo project: ${projectId}`);
    return project;
  }
  let project = sourcePath ? undefined : await requireSourceProject();
  const directoryPath = sourcePath ?? project?.projectRootPath;
  if (!directoryPath) return request;

  const cwd = await realpath(expandHome(directoryPath));
  const jjRoot = await findJjRoot(cwd);
  if (!jjRoot) {
    if (nonColocated) throw new Error("Select a directory inside a jj repository.");
    return request;
  }
  project ??= await requireSourceProject();

  let revision: string | undefined;
  if (source.kind === "worktree") {
    if (
      source.action === "checkout" ||
      source.checkoutSource ||
      source.githubPrNumber !== undefined
    ) {
      throw new Error(
        "paseo-jj-companion cannot check out Git branches or pull requests; create a new workspace instead.",
      );
    }
    if (source.branchName) {
      console.info(
        "paseo-jj-companion creates a jj workspace without creating a new Git branch or jj bookmark.",
      );
    }
    const base = source.refName?.trim() || source.baseBranch?.trim();
    if (base && typeof nonColocated !== "object") {
      revision = await resolveBaseRevision(jjRoot, signal, base);
    }
  }
  if (typeof nonColocated === "object") {
    revision = await resolveBookmarkBase(jjRoot, nonColocated, signal);
  }

  const projectName =
    basename(project?.projectRootPath ?? jjRoot)
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^[.-]+|[.-]+$/g, "")
      .slice(0, 100) || "project";
  const { name, directory } = await mutateWorkspace(jjRoot, async () => {
    const existingNames = new Set(
      (
        await jj(
          jjRoot,
          signal,
          "workspace",
          "list",
          "--ignore-working-copy",
          "-T",
          'name ++ "\\n"',
        )
      ).split("\n"),
    );
    signal.throwIfAborted();
    await mkdir(workspacesRoot, { recursive: true });
    const root = await realpath(workspacesRoot);
    const { name, directory } = await reserveDirectory(
      root,
      projectName,
      existingNames,
      generateName,
    );
    try {
      // Always pin the revision: jj 0.48 moved the default `jj workspace add` parent to the
      // closest immutable ancestor instead of the source working copy's parents. `@-` keeps the
      // former behavior for worktree requests without a resolved base.
      await jj(
        jjRoot,
        signal,
        "workspace",
        "add",
        "--name",
        name,
        ...(nonColocated ? ["--no-colocate"] : []),
        "-r",
        revision ?? "@-",
        directory,
      );
    } catch (error) {
      // Remove only our empty reservation. Leave partially created workspaces for inspection.
      await rmdir(directory).catch((cleanupError: unknown) => {
        if (!hasCode(cleanupError, "ENOENT") && !hasCode(cleanupError, "ENOTEMPTY")) {
          console.error(`paseo-jj-companion could not release ${directory}`, cleanupError);
        }
      });
      throw error;
    }
    try {
      await writeMarker(
        join(directory, ".jj", markerName),
        JSON.stringify({ version: 1, name, directory, sourceDirectory: jjRoot }),
        { flag: "wx", signal },
      );
      signal.throwIfAborted();
    } catch (error) {
      // This hook has not handed the directory to Paseo yet. A separate, bounded
      // signal permits rollback even when the creation invocation was canceled.
      try {
        await removeWorkspaceDirectory(directory, name, AbortSignal.timeout(4_000));
      } catch (cleanupError) {
        console.error(
          `paseo-jj-companion failed to roll back ${directory}; inspect jj workspace ${name} and remove the directory manually.`,
          cleanupError,
        );
      }
      throw error;
    }
    return { name, directory };
  });
  await runWorktreeLifecycle({
    phase: "setup",
    directory,
    name,
    sourceDirectory: jjRoot,
    signal,
  });
  console.info(`paseo-jj-companion created ${directory}`);

  return {
    ...request,
    ...(nonColocated ? { metadata } : {}),
    // An explicit title keeps Paseo's task auto-naming from replacing the jj name.
    title: name,
    source: {
      kind: "directory",
      path: join(directory, relative(jjRoot, cwd)),
      ...(projectId ? { projectId } : {}),
    },
  };
}

function contains(directory: string, path: string): boolean {
  const child = relative(directory, path);
  return child === "" || (child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child));
}

async function workspaceToRemove(
  {
    workspace,
    signal,
    listWorkspaces,
    workspacesRoot = defaultWorkspacesRoot(),
  }: ArchiveWorkspaceOptions,
  phase: "preview" | "cleanup",
) {
  signal.throwIfAborted();
  const cwd = await resolveWorkspacePath(workspace.cwd);
  const jjRoot = await findJjRoot(cwd);
  if (!jjRoot) return;
  const directory = await realpath(jjRoot);
  const root = await optionalRealpath(workspacesRoot);
  if (!root || dirname(directory) !== root) return;

  let contents: string | undefined;
  for (const name of [markerName, legacyMarkerName]) {
    try {
      contents = await readFile(join(directory, ".jj", name), "utf8");
      break;
    } catch (error) {
      if (!hasCode(error, "ENOENT")) throw error;
    }
  }
  if (contents === undefined) return;
  const ownership = ownershipSchema.parse(JSON.parse(contents));
  // Existing markers use the full directory name; new ones use the short jj name.
  // The registered workspace root is also checked below before removing anything.
  const directoryName = basename(directory);
  if (
    ownership.directory !== directory ||
    (ownership.name !== directoryName && !directoryName.endsWith(`-${ownership.name}`))
  ) {
    throw new Error(
      `paseo-jj-companion ownership does not match ${directory}; leaving it untouched.`,
    );
  }

  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await listWorkspaces({
      includeBackground: true,
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const entry of page.entries) {
      // During cleanup even this same ID could have been restored.
      if (phase === "preview" && entry.id === workspace.id) continue;
      const path = await resolveWorkspacePath(entry.workspaceDirectory);
      if (contains(directory, path)) return;
    }
    if (page.pageInfo.hasMore && !page.pageInfo.nextCursor) {
      throw new Error("Paseo returned an incomplete workspace listing; skipping jj cleanup.");
    }
    cursor = page.pageInfo.hasMore ? (page.pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);

  const registeredRoot = await jj(
    directory,
    signal,
    "workspace",
    "root",
    "--ignore-working-copy",
    "--name",
    ownership.name,
  );
  if ((await realpath(registeredRoot)) !== directory) {
    throw new Error(`jj workspace ${ownership.name} points elsewhere; skipping cleanup.`);
  }
  return { directory, ownership };
}

export async function checkWorkspaceArchive(
  options: ArchiveWorkspaceOptions,
): Promise<{ warnings: PluginArchiveWarning[] }> {
  const target = await workspaceToRemove(options, "preview");
  if (!target) return { warnings: [] };
  return {
    warnings: [
      {
        code: "jj-workspace-removal",
        message: `Archiving will remove the jj workspace at ${target.directory}, including ignored files. Restoring in Paseo cannot recover those files.`,
      },
    ],
  };
}

async function archiveWorkspaceDirectory(options: ArchiveWorkspaceOptions): Promise<void> {
  if (!options.workspace.archivedAt) return;
  const target = await workspaceToRemove(options, "cleanup");
  if (!target) return;
  const { directory, ownership } = target;
  const { signal } = options;
  await runWorktreeLifecycle({
    phase: "teardown",
    directory,
    name: ownership.name,
    sourceDirectory: ownership.sourceDirectory,
    signal,
  });
  await mutateWorkspace(directory, () =>
    removeWorkspaceDirectory(directory, ownership.name, signal),
  );
  console.info(`paseo-jj-companion removed ${directory}`);
}

// Archive events can overlap, including several records sharing one directory.
let archiveTail = Promise.resolve();
export function archiveWorkspace(options: ArchiveWorkspaceOptions): Promise<void> {
  const result = archiveTail.then(() => archiveWorkspaceDirectory(options));
  archiveTail = result.catch(() => {});
  return result;
}
