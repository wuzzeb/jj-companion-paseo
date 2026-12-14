# Deferred Paseo plugin API improvements

Originally recorded November 11, 2026; rechecked against the local Paseo 0.16.1 checkout on
November 17. Rechecked against Paseo 0.20.2 on December 8: file navigation is now supported;
typography and parsed-diff rendering remain open. Rechecked against Paseo 0.21.3 on December 14:
`tab.setTitle` and actions/keybindings are now adopted (below). Keep the JayJay renderer until a
supported alternative is useful enough to replace it.

## Adopted: working-copy file navigation

The review header now offers **View full file** beside the context and diff-layout controls.
It uses the 0.19 workspace layout API to open `paseo/file` beside review. The plugin now pins
SDK 0.21.3 and requires daemon and app 0.21.0 or later. Server validation restricts navigation
to a file in the pinned comparison whose destination is the pinned working-copy commit, with
a single change or contiguous linear range for revision-set comparisons. The current workspace
must still edit that same change, and the destination file must exist. Clicking repeats these
checks; the opened file shows live disk contents. Historical/deleted files have no button.

## Paseo 0.20 compatibility assessment (December 8, 2026)

Inspected the local checkout at `v0.20.2`, comparing `v0.18.2` through `v0.20.2`.
The plugin already develops against 0.18.2. No production API incompatibility was found in
its RPCs, bookmark subscriptions, panel registration, New workspace item, or creation/archive
hooks. This is source and SDK validation, **not a completed smoke test in a running 0.20 app**.
No dependency or minimum-version change is required by the findings so far.

Validation used the unchanged plugin with its pinned dependencies and a temporary source copy
with all four direct Paseo packages set to 0.20.2:

- Both existing 0.18.2 typechecks pass.
- The 0.20.2 client typecheck passes unchanged. Server typechecking reports only the archive
  test fixture's missing `PluginHookWorkspace.untrusted` field. Adding `untrusted: false` to
  that fixture in the temporary copy makes both typechecks pass. The host supplies the field;
  our production code does not construct that snapshot. Include this fixture update when
  upgrading SDK pins.
- The test runner reports 11 passing files and two failing files (`bookmarks.test.ts` and
  `workspaces.test.ts`) with both SDK versions. Direct execution of the workspace tests exposes
  missing fixture files/directories in newly created jj workspaces. These failures also occur
  with the current SDK and jj 0.48.0; their cause needs separate investigation before claiming
  a green compatibility test suite. The temporary install also resolved newer allowed versions
  of some non-Paseo development dependencies, so it is not a perfectly isolated SDK comparison.

### Runtime behavior to verify

- Paseo 0.19 adds a one-time plugin execution approval per host. A plugin awaiting approval
  should not be diagnosed as an SDK failure.
- Paseo 0.19 requires Node 22.16 or later for the CLI/daemon; our package still declares
  Node >=22.12 for its own code. An upstream host requirement does not by itself require
  increasing our package engine.
- Creation hooks still run before local/worktree dispatch. Our hook rewrites jj isolation
  requests to a directory source, so Paseo's 0.20 remote-default-branch fallback for built-in
  Git worktrees does not automatically apply to us. We retain our explicit Git-ref/jj-bookmark
  selection and default jj-parent semantics.
- Native worktree-manager adoption still verifies a shared Git common directory and an
  attached branch on creation. It cannot replace our directory-source integration for jj-only
  repositories or ordinary detached jj workspaces.
- The 0.19 dirty-worktree retention behavior belongs to Paseo's worktree removal path.
  Our directory-source archive hook still performs its own cleanup. Do not assume that
  upstream's dirty-worktree confirmation or archive Undo protects/restores those directories.
  This remains a lifecycle limitation, rather than a newly introduced SDK break.
- The 0.20 popover canvas change does not affect our current UI: it uses modals and a Combobox,
  not a custom plugin popover contribution. Parameterless workspace panels remain supported;
  Paseo now places them in the main New Tab group and contains panel rendering failures.

Before declaring runtime compatibility, exercise panel/Command Center opening, jj-only and
colocated Local/isolation creation, explicit base selection, Codex writable roots, bookmark
operation subscriptions/reconnects, and archive cleanup on a disposable workspace.

### Relevant API additions

| API | Possible use here | Version / constraints |
| --- | --- | --- |
| Workspace layout and built-in `paseo/file` target | Open a working-copy file beside jj review | 0.19; resolves the earlier file-navigation API gap. `useWorkspaceLayout(workspaceId).open({ panelId: "paseo/file", params: { path } }, { placement: { type: "beside" } })`. Paths may be workspace-relative or absolute; preserve the revision/rename/deletion eligibility checks below. |
| `params` schemas, `identity`, `revision` | Separate pinned comparisons into tabs, or retarget an existing review | 0.20; flat string/number/undefined params. These are caller inputs; do not treat them as panel-owned state. |
| `tab.state`, `tab.setTitle`, panel `minWidth` | Restore review selection, label comparisons, keep Explorer review usable | **Adopted** `tab.state` (selection) and `tab.setTitle` (label the reviewed change/range). Layout/tab ID requires 0.19; dynamic titles arrive in 0.20. Panel `minWidth` stays open: the review is a workspace panel, not an Explorer panel. |
| Actions, keybindings, scoped handlers, shortcut badges | Open review and navigate changes/files using configurable shortcuts | **Adopted** in 0.21.3: an `Open jj review` workspace action plus `j`/`k` change and `n`/`p` file navigation, each handler scoped to the mounted review. |
| `requirements.app` | Declare a separate app minimum when adopting client APIs | 0.19; choose app/daemon minimums deliberately instead of unnecessarily requiring a newer daemon for a client-only feature. |
| `AgentChat`, `HtmlFrame`, composer pills, `openScreen` | Optional future agent-assisted review or composer integration | 0.20; no immediate migration needed for the current review interface. |

Opening a live file from review and scoped keyboard shortcuts are now adopted. Parameterized
comparison tabs still need a separate UX decision. `PluginTheme` still contains
only colors, and `client/ui` still exports no parsed-diff renderer: retain JayJay and keep the
font-size and renderer requests open. Opening `paseo/commit-diff` is supported but does not accept
our plugin-supplied parsed jj comparison.

Evidence in the local checkout: `CHANGELOG.md`, `packages/plugin/src/client/{contracts.ts,
workspace-layout.tsx,actions.ts,ui.ts}`, `packages/plugin/src/{contracts.ts,server/lifecycle.ts}`,
`public-docs/plugins/reference.md` (Workspace layout and built-in panel targets),
`packages/server/src/server/{session.ts,workspace-archive-service.ts,plugins/lifecycle/index.ts}`,
and `packages/server/src/utils/worktree.ts` (`adoptPluginWorktree`).

## Paseo 0.18 assessment

The plugin uses the 0.18.2 SDK. Its New workspace picker lets jj-only projects choose Local or
create an isolated workspace from the checkout's parents or a jj bookmark. The plugin passes the
choice through `workspace.create.before`. Paseo's worktree manager callbacks cover
creation, removal, and restoration. Adoption still requires a Git worktree sharing the source
repository's Git common directory, with an attached branch on creation. The built-in isolation
and base pickers also depend on Git. A native jj lifecycle would need Paseo to support a
plugin-managed directory and non-Git base selection. See [worktree manager adoption](https://github.com/getpaseo/paseo/blob/v0.18.2/packages/server/src/utils/worktree.ts).

## Paseo 0.16 assessment

The plugin now pins all four direct `@getpaseo/*` development packages to 0.16.1 and requires Paseo
0.16.0 or later on both host and app for subscriptions. It does not use the removed
`agent.turn.after.timeline` field. The SDK also requires workspace metadata in hook snapshots; our
fixtures include it, and tests verify that creation hooks preserve caller-supplied metadata.

### Adopted: live bookmark-operation status

`defineSubscription`, `server.handle`, and `useSubscription` replace the 600 ms operation-status
poll. Each subscriber receives the current snapshot, subsequent queued/running/terminal updates, and
then a closed stream. Late subscribers and reconnects receive the latest state, including a finished
result. Subscriptions are scoped to the originating workspace. Detaching a listener or losing its
connection does not cancel the daemon job. A plugin restart still discards jobs and their in-memory
status.

Bookmark lists and history retain their existing periodic refresh, and review comparisons remain
pinned until explicitly refreshed. No filesystem watcher or automatic diff replacement is added.

### Useful follow-ups

| Capability                                  | Possible jj feature                                                | Scope and constraints                                                                                                                                                                                                                                            |
| ------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plugin subscriptions                        | Live history/bookmarks and a “new edits available” indicator       | Share a debounced repository watcher across panels; retain pinned review snapshots. Handle jj's shared repository and sibling workspaces, external CLI writes, disconnects, and teardown.                                                                        |
| Workspace row badges                        | Show jj conflicts or the current change ID in the existing sidebar | `addWorkspaceRowBadgeItem` is enough; avoid replacing the whole sidebar. Share observations instead of starting a polling process per row.                                                                                                                       |
| New workspace items plus metadata           | Choose a jj change as the base of an isolated workspace            | `useNewWorkspace().setMetadata` can pass a namespaced selection to `workspace.create.before`; validate and resolve it there. `setBaseRef` still describes Git branches, and projects that cannot create Git worktrees remain limited to Local in Paseo's picker. |
| Composer controls and draft/attachment APIs | Add selected jj review context to an agent's draft                 | Make attachment creation explicit; include the pinned revision and selected repository so the agent gets the reviewed change. Decide the UX and payload before implementation.                                                                                   |
| Durable workspace/agent metadata            | Remember jj associations across daemon restarts                    | Namespace keys with `jj-companion`; metadata can describe a workspace but must not replace the on-disk ownership marker and cleanup checks.                                                                                                                      |

The smallest next UI feature is a workspace badge. A jj base picker is more involved but would
address the current Git-only base selection. Custom sidebar views, binary payloads, and background
agent task counts have no immediate benefit for the current review interface.

### Remaining API gaps and lifecycle behavior

`PluginTheme` still exposes only colors, plugin navigation has no normal-file opening action, and
`client/ui` has no parsed-diff renderer. The earlier wishlist remains relevant. The
`worktree.create.before` hook still only edits Git worktree creation; it cannot replace our
`workspace.create.before` integration. Archive Undo does not restore files deleted by our cleanup;
there is no new plugin archive-veto/undo hook to adopt in 0.16.

This assessment uses the local release source: `CHANGELOG.md`,
`packages/plugin/src/{rpc.ts,contracts.ts,client/contracts.ts,client/new-workspace.tsx,server/lifecycle.ts}`,
and `public-docs/plugins/{reference.md,hooks.md}` inside the ignored `paseo/` checkout.

## Summary

| Request                                       | Smallest useful Paseo extension                                                     | Assessment                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Open the working-copy file from a diff        | Workspace layout `paseo/file` target                                                | Available since 0.19; see 0.20 assessment above                               |
| Respect the configured monospace size         | Explicit typography CSS variables, or typed appearance values in the SDK            | Small, focused API addition                                                 |
| Use Paseo's diff renderer inside jj Companion | A host-rendered component accepting plugin-supplied parsed diff data                | Moderate SDK integration; no fundamental renderer rewrite appears necessary |
| Match JayJay's context expansion experience   | A context-data contract and gap-expansion controls, or an external Show all control | Additional work; not provided just by exporting the renderer                |

The promising renderer extension is **a presentation component supplied by Paseo**. Opening an
arbitrary Git commit diff tab is a different feature and would not replace our embedded viewer or
our jj comparison semantics.

## 1. Open a working-copy file in a normal Paseo tab

Available since 0.19 through the workspace layout API; the proposal below records the original
request and still-relevant jj eligibility checks.

Desired behavior: an icon beside the diff's context controls opens the current file in Paseo's
ordinary file viewer/editor, preserving the jj Companion tab.

The 0.16.1 SDK's navigation exposes workspace, agent, terminal, project, and Electron browser
navigation across its client capabilities. It has no normal-file opening action. Internally, Paseo
already has normal file-tab targets and workspace navigation; the missing part is the public plugin
capability.

A possible API, **not available today**, is:

```ts
navigation.openFile({
  workspaceId,
  path,
});
```

The rendering host should be the default; an explicit host could be supported in the same way as the
other navigation actions. Paseo should resolve the workspace, normalize the path, open or focus its
normal file tab, and retain jj Companion. A plugin should not reproduce tab-store logic or depend on
the legacy `?open=` route.

jj Companion would own the jj-specific visibility check:

- Offer the action when a comparison side represents the current working copy: for example, the
  default `fork_point(trunk()|@)` → `@`, selecting `@`, or a linear range ending at `@`.
- Do not treat the first displayed row or a named bookmark as proof that a revision is `@`.
  Historical comparisons should not accidentally open a live file as though it were their source.
- Account for the selected root/nested repository. Use the path on the working-copy side for
  renames; hide the action when that side has no file, including a deletion from the working copy.
- Recheck eligibility when opening after the working copy has moved to another change. The normal
  file tab shows live disk contents, which may be newer than the pinned review.

Acceptance checks: root and nested repositories, spaces/quotes in filenames, additions, deletions,
renames, historical changes, a range ending at `@`, and an agent moving `@` while review stays open.
An older host without the capability should simply have no button.

## 2. Read the configured monospace font size

The font family currently works through `--fontFamily-mono`, with `data-pmono` protecting code from
Paseo's global interface-font rule. The size does not: JayJay falls back to 12px code and 11px
gutters because we do not supply `--jj-diff-font-size`.

Paseo applies `codeFontSize` to `theme.fontSize.code`, independently of the interface size, and
derives its diff line height from it. The public `PluginTheme` currently forwards only colors. The
Unistyles 3.2.4 CSS serializer examined during this investigation emits string theme values, but not
numeric values. A hypothetical `--fontSize-code` reference would therefore not solve this with the
inspected host; it would just keep using a fallback.

Two reasonable extensions:

1. **Smallest web-only change:** deliberately publish documented CSS variables for code font size
   and line height, with units, updated alongside appearance settings. Names such as
   `--paseo-code-font-size` would be new API, not existing variables.
2. **More general SDK change:** expose resolved UI/monospace families, sizes, and relevant line
   heights through typed appearance data. Values should update when preferences or themes change.

Either would let us set JayJay's existing font-size variable without private settings access,
storage scraping, or DOM measurement. Code and gutters should scale together while the toolbar
continues to use interface typography. A future native diff component could consume these values
inside Paseo automatically, but typography exposure would still benefit other plugin content.

Acceptance checks: a size other than 12px, live preference changes, theme switching, changing the
interface size independently, both diff layouts, and wrapped-line alignment.

## 3. Reuse Paseo's diff renderer

### The existing seam

Paseo's internal `DiffDocument` already accepts parsed files as props. Its input includes hunks,
line contents, optional syntax tokens, counts, paths/old paths, and binary/size notices. Git commit
discovery and file-diff fetching happen elsewhere, in `useCommitDiffFiles` and the panel layer.

This is a real separation between **obtaining a comparison** and **displaying one**. The renderer
does not require a Git commit SHA just to draw plugin-supplied hunks. The existing split/unified
layout, wrapping, viewport rendering, selection/copying, and theme handling could be reused.

There are still host dependencies: Unistyles, translations, toast/context-menu services, review
overlays, file-header actions, and a workspace diff cache. The web implementation paints on canvas;
the native implementation uses Skia. These are good reasons to keep the implementation inside Paseo,
exposed through its host component mechanism, rather than copy it into our bundle or publish a
standalone renderer package as a prerequisite.

### Proposed minimum extension

Expose a read-only component from `@getpaseo/plugin/client/ui` that accepts a stable, readonly
parsed-diff model. Conceptually, **not an existing API**:

```tsx
<DiffView files={parsedFiles} layout="split" wrapLines />
```

For the first experiment, jj Companion could pass just the selected file. Paseo's wrapper would use
the user's current fonts, sizes, and syntax palette and satisfy the internal provider/cache
requirements. The plugin would retain its change graph, file list, repository picker, and jj
commands. File-header controls should be optional or configurable so the two layers do not duplicate
toolbars.

The smallest read-only wrapper could adapt to the current internal commit display mode. The public
interface should describe read-only presentation rather than require a plugin to pretend its data
came from a Git commit. A neutral internal mode becomes useful if file actions or more custom
headers are added later.

This needs SDK declarations, a host-runtime export/wrapper, a supported data contract, and tests
inside a real plugin panel. It is more than a one-line export, but the inspected architecture does
not suggest a large renderer rewrite. This assessment comes from source inspection, not a working
integration prototype or an effort estimate validated with Paseo maintainers.

### What jj Companion would still own

- Resolve jj revsets and nested repositories; snapshot and pin comparisons.
- Preserve `jj diff -r` merged-parent semantics for single merge changes and selected ranges.
- Convert `jj diff --git` output to the public hunk model instead of JayJay's aligned rows.
- Supply optional highlighted tokens, or use a separately documented host highlighting facility.
  `DiffDocument` consumes tokens; exposing it alone does not add arbitrary-input highlighting.
- Keep live-file actions separate from historical source paths.

Our comparison backend remains useful whichever renderer we use. Colocation alone is insufficient:
opening a Git commit tab does not express every jj range, merge baseline, or non-colocated repo.

### Context expansion is a separate requirement

The inspected `collapseState` collapses **whole files**, not unchanged regions inside a file.
`DiffDocumentProps` does not provide a missing-context loader or a Show all control for hunk gaps.
It can display the supplied hunks; exporting it does not recover source lines absent from them.

For our current needs, an external **Show all** control could replace short-context hunks with a
complete-context patch from the same pinned comparison. That could make a first prototype useful
without adding native gap expansion. Proper click-to-expand gaps would need a data/interaction
contract and renderer controls. Keep that follow-up separate from the initial wrapper.

### Decision

Keep JayJay today. If revisiting upstream work, request the read-only parsed-data component first,
then test it on one file before migrating. Check side-specific selection/copying, wrapping, theme
and font updates, Show all, long files, renames, binaries, and refresh during agent rewrites.

If Paseo exposes this seam, replacing our renderer looks achievable with an adapter. If the only
offer is Git-SHA navigation, or reuse requires extracting/repackaging the entire canvas/Skia
implementation ourselves, retain JayJay. There is no need to turn this into a new renderer project.

## Evidence and follow-up

Local source inspection used SDK 0.15.0 and the Paseo reference checkout at
`3ed57e9dd72df4927b08f16859eaf8d4d2d70ac2`. SDK file-navigation availability was additionally
checked against upstream `main` on November 11. Recheck APIs and rendering behavior before
implementation.

- [Plugin navigation contract](https://github.com/getpaseo/paseo/blob/3ed57e9dd72df4927b08f16859eaf8d4d2d70ac2/packages/plugin/src/client/contracts.ts)
- [Host navigation adapter](https://github.com/getpaseo/paseo/blob/3ed57e9dd72df4927b08f16859eaf8d4d2d70ac2/packages/app/src/plugins/host-navigation-model.ts)
- [Public plugin theme mapping](https://github.com/getpaseo/paseo/blob/3ed57e9dd72df4927b08f16859eaf8d4d2d70ac2/packages/app/src/plugins/theme.ts)
- [Appearance application](https://github.com/getpaseo/paseo/blob/3ed57e9dd72df4927b08f16859eaf8d4d2d70ac2/packages/app/src/appearance/apply.ts)
- [Unistyles CSS serialization](https://unpkg.com/react-native-unistyles@3.2.4/src/web/css/state.ts)
- [DiffDocument wrapper](https://github.com/getpaseo/paseo/blob/3ed57e9dd72df4927b08f16859eaf8d4d2d70ac2/packages/app/src/git/diff-document/index.tsx)
- [DiffDocument props](https://github.com/getpaseo/paseo/blob/3ed57e9dd72df4927b08f16859eaf8d4d2d70ac2/packages/app/src/git/diff-document/types.ts)
- [Web surface](https://github.com/getpaseo/paseo/blob/3ed57e9dd72df4927b08f16859eaf8d4d2d70ac2/packages/app/src/git/diff-document/surface.web.tsx)
- [Workspace cache/provider](https://github.com/getpaseo/paseo/blob/3ed57e9dd72df4927b08f16859eaf8d4d2d70ac2/packages/app/src/git/diff-document/workspace-cache.tsx)
- [Commit diff data fetching](https://github.com/getpaseo/paseo/blob/3ed57e9dd72df4927b08f16859eaf8d4d2d70ac2/packages/app/src/git/use-diff-files.ts)
- [Existing renderer comparison](research/diff-viewer-options.md)

Track implementation status here when any item becomes available upstream.
