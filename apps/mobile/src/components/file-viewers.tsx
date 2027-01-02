import type { FsFileContent } from "@shared/domain.ts"
import { useAtomValue } from "@effect/atom-react"
import { Effect } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { FlatList, Image, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native"
import { Flash } from "@/components/flash"
import { Markdown } from "@/components/markdown"
import { EmptyState, Notice, type Segment, SegmentedControl } from "@/components/ui"
import { mono, READABLE_WIDTH, SyntaxColors } from "@/constants/theme"
import { useScheme, useTheme } from "@/hooks/use-theme"
import { type CodeLine, codeLines } from "@/lib/code-lines"
import { copy } from "@/lib/copy"
import { basename, dirname } from "@/lib/file-kinds"
import { useHighlight } from "@/lib/highlight"
import { familyOf } from "@/lib/remote"

export function FileTitle({ path }: { path: string }) {
  const theme = useTheme()
  const { width } = useWindowDimensions()
  const folder = dirname(path)
  return (
    <View style={[styles.title, { maxWidth: width - TITLE_INSET }]}>
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        ellipsizeMode="middle"
        style={[styles.titleName, { color: theme.text }]}
      >
        {basename(path)}
      </Text>
      {folder !== "" && (
        <Text numberOfLines={1} ellipsizeMode="head" style={[styles.titleFolder, { color: theme.textMuted }]}>
          {folder}
        </Text>
      )}
    </View>
  )
}

const TruncatedNotice = ({ truncated }: { truncated: boolean }) =>
  truncated ? (
    <View style={styles.notice}>
      <Notice text={copy("mobile_files_truncated")} tone="attention" />
    </View>
  ) : null

export function TextContent({
  file,
  path,
  line = null,
  binary,
}: {
  file: FsFileContent
  path: string
  line?: number | null
  binary: ReactNode
}) {
  if (file.binary) return binary
  if (file.content === "") return <EmptyState icon="FileText" title={copy("mobile_files_empty_file")} />
  return <CodeView path={path} content={file.content} line={line} truncated={file.truncated} />
}

export const BinaryFile = () => (
  <EmptyState icon="File" title={copy("mobile_files_binary")} hint={copy("mobile_files_binary_hint")} />
)

type MarkdownView = "preview" | "source"

const markdownViews: readonly Segment<MarkdownView>[] = [
  { value: "preview", label: copy("mobile_files_preview") },
  { value: "source", label: copy("mobile_files_source") },
]

export function MarkdownContent({
  file,
  root,
  path,
  line = null,
  threadId,
}: {
  file: FsFileContent
  root: string | null
  path: string
  line?: number | null
  threadId: string
}) {
  const [view, setView] = useState<MarkdownView>(line === null ? "preview" : "source")
  return (
    <View style={styles.flex}>
      <SegmentedControl
        accessibilityLabel={copy("mobile_files_view_label")}
        segments={markdownViews}
        value={view}
        onChange={setView}
        style={styles.segments}
      />
      {view === "preview" ? (
        <ScrollView contentContainerStyle={styles.markdown}>
          <TruncatedNotice truncated={file.truncated} />
          <Markdown text={file.content} root={root} folder={dirname(path)} threadId={threadId} gutter={PAGE_PADDING} />
        </ScrollView>
      ) : (
        <CodeView path={path} content={file.content} line={line} truncated={file.truncated} />
      )}
    </View>
  )
}

const HIGHLIGHT_LIMIT = 300_000
const PAGE_PADDING = 16
const LINE_HEIGHT = 18
const DIGIT_WIDTH = 7.4
const TITLE_INSET = 120
const JUMP_STEPS = 80

function highlightable(content: string) {
  if (content.length <= HIGHLIGHT_LIMIT) return content
  const cut = content.lastIndexOf("\n", HIGHLIGHT_LIMIT)
  return content.slice(0, cut === -1 ? HIGHLIGHT_LIMIT : cut)
}

function CodeView({
  path,
  content,
  line,
  truncated,
}: {
  path: string
  content: string
  line: number | null
  truncated: boolean
}) {
  const theme = useTheme()
  const colors = SyntaxColors[useScheme()]
  const { spans } = useHighlight(path, highlightable(content))
  const lines = codeLines(content, spans)
  const target = line === null ? null : Math.min(line, lines.length) - 1
  const list = useRef<FlatList<CodeLine>>(null)
  const attempts = useRef(0)
  const gutterWidth = Math.ceil(String(lines.length).length * DIGIT_WIDTH) + 12

  useEffect(() => {
    if (target === null) return
    const frame = requestAnimationFrame(() =>
      list.current?.scrollToIndex({ index: target, viewPosition: 0.3, animated: false }),
    )
    return () => cancelAnimationFrame(frame)
  }, [target])

  return (
    <FlatList
      ref={list}
      data={lines}
      keyExtractor={(_, index) => String(index)}
      ListHeaderComponent={<TruncatedNotice truncated={truncated} />}
      initialNumToRender={60}
      maxToRenderPerBatch={60}
      windowSize={15}
      contentContainerStyle={styles.code}
      onScrollToIndexFailed={({ index, highestMeasuredFrameIndex }) => {
        if (attempts.current >= JUMP_STEPS) return
        attempts.current += 1
        list.current?.scrollToIndex({ index: highestMeasuredFrameIndex, animated: false })
        setTimeout(() => list.current?.scrollToIndex({ index, viewPosition: 0.3, animated: false }), 50)
      }}
      renderItem={({ item, index }) => (
        <View style={styles.codeRow}>
          {index === target && <Flash />}
          <Text
            accessibilityElementsHidden
            importantForAccessibility="no"
            style={[styles.gutter, { width: gutterWidth, color: theme.textMuted }]}
          >
            {index + 1}
          </Text>
          <Text selectable style={[styles.codeText, { color: colors.plain }]}>
            {item.length === 0
              ? " "
              : item.map((span, key) => (
                  <Text key={key} style={[{ color: colors[span.type] }, span.type === "comment" && styles.comment]}>
                    {span.text.replace(/\t/g, "  ")}
                  </Text>
                ))}
          </Text>
        </View>
      )}
    />
  )
}

export function ImageContent({ uri, name, fallback }: { uri: string; name: string; fallback: ReactNode }) {
  const [broken, setBroken] = useState(false)
  if (broken) return fallback
  return (
    <ScrollView
      maximumZoomScale={4}
      minimumZoomScale={1}
      centerContent
      contentContainerStyle={styles.media}
      style={styles.flex}
    >
      <FittedImage uri={uri} label={copy("mobile_files_image_label", { name })} onError={() => setBroken(true)} />
    </ScrollView>
  )
}

// FIXME: `onLoad` reports no size on react-native-web, so the image is measured on its own.
const imageSize = familyOf((uri: string) =>
  Atom.make(
    Effect.callback<{ width: number; height: number } | null>((resume) =>
      Image.getSize(
        uri,
        (width, height) => resume(Effect.succeed(width > 0 && height > 0 ? { width, height } : null)),
        () => resume(Effect.succeed(null)),
      ),
    ),
  ),
)

function FittedImage({ uri, label, onError }: { uri: string; label: string; onError: () => void }) {
  const theme = useTheme()
  const size = AsyncResult.getOrElse(useAtomValue(imageSize(uri)), () => null)
  return (
    <Image
      source={{ uri }}
      accessibilityRole="image"
      accessibilityLabel={label}
      resizeMode="contain"
      onError={onError}
      style={[
        styles.image,
        { backgroundColor: theme.surface },
        size !== null && { aspectRatio: size.width / size.height, maxWidth: Math.max(size.width, 96) },
      ]}
    />
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  title: { alignItems: Platform.OS === "ios" ? "center" : "flex-start" },
  titleName: { fontSize: 16, fontWeight: "600" },
  titleFolder: { fontSize: 12, fontFamily: mono },
  notice: { paddingHorizontal: 12, paddingVertical: 8 },
  segments: { margin: 12 },
  markdown: { width: "100%", maxWidth: READABLE_WIDTH, alignSelf: "center", padding: PAGE_PADDING, gap: 12 },
  code: { paddingVertical: 8 },
  codeRow: { flexDirection: "row", alignItems: "flex-start", paddingHorizontal: 12 },
  gutter: {
    fontFamily: mono,
    fontSize: 12,
    lineHeight: LINE_HEIGHT,
    textAlign: "right",
    paddingRight: 12,
    fontVariant: ["tabular-nums"],
  },
  // FIXME: A browser keeps a flex item as wide as its longest token unless it may shrink, so a long one ran off screen.
  codeText: { flex: 1, minWidth: 0, fontFamily: mono, fontSize: 12, lineHeight: LINE_HEIGHT },
  comment: { fontStyle: "italic" },
  media: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 16 },
  image: { width: "100%", aspectRatio: 1 },
})
