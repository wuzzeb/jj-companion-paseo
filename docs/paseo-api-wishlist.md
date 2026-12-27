# Paseo plugin API wishlist

**Reviewed through Paseo 0.22.4.**

Keep this page focused on the most recently reviewed version. At each Paseo upgrade, update the
version above, recheck the requests, and remove adopted features and obsolete details. Move newly
available APIs to the second section if we still want to use them. Leave the history in jj.

## What we still need from Paseo

### Code font size and line height

Expose the user's code font size and line height through `PluginTheme` or documented CSS variables
that update when preferences change. The theme currently exposes colors only. JayJay falls back to
12px code and 11px line numbers. Both should scale together, independently of the review toolbar.

### An embedded diff viewer for plugin data

Expose a read-only component in `@getpaseo/plugin/client/ui` that accepts parsed hunks, file paths,
optional syntax tokens, and binary or size notices. The built-in `paseo/commit-diff` panel cannot
display a plugin-supplied jj comparison. jj Companion needs to control revision selection, merge
baselines, and pinned snapshots even in repositories without Git.

Keep JayJay until we can try the component on one file and verify split and unified layouts,
wrapping, side-specific copying, and theme changes.

### Expand unchanged lines between hunks

Let the viewer request missing lines from the plugin when a user expands a gap. Fetch those lines
from the same pinned comparison so edits during review cannot change the result. A **Show all**
button that reloads the full patch would be enough for an initial integration.

### Workspace creation and restore without a Git branch

Let plugins supply base choices and manage creation, removal, and restoration for directories
without an attached Git branch. Paseo's worktree manager requires a shared Git repository and an
attached branch on creation. That excludes jj-only repositories and detached jj workspaces.

Our archive warning gives users a chance to back up ignored files. Restoring a workspace in Paseo
cannot recreate files deleted by `jj workspace remove`. A restore workflow would need a way to
retain the directory until deletion is final.

## Available Paseo features we could use

- **Sidebar review button.** Use `addSidebarFooterIcon` and `SidebarFooterIcon` to open jj review.
  The button can show a badge when a bookmark operation fails.
- **Workspace labels.** Use `addWorkspaceRowBadgeItem` and `WorkspaceRowBadge` to show the current
  change ID or a conflict warning beside a workspace. Share repository updates across rows to
  avoid polling once per workspace.
- **Live repository updates.** Extend subscriptions beyond bookmark operations to refresh history
  and bookmark lists. Flag new edits while keeping the displayed comparison pinned.
- **Review context in agent drafts.** Use the composer and attachment APIs to let users send
  selected lines with the repository path and pinned revision.
