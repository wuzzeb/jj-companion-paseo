import { useEffect, type CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Text } from "react-native";
import {
  useRpc,
  useTabState,
  useWorkspace,
  useWorkspaceLayout,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { repositoriesRpc, repositorySelectionSchema } from "../shared/repositories.js";
import {
  reviewOpenRpc,
  pinnedSelectionSchema,
  type ReviewSnapshot,
  reviewTargetSchema,
  reviewTargetLabel,
  branchReview,
  type ReviewTarget,
} from "../shared/review.js";
import { FilePane } from "./review-file-pane.js";
import { reviewCss } from "./review-styles.js";
import { ChangeList } from "./change-list.js";
import { ReviewFiles } from "./review-files.js";
import { ResizableColumn, columnDividerWidth } from "./resizable-column.js";
import { IconButton } from "./icon-button.js";
import { historyLimit, maxHistoryLimit } from "../shared/history.js";

const minChangesWidth = 260;
const minFilesWidth = 140;
const minDiffWidth = 240;

export const comparisonPanelId = "review-comparison";
export const comparisonPanelParams = pinnedSelectionSchema
  .extend({ repository: repositorySelectionSchema })
  .readonly();
type ComparisonPanelParams = z.infer<typeof comparisonPanelParams>;

export function comparisonPanelIdentity({ repository, oldest, newest }: ComparisonPanelParams) {
  return JSON.stringify([repository, oldest, newest]);
}

const stateSchema = z
  .object({
    repository: repositorySelectionSchema.default("."),
    path: z.string().nullable().default(null),
    diffLayout: z.enum(["split", "inline"]).default("split"),
    filesLayout: z.enum(["flat", "tree"]).default("flat"),
    changesWidth: z.number().int().min(minChangesWidth).nullable().default(null),
    filesWidth: z.number().int().min(minFilesWidth).nullable().default(null),
    target: reviewTargetSchema.default(branchReview),
    generation: z.number().int().nonnegative().default(0),
    historyLimit: z.number().int().min(historyLimit).max(maxHistoryLimit).default(historyLimit),
  })
  .readonly();

type ReviewPanelProps = PluginWorkspacePanelProps & {
  readonly pinned?: ComparisonPanelParams;
};

export function ComparisonPanel(props: PluginWorkspacePanelProps<ComparisonPanelParams>) {
  const { repository, oldest, newest } = props.params;
  const { setTitle } = props.tab;
  const commits =
    oldest === newest ? newest.slice(0, 8) : `${oldest.slice(0, 6)} → ${newest.slice(0, 6)}`;
  const title = repository === "." ? commits : `${commits} · ${repository}`;
  useEffect(() => setTitle(title), [setTitle, title]);
  return <ReviewPanel {...props} pinned={props.params} />;
}

export function ReviewPanel(props: ReviewPanelProps) {
  const directory = useWorkspace(props.workspaceId, (workspace) => workspace.directory);
  if (props.layout.platform !== "web")
    return <Text>Review is available in Paseo on desktop and web.</Text>;
  return (
    <Review
      key={`${props.host.id}:${props.workspaceId}:${directory}`}
      {...props}
      directory={directory}
    />
  );
}

function Review({
  theme,
  host,
  workspaceId,
  tab,
  directory,
  pinned,
}: ReviewPanelProps & {
  readonly directory: string | null;
}) {
  const [tabState, setState] = useTabState(tab, stateSchema, {
    repository: ".",
    path: null,
    diffLayout: "split",
    filesLayout: "flat",
    changesWidth: null,
    filesWidth: null,
    target: branchReview,
    generation: 0,
    historyLimit,
  });
  const queryClient = useQueryClient();
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const toast = useToast();
  const listRepositories = useRpc(repositoriesRpc);
  const open = useRpc(reviewOpenRpc);
  const repositories = useQuery({
    queryKey: ["jj-repositories", host.id, workspaceId, directory],
    queryFn: () => listRepositories({ workspaceId }),
    enabled: !pinned && directory !== null,
    refetchInterval: 10_000,
    retry: false,
  });
  const selectedRepository = repositories.data?.some((entry) => entry.id === tabState.repository)
    ? tabState.repository
    : ".";
  const state =
    pinned || selectedRepository === tabState.repository
      ? tabState
      : {
          ...tabState,
          repository: selectedRepository,
          target: branchReview,
          path: null,
          historyLimit,
        };
  const repository = pinned?.repository ?? state.repository;
  const target: ReviewTarget = pinned
    ? {
        kind: "pinned-selection",
        operation: pinned.operation,
        oldest: pinned.oldest,
        newest: pinned.newest,
      }
    : state.target;
  const hasRepositories = repositories.isSuccess && repositories.data.length > 0;
  const comparison = useQuery({
    queryKey: [
      "jj-review-v4",
      host.id,
      workspaceId,
      directory,
      repository,
      target,
      state.generation,
    ],
    queryFn: () => open({ workspaceId, repository, target }),
    enabled: pinned ? directory !== null : hasRepositories,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    retry: false,
  });
  const data = comparison.data;
  const comparisonLabel = data?.snapshot.label ?? reviewTargetLabel(target);
  const file = data?.files.find((entry) => entry.path === state.path) ?? data?.files[0];
  const { colors } = theme;
  const variables = {
    "--review-page": colors.surface0,
    "--review-surface": colors.surface1,
    "--review-hover": colors.surface2,
    "--review-ink": colors.foreground,
    "--review-muted": colors.foregroundMuted,
    "--review-border": colors.border,
    "--review-accent": colors.accent,
    "--review-added-ink": colors.statusSuccess,
    "--review-removed-ink": colors.statusDanger,
    "--review-mono": "var(--fontFamily-mono, ui-monospace, SFMono-Regular, Consolas, monospace)",
  } as CSSProperties;
  const select = (target: ReviewTarget) => {
    setState({ ...state, target, path: null, generation: state.generation + 1 });
  };
  const snapshot = data?.snapshot;
  const openComparison = () => {
    if (snapshot?.comparison.kind !== "revisions") return;
    const { revisions } = snapshot.comparison;
    try {
      workspaceLayout.open({
        panelId: comparisonPanelId,
        params: {
          repository,
          operation: snapshot.operation,
          oldest: revisions[revisions.length - 1],
          newest: revisions[0],
        },
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not open the comparison.");
    }
  };
  const refresh = () => {
    void repositories.refetch();
    void queryClient.invalidateQueries({ queryKey: ["jj-history", host.id, workspaceId] });
    void queryClient.invalidateQueries({ queryKey: ["jj-bookmarks", host.id, workspaceId] });
    if (hasRepositories) void comparison.refetch();
  };
  return (
    <div className="paseo-jj-review" style={variables}>
      <style>{reviewCss}</style>
      <div className="review-layout">
        {pinned ? null : (
          <ResizableColumn
            className="review-changes"
            label="changes column"
            width={state.changesWidth}
            minWidth={minChangesWidth}
            minRemainingWidth={
              data && data.files.length > 0
                ? minFilesWidth + columnDividerWidth + minDiffWidth
                : minDiffWidth
            }
            onResize={(changesWidth) => setState({ ...state, changesWidth })}
          >
            <ChangeList
              key={repository}
              theme={theme}
              hostId={host.id}
              workspaceId={workspaceId}
              directory={directory}
              repository={repository}
              enabled={hasRepositories}
              target={state.target}
              snapshot={data?.snapshot}
              limit={state.historyLimit}
              onLimit={(historyLimit) => setState({ ...state, historyLimit })}
              onSelect={select}
              headerControls={
                <div className="review-history-controls">
                  {repositories.data && repositories.data.length > 1 ? (
                    <select
                      className="review-repository-picker"
                      title={repositories.data.find((entry) => entry.id === repository)?.label}
                      aria-label="Review repository"
                      value={repository}
                      onChange={(event) =>
                        setState({
                          ...state,
                          repository: event.target.value,
                          path: null,
                          target: branchReview,
                          historyLimit,
                          generation: state.generation + 1,
                        })
                      }
                    >
                      {repositories.data.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.label}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  <IconButton
                    icon="RotateCw"
                    label="Refresh changes and diff"
                    onClick={refresh}
                    busy={comparison.isFetching || repositories.isFetching}
                  />
                </div>
              }
            />
          </ResizableColumn>
        )}
        <div className="review-body">
          {data && data.files.length > 0 ? (
            <ResizableColumn
              className="review-files-column"
              label="files column"
              width={state.filesWidth}
              minWidth={minFilesWidth}
              minRemainingWidth={minDiffWidth}
              onResize={(filesWidth) => setState({ ...state, filesWidth })}
            >
              <ReviewFiles
                key={repository}
                files={data.files}
                layout={state.filesLayout}
                selectedPath={file?.path ?? null}
                onSelect={(path) => setState({ ...state, path })}
                onToggleLayout={() =>
                  setState({
                    ...state,
                    filesLayout: state.filesLayout === "flat" ? "tree" : "flat",
                  })
                }
              />
            </ResizableColumn>
          ) : null}
          <div className="review-document">
            <div className="review-comparison-header">
              {data?.snapshot.change ? (
                <ChangeDescription change={data.snapshot.change} />
              ) : (
                <div className="review-comparison-caption" title={comparisonLabel}>
                  {comparisonLabel}
                </div>
              )}
              {target.kind === "selection" && snapshot?.comparison.kind === "revisions" ? (
                <IconButton
                  icon="ExternalLink"
                  label="Open comparison in new tab"
                  onClick={openComparison}
                />
              ) : null}
            </div>
            {(!pinned && repositories.error) || comparison.error ? (
              <div role="alert" className="review-refresh-error review-error">
                {(comparison.error ?? repositories.error)?.message}
              </div>
            ) : null}
            {!pinned && repositories.isSuccess && repositories.data.length === 0 ? (
              <div className="review-message">Open a jj workspace to review its changes.</div>
            ) : !data && (pinned || !repositories.error) && !comparison.error ? (
              <div className="review-message">Loading review…</div>
            ) : null}
            {data && data.files.length === 0 ? (
              <div className="review-message">No changes in this comparison.</div>
            ) : null}
            {data && file ? (
              <FilePane
                key={`${data.snapshot.operation}:${file.path}`}
                hostId={host.id}
                workspaceId={workspaceId}
                repository={repository}
                snapshot={data.snapshot}
                file={file}
                split={state.diffLayout === "split"}
                onToggleLayout={() => {
                  setState({
                    ...state,
                    diffLayout: state.diffLayout === "split" ? "inline" : "split",
                  });
                }}
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function ChangeDescription({ change }: { readonly change: NonNullable<ReviewSnapshot["change"]> }) {
  const [title, ...body] = change.description.trim().split("\n");
  return (
    <section className="review-change-description" aria-label="Change description">
      <h2>{title || "(no description)"}</h2>
      {body.some((line) => line.trim()) ? <p>{body.join("\n").trim()}</p> : null}
      <div className="review-change-meta">
        <span>{change.author || "Unknown author"}</span>
        <time dateTime={change.timestamp}>{new Date(change.timestamp).toLocaleString()}</time>
        <code data-pmono="" title={change.commitId}>
          {change.changeId.slice(0, 12)} · {change.commitId.slice(0, 10)}
        </code>
        {change.hasConflict ? (
          <span className="review-error">This change has conflicts.</span>
        ) : null}
      </div>
    </section>
  );
}
