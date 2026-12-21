export const PENDING_LINK_HREF = "hinacode-pending:"

export interface StreamingMarkdownBlocks {
  readonly settled: ReadonlyArray<string>
  readonly tail: string
  readonly wholeDocument: boolean
  readonly shallowestHeading: number | undefined
}

const OPENING_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const PARTIAL_CLOSING_FENCE = /^ {0,3}(`+|~+)[ \t]*$/
const PARTIAL_OPENING_FENCE = /^ {0,3}(?:`{1,2}|~{1,2})$/
const BLANK_LINE = /^[ \t]*$/
const INDENTED_CONTINUATION = /^(?:\t| {2,})/
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]|$)/
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/
const REFERENCE_DEFINITION = /^ {0,3}\[[^\]\n]+\]:[ \t]*\S/
const BLOCK_HTML_TAG =
  /^ {0,3}<\/?(?:blockquote|dd|details|div|dl|dt|figure|form|h[1-6]|hr|li|ol|p|picture|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)(?=[\s/>]|$)/i
const LONE_HEADING_MARKER = /^ {0,3}#{1,6}[ \t]*$/
const LONE_LIST_MARKER = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]+(?:\[[ xX]?\])?)?[ \t]*$/
const LONE_BLOCKQUOTE_MARKER = /^ {0,3}(?:>[ \t]*)+$/
const TABLE_DELIMITER_ROW = /^ {0,3}\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/
const PARTIAL_TABLE_DELIMITER_ROW = /^ {0,3}\|?[\s:|-]*$/
const LONE_TABLE_PIPE_ROW = /^ {0,3}\|[ \t]*$/
const WORD_CHAR = /[A-Za-z0-9]/

interface OpenFence {
  readonly char: string
  readonly length: number
  readonly openLineStart: number
  readonly bodyStart: number
}

const matchOpeningFence = (line: string): { readonly char: string; readonly length: number } | null => {
  const match = OPENING_FENCE.exec(line)
  if (match === null) return null
  const marker = match[1]!
  const info = match[2] ?? ""
  if (marker[0] === "`" && info.includes("`")) return null
  return { char: marker[0]!, length: marker.length }
}

const isClosingFence = (line: string, fence: { readonly char: string; readonly length: number }) => {
  const marker = CLOSING_FENCE.exec(line)?.[1]
  return marker !== undefined && marker[0] === fence.char && marker.length >= fence.length
}

const isSetextCandidate = (line: string | null) =>
  line !== null &&
  !BLANK_LINE.test(line) &&
  !LIST_ITEM.test(line) &&
  !ATX_HEADING.test(line) &&
  !line.trimStart().startsWith(">") &&
  !line.trimStart().startsWith("|") &&
  matchOpeningFence(line) === null

const isTableCandidateLine = (line: string) => {
  const trimmed = line.trim()
  if (trimmed === "" || !trimmed.includes("|")) return false
  if (trimmed.startsWith(">") || ATX_HEADING.test(line) || LIST_ITEM.test(line)) return false
  return trimmed.startsWith("|") || /[^\\]\|/.test(trimmed)
}

const tableCellCount = (line: string) => {
  const trimmed = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
  if (trimmed === "") return 0
  return trimmed.split(/(?<!\\)\|/).length
}

const isConfirmedTableDelimiter = (headerLine: string, delimiterLine: string) =>
  TABLE_DELIMITER_ROW.test(delimiterLine) && tableCellCount(delimiterLine) === tableCellCount(headerLine)

interface SplitCheckpoint {
  readonly prefix: string
  readonly blockStart: number
  readonly settled: ReadonlyArray<string>
  readonly shallowestHeading: number | undefined
}

const CHECKPOINT_LIMIT = 8
const checkpoints: Array<SplitCheckpoint> = []

function findCheckpoint(text: string): SplitCheckpoint | undefined {
  for (let i = checkpoints.length - 1; i >= 0; i--) {
    const entry = checkpoints[i]!
    if (text.length >= entry.blockStart && text.startsWith(entry.prefix)) {
      return entry
    }
  }
  return undefined
}

function saveCheckpoint(entry: SplitCheckpoint) {
  const existing = checkpoints.findIndex((item) => item.blockStart === entry.blockStart && item.prefix === entry.prefix)
  if (existing !== -1) checkpoints.splice(existing, 1)
  checkpoints.push(entry)
  if (checkpoints.length > CHECKPOINT_LIMIT) checkpoints.shift()
}

export function splitStreamingBlocks(text: string): StreamingMarkdownBlocks {
  if (text === "") return { settled: [], tail: "", wholeDocument: false, shallowestHeading: undefined }

  const checkpoint = findCheckpoint(text)
  const baseSettled = checkpoint?.settled ?? []
  const newlySettled: string[] = []
  let fence: { readonly char: string; readonly length: number } | null = null
  let blockStart = checkpoint?.blockStart ?? 0
  let pendingBlankContentEnd = -1
  let inList = false
  let wholeDocument = false
  let shallowestHeading = checkpoint?.shallowestHeading
  let previousLineInBlock: string | null = null

  let pos = blockStart
  while (pos <= text.length) {
    const newline = text.indexOf("\n", pos)
    const lineEnd = newline === -1 ? text.length : newline
    const rawLine = text.slice(pos, lineEnd)
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    const nextPos = newline === -1 ? text.length + 1 : newline + 1

    if (fence !== null) {
      if (isClosingFence(line, fence)) fence = null
      previousLineInBlock = null
      pos = nextPos
      continue
    }

    if (BLANK_LINE.test(line)) {
      if (pendingBlankContentEnd === -1 && pos > blockStart) {
        pendingBlankContentEnd = pos
      }
      previousLineInBlock = null
      pos = nextPos
      continue
    }

    if (pendingBlankContentEnd !== -1) {
      const continuesPrevious = INDENTED_CONTINUATION.test(line) || (inList && LIST_ITEM.test(line))
      if (!continuesPrevious) {
        const chunk = text.slice(blockStart, pendingBlankContentEnd).trimEnd()
        if (chunk !== "") newlySettled.push(chunk)
        blockStart = pos
        inList = false
        previousLineInBlock = null
      }
      pendingBlankContentEnd = -1
    }

    if (REFERENCE_DEFINITION.test(line) || line.includes("<!--") || BLOCK_HTML_TAG.test(line)) {
      wholeDocument = true
    }

    const opening = matchOpeningFence(line)
    if (opening !== null) {
      fence = opening
      previousLineInBlock = null
      pos = nextPos
      continue
    }

    const atx = ATX_HEADING.exec(line)
    if (atx !== null) {
      const depth = atx[1]!.length
      shallowestHeading = shallowestHeading === undefined ? depth : Math.min(shallowestHeading, depth)
      previousLineInBlock = null
    } else if (isSetextCandidate(previousLineInBlock) && SETEXT_UNDERLINE.test(line)) {
      const depth = line.trimStart().startsWith("=") ? 1 : 2
      shallowestHeading = shallowestHeading === undefined ? depth : Math.min(shallowestHeading, depth)
      previousLineInBlock = null
    } else {
      previousLineInBlock = line
    }

    if (LIST_ITEM.test(line)) inList = true
    else if (!INDENTED_CONTINUATION.test(line)) inList = false

    pos = nextPos
  }

  if (wholeDocument) {
    return { settled: [], tail: text, wholeDocument: true, shallowestHeading }
  }
  const settled = newlySettled.length === 0 ? baseSettled : [...baseSettled, ...newlySettled]
  if (blockStart > 0 && newlySettled.length > 0) {
    saveCheckpoint({
      prefix: text.slice(0, blockStart),
      blockStart,
      settled,
      shallowestHeading,
    })
  }
  return {
    settled,
    tail: text.slice(blockStart),
    wholeDocument: false,
    shallowestHeading,
  }
}

function scanTrailingState(text: string): { readonly openFence: OpenFence | null; readonly activeBlockStart: number } {
  let fence: OpenFence | null = null
  let activeBlockStart = 0
  let afterBlank = false
  let pos = 0

  while (pos <= text.length) {
    const newline = text.indexOf("\n", pos)
    const lineEnd = newline === -1 ? text.length : newline
    const rawLine = text.slice(pos, lineEnd)
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    const nextPos = newline === -1 ? text.length + 1 : newline + 1

    if (fence !== null) {
      if (isClosingFence(line, fence)) fence = null
      pos = nextPos
      continue
    }

    if (BLANK_LINE.test(line)) {
      afterBlank = true
      pos = nextPos
      continue
    }

    if (afterBlank) {
      activeBlockStart = pos
      afterBlank = false
    }

    const opening = matchOpeningFence(line)
    if (opening !== null) {
      fence = {
        char: opening.char,
        length: opening.length,
        openLineStart: pos,
        bodyStart: newline === -1 ? text.length : newline + 1,
      }
    }

    pos = nextPos
  }

  return { openFence: fence, activeBlockStart }
}

const isIncompleteTrailingLine = (line: string, hasPrecedingLine: boolean) =>
  LONE_HEADING_MARKER.test(line) ||
  LONE_LIST_MARKER.test(line) ||
  LONE_BLOCKQUOTE_MARKER.test(line) ||
  PARTIAL_OPENING_FENCE.test(line) ||
  (hasPrecedingLine && SETEXT_UNDERLINE.test(line))

function stripTrailingIncompleteConstructs(text: string): string {
  let result = text
  const commentStart = result.lastIndexOf("<!--")
  if (commentStart !== -1 && result.indexOf("-->", commentStart + 4) === -1) {
    result = result.slice(0, commentStart)
  }

  const tagMatch = /<[a-zA-Z/][^>\n]*$/.exec(result)
  if (tagMatch !== null) {
    result = result.slice(0, tagMatch.index)
  }

  const imageMatch = /!\[[^\]\n]*(?:\]\([^)\n]*)?$/.exec(result)
  if (imageMatch !== null) {
    result = result.slice(0, imageMatch.index)
  }

  const linkMatch = /\[([^\]\n]+)\]\([^)\n]*$/.exec(result)
  if (linkMatch !== null && (linkMatch.index === 0 || result[linkMatch.index - 1] !== "!")) {
    result = `${result.slice(0, linkMatch.index)}[${linkMatch[1]}](${PENDING_LINK_HREF})`
  }

  return result
}

type InlineDelimiter = "**" | "__" | "~~" | "*" | "_"

function stabilizeInline(text: string): string {
  if (text === "") return ""

  let inCodeSpan = 0
  let codeSpanOpenIndex = -1
  let i = 0
  while (i < text.length) {
    if (text[i] === "\\" && inCodeSpan === 0) {
      i += 2
      continue
    }
    if (text[i] === "`") {
      let run = 1
      while (i + run < text.length && text[i + run] === "`") run++
      if (inCodeSpan === 0) {
        inCodeSpan = run
        codeSpanOpenIndex = i
      } else if (run === inCodeSpan) {
        inCodeSpan = 0
        codeSpanOpenIndex = -1
      }
      i += run
      continue
    }
    i++
  }

  if (inCodeSpan > 0) {
    const inside = text.slice(codeSpanOpenIndex + inCodeSpan)
    if (inside.trim() === "") return text.slice(0, codeSpanOpenIndex).trimEnd()
    return `${text}${"`".repeat(inCodeSpan)}`
  }

  const cleaned = stripTrailingIncompleteConstructs(text)
  if (cleaned === "") return ""

  const stack: Array<{ readonly marker: InlineDelimiter; readonly index: number }> = []
  let activeCode = 0
  let index = 0
  while (index < cleaned.length) {
    const ch = cleaned[index]!
    if (ch === "\\" && activeCode === 0) {
      index += 2
      continue
    }
    if (ch === "`") {
      let run = 1
      while (index + run < cleaned.length && cleaned[index + run] === "`") run++
      if (activeCode === 0) activeCode = run
      else if (run === activeCode) activeCode = 0
      index += run
      continue
    }
    if (activeCode > 0) {
      index++
      continue
    }

    let marker: InlineDelimiter | null = null
    if (ch === "*" && cleaned[index + 1] === "*") marker = "**"
    else if (ch === "_" && cleaned[index + 1] === "_") marker = "__"
    else if (ch === "~" && cleaned[index + 1] === "~") marker = "~~"
    else if (ch === "*") marker = "*"
    else if (ch === "_") marker = "_"

    if (marker === null) {
      index++
      continue
    }

    const before = index > 0 ? cleaned[index - 1]! : ""
    const after = cleaned[index + marker.length] ?? ""
    const isUnderscore = marker[0] === "_"
    if (isUnderscore && WORD_CHAR.test(before) && WORD_CHAR.test(after)) {
      index += marker.length
      continue
    }

    const topIndex = stack.findLastIndex((entry) => entry.marker === marker)
    const canClose = topIndex !== -1 && before !== "" && !/\s/.test(before)
    const canOpen = after !== "" && !/\s/.test(after)

    if (canClose) {
      stack.splice(topIndex, 1)
    } else if (canOpen || index + marker.length === cleaned.length) {
      stack.push({ marker, index })
    }

    index += marker.length
  }

  let output = cleaned
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!
    const afterOpener = output.slice(top.index + top.marker.length)
    if (afterOpener.trim() === "") {
      output = output.slice(0, top.index).trimEnd()
      stack.pop()
      continue
    }
    break
  }

  for (let s = stack.length - 1; s >= 0; s--) {
    const marker = stack[s]!.marker
    if (marker.length === 2 && output.endsWith(marker[0]!) && !output.endsWith(marker)) {
      output += marker[0]!
    } else {
      output += marker
    }
  }

  return output
}

export function stabilizeStreamingTail(text: string): string {
  if (text === "") return ""

  const { openFence, activeBlockStart } = scanTrailingState(text)
  if (openFence !== null) {
    if (openFence.bodyStart >= text.length || text.slice(openFence.bodyStart).trim() === "") {
      return text.slice(0, openFence.openLineStart).trimEnd()
    }
    if (!text.endsWith("\n")) {
      const lastNewline = text.lastIndexOf("\n")
      const lastLine = text.slice(lastNewline + 1)
      const partial = PARTIAL_CLOSING_FENCE.exec(lastLine)?.[1]
      if (partial !== undefined && partial[0] === openFence.char && partial.length < openFence.length) {
        return text.slice(0, lastNewline)
      }
    }
    return text
  }

  const prefix = text.slice(0, activeBlockStart)
  const block = text.slice(activeBlockStart)
  if (block.trim() === "") return prefix.trimEnd()

  const endsWithNewline = block.endsWith("\n")
  const rawLines = (endsWithNewline ? block.slice(0, -1) : block).split("\n")

  if (rawLines.length > 0 && isTableCandidateLine(rawLines[0]!)) {
    if (rawLines.length === 1) return prefix.trimEnd()
    const second = rawLines[1]!
    if (!isConfirmedTableDelimiter(rawLines[0]!, second)) {
      if (rawLines.length === 2 && PARTIAL_TABLE_DELIMITER_ROW.test(second)) {
        return prefix.trimEnd()
      }
    } else {
      if (!endsWithNewline && rawLines.length >= 3 && LONE_TABLE_PIPE_ROW.test(rawLines[rawLines.length - 1]!)) {
        return `${prefix}${rawLines.slice(0, -1).join("\n")}`
      }
      if (!endsWithNewline && rawLines.length >= 3) {
        const last = rawLines[rawLines.length - 1]!
        const lastPipe = last.lastIndexOf("|")
        if (lastPipe !== -1) {
          const cell = last.slice(lastPipe + 1)
          const fixedCell = stabilizeInline(cell)
          const updated = [...rawLines.slice(0, -1), `${last.slice(0, lastPipe + 1)}${fixedCell}`].join("\n")
          return `${prefix}${updated}`
        }
      }
      return text
    }
  }

  if (!endsWithNewline) {
    const lastLine = rawLines[rawLines.length - 1]!
    if (isIncompleteTrailingLine(lastLine, rawLines.length > 1)) {
      if (rawLines.length === 1) return prefix.trimEnd()
      return `${prefix}${rawLines.slice(0, -1).join("\n")}`
    }
  }

  const stabilizedBlock = stabilizeInline(block)
  if (stabilizedBlock === "") return prefix.trimEnd()
  return `${prefix}${stabilizedBlock}`
}
