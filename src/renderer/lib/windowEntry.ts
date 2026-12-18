import { threadIdOfWindowEntry } from "../../shared/threadWindows.ts"

export type WindowRole =
  | { readonly kind: "main" }
  | { readonly kind: "thread"; readonly threadId: string }
  | { readonly kind: "pullRequest"; readonly entry: string }

export const windowRoleOf = (entry: string | null): WindowRole => {
  if (entry === null) return { kind: "main" }
  const threadId = threadIdOfWindowEntry(entry)
  return threadId === null ? { kind: "pullRequest", entry } : { kind: "thread", threadId }
}

export const windowEntry = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("entry")

export const windowRole = windowRoleOf(windowEntry)
