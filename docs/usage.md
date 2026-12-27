# jj Companion user guide

See the [README](../README.md) for features, requirements, and installation.

- [Reviewing changes](#reviewing-changes)
- [Bookmarks and remotes](#bookmarks-and-remotes)
- [Workspace creation](#workspace-creation)
- [Setup, teardown, and cleanup](#setup-teardown-and-cleanup)
- [Codex sandbox support](#codex-sandbox-support)
- [Local installation](#local-installation)
- [Development notes](#development-notes)

All commands and paths refer to the machine running the Paseo daemon.

## Reviewing changes

**Open jj review** in Paseo's Command Center opens a **jj companion** workspace tab on desktop/web.
The change graph is on the left, changed files in the middle, and the diff on the right. The review
interface is web-only; a native mobile diff viewer is not included.

Click a change to immediately review it. Its full description, author, timestamp, and IDs appear
above the code, from the same pinned snapshot as the diff. Shift-click another change to immediately
review an inclusive linear range; a normal click returns to a single change. Ranges cannot cross
branches or merges. Individual merge changes use jj's merged-parent baseline. **Diff**, beside
**Tug** and **Push** in the branch row, returns to `fork_point(trunk()|@)` → `@`. The active
comparison appears above the diff; a single change shows its description and metadata there instead.

Use **Open comparison in new tab** in the comparison header to keep a selected change or range open
while you browse other changes. The separate tab keeps the exact commits and its own file selection
and layout. Opening the same commits from the same repository brings that tab forward.

Press **Ctrl+Shift+9** (**Cmd+Shift+9** on macOS) to open review from a workspace. While the review
pane is focused, **j** and **k** move the selected change and **n** and **p** move the selected
file. These shortcuts are configurable in Settings → Shortcuts.

Branch comparisons use jj's `trunk()` alias, so the default branch does not need to be named `main`.
For a repository with a custom trunk, configure the alias in jj, for example:

```bash
jj config set --repo 'revset-aliases."trunk()"' 'develop@origin'
```

The **Changes** heading contains the repository selector when needed and a small refresh icon. There
is no separate top toolbar; hover an icon control to see its action.

If the jj root has immediate child directories containing their own `.jj` directory, a repository
selector appears beside **Changes**. It lists the root first, followed by child repositories by
name, including ignored checkouts and separately created jj workspaces. Discovery goes one level
deep and skips directory symlinks. The graph, bookmarks, Fetch, Push, files, and diff all follow
this selection. Switching repositories returns to its branch comparison and resets the history
depth. Refresh rescans the available repositories.

The graph shows descriptions, bookmarks, working-copy and workspace labels, and conflicts. History
keeps each branch's stack together, with the current workspace's stack first, using jj's graph
ordering. Children appear before their parents, including at forks and merges. It initially shows
200 revisions across all branches; **Load older changes** expands it up to 1,000 revisions. Graph
connections outside the loaded rows end in faded stubs. The review tab remembers its repository,
comparison, selected file, and history depth across app reloads using Paseo's persisted tab state.

Drag the dividers between Changes, Files, and the diff to resize the two left columns. Widths are
saved with the review tab across reloads and constrained to leave room for the diff. Closing the tab
and opening a new one uses the defaults. Double-click a divider to restore its responsive default
width. Focus a divider and use Left/Right to adjust by 10 pixels (Shift for 50), or Home/End for its
minimum/maximum width.

History and bookmarks refresh every 10 seconds while the app is active. These reads do not snapshot
files or modify jj's operation log, and do not change the pinned diff or description. Click a row
again or use **Refresh** to reopen a comparison against current revisions. Unambiguous rewrites are
followed when resolving selected changes. Git-only repositories and ordinary directories show an
empty state.

Click a collapsed context row or the expand-context icon in the file header to reveal the complete
file; the same icon collapses unchanged regions again. Use the adjacent inline/side-by-side icon to
toggle the diff layout; the choice is saved with the review tab. Mouse selections copy code without
line numbers, and stay within one column in side-by-side mode. Code uses Paseo's configured
monospace/terminal font, including live preference changes; interface labels keep the interface
font.

**View full file** (the file icon beside the diff controls) opens the current working-copy file in a
Paseo pane beside review. It is available when the comparison ends at the working-copy change and
the file still exists. Historical comparisons and deletions have no file button. The viewer shows
live disk contents, which may be newer than the pinned diff. If another tool moves the working copy
to a different change, refresh review before opening the file.

Use the tree/list icon above the changed files to switch between full paths and a collapsible
directory tree. The choice is saved with the review tab. Tree folders start expanded; file status,
selection, and rename tooltips are available in both views.

Opening a comparison or pressing **Refresh** snapshots edits and pins the jj operation and the
comparison's concrete commit IDs. Browsing files and revealing context keep that snapshot, so agent
changes appear only after Refresh. Syntax highlighting uses Paseo's language parsers and follows its
configured syntax colors live. Unsupported languages and files over the highlighter's 768 KiB source
budget per side use plain text. Word highlighting is not included. Binary files and
path/permission-only changes show notices. Comments and review marks are not included. Files are
limited to 20,000 diff lines and jj's 16 MiB output limit; revsets may select up to 1,000 changes.

## Bookmarks and remotes

The change-list controls provide **Bookmarks**, **Tug**, **Push**, and **Fetch**. Bookmark creation
and Tug target the workspace’s edited change (`@`), independently of the selected graph row. If `@`
is empty and has one parent, creation and Tug use that parent (`@-`); an empty merge stays at `@`.
Actions snapshot pending files before resolving the tip, so unsnapshotted work is included.

Use **Bookmarks** to create a local bookmark, then **Push** after reviewing it. The branch row’s
**Tug** advances the nearest bookmarked ancestor to the workspace tip. Automatic discovery excludes
immutable and trunk bookmarks, so it does not pull `main` forward into a feature branch. The branch
row shows the branch bookmark with Diff, Tug, and Push on the right. If several names qualify,
select the branch bookmark once for Tug and Push; neither action is enabled until a bookmark is
selected. With no branch bookmark, the row offers **Diff** and **Create Bookmark**. The latter opens
a focused name-only dialog, prefilled with the workspace name. Enter or **Create** creates a local
bookmark at the workspace tip; the dialog closes on success and keeps the name on failure. The
larger **Bookmarks** dialog remains available for all other management. No `tug` alias is required.

**Push** publishes the bookmark at its current position; use Tug first to include newer changes. A
first push automatically tracks the new remote bookmark. If a same-named remote bookmark already
exists and is untracked, Push tracks it first. If that imports a different local target or creates a
conflict, the operation stops for review instead of pushing a different target. **Fetch** runs
`jj git fetch`, updating remote and tracked bookmarks without running a rebase. A single remote is
selected automatically; choose one explicitly when the repository has multiple remotes. Fetch,
**Bookmarks**, and the Git remote selector appear together below Changes, above the branch row.

The change graph is for reviewing diffs: bookmark chips are passive labels, and clicking anywhere on
a row, including its bookmarks, opens that change’s diff. Shift-click extends the selection.

**Bookmarks** lists local and remote bookmarks in one dialog. Local rows offer **Tug** to move that
specific bookmark to the current workspace’s tip, even from another stack, and **Push to** the
selected remote. The dialog stays open while actions run and the list refreshes. Untracked remote
rows offer **Track** for that exact bookmark and remote. With multiple remotes, choose the push
destination inside the dialog; tracking always uses the remote named on its row.

Type a name in the field at the bottom to reveal **Create**, or press Enter. Creation is local at
the current workspace’s tip and keeps the entered name if it fails. Conflicted bookmarks, renaming,
deletion, untracking, and moving to arbitrary revisions are left to the jj CLI.

Bookmark operations are serialized across this plugin’s workspaces sharing the same jj repository.
Stale bookmark positions and workspace changes produce an error and refresh the view. Push and Fetch
run as daemon-side jobs with live status streamed through Paseo subscriptions, allowing up to three
minutes for network commands. Reconnecting resumes status updates for the same job; a plugin restart
discards job status, so refresh history if an operation becomes unavailable. Closing the panel does
not cancel a job; reloading or disabling the plugin cancels pending work. Normal jj push checks
remain enabled, including description, conflict, and remote-update checks.

## Workspace creation

Select a non-colocated jj project on Paseo's **New workspace** screen and use **jj workspace**.
Choose **Local** to use the existing checkout, or **New from main** (or another local or remote jj
bookmark) to start an isolated workspace at that bookmark. The picker lists bookmarks with a single
target. New workspaces from this picker have no `.git` entry.

For a colocated jj project, use Paseo's built-in **Local** and **New worktree** controls. **Local**
opens the selected directory. **New worktree** creates a jj workspace at the selected Git base.
Colocation follows jj's `git.colocate` setting. Use **Open jj review** to review changes in either
layout. Paseo's built-in Git Changes panel needs a Git checkout.

Each workspace lives at:

```text
~/projects/paseo-workspaces/<projectname>-<adjective>-<animal>
```

For example, `myproject-quiet-otter`. The jj workspace name and Paseo sidebar title are both
`quiet-otter`; the project prefix is kept only in the directory name. The plugin sets an explicit
title in place of any requested task title, so Paseo's task auto-naming keeps the short jj name.
Names are generated independently of Paseo's workspace ID, with retries on collisions. The source
Paseo project membership and any working subdirectory are preserved. Existing workspaces keep their
names and can still be archived normally.

New jj workspaces without a base share the source workspace's parent revision(s), just like plain
`jj workspace add`. **Local** uses the existing working copy, including its uncommitted changes, and
skips the plugin's setup commands.

In Paseo's Worktree mode, the base picker lists Git branches for colocated projects. The plugin
resolves the selected `refName` (or CLI `baseBranch`) to a commit in the backing Git store and
passes it to `jj workspace add -r`. Qualified refs distinguish local and remote branches; a bare
`main` prefers local main, then origin/main. Remote refs use their locally cached state; the plugin
does not fetch. A missing base fails creation instead of falling back to another revision.

The CLI can request the same workspace creation hook from a non-colocated checkout with
`paseo workspace create --isolation worktree --path .`. CLI requests use jj's colocation defaults.

Selecting a base creates a new jj workspace on that commit and leaves existing Git branches and jj
bookmarks in place. The built-in base picker is limited to Git refs. The plugin picker uses jj
bookmarks. Git branch and pull request checkout requests remain unsupported.

## Setup, teardown, and cleanup

The plugin creates the jj workspace in `workspace.create.before`, runs setup, then hands the
resulting directory to Paseo. Paseo 0.17's worktree manager API requires an attached Git branch in a
worktree from the source repository. The directory hook supports jj's non-colocated workspaces and
its normal detached HEAD in colocated workspaces. Use `worktree.setup` to copy local files into a jj
workspace. Paseo runs `.worktreeinclude` copying and its `worktree.create.after` hook only during
its Git worktree creation flow.

Configure repository lifecycle commands in `paseo.json`:

```json
{
  "worktree": {
    "setup": ["node scripts/workspace-setup.mjs"],
    "teardown": "node scripts/workspace-teardown.mjs"
  }
}
```

Both fields accept a command string or an array of commands. The plugin reads `paseo.json` from the
jj workspace root and runs commands sequentially there, even when the selected directory is a
subdirectory. Setup completes before the directory is handed to Paseo, so it can prepare local
configuration before the first agent starts. Commands use non-interactive Bash on Unix and
PowerShell on Windows. Output appears in `paseo plugin logs jj-companion`.

Commands inherit the daemon environment, with these values set by the plugin:

- `PASEO_WORKTREE_PATH`: the new jj workspace root.
- `PASEO_SOURCE_CHECKOUT_PATH`: the source jj checkout used to create the workspace.
- `PASEO_ROOT_PATH`: an alias for `PASEO_SOURCE_CHECKOUT_PATH`.
- `PASEO_BRANCH_NAME`: the jj workspace name, such as `quiet-otter`.

The plugin does not allocate `PASEO_WORKTREE_PORT`. Existing ownership markers without a recorded
source checkout infer it from the shared `.jj/repo` path when running teardown.

If setup fails, creation fails and leaves the marked workspace for inspection and manual cleanup.
The remaining commands are skipped. Teardown runs only after ownership and active-workspace checks
pass, immediately before `jj workspace remove`. If teardown fails, removal stops and the workspace
is retained. Teardown commands should tolerate retries after a partial failure.

Paseo shows a confirmation warning before archiving the last active workspace using a managed
jj directory. Back up ignored files before confirming. Forced archives skip this preview.
Cleanup checks ownership and active workspaces again after archive.

Archiving runs `jj workspace remove` after checking that no other active Paseo workspace uses the
directory, including subdirectories and background workspaces. jj snapshots the working-copy state,
removes the workspace and its Git worktree registration, and deletes the directory. Ignored files
are deleted too; jj does not preserve them in that snapshot. Ownership is recorded in
`.jj/paseo-jj-companion.json`, outside the tracked files. Markers created before the rename,
`.jj/paseo-jj-workspace-plugin.json`, are still recognized. Unmarked workspaces and directories
outside the managed root are retained.

Standalone workspaces without a project are created by Paseo. The jj workspace picker stays
hidden until you select a project.

Background creation uses the same isolation behavior: directory sources stay Local, and worktree
sources create jj workspaces. Background status and caller context are preserved. Cleanup explicitly
includes background workspaces, even when they are hidden from the sidebar.

Archive events are best effort. A missed event or failed removal leaves the directory behind;
failures appear in `paseo plugin logs jj-companion`. There is no automatic retry after a missed
event. If ownership-marker creation fails, the plugin attempts to remove its new jj workspace
immediately. A later Paseo failure can still leave an orphan: the before-hook has no callback for
that failure. Such workspaces require manual cleanup; the plugin does not run an orphan sweep.
Recover removed jj workspace directories through jj before reopening them in Paseo.

Paseo limits hook invocations to 30 seconds in total. The plugin passes the cancellation signal to
jj and lifecycle commands, and caps each command at 25 seconds. Keep setup and teardown within that
total budget. These limits can interrupt creation in a large repository; partially created
workspaces may require manual cleanup.

The workspace-creation hook only runs for explicit creation; opening an existing workspace and bare
`paseo run` do not run that hook. Colocated workspaces expose Git status and diffs, while Git branch
and PR workflows retain the limitations of jj's detached Git HEAD.

## Codex sandbox support

For Codex agents opened in a jj workspace, the `agent.create.before` hook adds the shared `.jj`
directory, the common Git directory, and the exact Git worktree directory to
`sandbox_workspace_write.writable_roots`. Codex protects a `.git` pointer's destination even when
its parent is writable, so the exact worktree directory is necessary. A non-colocated workspace also
receives access to a shared Git store when that store lives outside `.jj`.

Writable-root arrays replace each other in Codex. To preserve configured roots such as pnpm caches,
the hook first reads Codex's effective user/project configuration through a short-lived
`codex app-server` using `config/read`, then unions those roots with per-agent roots and the jj/Git
paths. This starts no thread or model request and edits no configuration files. Other options,
including network access, approval policy, and sandbox mode, are left as configured. Codex must be
on the daemon's PATH. Daemon-wide Paseo provider writable-root defaults are not exposed to this
hook; keep those roots in Codex configuration or per-agent options instead. The merged roots are
saved with the new agent; existing agents need to be recreated to receive them.

## Local installation

Normal plugin operations require jj and Git on the daemon's PATH. Paseo supplies the plugin's Node
runtime, so loading or reloading an installed plugin does not need a separate `node`, `npm`, or
`pnpm` command on PATH. Codex integration additionally invokes `codex`, and configured
setup/teardown scripts need the tools they call.

Installing or updating a managed package requires npm for Paseo's package acquisition, plus Node.js
22.12 or later and pnpm for this plugin's dependency-install commands. Checking for npm package
updates also invokes npm. Git-source installs use Git for acquisition instead of npm and still run
the Node/pnpm setup commands.

For a local checkout, install dependencies first, then register its absolute path:

```bash
pnpm install --frozen-lockfile
paseo plugin install /absolute/path/to/jj-companion-paseo
```

The protocol config parser and syntax highlighter are bundled from these dependencies. All commands
and paths refer to the machine running the Paseo daemon, including when connecting from another
computer.

Reload after editing a local installation, or update an installation managed by Paseo:

```bash
paseo plugin reload jj-companion
paseo plugin update jj-companion
```

## Development notes

For development (Node.js 22.12 or later, plus jj):

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
```

The small JayJay source subset is vendored under `client/vendor/jayjay`, with its Apache-2.0 license
and pinned revision in [NOTICE.md](../client/vendor/jayjay/NOTICE.md). Its styles are embedded in
JavaScript; no worker, WASM build, or nested checkout is needed. `tools/vendor-jayjay.mjs`
regenerates the subset from a separate JayJay jj checkout when updating it. After regeneration, run
`pnpm typecheck` and `pnpm test` as well as formatting: upstream model changes must remain
compatible with the shared diff contract. `client/jayjay-diff.tsx` owns the renderer, CSS, theme
bridge, and split-column selection behavior; the review panel only consumes the file pane.

The ignored `paseo/`, `jayjay/`, and `jjui/` directories are reference checkouts used during
research, not plugin dependencies. Local Codex sandbox preferences belong in your own configuration;
`.codex/config.toml` is ignored. The plugin's Codex hook remains part of the shipped code.

Deferred upstream requests for file-tab navigation, typography settings, and native diff rendering
are tracked in [Paseo API improvements](paseo-api-wishlist.md).
