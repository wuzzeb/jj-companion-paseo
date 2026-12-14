import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const nonColocatedWorkspaceKey = "jj-companion.nonColocatedWorkspace";

export const bookmarkBaseSchema = z
  .object({ name: z.string().min(1), remote: z.string().nullable() })
  .readonly();
export type WorkspaceBookmarkBase = z.infer<typeof bookmarkBaseSchema>;

export const jjWorkspaceOptionsRpc = defineRpc({
  name: "workspaces.options",
  input: z.object({ projectId: z.string().min(1) }),
  output: z
    .object({
      kind: z.literal("non-colocated"),
      bookmarks: z.array(bookmarkBaseSchema).readonly(),
    })
    .readonly()
    .nullable(),
});
