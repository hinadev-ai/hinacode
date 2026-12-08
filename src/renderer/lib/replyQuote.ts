export interface SelectionRect {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
}

export interface ReplySelection {
  readonly text: string
  readonly rect: SelectionRect
  readonly sourceLeft: number
  readonly viewportRect: SelectionRect
}

export interface ToolbarSize {
  readonly width: number
  readonly height: number
}

export interface ToolbarPosition {
  readonly left: number
  readonly top: number
  readonly placement: "above" | "below"
}

export interface ReplyQuote {
  readonly id: string
  readonly text: string
}

export const REPLY_QUOTE_SOURCE_ATTR = "data-reply-quote-source"

const EXCLUDED_SELECTOR =
  "button, input, textarea, select, [role='button'], [contenteditable], [hidden], [aria-hidden='true'], figcaption, script, style, template, noscript, svg"

const MARGIN = 8
const GAP = 6

export function formatReplyQuote(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n")
  let start = 0
  let end = lines.length
  while (start < end && lines[start]!.trim() === "") start += 1
  while (end > start && lines[end - 1]!.trim() === "") end -= 1
  if (start >= end) return ""

  const normalized: Array<string> = []
  let previousBlank = false
  for (let index = start; index < end; index += 1) {
    const line = lines[index]!
    const blank = line.trim() === ""
    if (blank) {
      if (!previousBlank) {
        normalized.push("")
        previousBlank = true
      }
    } else {
      normalized.push(line)
      previousBlank = false
    }
  }
  return normalized.map((line) => `> ${line}`).join("\n")
}

export const promptWithQuotes = (text: string, quotes: ReadonlyArray<ReplyQuote>) => {
  const typed = text.trim()
  if (quotes.length === 0) return typed
  const block = ["Quoted from your earlier replies:", ...quotes.map((quote) => formatReplyQuote(quote.text))].join(
    "\n\n",
  )
  return typed === "" ? block : `${typed}\n\n${block}`
}

const isExcludedTextNode = (node: Text): boolean => {
  const parent = node.parentElement
  if (!parent) return true
  if (parent.closest(EXCLUDED_SELECTOR) !== null) return true
  return getComputedStyle(parent).userSelect === "none"
}

const intersectRects = (a: SelectionRect, b: SelectionRect): SelectionRect => ({
  top: Math.max(a.top, b.top),
  bottom: Math.min(a.bottom, b.bottom),
  left: Math.max(a.left, b.left),
  right: Math.min(a.right, b.right),
})

const hasArea = (rect: SelectionRect): boolean => rect.bottom > rect.top && rect.right > rect.left

const toSelectionRect = (rect: DOMRect): SelectionRect => ({
  top: rect.top,
  bottom: rect.bottom,
  left: rect.left,
  right: rect.right,
})

export function readReplySelection(selection: Selection | null, viewport: HTMLElement): ReplySelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null
  const range = selection.getRangeAt(0)
  if (range.collapsed) return null

  const textNodes: Array<Text> = []
  if (range.commonAncestorContainer instanceof Text) {
    textNodes.push(range.commonAncestorContainer)
  } else {
    const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT)
    let current = walker.nextNode()
    while (current) {
      if (current instanceof Text && range.intersectsNode(current)) {
        textNodes.push(current)
      }
      current = walker.nextNode()
    }
  }

  let first: { readonly node: Text; readonly offset: number } | null = null
  let last: { readonly node: Text; readonly offset: number } | null = null
  for (const node of textNodes) {
    if (isExcludedTextNode(node)) continue
    const startOffset = node === range.startContainer ? range.startOffset : 0
    const endOffset = node === range.endContainer ? range.endOffset : node.data.length
    if (endOffset <= startOffset) continue
    if (node.data.slice(startOffset, endOffset).trim() === "") continue
    if (first === null) first = { node, offset: startOffset }
    last = { node, offset: endOffset }
  }

  if (first === null || last === null) return null

  const source = first.node.parentElement?.closest(`[${REPLY_QUOTE_SOURCE_ATTR}]`)
  if (!(source instanceof HTMLElement) || !viewport.contains(source)) return null
  if (last.node.parentElement?.closest(`[${REPLY_QUOTE_SOURCE_ATTR}]`) !== source) return null

  const normalizedRange = document.createRange()
  normalizedRange.setStart(first.node, first.offset)
  normalizedRange.setEnd(last.node, last.offset)

  const rawViewport = viewport.getBoundingClientRect()
  const dockHeight = Number.parseFloat(getComputedStyle(viewport).getPropertyValue("--dock-height")) || 0
  const viewportRect: SelectionRect = {
    top: rawViewport.top,
    bottom: rawViewport.bottom - dockHeight,
    left: rawViewport.left,
    right: rawViewport.right,
  }
  if (!hasArea(viewportRect)) return null

  let clipRect = viewportRect
  let ancestor = source.parentElement
  while (ancestor && ancestor !== viewport) {
    const style = getComputedStyle(ancestor)
    if (style.overflowX !== "visible" || style.overflowY !== "visible") {
      clipRect = intersectRects(clipRect, toSelectionRect(ancestor.getBoundingClientRect()))
      if (!hasArea(clipRect)) return null
    }
    ancestor = ancestor.parentElement
  }

  let rect: SelectionRect | null = null
  for (const clientRect of normalizedRange.getClientRects()) {
    const visible = intersectRects(toSelectionRect(clientRect), clipRect)
    if (!hasArea(visible)) continue
    rect =
      rect === null
        ? visible
        : {
            top: Math.min(rect.top, visible.top),
            bottom: Math.max(rect.bottom, visible.bottom),
            left: Math.min(rect.left, visible.left),
            right: Math.max(rect.right, visible.right),
          }
  }
  if (rect === null) return null

  const text = selection.toString().replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, "")
  if (formatReplyQuote(text) === "") return null

  return {
    text,
    rect,
    sourceLeft: source.getBoundingClientRect().left,
    viewportRect,
  }
}

export function placeSelectionToolbar(
  selection: ReplySelection,
  toolbar: ToolbarSize,
  viewportSize: ToolbarSize,
): ToolbarPosition {
  const minTop = Math.max(MARGIN, selection.viewportRect.top + MARGIN)
  const maxBottom = Math.min(viewportSize.height - MARGIN, selection.viewportRect.bottom - MARGIN)
  const maxTop = Math.max(minTop, maxBottom - toolbar.height)
  const aboveTop = selection.rect.top - GAP - toolbar.height
  const belowTop = selection.rect.bottom + GAP

  let placement: "above" | "below"
  let top: number
  if (aboveTop >= minTop) {
    placement = "above"
    top = Math.min(aboveTop, maxTop)
  } else if (belowTop + toolbar.height <= maxBottom) {
    placement = "below"
    top = Math.max(belowTop, minTop)
  } else {
    const roomAbove = selection.rect.top - minTop
    const roomBelow = maxBottom - selection.rect.bottom
    placement = roomAbove >= roomBelow ? "above" : "below"
    const preferred = placement === "above" ? aboveTop : belowTop
    top = Math.min(Math.max(preferred, minTop), maxTop)
  }

  const minLeft = Math.max(MARGIN, selection.viewportRect.left + MARGIN)
  const maxLeft = Math.max(minLeft, Math.min(viewportSize.width, selection.viewportRect.right) - toolbar.width - MARGIN)
  const left = Math.min(Math.max(selection.sourceLeft, minLeft), maxLeft)

  return { left, top, placement }
}
