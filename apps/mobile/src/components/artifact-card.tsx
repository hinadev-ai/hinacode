import { outputText, publishedArtifact, publishedKind, publishedTitle } from "@shared/agent.ts"
import { publishPreview } from "@shared/compactTranscript.ts"
import type { MessagePart } from "@shared/domain.ts"
import { type DocumentOutline, outlineSections } from "@shared/documentOutline.ts"
import { StyleSheet, Text, View } from "react-native"
import { ArtifactThumbnail, PublishedThumbnail } from "@/components/artifact-thumbnail"
import { Icon } from "@/components/icon"
import { FadeIn, PressableScale, Pulse } from "@/components/motion"
import { radius } from "@/constants/theme"
import { useThreadServer } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { artifactKinds, openArtifact } from "@/lib/artifact-kinds"
import { copy } from "@/lib/copy"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

const summaryOf = (outline: DocumentOutline | null) => {
  if (outline === null) return null
  if (outline.lede !== null) return outline.lede
  const { shown, more } = outlineSections(outline.blocks)
  if (shown.length === 0) return null
  const listed = shown.join(copy("mobile_artifact_sections_separator"))
  return more > 0 ? copy("mobile_artifact_card_more_sections", { sections: listed, count: String(more) }) : listed
}

export function ArtifactCard({ part, threadId }: { part: ToolCall; threadId: string }) {
  const theme = useTheme()
  const kind = publishedKind(part.name) ?? "page"
  const preview = publishPreview(part.input)
  const result = part.output === undefined ? null : outputText(part.output)
  const published = result === null ? null : publishedArtifact(result)
  const title =
    preview.title ?? (result === null ? null : publishedTitle(result)) ?? preview.outline?.title ?? artifactKinds[kind].untitled
  const summary = summaryOf(preview.outline)
  const label = artifactKinds[kind].label
  const publishing = part.status === "running"
  const openable = published !== null
  const server = useThreadServer(threadId)?.id

  const content = (
    <>
      {kind === "document" || published === null ? (
        <ArtifactThumbnail kind={kind} blocks={preview.outline?.blocks ?? []} loading={publishing} />
      ) : (
        <PublishedThumbnail kind={kind} artifact={{ id: published.id, version: published.version, server }} />
      )}
      <View style={styles.text}>
        <View style={styles.meta}>
          <Text style={[styles.metaText, { color: theme.textMuted }]}>{label}</Text>
          {publishing ? (
            <Pulse text={`· ${copy("mobile_artifact_card_publishing")}`} style={styles.metaText} />
          ) : (
            published !== null && (
              <Text style={[styles.metaText, styles.version, { color: theme.textMuted }]}>
                {`· ${copy("mobile_artifact_card_version", { version: String(published.version) })}`}
              </Text>
            )
          )}
        </View>
        <Text numberOfLines={1} style={[styles.title, { color: theme.text }]}>
          {title}
        </Text>
        {summary !== null && (
          <Text numberOfLines={2} style={[styles.summary, { color: theme.textMuted }]}>
            {summary}
          </Text>
        )}
      </View>
      {openable && <Icon name="ChevronRight" size={16} color={theme.textMuted} />}
    </>
  )

  return (
    <FadeIn enabled={publishing}>
      {openable ? (
        <PressableScale
          testID="artifact-card"
          accessibilityRole="button"
          accessibilityLabel={copy("mobile_artifact_open", { title })}
          accessibilityHint={summary ?? undefined}
          onPress={() => openArtifact(threadId, { id: published.id, kind, title })}
          style={[styles.card, { backgroundColor: theme.surface }]}
        >
          {content}
        </PressableScale>
      ) : (
        <View
          testID="artifact-card"
          accessible
          accessibilityLabel={`${label}, ${title}`}
          style={[styles.card, { backgroundColor: theme.surface }]}
        >
          {content}
        </View>
      )}
    </FadeIn>
  )
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderRadius: radius.lg,
    padding: 10,
    paddingEnd: 14,
    marginVertical: 2,
  },
  text: { flex: 1, minWidth: 0, gap: 2 },
  meta: { flexDirection: "row", alignItems: "center", gap: 4 },
  metaText: { fontSize: 12, lineHeight: 16 },
  version: { fontVariant: ["tabular-nums"] },
  title: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  summary: { fontSize: 13, lineHeight: 18 },
})
