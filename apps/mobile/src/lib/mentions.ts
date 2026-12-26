import { type Mention, MENTION, mentionToken, parseMention } from "@shared/mentions.ts"
import { copy } from "./copy"
import { rewriteProse } from "./markdown-extras"

type Titles = Readonly<Record<string, string | undefined>>

export interface MentionNames {
  readonly threads: Titles
  readonly artifacts: Titles
}

const HREF = "hinacode-mention:"

export const mentionHref = (mention: Mention) => HREF + mentionToken(mention)

export const mentionOfHref = (href: string) => (href.startsWith(HREF) ? parseMention(href.slice(HREF.length)) : null)

export const mentionsIn = (text: string): readonly Mention[] =>
  Array.from(text.matchAll(MENTION), ([token]) => parseMention(token)).filter((mention) => mention !== null)

export type MentionPart = string | (Mention & { readonly label: string; readonly opens: boolean })

function named(mention: Mention, { threads, artifacts }: MentionNames): Exclude<MentionPart, string> {
  const { kind, id } = mention
  if (kind === "secret") return { ...mention, label: id, opens: false }
  const titles = kind === "thread" ? threads : kind === "artifact" ? artifacts : {}
  const title = Object.hasOwn(titles, id) ? titles[id] : undefined
  return title === undefined
    ? { ...mention, label: copy(`mobile_mention_${kind}`), opens: false }
    : { ...mention, label: `@${title || copy("mobile_home_untitled")}`, opens: true }
}

export function mentionParts(text: string, names: MentionNames): readonly MentionPart[] {
  const parts: MentionPart[] = []
  let end = 0
  for (const match of text.matchAll(MENTION)) {
    const mention = parseMention(match[0])
    if (mention === null) continue
    if (match.index > end) parts.push(text.slice(end, match.index))
    parts.push(named(mention, names))
    end = match.index + match[0].length
  }
  if (end < text.length) parts.push(text.slice(end))
  return parts
}

export const plainMentions = (text: string, names: MentionNames) =>
  mentionParts(text, names)
    .map((part) => (typeof part === "string" ? part : part.label))
    .join("")

const escapeMarkdown = (text: string) => text.replace(/\s+/g, " ").replace(/[!-/:-@[-`{-~]/g, "\\$&")

const MENTION_IN_CODE = /^(`+)\s*(@(?:thread|terminal|artifact|secret):[\w-]+)\s*\1$/

export function linkMentions(markdown: string, names: MentionNames) {
  if (markdown.search(MENTION) === -1) return markdown
  const written = (text: string, links: boolean) =>
    mentionParts(text, names)
      .map((part) => {
        if (typeof part === "string") return part
        const label = escapeMarkdown(part.label)
        return links && part.opens ? `[${label}](${mentionHref(part)})` : label
      })
      .join("")
  return rewriteProse(markdown, {
    prose: (text) => written(text, true),
    code: (span) => written(MENTION_IN_CODE.exec(span)?.[2] ?? "", true) || span,
    linkLabel: (label) => written(label, false),
  })
}
