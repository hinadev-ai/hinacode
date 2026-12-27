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

export const commentLines = (
  patch: string,
  { side, startLine, endLine }: LineSelection,
): Pick<LineComment, "startLine" | "endLine" | "code" | "side"> => ({
  startLine,
  endLine,
  code: patchLines(patch, side, startLine, endLine),
  ...(side === "LEFT" && { side }),
})

export const isOnPatch = (patch: string, { side, startLine, endLine, code }: LineComment) => {
  const rows = selectedRows(patch, { side: side ?? "RIGHT", startLine, endLine })
  return rows.length === endLine - startLine + 1 && rows.map((row) => row.text).join("\n") === code
}
