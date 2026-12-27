import { execFile } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, type TestContext } from "node:test";
import { promisify } from "node:util";
import { readBookmarkState, runBookmarkAction } from "./bookmarks.js";
import { runJj } from "./jj.js";
import type { BookmarkState } from "../shared/bookmarks.js";

export const execFileAsync = promisify(execFile);
const configDirectory = await mkdtemp(join(tmpdir(), "paseo-jj-bookmark-config-"));
const configPath = join(configDirectory, "config.toml");
await writeFile(
  configPath,
  '[user]\nname = "Bookmark Test"\nemail = "bookmarks@example.invalid"\n',
);
const previousConfig = process.env.JJ_CONFIG;
process.env.JJ_CONFIG = configPath;
after(async () => {
  if (previousConfig === undefined) delete process.env.JJ_CONFIG;
  else process.env.JJ_CONFIG = previousConfig;
  await rm(configDirectory, { recursive: true, force: true });
});
export const jj = (root: string, ...args: string[]) => runJj(root, args, { readOnly: false });
export const workspace = (state: BookmarkState) => ({
  kind: "workspace" as const,
  workingCopyChangeId: state.workingCopy.changeId,
  bookmarkName: state.candidates[0] ?? null,
  expectedTargets:
    state.bookmarks.find((entry) => entry.remote === null && entry.name === state.candidates[0])
      ?.targets ?? [],
});
export const local = (state: BookmarkState, name: string) =>
  state.bookmarks.find((bookmark) => bookmark.remote === null && bookmark.name === name)!;

export async function repository(t: TestContext, colocated = true) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "paseo-jj-bookmarks-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repo = join(directory, "repo");
  const remote = join(directory, "remote.git");
  await mkdir(repo);
  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", remote]);
  await jj(repo, "git", "init", colocated ? "--colocate" : "--no-colocate");
  await jj(repo, "git", "remote", "add", "origin", remote);
  await writeFile(join(repo, "base.txt"), "base\n");
  await jj(repo, "describe", "-m", "base");
  await jj(repo, "bookmark", "create", "main");
  await jj(repo, "git", "push", "--bookmark", "main");
  await jj(repo, "new", "main");
  return { repo, directory, remote };
}

export async function feature(repo: string, name = "feature") {
  await writeFile(join(repo, "feature.txt"), "feature\n");
  await jj(repo, "describe", "-m", "feature");
  const state = await readBookmarkState(repo);
  await runBookmarkAction(repo, { kind: "create", name, target: workspace(state), publish: false });
  return readBookmarkState(repo);
}
