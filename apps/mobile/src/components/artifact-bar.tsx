import { useAtomValue } from "@effect/atom-react"
import type { Artifact } from "@shared/artifact.ts"
import type { Thread } from "@shared/domain.ts"
import { AsyncResult } from "effect/reactivity"
import { router } from "expo-router"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { BAR_TEXT_MAX_SCALE, HIT, radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { useThreadTitle } from "@/hooks/use-thread-title"
import { artifactKinds, artifactRoute } from "@/lib/artifact-kinds"
import { artifactNeighbours } from "@/lib/artifact-neighbours"
import { artifactsAtom } from "@/lib/artifacts"
import { copy } from "@/lib/copy"

const noArtifacts: readonly Artifact[] = []

export function ArtifactBar({ thread, artifactId }: { thread: Thread; artifactId: string }) {
  const theme = useTheme()
  const title = useThreadTitle(thread, copy("mobile_home_untitled"))
  const artifacts = AsyncResult.getOrElse(useAtomValue(artifactsAtom(undefined)), () => noArtifacts)
  const { previous, next, position, count } = artifactNeighbours(artifacts, thread.id, artifactId)
  const steps = position > 0 && count > 1
  const place = copy("mobile_artifact_position", { position: String(position), count: String(count) })

  return (
    <View style={[styles.bar, { borderTopColor: theme.border }]}>
      {steps && <Step label={copy("mobile_artifact_previous")} target={previous} threadId={thread.id} back />}
      <Pressable
        testID="artifact-thread"
        accessibilityRole="button"
        accessibilityLabel={copy("mobile_home_open_ticket", { title })}
        accessibilityValue={steps ? { text: place } : undefined}
        onPress={() => router.push({ pathname: "/thread/[id]/chat", params: { id: thread.id } })}
        style={({ pressed }) => [styles.thread, pressed && { backgroundColor: theme.surface }]}
      >
        <View style={styles.titleLine}>
          <Icon name="Chat" size={16} color={theme.textMuted} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={BAR_TEXT_MAX_SCALE}
            style={[styles.title, { color: theme.text }]}
          >
            {title}
          </Text>
          <Icon name="ChevronUp" size={16} color={theme.textMuted} />
        </View>
        {steps && (
          <Text maxFontSizeMultiplier={BAR_TEXT_MAX_SCALE} style={[styles.position, { color: theme.textMuted }]}>
            {place}
          </Text>
        )}
      </Pressable>
      {steps && <Step label={copy("mobile_artifact_next")} target={next} threadId={thread.id} />}
    </View>
  )
}

function Step({
  label,
  target,
  threadId,
  back = false,
}: {
  label: string
  target: Artifact | undefined
  threadId: string
  back?: boolean
}) {
  const theme = useTheme()
  const show = ({ id, kind = "page", title }: Artifact) =>
    router.replace(artifactRoute(threadId, { id, kind, title: title || artifactKinds[kind].untitled }))
  return (
    <Pressable
      testID={back ? "artifact-previous" : "artifact-next"}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={target?.title}
      accessibilityState={{ disabled: target === undefined }}
      disabled={target === undefined}
      onPress={() => target !== undefined && show(target)}
      style={({ pressed }) => [styles.step, pressed && { backgroundColor: theme.surface }]}
    >
      <View style={[back && styles.back, target === undefined && styles.unavailable]}>
        <Icon name="ChevronRight" size={20} color={theme.text} />
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  step: { width: HIT, height: HIT, alignItems: "center", justifyContent: "center", borderRadius: radius.md },
  back: { transform: [{ rotate: "180deg" }] },
  unavailable: { opacity: 0.3 },
  thread: {
    flex: 1,
    minWidth: 0,
    minHeight: HIT,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
    borderRadius: radius.md,
  },
  titleLine: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  title: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: "500" },
  position: { fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] },
})
