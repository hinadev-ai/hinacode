import { Schema } from "effect"

export const SidePanelViewId = Schema.Literals([
  "details",
  "files",
  "changes",
  "git",
  "pullRequests",
  "agents",
  "browser",
  "tinyVm",
  "devices",
  "sidechat",
  "artifacts",
  "bot",
  "context",
])
export type SidePanelViewId = typeof SidePanelViewId.Type

export const isSidePanelViewId = Schema.is(SidePanelViewId)
