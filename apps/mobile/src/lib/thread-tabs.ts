import type { IconName } from "@/components/icon"
import { copy } from "@/lib/copy"

export type ThreadTab = "chat" | "threads" | "files" | "prs" | "artifacts" | "context" | "terminal"

export const threadTabs: readonly { value: ThreadTab; label: string; icon: IconName }[] = [
  { value: "chat", label: copy("mobile_thread_tab_chat"), icon: "Chat" },
  { value: "threads", label: copy("mobile_home_tab_threads"), icon: "Flow" },
  { value: "files", label: copy("mobile_thread_tab_files"), icon: "Folder" },
  { value: "prs", label: copy("mobile_thread_tab_prs"), icon: "RiGitPullRequestLine" },
  { value: "artifacts", label: copy("mobile_thread_tab_artifacts"), icon: "Layout" },
  { value: "context", label: copy("panel_tab_context"), icon: "Book" },
  { value: "terminal", label: copy("mobile_thread_tab_terminal"), icon: "Terminal" },
]

const projectBar: readonly ThreadTab[] = ["chat", "threads", "context"]
const threadBar: readonly ThreadTab[] = ["chat", "files", "prs", "artifacts"]

export const barTabs = (inProject: boolean) =>
  threadTabs.filter(({ value }) => (inProject ? projectBar : threadBar).includes(value))

export const threadTabOf = (value: string | undefined, inProject: boolean): ThreadTab =>
  [...barTabs(inProject).map((tab) => tab.value), "terminal" as const].find((tab) => tab === value) ?? "chat"
