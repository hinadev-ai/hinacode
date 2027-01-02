import { snapToGraphemeBoundary } from "../../shared/textReveal.ts"
import type { Arrival } from "./useArrivals.ts"

interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: Array<HastNode>
  position?: { start: { offset?: number }; end: { offset?: number } }
}

const FADES_WHOLE = new Set(["a", "code", "img", "span"])
const FADES_ITSELF = new Set(["td", "th"])

const textLength = (node: HastNode): number =>
  node.value?.length ?? (node.children ?? []).reduce((total, child) => total + textLength(child), 0)

const fresh = (child: HastNode, at: number | undefined): HastNode =>
  at === undefined
    ? child
    : { type: "element", tagName: "span", properties: { dataFresh: String(at) }, children: [child] }

export const rehypeFreshText = (arrivals: ReadonlyArray<Arrival>, blockOffset: number) => () => (tree: HastNode) => {
  const arrivedAt = (offset: number) => arrivals.findLast((arrival) => arrival.offset <= blockOffset + offset)?.at

  const splitText = (value: string, start: number, end: number): Array<HastNode> => {
    const cuts = arrivals.flatMap(({ offset, at }) => {
      const fromEnd = blockOffset + end - offset
      return fromEnd > 0 && offset > blockOffset + start
        ? [{ index: snapToGraphemeBoundary(value, value.length - fromEnd), at }]
        : []
    })
    return [{ index: 0, at: arrivedAt(start) }, ...cuts].flatMap(({ index, at }, position) => {
      const piece = value.slice(index, cuts[position]?.index)
      return piece === "" ? [] : [fresh({ type: "text", value: piece }, at)]
    })
  }

  let previousEnd = 0
  const visit = (parent: HastNode) => {
    if (parent.children === undefined) return
    parent.children = parent.children.flatMap((child) => {
      const tagName = child.tagName ?? ""
      const start = child.position?.start.offset ?? previousEnd
      const end = child.position?.end.offset ?? start + textLength(child)
      previousEnd = start
      let nodes = [child]
      if (child.type === "text") {
        if (child.value?.trim()) nodes = splitText(child.value, start, end)
      } else if (FADES_ITSELF.has(tagName)) {
        const at = arrivedAt(child.children?.[0]?.position?.start.offset ?? end)
        if (at !== undefined) child.properties = { ...child.properties, dataFresh: String(at) }
      } else if (FADES_WHOLE.has(tagName)) {
        nodes = [fresh(child, arrivedAt(start))]
      } else if (tagName !== "pre") {
        visit(child)
      }
      previousEnd = end
      return nodes
    })
  }
  visit(tree)
}
