import { fenceFor } from "../../shared/fence.ts"
import type { LineComment } from "../stores/drafts.ts"

export const lineRange = ({ startLine, endLine }: Pick<LineComment, "startLine" | "endLine">) =>
  startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`

const commentBlock = (comment: LineComment) => {
  const fence = fenceFor(comment.code)
  const removed =
    comment.side !== "LEFT"
      ? ""
      : comment.partlyRemoved
        ? " (lines from before the change, some removed)"
        : " (removed lines, numbered as before the change)"
  return [`${comment.path}:${lineRange(comment)}${removed}`, fence, comment.code, fence, comment.body].join("\n")
}

export const promptWithComments = (text: string, comments: ReadonlyArray<LineComment>) => {
  const typed = text.trim()
  if (comments.length === 0) return typed
  const block = ["Comments on lines of the workspace:", ...comments.map(commentBlock)].join("\n\n")
  return typed === "" ? block : `${typed}\n\n${block}`
}
