import type { Thread } from "../../shared/domain.ts"

export const slugifyBranch = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/\/{2,}/g, "/")
    .split("/")
    .map((segment) => segment.replace(/^[-.]+|[-.]+$/g, "").replace(/\.lock$/, ""))
    .filter((segment) => segment !== "")
    .join("/")
    .slice(0, 80)

type Named = Pick<Thread, "id" | "title">

export const placeholderBranch = ({ id, title }: Named) =>
  `hinacode/${slugifyBranch(title) || `thread-${id.slice(0, 5)}`}`

export const isPlaceholderBranch = (branch: string, thread: Named) => {
  const placeholder = placeholderBranch(thread)
  return branch === placeholder || (branch.startsWith(`${placeholder}-`) && /-[0-9a-f]{5}$/.test(branch))
}
