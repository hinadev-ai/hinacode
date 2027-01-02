export const TEXT_REVEAL_HORIZON_MS = 150
export const TEXT_REVEAL_FRAME_INTERVAL_MS = 1000 / 30
export const TEXT_REVEAL_FRAME_BUDGET_MS = TEXT_REVEAL_FRAME_INTERVAL_MS - 2
export const TEXT_REVEAL_MAX_ELAPSED_MS = 250

const SEGMENT_WINDOW = 32

let graphemeSegmenter: Intl.Segmenter | null | undefined

function getSegmenter(): Intl.Segmenter | null {
  if (graphemeSegmenter !== undefined) return graphemeSegmenter
  graphemeSegmenter =
    typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
      : null
  return graphemeSegmenter
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff
const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff

export function snapToGraphemeBoundary(text: string, targetLength: number, minLength = 0): number {
  if (targetLength <= 0) return 0
  if (targetLength >= text.length) return text.length

  const segmenter = getSegmenter()
  if (segmenter === null) {
    if (isLowSurrogate(text.charCodeAt(targetLength)) && isHighSurrogate(text.charCodeAt(targetLength - 1))) {
      return targetLength - 1 > minLength ? targetLength - 1 : Math.min(text.length, targetLength + 1)
    }
    return targetLength
  }

  let windowStart = Math.max(0, targetLength - SEGMENT_WINDOW)
  if (windowStart > 0 && isLowSurrogate(text.charCodeAt(windowStart))) windowStart--
  const windowEnd = Math.min(text.length, targetLength + SEGMENT_WINDOW)
  const slice = text.slice(windowStart, windowEnd)

  let lastBeforeOrAt = windowStart
  let firstAfter = windowEnd
  for (const segment of segmenter.segment(slice)) {
    const end = windowStart + segment.index + segment.segment.length
    if (end <= targetLength) {
      lastBeforeOrAt = end
    } else {
      firstAfter = end
      break
    }
  }

  if (lastBeforeOrAt > minLength) return lastBeforeOrAt
  return Math.min(text.length, firstAfter)
}

export function nextRevealedLength(text: string, currentLength: number, elapsedMs: number): number {
  if (currentLength >= text.length) return text.length
  const clamped = Math.min(Math.max(elapsedMs, 0), TEXT_REVEAL_MAX_ELAPSED_MS)
  const backlog = text.length - currentLength
  const step = Math.max(1, Math.ceil((backlog * clamped) / TEXT_REVEAL_HORIZON_MS))
  const target = Math.min(text.length, currentLength + step)
  return snapToGraphemeBoundary(text, target, currentLength)
}
