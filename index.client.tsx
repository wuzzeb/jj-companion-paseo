import type { PluginClientContext } from "@getpaseo/plugin/client";
import { JjWorkspacePicker } from "./client/jj-workspace-picker.js";
import {
  ComparisonPanel,
  comparisonPanelId,
  comparisonPanelIdentity,
  comparisonPanelParams,
  ReviewPanel,
} from "./client/review-panel.js";

export default function contribute(client: PluginClientContext) {
  client.addNewWorkspaceItem({ id: "jj-workspace", Component: JjWorkspacePicker });
  client.addWorkspacePanel({
    id: "review",
    title: "jj companion",
    icon: "GitCompareArrows",
    locations: ["workspace"],
    Component: ReviewPanel,
  });
  client.addWorkspacePanel({
    id: comparisonPanelId,
    title: "jj comparison",
    icon: "GitCompareArrows",
    params: comparisonPanelParams,
    identity: comparisonPanelIdentity,
    Component: ComparisonPanel,
  });
  client.addAction({
    id: "review.open",
    title: "Open jj review",
    icon: "GitCompareArrows",
    context: "workspace",
    run: ({ openPanel }) => openPanel("review", { location: "workspace" }),
  });
  client.addCommandCenterItem({
    id: "open-review",
    action: "review.open",
    keywords: ["jj", "jujutsu", "diff", "review"],
  });
  client.addKeybinding({ action: "review.open", combo: "Mod+Shift+9" });
  // Scoped navigation actions have no run: they act only while the review pane is focused.
  client.addAction({ id: "review.change.next", title: "Next change", context: "workspace" });
  client.addAction({ id: "review.change.prev", title: "Previous change", context: "workspace" });
  client.addAction({ id: "review.file.next", title: "Next file", context: "workspace" });
  client.addAction({ id: "review.file.prev", title: "Previous file", context: "workspace" });
  client.addKeybinding({
    action: "review.change.next",
    combo: "J",
    when: { scope: "review-changes" },
  });
  client.addKeybinding({
    action: "review.change.prev",
    combo: "K",
    when: { scope: "review-changes" },
  });
  client.addKeybinding({
    action: "review.file.next",
    combo: "N",
    when: { scope: "review-files" },
  });
  client.addKeybinding({
    action: "review.file.prev",
    combo: "P",
    when: { scope: "review-files" },
  });
  return () => {};
}
