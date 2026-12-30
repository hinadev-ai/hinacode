import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { RiGitPullRequestLine } from "react-icons/ri"
import { type ComponentType, lazy } from "react"
import type { ExperimentalSettings, Project, Thread } from "../../../shared/domain.ts"
import type { CommandId } from "../../keybindings/commands.ts"
import { useThreadEnvironment } from "../../lib/environments.ts"
import { projectsAtom } from "../../lib/rpc.ts"
import { useSettings } from "../../lib/settings.ts"
import { m } from "../../paraglide/messages.js"
import type { SidePanelViewId } from "../../stores/ui.ts"
import { useRunningSubagentCount } from "../ThreadAgents.tsx"
import { ArtifactsHeader, ArtifactsView } from "./ArtifactsView.tsx"
import { BotContextView } from "./BotContextView.tsx"
import { BotView } from "./BotView.tsx"
import { BrowserTabStrip } from "./BrowserTabStrip.tsx"
import { useUnseenDeviceActivityLabel } from "../../stores/deviceActivity.ts"
import { DeviceTabStrip } from "./devices/DeviceTabStrip.tsx"
import { DetailsView } from "./DetailsView.tsx"
import { SidechatHeader, SidechatView } from "./SidechatView.tsx"
import { AgentsView, PullRequestsView } from "./SimpleViews.tsx"
import { PullRequestsHeader, useLinkedPullRequestsLabel } from "../ThreadPullRequests.tsx"
import {
  BookIcon,
  BranchIcon,
  ChatsIcon,
  ComputerIcon,
  FileDiffIcon,
  FilesIcon,
  GlobeIcon,
  type IconComponent,
  InfoIcon,
  LayoutIcon,
  PhoneIcon,
  RobotIcon,
  StackIcon,
} from "@hinacode/icons"

const FilesView = lazy(() => import("./FilesView.tsx").then((module) => ({ default: module.FilesView })))
const ChangesView = lazy(() => import("./ChangesView.tsx").then((module) => ({ default: module.ChangesView })))
const GitGraphView = lazy(() => import("../GitGraphView.tsx").then((module) => ({ default: module.GitGraphView })))
const TinyVmView = lazy(() => import("./TinyVmView.tsx").then((module) => ({ default: module.TinyVmView })))
const BrowserView = lazy(() => import("./BrowserView.tsx").then((module) => ({ default: module.BrowserView })))
const DevicesView = lazy(() => import("./devices/DevicesView.tsx").then((module) => ({ default: module.DevicesView })))

export interface SidePanelView {
  readonly id: SidePanelViewId
  readonly icon: IconComponent
  readonly title: () => string
  readonly commandId: CommandId
  readonly component: ComponentType<{ thread: Thread }>
  readonly header?: ComponentType<{ thread: Thread }>
  readonly badge?: (threadId: string) => number
  readonly dot?: (threadId: string) => string | null
  readonly experiment?: keyof ExperimentalSettings
  readonly visible?: (project: Project) => boolean
}

const isBot = (project: Project) => project.kind === "bot"
const isNotBot = (project: Project) => project.kind !== "bot"

export const sidePanelViews: ReadonlyArray<SidePanelView> = [
  {
    id: "bot",
    icon: StackIcon,
    title: m.panel_tab_bot,
    commandId: "view.bot",
    component: BotView,
    visible: isBot,
  },
  {
    id: "context",
    icon: BookIcon,
    title: m.panel_tab_context,
    commandId: "view.context",
    component: BotContextView,
    visible: isBot,
  },
  {
    id: "details",
    icon: InfoIcon,
    title: m.panel_tab_details,
    commandId: "view.details",
    component: DetailsView,
    visible: isNotBot,
  },
  {
    id: "files",
    icon: FilesIcon,
    title: m.panel_tab_files,
    commandId: "view.files",
    component: FilesView,
    visible: isNotBot,
  },
  {
    id: "changes",
    icon: FileDiffIcon,
    title: m.panel_changes,
    commandId: "view.changes",
    component: ChangesView,
    visible: isNotBot,
  },
  {
    id: "git",
    icon: BranchIcon,
    title: m.panel_tab_git,
    commandId: "view.git",
    component: GitGraphView,
    visible: isNotBot,
  },
  {
    id: "pullRequests",
    icon: RiGitPullRequestLine,
    title: m.panel_tab_source_control,
    commandId: "view.pullRequests",
    component: PullRequestsView,
    header: PullRequestsHeader,
    dot: useLinkedPullRequestsLabel,
    visible: isNotBot,
  },
  {
    id: "agents",
    icon: RobotIcon,
    title: m.panel_tab_agents,
    commandId: "view.agents",
    component: AgentsView,
    badge: useRunningSubagentCount,
  },
  {
    id: "sidechat",
    icon: ChatsIcon,
    title: m.panel_tab_sidechat,
    commandId: "view.sidechat",
    component: SidechatView,
    header: SidechatHeader,
    visible: isNotBot,
  },
  {
    id: "browser",
    icon: GlobeIcon,
    title: m.panel_tab_browser,
    commandId: "view.browser",
    component: BrowserView,
    header: BrowserTabStrip,
  },
  {
    id: "artifacts",
    icon: LayoutIcon,
    title: m.panel_tab_artifacts,
    commandId: "view.artifacts",
    component: ArtifactsView,
    header: ArtifactsHeader,
  },
  {
    id: "tinyVm",
    icon: ComputerIcon,
    title: m.panel_tab_tiny_vm,
    commandId: "view.tinyVm",
    component: TinyVmView,
    experiment: "tinyVm",
  },
  {
    id: "devices",
    icon: PhoneIcon,
    title: m.panel_tab_devices,
    commandId: "view.devices",
    component: DevicesView,
    header: DeviceTabStrip,
    dot: useUnseenDeviceActivityLabel,
    experiment: "devices",
  },
]

export const useThreadViews = (thread: Thread | undefined): ReadonlyArray<SidePanelView> => {
  const { experimental } = useSettings(useThreadEnvironment(thread?.id))
  const project = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => []).find(
    (candidate) => candidate.id === thread?.projectId,
  )
  if (thread === undefined) return []
  return sidePanelViews.filter(
    (view) =>
      (view.experiment === undefined || experimental[view.experiment]) &&
      (view.visible === undefined || (project !== undefined && view.visible(project))),
  )
}

export const viewById = (views: ReadonlyArray<SidePanelView>, id: SidePanelViewId) =>
  views.find((view) => view.id === id) ?? views[0]!
