import { type Mention, MENTION, mentionToken, parseMention } from "@shared/mentions.ts"
import { copy } from "./copy"
import { rewriteProse } from "./markdown-extras"

type Titles = Readonly<Record<string, { readonly title: string } | undefined>>

export interface MentionNames {
  readonly threads: Titles
  readonly artifacts: Titles
}

const HREF = "hinacode-mention:"

export const mentionHref = (mention: Mention) => HREF + mentionToken(mention)

export const mentionOfHref = (href: string) => (href.startsWith(HREF) ? parseMention(href.slice(HREF.length)) : null)

export const mentionsIn = (text: string): readonly Mention[] =>
  Array.from(text.matchAll(MENTION), ([token]) => parseMention(token)).filter((mention) => mention !== null)

const knownTitle = ({ kind, id }: Mention, { threads, artifacts }: MentionNames) =>
  kind === "thread" ? threads[id]?.title : kind === "artifact" ? artifacts[id]?.title : undefined

export function mentionLabel(mention: Mention, names: MentionNames): { readonly label: string; readonly opens: boolean } {
  if (mention.kind === "secret") return { label: mention.id, opens: false }
  const title = knownTitle(mention, names)
  return title === undefined
    ? { label: copy(`mobile_mention_${mention.kind}`), opens: false }
    : { label: `@${title || copy("mobile_home_untitled")}`, opens: true }
}

export type MentionPart = string | (Mention & { readonly label: string; readonly opens: boolean })

export function mentionParts(text: string, names: MentionNames): readonly MentionPart[] {
  const parts: MentionPart[] = []
  let end = 0
  for (const match of text.matchAll(MENTION)) {
    const mention = parseMention(match[0])
    if (mention === null) continue
    if (match.index > end) parts.push(text.slice(end, match.index))
    parts.push({ ...mention, ...mentionLabel(mention, names) })
    end = match.index + match[0].length
  }
  if (end < text.length) parts.push(text.slice(end))
  return parts
}

export const plainMentions = (text: string, names: MentionNames) =>
  mentionParts(text, names)
    .map((part) => (typeof part === "string" ? part : part.label))
    .join("")

const escapeMarkdown = (text: string) => text.replace(/\s+/g, " ").replace(/[\\[\]*_`~<>|!&]/g, "\\$&")

const MENTION_IN_CODE = /(?<!`)`\s*(@(?:thread|terminal|artifact|secret):[\w-]+)\s*`(?!`)/g

export function linkMentions(markdown: string, names: MentionNames) {
  if (markdown.search(MENTION) === -1) return markdown
  const named = (text: string, links: boolean) =>
    mentionParts(text, names)
      .map((part) => {
        if (typeof part === "string") return part
        const label = escapeMarkdown(part.label)
        return links && part.opens ? `[${label}](${mentionHref(part)})` : label
      })
      .join("")
  return rewriteProse(
    markdown,
    (line) => line.replace(MENTION_IN_CODE, "$1"),
    (prose) => named(prose, true),
    (link) => link.replace(/^(!?\[)([^\]]*)/, (_, open: string, label: string) => open + named(label, false)),
  )
}
