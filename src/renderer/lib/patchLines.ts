import type { AnnotationSide, SelectedLineRange } from "@pierre/diffs"
import type { DiffSide, LineComment } from "../../shared/domain.ts"

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)/

export interface LineSelection {
  readonly side: DiffSide
  readonly startLine: number
  readonly endLine: number
}

const diffSide = (side: AnnotationSide | undefined): DiffSide => (side === "deletions" ? "LEFT" : "RIGHT")

export const annotationSide = (side: DiffSide): AnnotationSide => (side === "LEFT" ? "deletions" : "additions")

export const lineSelection = ({ start, end, side, endSide = side }: SelectedLineRange): LineSelection =>
  diffSide(side) === diffSide(endSide)
    ? { side: diffSide(endSide), startLine: Math.min(start, end), endLine: Math.max(start, end) }
    : { side: diffSide(endSide), startLine: end, endLine: end }

interface PatchRow {
  readonly LEFT: number | null
  readonly RIGHT: number | null
  readonly text: string
}

const patchRows = (patch: string) => {
  const rows: Array<PatchRow> = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    const hunk = HUNK.exec(line)
    if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      inHunk = true
    } else if (!inHunk || line.startsWith("\\")) {
      continue
    } else {
      rows.push({
        LEFT: line.startsWith("+") ? null : oldLine++,
        RIGHT: line.startsWith("-") ? null : newLine++,
        text: line.slice(1),
      })
    }
  }
  return rows
}

const selectedRows = (patch: string, { side, startLine, endLine }: LineSelection) =>
  patchRows(patch).filter((row) => {
    const line = row[side]
    return line !== null && line >= startLine && line <= endLine
  })

export const patchLines = (patch: string, side: DiffSide, startLine: number, endLine: number) =>
  selectedRows(patch, { side, startLine, endLine })
    .map((row) => row.text)
    .join("\n")

export const preferCurrentSide = (patch: string, selection: LineSelection): LineSelection => {
  if (selection.side === "RIGHT") return selection
  const rows = selectedRows(patch, selection)
  const startLine = rows[0]?.RIGHT ?? null
  const endLine = rows.at(-1)?.RIGHT ?? null
  return startLine === null || endLine === null || rows.some((row) => row.RIGHT === null)
    ? selection
    : { side: "RIGHT", startLine, endLine }
}

const CONTEXT_LINES = 3

export const linesAround = (
  lineAt: (line: number) => string | undefined,
  { startLine, endLine }: Pick<LineSelection, "startLine" | "endLine">,
) => {
  const linesFrom = (first: number, step: 1 | -1) => {
    const lines: Array<string> = []
    for (let index = 0; index < CONTEXT_LINES; index++) {
      const text = lineAt(first + index * step)
      if (text === undefined) break
      lines.push(text)
    }
    return lines
  }
  return { before: linesFrom(startLine - 1, -1).toReversed(), after: linesFrom(endLine + 1, 1) }
}

const sideLines = (patch: string, side: DiffSide) => {
  const lines = new Map<number, string>()
  for (const row of patchRows(patch)) {
    const line = row[side]
    if (line !== null) lines.set(line, row.text)
  }
  return lines
}

export const commentLines = (patch: string, selection: LineSelection): Omit<LineComment, "id" | "path" | "body"> => {
  const { side, startLine, endLine } = selection
  const lines = sideLines(patch, side)
  return {
    startLine,
    endLine,
    code: patchLines(patch, side, startLine, endLine),
    ...(side === "LEFT" && { side }),
    ...(side === "LEFT" && selectedRows(patch, selection).some((row) => row.RIGHT !== null) && { partlyRemoved: true }),
    ...linesAround((line) => lines.get(line), selection),
  }
}

export const isOnPatch = (patch: string, comment: LineComment) => {
  const { side = "RIGHT", startLine, endLine, before = [], after = [] } = comment
  const lines = sideLines(patch, side)
  const fits = (texts: ReadonlyArray<string>, first: number) =>
    texts.every((text, index) => (lines.get(first + index) ?? text) === text)
  const rows = selectedRows(patch, { side, startLine, endLine })
  return (
    rows.length === endLine - startLine + 1 &&
    rows.map((row) => row.text).join("\n") === comment.code &&
    fits(before, startLine - before.length) &&
    fits(after, endLine + 1)
  )
}

export const rowShare = (patch: string, side: DiffSide, line: number) => {
  const rows = patchRows(patch)
  return (
    Math.max(
      0,
      rows.findIndex((row) => row[side] === line),
    ) / rows.length
  )
}
