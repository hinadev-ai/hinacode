import { createContext, type ReactNode, useContext } from "react"

export const FindPatternContext = createContext<RegExp | null>(null)

export const useFindPattern = () => useContext(FindPatternContext)

export const FindPartContext = createContext<number | null>(null)

export const partMatchSelector = (partIndex: number) => `mark[data-find-match][data-find-part="${partIndex}"]`

const markClassName =
  "rounded-[2px] bg-find-match text-inherit transition-[background-color,outline-color] duration-150 ease-out outline-1 outline-transparent data-current:bg-syntax-token data-current:text-background data-current:*:text-background! data-current:outline-find-match-ring"

export function highlight(text: string, pattern: RegExp | null, part: number | null = null): ReactNode {
  if (pattern === null) return text
  const nodes: Array<ReactNode> = []
  let end = 0
  for (const match of text.matchAll(pattern)) {
    if (match.index > end) nodes.push(text.slice(end, match.index))
    nodes.push(
      <mark key={match.index} data-find-match="" data-find-part={part ?? undefined} className={markClassName}>
        {match[0]}
      </mark>,
    )
    end = match.index + match[0].length
  }
  if (end === 0) return text
  if (end < text.length) nodes.push(text.slice(end))
  return nodes
}

export interface Run {
  readonly text: string
  readonly color?: string
}

export function highlightRuns(runs: ReadonlyArray<Run>, pattern: RegExp | null, part: number | null): ReactNode {
  const text = runs.map((run) => run.text).join("")
  const matches = pattern === null ? [] : [...text.matchAll(pattern)].filter((match) => match[0] !== "")
  const nodes: Array<ReactNode> = []
  let mark: Array<ReactNode> = []
  let next = 0
  let offset = 0
  const closeMark = () => {
    const match = matches[next++]
    nodes.push(
      <mark key={`m${match?.index}`} data-find-match="" data-find-part={part ?? undefined} className={markClassName}>
        {mark}
      </mark>,
    )
    mark = []
  }
  runs.forEach((run, index) => {
    let start = 0
    while (start < run.text.length) {
      const match = matches[next]
      const matchStart = (match?.index ?? Infinity) - offset
      const matchEnd = matchStart + (match?.[0].length ?? 0)
      const inMatch = matchStart <= start
      const end = Math.min(run.text.length, inMatch ? matchEnd : matchStart)
      const span = (
        <span key={`${index}:${start}`} style={{ color: run.color }}>
          {run.text.slice(start, end)}
        </span>
      )
      if (inMatch) mark.push(span)
      else nodes.push(span)
      if (inMatch && end === matchEnd) closeMark()
      start = end
    }
    offset += run.text.length
  })
  return nodes
}

export function Highlighted({ text }: { text: string }) {
  return highlight(text, useFindPattern(), useContext(FindPartContext))
}

interface HastText {
  readonly type: "text"
  readonly value: string
}
interface HastElement {
  readonly type: "element"
  readonly tagName: string
  readonly properties: Record<string, unknown>
  children: Array<HastNode>
}
type HastNode =
  | HastText
  | HastElement
  | { readonly type: "root" | "comment" | "doctype" | "raw"; children?: Array<HastNode> }

const markNode = (value: string, part: number | null): HastElement => ({
  type: "element",
  tagName: "mark",
  properties: { dataFindMatch: "", dataFindPart: part ?? undefined, className: markClassName },
  children: [{ type: "text", value }],
})

const splitText = (value: string, pattern: RegExp, part: number | null): Array<HastNode> | null => {
  const nodes: Array<HastNode> = []
  let end = 0
  for (const match of value.matchAll(pattern)) {
    if (match.index > end) nodes.push({ type: "text", value: value.slice(end, match.index) })
    nodes.push(markNode(match[0], part))
    end = match.index + match[0].length
  }
  if (end === 0) return null
  if (end < value.length) nodes.push({ type: "text", value: value.slice(end) })
  return nodes
}

export const rehypeFindMarks = (pattern: RegExp, part: number | null) => () => (tree: HastNode) => {
  const visit = (node: HastNode) => {
    if (!("children" in node) || node.children === undefined) return
    if (node.type === "element" && node.tagName === "pre") return
    node.children = node.children.flatMap((child) => {
      if (child.type === "text") return splitText(child.value, pattern, part) ?? [child]
      visit(child)
      return [child]
    })
  }
  visit(tree)
}
