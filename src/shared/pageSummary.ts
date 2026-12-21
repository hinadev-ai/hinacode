import { shortenText } from "./documentOutline.ts"

const SUMMARY_LENGTH = 160
const MAX_HTML_SCAN = 65_536
const HTML_COMMENT = /<!--[\s\S]*?-->/g
const SKIP_BLOCKS = /<(script|style|noscript|svg|template)\b[^>]{0,400}>[\s\S]*?<\/\1>/gi
const META_TAG = /<meta\b[^>]{0,1000}>/gi
const META_ATTR = /\b(name|content)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
const PARAGRAPH = /<(p|h2|h3|blockquote)\b[^>]{0,400}>([\s\S]{0,4000}?)<\/\1>/gi
const TAG = /<[^>]{0,1000}>/g
const ENTITY = /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
}

const decodeEntities = (value: string) =>
  value.replace(ENTITY, (match, decimal?: string, hex?: string, named?: string) => {
    if (decimal !== undefined) {
      const codePoint = Number(decimal)
      return codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match
    }
    if (hex !== undefined) {
      const codePoint = Number.parseInt(hex, 16)
      return codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match
    }
    if (named !== undefined) {
      const found = NAMED_ENTITIES[named.toLowerCase()]
      if (found !== undefined) return found
    }
    return match
  })

const clean = (value: string) => decodeEntities(value.replace(TAG, " ")).replace(/\s+/g, " ").trim()

const metaDescription = (html: string): string | null => {
  META_TAG.lastIndex = 0
  for (let tag = META_TAG.exec(html); tag !== null; tag = META_TAG.exec(html)) {
    let name: string | undefined
    let content: string | undefined
    META_ATTR.lastIndex = 0
    for (let attr = META_ATTR.exec(tag[0]); attr !== null; attr = META_ATTR.exec(tag[0])) {
      const key = attr[1]?.toLowerCase()
      const value = attr[2] ?? attr[3] ?? ""
      if (key === "name") name = value.trim().toLowerCase()
      if (key === "content") content = value
    }
    if (name === "description" && content !== undefined) {
      const description = clean(content)
      if (description.length >= 8) return shortenText(description, SUMMARY_LENGTH)
    }
  }
  return null
}

export const pageSummary = (html: string): string | null => {
  const sample = html.slice(0, MAX_HTML_SCAN)
  const stripped = sample.replace(HTML_COMMENT, "").replace(SKIP_BLOCKS, "")
  const description = metaDescription(stripped)
  if (description !== null) return description

  PARAGRAPH.lastIndex = 0
  for (let match = PARAGRAPH.exec(stripped); match !== null; match = PARAGRAPH.exec(stripped)) {
    const candidate = clean(match[2] ?? "")
    if (candidate.length >= 12) return shortenText(candidate, SUMMARY_LENGTH)
  }
  return null
}
