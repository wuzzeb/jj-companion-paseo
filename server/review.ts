import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  reviewFileRpc,
  reviewWorkingFileRpc,
  reviewFileSchema,
  reviewOpenRpc,
  reviewSnapshotSchema,
  reviewTargetSchema,
  reviewedChangeSchema,
  reviewTargetLabel,
  branchReview,
  branchBaseRevset,
  type ReviewTarget,
  type ReviewSnapshot,
} from "../shared/review.js";
import { jsonLines, runJj } from "./jj.js";
import { resolveRepository } from "./repository.js";
import { patchToView } from "./review-patch.js";
import { highlightReview } from "./review-highlight.js";
import { linearRange } from "../shared/linear-range.js";

const fileTemplate =
  'json({"path" => self.path(), "oldPath" => self.source().path(), "status" => self.status_char()}) ++ "\\n"';
const filesSchema = z.array(reviewFileSchema).readonly();
const nodeSchema = reviewedChangeSchema
  .unwrap()
  .extend({ parents: z.array(z.string()).readonly() })
  .readonly();
const revisionTemplate =
  'json({"commitId" => commit_id, "changeId" => change_id, "parents" => parents.map(|p| p.commit_id()), "description" => description, "author" => author.name(), "timestamp" => author.timestamp().format("%Y-%m-%dT%H:%M:%S%:z"), "hasConflict" => conflict}) ++ "\\n"';

function diffArguments(snapshot: ReviewSnapshot): string[] {
  const comparison = snapshot.comparison;
  return comparison.kind === "endpoints"
    ? ["--from", comparison.from, "--to", comparison.to]
    : ["-r", comparison.revisions.join(" | ")];
}

async function changedFiles(root: string, snapshot: ReviewSnapshot, signal?: AbortSignal) {
  return filesSchema.parse(
    jsonLines(
      await runJj(root, ["diff", ...diffArguments(snapshot), "-T", fileTemplate], {
        operation: snapshot.operation,
        signal,
      }),
    ),
  );
}

export async function openReview(
  root: string,
  input: ReviewTarget = branchReview,
  signal?: AbortSignal,
) {
  const target = reviewTargetSchema.parse(input);
  root = await realpath(root);
  let operation: string;
  if (target.kind === "pinned-selection") {
    operation = target.operation;
  } else {
    await runJj(root, ["util", "snapshot"], { readOnly: false, signal });
    operation = (
      await runJj(root, ["op", "log", "--no-graph", "-n", "1", "-T", "id"], { signal })
    ).trim();
  }
  const read = async (revset: string) => {
    const output = await runJj(
      root,
      ["log", "--no-graph", "-r", revset, "-n", "1001", "-T", revisionTemplate],
      { operation, signal },
    );
    return z.array(nodeSchema).readonly().parse(jsonLines(output));
  };
  const resolve = async (revset: string) => {
    const nodes = await read(revset);
    if (nodes.length !== 1) throw new Error(`${revset} must resolve to exactly one revision.`);
    return nodes[0].commitId;
  };
  const selectRange = async (anchor: string, end: string) => {
    const interval = await read(`${anchor}::${end} | ${end}::${anchor}`);
    const path = linearRange(interval, anchor, end);
    if (!path)
      throw new Error(
        "Select changes on the same linear stack. Ranges cannot cross branches or merges.",
      );
    return path;
  };
  let comparison: ReviewSnapshot["comparison"];
  let label = reviewTargetLabel(target);
  let change: z.infer<typeof reviewedChangeSchema> | null = null;
  if (target.kind === "branch" || target.kind === "endpoints") {
    const from = await resolve(target.kind === "branch" ? branchBaseRevset : target.from);
    const to = await resolve(target.kind === "branch" ? "@" : target.to);
    comparison = { kind: "endpoints", from, to };
  } else {
    let nodes: ReadonlyArray<z.infer<typeof nodeSchema>>;
    if (target.kind === "revisions" || target.kind === "change") {
      nodes = await read(target.kind === "change" ? target.revision : target.revset);
      if (target.kind === "change" && nodes.length !== 1)
        throw new Error("Enter exactly one change, or use Changes (revset) for multiple changes.");
    } else if (target.kind === "pinned-selection") {
      nodes = await selectRange(target.oldest, target.newest);
    } else {
      const targets = target.end ? [target.anchor, target.end] : [target.anchor];
      const candidates = await read(
        `all() & (${targets.map((revision) => `change_id("${revision.changeId}")`).join(" | ")})`,
      );
      const resolved = targets.map((revision) => {
        const matches = candidates.filter((node) => node.changeId === revision.changeId);
        const exact = matches.find((node) => node.commitId === revision.commitId);
        if (exact) return exact;
        if (matches.length === 1) return matches[0];
        throw new Error(
          "A selected change is missing or divergent. Refresh history and select it again.",
        );
      });
      if (resolved.length === 1) nodes = resolved;
      else {
        const [anchor, end] = resolved;
        nodes = await selectRange(anchor.commitId, end.commitId);
      }
    }
    if (nodes.length === 0) throw new Error("The selected revset is empty.");
    if (nodes.length > 1000) throw new Error("Review at most 1,000 changes at a time.");
    comparison = { kind: "revisions", revisions: nodes.map((node) => node.commitId) };
    if (nodes.length === 1) change = reviewedChangeSchema.parse(nodes[0]);
    label =
      nodes.length === 1
        ? `${nodes[0].changeId.slice(0, 12)} · ${nodes[0].description.split("\n")[0] || "(no description)"}`
        : target.kind === "selection" || target.kind === "pinned-selection"
          ? `${nodes.length} changes · ${nodes.at(-1)!.changeId.slice(0, 12)} → ${nodes[0].changeId.slice(0, 12)} (inclusive)`
          : `${nodes.length} changes · ${reviewTargetLabel(target)}`;
  }
  const snapshot = reviewSnapshotSchema.parse({
    root,
    operation,
    comparison,
    label,
    change,
  });
  return { snapshot, files: await changedFiles(root, snapshot, signal) };
}

// Resolve against the pinned operation first, then verify that the workspace still
// edits the same change. Ordinary edits may rewrite its commit without moving @.
export async function workingReviewFile(
  root: string,
  input: Pick<RpcInput<typeof reviewFileRpc>, "snapshot" | "path">,
  signal?: AbortSignal,
): Promise<string | null> {
  const snapshot = reviewSnapshotSchema.parse(input.snapshot);
  if ((await realpath(root)) !== snapshot.root)
    throw new Error("The repository changed. Refresh the review.");
  const file = (await changedFiles(root, snapshot, signal)).find(
    (file) => file.path === input.path,
  );
  if (!file || file.status === "D") return null;
  const comparison = snapshot.comparison;
  let tip: string;
  if (comparison.kind === "endpoints") tip = comparison.to;
  else {
    const nodes = z
      .array(nodeSchema)
      .parse(
        jsonLines(
          await runJj(
            root,
            ["log", "--no-graph", "-r", comparison.revisions.join(" | "), "-T", revisionTemplate],
            { operation: snapshot.operation, signal },
          ),
        ),
      );
    if (!nodes.length) return null;
    if (nodes.length > 1) {
      const range = linearRange(nodes, nodes[0].commitId, nodes.at(-1)!.commitId);
      if (!range || range.length !== nodes.length) return null;
    }
    tip = nodes[0].commitId;
  }
  const pinned = (
    await runJj(root, ["log", "--no-graph", "-r", "@", "-T", 'commit_id ++ " " ++ change_id'], {
      operation: snapshot.operation,
      signal,
    })
  )
    .trim()
    .split(" ");
  if (tip !== pinned[0]) return null;
  const current = (
    await runJj(root, ["log", "--no-graph", "-r", "@", "-T", "change_id"], { signal })
  ).trim();
  if (current !== pinned[1]) return null;
  const path = resolve(root, file.path);
  const child = relative(root, path);
  if (!child || isAbsolute(child) || child === ".." || child.startsWith(`..${sep}`)) return null;
  try {
    return (await stat(path)).isFile() ? path : null;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    )
      return null;
    throw error;
  }
}

export async function readReviewFile(
  root: string,
  input: Pick<RpcInput<typeof reviewFileRpc>, "snapshot" | "path">,
  signal?: AbortSignal,
) {
  const snapshot = reviewSnapshotSchema.parse(input.snapshot);
  if ((await realpath(root)) !== snapshot.root)
    throw new Error("The repository changed. Refresh the review.");
  const files = await changedFiles(root, snapshot, signal);
  const file = files.find((file) => file.path === input.path);
  if (!file) throw new Error("This file is not in the pinned review.");
  const patch = await runJj(
    root,
    [
      "diff",
      ...diffArguments(snapshot),
      "--git",
      "--context=2147483647",
      "--",
      `file:${JSON.stringify(input.path)}`,
    ],
    { operation: snapshot.operation, signal },
  );
  const view = await highlightReview(patchToView(patch), file, signal);
  return {
    view,
    workingFile: await workingReviewFile(root, input, signal),
    notice: /^(?:Binary files |Binary file )/m.test(patch)
      ? "Binary file contents are not displayed."
      : view.rows.length === 0
        ? "No textual changes. This file may only have a path or permission change."
        : null,
  };
}

async function repository(
  input: Pick<RpcInput<typeof reviewOpenRpc>, "workspaceId" | "repository">,
  { paseo }: PluginHandlerContext,
) {
  const workspace = await paseo.workspaces.ref(input.workspaceId).refresh();
  if (!workspace || workspace.archivingAt) throw new Error("Workspace is unavailable.");
  const root = await resolveRepository(workspace.workspaceDirectory, input.repository);
  if (!root) throw new Error("This workspace is not in a jj repository.");
  return root;
}

export function createReviews() {
  const lifetime = new AbortController();
  const pending = new Set<Promise<unknown>>();
  function run<T>(operation: () => Promise<T>) {
    const task = operation().finally(() => pending.delete(task));
    pending.add(task);
    return task;
  }
  return {
    open(input: RpcInput<typeof reviewOpenRpc>, context: PluginHandlerContext) {
      return run(async () =>
        openReview(await repository(input, context), input.target, lifetime.signal),
      );
    },
    file(input: RpcInput<typeof reviewFileRpc>, context: PluginHandlerContext) {
      return run(async () =>
        readReviewFile(await repository(input, context), input, lifetime.signal),
      );
    },
    workingFile(input: RpcInput<typeof reviewWorkingFileRpc>, context: PluginHandlerContext) {
      return run(async () =>
        workingReviewFile(await repository(input, context), input, lifetime.signal),
      );
    },
    async dispose() {
      lifetime.abort();
      await Promise.allSettled(pending);
    },
  };
}
