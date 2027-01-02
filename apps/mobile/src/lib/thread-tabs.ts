import type { IconName } from "@/components/icon"
import { copy } from "@/lib/copy"

export type ThreadTab = "chat" | "threads" | "files" | "prs" | "artifacts" | "terminal"

export const threadTabs: readonly { value: ThreadTab; label: string; icon: IconName }[] = [
  { value: "chat", label: copy("mobile_thread_tab_chat"), icon: "Chat" },
  { value: "threads", label: copy("mobile_home_tab_threads"), icon: "Flow" },
  { value: "files", label: copy("mobile_thread_tab_files"), icon: "Folder" },
  { value: "prs", label: copy("mobile_thread_tab_prs"), icon: "RiGitPullRequestLine" },
  { value: "artifacts", label: copy("mobile_thread_tab_artifacts"), icon: "Layout" },
  { value: "terminal", label: copy("mobile_thread_tab_terminal"), icon: "Terminal" },
]

export const barTabs = (inProject: boolean) =>
  threadTabs.filter(({ value }) => value !== "terminal" && (inProject || value !== "threads"))

export const threadTabOf = (value: string | undefined, inProject: boolean): ThreadTab =>
  threadTabs.find((tab) => tab.value === value && (inProject || value !== "threads"))?.value ?? "chat"
