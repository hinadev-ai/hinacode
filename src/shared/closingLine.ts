import type { MessagePart } from "./domain.ts"
import { plainText, shortenText } from "./documentOutline.ts"

const CLOSING_LINE_LENGTH = 200
const FENCED =
  /^[ \t]*(?:>[ \t]*|(?:[-*+](?:[ \t]+\[[ xX]\])?|\d+[.)])[ \t]+)*(`{3,}(?![^\n]*`)|~{3,})[^\n]*$[\s\S]*?(?:\n[ \t>]*\1[`~]*[ \t]*$|$(?![\s\S]))/gm
const MARKER = /^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)+/
const TABLE_OR_RULE = /^\s*(?:\|.*|[-*_=][-*_=\s]{2,})$/

export const closingLine = (parts: ReadonlyArray<MessagePart>): string | null => {
  const reply = parts.findLast((part) => part.type === "text" && part.text.trim() !== "")
  if (reply?.type !== "text") return null
  const line = reply.text
    .replace(FENCED, "")
    .split("\n")
    .filter((each) => !TABLE_OR_RULE.test(each))
    .map((each) => plainText(each.replace(MARKER, "")))
    .findLast((each) => each !== "")
  return line === undefined ? null : shortenText(line, CLOSING_LINE_LENGTH)
}
