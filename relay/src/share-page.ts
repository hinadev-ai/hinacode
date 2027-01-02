import { html, raw } from "hono/html"

interface Cover {
  url: string
  alt: string
}

interface SharePage {
  title: string
  url: string
  cover: Cover
}

const COVER_WIDTH = "1200"
const COVER_HEIGHT = "630"
const MAX_DESCRIPTION_LENGTH = 500
const MAX_URL_LENGTH = 2048
const MAX_META_TAGS = 1000
const START_BYTES = 2 * 1024 * 1024
const DEFAULT_DESCRIPTION = "Shared from HinaCode."
const REPLACED = new Set([
  "og:title",
  "og:description",
  "og:type",
  "og:url",
  "og:site_name",
  "twitter:card",
  "twitter:title",
  "twitter:description",
  "twitter:image",
  "twitter:image:src",
  "twitter:image:alt",
])

const metaName = (element: Element) => {
  const name = (element.getAttribute("property") ?? element.getAttribute("name") ?? "").trim().toLowerCase()
  return name === "og:image:url" ? "og:image" : name
}

const isOwnImage = (name: string) => name === "og:image" || name.startsWith("og:image:")

const isHttpsUrl = (value: string) =>
  value.length <= MAX_URL_LENGTH && /^https:\/\//i.test(value) && URL.canParse(value)

const escapeSourceValue = (source: string) =>
  raw(source.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;"))

const shortened = (source: string) =>
  source.length <= MAX_DESCRIPTION_LENGTH
    ? source
    : `${source.slice(0, MAX_DESCRIPTION_LENGTH).replace(/&#?[a-z0-9]*$|[\ud800-\udbff]$/i, "")}…`

type Content = string | ReturnType<typeof raw>

const og = (name: string, content: Content) => html`<meta property="og:${name}" content="${content}" />`.toString()
const twitter = (name: string, content: Content) =>
  html`<meta name="twitter:${name}" content="${content}" />`.toString()

const isUnusableImage = (name: string, element: Element) =>
  name === "og:image" && !isHttpsUrl(element.getAttribute("content")?.trim() ?? "")

const drain = (rewriter: HTMLRewriter, page: Uint8Array) => rewriter.transform(new Response(page)).arrayBuffer()

const readMeta = async (start: Uint8Array) => {
  const found = new Map<string, string>()
  const reader = new HTMLRewriter().on("meta", {
    element(element) {
      const name = metaName(element)
      const content = element.getAttribute("content")?.trim()
      if (content && !found.has(name) && !isUnusableImage(name, element)) found.set(name, content)
    },
  })
  await drain(reader, start).catch(() => undefined)
  return found
}

const oneCharPerByte = new TextDecoder("windows-1252")

const HEAD_END = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(script|style|title)\b[\s\S]*?(?:<\/\1|$)|<\/head|<body/gi

const headLength = (start: string) => {
  for (const { 0: found, index } of start.matchAll(HEAD_END)) if (/^<(?:\/head|body)/i.test(found)) return index
  return start.length
}

const GAP = /(?:\s|<\?[^>]*>|<!(?!--|doctype)[^>]*>|<\/[^a-z>][^>]*>|<!--(?:-?>|[\s\S]*?--!?>))*/.source
const ATTRIBUTES = /(?:\s(?:=(?:\s*"[^"]*"|\s*'[^']*'|\s*[^\s>"'][^\s>]*(?=[\s>])|(?=\s*>))|[^>=])*)?/.source
const OPENING = new RegExp(
  `^(?:\\xef\\xbb\\xbf)?${GAP}(?:<!doctype[^>]*>)?${GAP}(?:<html${ATTRIBUTES}>)?${GAP}(?:<head${ATTRIBUTES}>)?`,
  "i",
)

const openingLength = (start: string) => OPENING.exec(start)?.[0].length ?? 0

const previewTags = (meta: Map<string, string>, { title, url, cover }: SharePage) => {
  const written = meta.get("description") ?? meta.get("og:description")
  const description = written === undefined ? DEFAULT_DESCRIPTION : escapeSourceValue(shortened(written))
  const authorImage = meta.get("og:image")
  const image = authorImage === undefined ? cover.url : escapeSourceValue(authorImage)
  return [
    og("title", title),
    og("description", description),
    og("type", "website"),
    og("url", url),
    og("site_name", "HinaCode"),
    ...(authorImage === undefined
      ? [
          og("image", cover.url),
          og("image:width", COVER_WIDTH),
          og("image:height", COVER_HEIGHT),
          og("image:alt", cover.alt),
          twitter("image:alt", cover.alt),
        ]
      : []),
    twitter("card", "summary_large_image"),
    twitter("title", title),
    twitter("description", description),
    twitter("image", image),
  ].join("")
}

const withoutReplaced = (head: Uint8Array, keepsImage: boolean) => {
  const writer = new HTMLRewriter().on("meta", {
    element(element) {
      const name = metaName(element)
      if (REPLACED.has(name) || isUnusableImage(name, element) || (!keepsImage && isOwnImage(name))) element.remove()
    },
  })
  return drain(writer, head).catch(() => head)
}

const readStart = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
  const chunks: Uint8Array[] = []
  for (let size = 0; size < START_BYTES;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.length
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer())
}

export const withLinkPreview = async (page: ReadableStream<Uint8Array>, share: SharePage) => {
  const reader = page.getReader()
  const start = await readStart(reader)
  const source = oneCharPerByte.decode(start)
  const opening = openingLength(source)
  const end = Math.max(opening, headLength(source))
  const metaTags = source.slice(opening, end).match(/<meta/gi)?.length ?? 0
  const length = metaTags > MAX_META_TAGS ? opening : end
  const head = start.subarray(opening, length)
  const meta = await readMeta(head)
  const parts = [
    start.subarray(0, opening),
    previewTags(meta, share),
    await withoutReplaced(head, meta.has("og:image")),
    start.subarray(length),
  ]
  const written = new Uint8Array(await new Blob(parts).arrayBuffer())
  return new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(written),
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel: (reason) => reader.cancel(reason),
  })
}
