import { useMemo, useRef } from "react";
import { useActionHandler, useActionScope } from "@getpaseo/plugin/client";
import type { ReviewFile } from "../shared/review.js";
import { buildFileTree, type FileNode } from "./review-file-tree.js";
import { IconButton } from "./icon-button.js";
import { navigationIndex } from "./review-navigation.js";

interface FileSelection {
  readonly selectedPath: string | null;
  readonly onSelect: (path: string) => void;
}

export function ReviewFiles({
  files,
  layout,
  onToggleLayout,
  ...selection
}: FileSelection & {
  readonly files: ReadonlyArray<ReviewFile>;
  readonly layout: "flat" | "tree";
  readonly onToggleLayout: () => void;
}) {
  const tree = useMemo(() => buildFileTree(files), [files]);
  const listRef = useRef<HTMLElement>(null);
  const scope = useActionScope("review-files");
  const moveFile = (delta: number) => {
    // The flat list and tree render different orders, and the browser owns directory expansion.
    const rows = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-review-path]") ?? [],
    ).filter((row) => !row.closest("details:not([open])"));
    const current = rows.findIndex((row) => row.dataset.reviewPath === selection.selectedPath);
    const index = navigationIndex(rows.length, current < 0 ? null : current, delta);
    if (index === null) return;
    const next = rows[index];
    const path = next.dataset.reviewPath;
    if (path === undefined) return;
    selection.onSelect(path);
    next.scrollIntoView({ block: "nearest" });
  };
  useActionHandler("review.file.next", () => moveFile(1), { scope });
  useActionHandler("review.file.prev", () => moveFile(-1), { scope });

  return (
    <nav ref={listRef} className="review-files" aria-label="Changed files">
      <div className="review-files-header">
        <span className="review-file-count">
          {files.length} changed {files.length === 1 ? "file" : "files"}
        </span>
        <IconButton
          onClick={onToggleLayout}
          label={layout === "flat" ? "Show file tree" : "Show flat file list"}
          icon={layout === "flat" ? "FolderTree" : "List"}
        />
      </div>
      {layout === "tree" ? (
        <FileNodes nodes={tree} {...selection} />
      ) : (
        files.map((file) => (
          <FileButton key={file.path} file={file} name={file.path} {...selection} />
        ))
      )}
    </nav>
  );
}

function FileNodes({
  nodes,
  ...selection
}: FileSelection & { readonly nodes: ReadonlyArray<FileNode> }) {
  return nodes.map((node) =>
    node.kind === "directory" ? (
      <details className="review-directory" key={`directory:${node.path}`} open>
        <summary title={node.path}>{node.name}</summary>
        <div className="review-tree-children">
          <FileNodes nodes={node.children} {...selection} />
        </div>
      </details>
    ) : (
      <FileButton key={`file:${node.path}`} file={node.file} name={node.name} {...selection} />
    ),
  );
}

function FileButton({
  file,
  name,
  selectedPath,
  onSelect,
}: FileSelection & {
  readonly file: ReviewFile;
  readonly name: string;
}) {
  return (
    <button
      className="review-file"
      data-review-path={file.path}
      data-status={file.status}
      aria-pressed={file.path === selectedPath}
      aria-label={file.path}
      title={file.oldPath === file.path ? file.path : `${file.oldPath} → ${file.path}`}
      onClick={() => onSelect(file.path)}
    >
      <span className="review-status" aria-hidden="true">
        {file.status}
      </span>
      <span>{name}</span>
    </button>
  );
}
