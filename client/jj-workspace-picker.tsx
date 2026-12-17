import { useNewWorkspace, useRpc } from "@getpaseo/plugin/client";
import { Combobox } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import {
  bookmarkBaseSchema,
  jjWorkspaceOptionsRpc,
  nonColocatedWorkspaceKey,
  type WorkspaceBookmarkBase,
} from "../shared/workspaces.js";

const local = { id: "local", label: "Local", description: "Use the current checkout", base: null };
const chooseBase = { id: "choose-base", label: "Choose a workspace base" };

function bookmarkOption(base: WorkspaceBookmarkBase) {
  const name = base.remote === null ? base.name : `${base.name}@${base.remote}`;
  return { id: JSON.stringify([base.name, base.remote]), label: `New from ${name}`, base };
}

export function JjWorkspacePicker() {
  const { host, project, metadata, setMetadata } = useNewWorkspace();
  const getOptions = useRpc(jjWorkspaceOptionsRpc);
  const { data: options } = useQuery({
    queryKey: ["jj-workspace-options", host.id, project?.id],
    queryFn: project ? () => getOptions({ projectId: project.id }) : undefined,
    enabled: project !== null,
    retry: false,
  });
  if (!options) return null;

  const savedBase = metadata[nonColocatedWorkspaceKey];
  const base = bookmarkBaseSchema.safeParse(savedBase).data;
  const selection = base ? bookmarkOption(base) : savedBase === undefined ? local : chooseBase;
  return (
    <Combobox
      title="jj workspace"
      icon="GitBranch"
      value={selection}
      search={async ({ query }) => {
        const filter = query.trim().toLowerCase();
        return [local, ...options.bookmarks.map(bookmarkOption)].filter(({ label }) =>
          label.toLowerCase().includes(filter),
        );
      }}
      onSelect={({ item }) => setMetadata({ [nonColocatedWorkspaceKey]: item.base })}
    />
  );
}
