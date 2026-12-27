import { router } from "expo-router"
import { startTransition, useState } from "react"
import { Platform, StyleSheet, type ViewStyle } from "react-native"
import { EnrichedMarkdownText, type MarkdownStyle } from "react-native-enriched-markdown"
import {
  PENDING_LINK_HREF,
  splitStreamingBlocks,
  stabilizeStreamingTail,
} from "@shared/streamingMarkdown.ts"
import { openMention } from "@/components/mention-text"
import { ImageLightbox } from "@/components/image-lightbox"
import { Colors, mono, type Palette, radius, SyntaxColors } from "@/constants/theme"
import { type Scheme, useScheme } from "@/hooks/use-theme"
import { useHostedImages } from "@/hooks/use-hosted-images"
import { useInteractiveReplies } from "@/hooks/use-interactive-replies"
import { useMentionNames } from "@/hooks/use-mention-names"
import { copy } from "@/lib/copy"
import { rewriteMarkdownExtras } from "@/lib/markdown-extras"
import { replaceInteractiveBlocks } from "@shared/interactiveBlocks.ts"
import { resolveFileLink } from "@/lib/markdown-paths"
import { linkMentions, mentionOfHref } from "@/lib/mentions"
import { openWebUrl } from "@/lib/open-url"
import "./markdown.css"

const HEADING_SIZES = [22, 20, 18, 16, 15, 15] as const
const BLOCK_GAP = 10

const MEASURES = {
  reply: { text: 15, line: 22, gap: BLOCK_GAP, headings: HEADING_SIZES, headingGaps: [0, 0, 0, 0, 0, 0] },
  document: { text: 16, line: 25, gap: 14, headings: [26, 21, 18, 16, 16, 16], headingGaps: [0, 18, 14, 10, 10, 10] },
} as const

export type MarkdownMeasure = keyof typeof MEASURES

function markdownStyle(
  theme: Palette,
  syntax: (typeof SyntaxColors)[Scheme],
  gutter: number,
  measure: MarkdownMeasure,
): MarkdownStyle {
  const { text, line, gap, headings, headingGaps } = MEASURES[measure]
  const heading = (depth: number) => {
    const size = headings[depth - 1]
    return {
      fontSize: size,
      lineHeight: Math.round(size * 1.35),
      fontWeight: depth <= 2 ? "700" : "600",
      color: theme.text,
      marginTop: headingGaps[depth - 1],
      marginBottom: measure === "document" && depth <= 2 ? gap - 4 : BLOCK_GAP,
    }
  }
  return {
    paragraph: { fontSize: text, lineHeight: line, color: theme.text, marginTop: 0, marginBottom: gap },
    h1: heading(1),
    h2: heading(2),
    h3: heading(3),
    h4: heading(4),
    h5: heading(5),
    h6: heading(6),
    strong: { color: theme.text },
    strikethrough: { color: theme.textMuted },
    link: { color: theme.link, underline: true },
    code: { fontFamily: mono, fontSize: 14, color: theme.text, backgroundColor: theme.surface, borderColor: theme.border },
    codeBlock: {
      fontFamily: mono,
      fontSize: 13,
      lineHeight: 19,
      color: syntax.plain,
      backgroundColor: theme.surface,
      borderWidth: 0,
      borderRadius: radius.sm,
      padding: 12,
      marginBottom: gap,
      syntaxColors: {
        keyword: syntax.keyword,
        operator: syntax.operator,
        string: syntax.string,
        number: syntax.number,
        constant: syntax.constant,
        comment: syntax.comment,
        function: syntax.function,
        type: syntax.type,
      },
    },
    blockquote: {
      color: theme.text,
      backgroundColor: "transparent",
      borderColor: theme.border,
      borderWidth: 3,
      gapWidth: 12,
      marginBottom: gap,
    },
    list: {
      fontSize: text,
      lineHeight: line,
      color: theme.text,
      bulletColor: theme.textMuted,
      markerColor: theme.textMuted,
      itemSpacing: 4,
      marginBottom: gap,
    },
    table: {
      fontSize: 14,
      lineHeight: 20,
      color: theme.text,
      headerTextColor: theme.text,
      headerBackgroundColor: theme.background,
      rowEvenBackgroundColor: theme.background,
      rowOddBackgroundColor: theme.surface,
      borderColor: theme.border,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: radius.sm,
      horizontalOverflow: gutter,
      marginBottom: gap,
    },
    taskList: {
      checkedColor: theme.primary,
      borderColor: theme.textMuted,
      checkmarkColor: theme.onPrimary,
      checkedTextColor: theme.textMuted,
    },
    thematicBreak: { color: theme.border, height: StyleSheet.hairlineWidth, marginTop: 4, marginBottom: gap + 4 },
    // FIXME: On Android a `maxHeight` image box draws taller than the layout reserves and cuts off the reply's end, so the height is fixed.
    image: { borderRadius: radius.md, height: 240, resizeMode: "contain", marginBottom: gap },
  }
}

const STYLES = new Map<string, MarkdownStyle>()

function stylesFor(scheme: Scheme, gutter: number, measure: MarkdownMeasure) {
  const key = `${scheme}:${gutter}:${measure}`
  const cached = STYLES.get(key)
  if (cached !== undefined) return cached
  const style = markdownStyle(Colors[scheme], SyntaxColors[scheme], gutter, measure)
  STYLES.set(key, style)
  return style
}

const CONTAINER = Platform.OS === "web" ? ({ overflowWrap: "break-word" } as ViewStyle) : undefined

const FLAGS = { latexMath: false }

function MarkdownBlock({
  text,
  root,
  folder,
  mentionedIn,
  style,
  onLinkPress,
  onImagePress,
}: {
  text: string
  root: string | null
  folder: string | undefined
  mentionedIn: string | undefined
  style: MarkdownStyle
  onLinkPress: (event: { url: string }) => void
  onImagePress: (event: { url: string }) => void
}) {
  const interactive = useInteractiveReplies(mentionedIn, text)
  const readable = interactive ? replaceInteractiveBlocks(text, ["", `> ${copy("mobile_chat_interactive")}`, ""]) : text
  const markdown = useHostedImages(readable, root, folder)
  const names = useMentionNames(mentionedIn === undefined ? "" : text, mentionedIn)
  const shown = rewriteMarkdownExtras(markdown)
  return (
    <EnrichedMarkdownText
      markdown={mentionedIn === undefined ? shown : linkMentions(shown, names)}
      flavor="github"
      markdownStyle={style}
      md4cFlags={FLAGS}
      containerStyle={CONTAINER}
      enableTaskListItemToggle={false}
      onLinkPress={onLinkPress}
      onImagePress={onImagePress}
    />
  )
}

function SettledBlocks({
  blocks,
  root,
  folder,
  mentionedIn,
  style,
  onLinkPress,
  onImagePress,
}: {
  blocks: ReadonlyArray<string>
  root: string | null
  folder: string | undefined
  mentionedIn: string | undefined
  style: MarkdownStyle
  onLinkPress: (event: { url: string }) => void
  onImagePress: (event: { url: string }) => void
}) {
  return (
    <>
      {blocks.map((block, index) => (
        <MarkdownBlock
          key={index}
          text={block}
          root={root}
          folder={folder}
          mentionedIn={mentionedIn}
          style={style}
          onLinkPress={onLinkPress}
          onImagePress={onImagePress}
        />
      ))}
    </>
  )
}

export function Markdown({
  text,
  root,
  folder,
  threadId,
  mentions = false,
  gutter = 0,
  measure = "reply",
  streaming = false,
}: {
  text: string
  root: string | null
  folder?: string
  threadId?: string
  mentions?: boolean
  gutter?: number
  measure?: MarkdownMeasure
  streaming?: boolean
}) {
  const mentionedIn = mentions ? threadId : undefined
  const [streamed] = useState(streaming)
  const scheme = useScheme()
  const [openImage, setOpenImage] = useState<string | null>(null)
  const style = stylesFor(scheme, gutter, measure)
  const useSplit = streamed || streaming
  const split = useSplit ? splitStreamingBlocks(text) : null
  const tailText = split === null ? text : streaming ? stabilizeStreamingTail(split.tail) : split.tail

  const onLinkPress = ({ url }: { url: string }) => {
    if (url === PENDING_LINK_HREF) return
    if (/^https?:/i.test(url)) return openWebUrl(url)
    const mention = mentionOfHref(url)
    if (mention !== null) return openMention(mention, threadId ?? "")
    if (threadId === undefined) return
    const path = resolveFileLink(url, root, folder)
    if (path !== null) router.push({ pathname: "/thread/[id]/file", params: { id: threadId, path } })
  }

  const onImagePress = ({ url }: { url: string }) => startTransition(() => setOpenImage(url))

  return (
    <>
      {split === null ? (
        <MarkdownBlock
          text={text}
          root={root}
          folder={folder}
          mentionedIn={mentionedIn}
          style={style}
          onLinkPress={onLinkPress}
          onImagePress={onImagePress}
        />
      ) : (
        <>
          <SettledBlocks
            blocks={split.settled}
            root={root}
            folder={folder}
            mentionedIn={mentionedIn}
            style={style}
            onLinkPress={onLinkPress}
            onImagePress={onImagePress}
          />
          {tailText !== "" && (
            <MarkdownBlock
              key={split.settled.length}
              text={tailText}
              root={root}
              folder={folder}
              mentionedIn={mentionedIn}
              style={style}
              onLinkPress={onLinkPress}
              onImagePress={onImagePress}
            />
          )}
        </>
      )}
      <ImageLightbox uri={openImage} onClose={() => startTransition(() => setOpenImage(null))} />
    </>
  )
}
