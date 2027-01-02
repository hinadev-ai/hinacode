import type { PullRequestLink } from "@shared/domain.ts"
import { useState } from "react"
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native"
import { Spinner } from "@/components/motion"
import { useReadPullRequests } from "@/components/pull-request-badge"
import { ProjectIcon } from "@/components/project-icon"
import { ServerMark, serverLabel } from "@/components/server-mark"
import { ThreadActionsTarget } from "@/components/thread-actions"
import { Notice } from "@/components/ui"
import { radius, subheading } from "@/constants/theme"
import { useActiveSignal, usePullRequestsActive } from "@/hooks/use-active"
import { useProjectServer, useSeveralServers } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { openThread } from "@/lib/navigation"
import type { ProjectSummary } from "@/lib/project-threads"
import { createThread } from "@/lib/start-thread"

const TILE_WIDTH = 176
const noLinks: readonly PullRequestLink[] = []
const LARGEST_TILE = 1.7
const TILE_TEXT_HEIGHT = 64
const TILE_PADDING = 12
const ICON = 18

const restingState = ({ waiting, working, review, finished }: ProjectSummary) => {
  const counts = [
    working > 0 && copy("bot_bar_running", { count: String(working) }),
    review > 0 && copy("mobile_project_review", { count: String(review) }),
    finished > 0 && copy("mobile_project_finished", { count: String(finished) }),
  ].filter((part) => part !== false)
  if (counts.length > 0) return counts.join(" · ")
  return waiting > 0 ? null : copy("mobile_status_idle")
}

export function ProjectRail({ summaries }: { summaries: readonly ProjectSummary[] }) {
  const theme = useTheme()
  if (summaries.length === 0) return null
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" {...subheading} style={[styles.title, { color: theme.text }]}>
        {copy("bots_title")}
      </Text>
      <ScrollView
        testID="project-rail"
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.bleed}
        contentContainerStyle={styles.rail}
      >
        {summaries.map((summary) => (
          <ProjectTile key={summary.project.id} summary={summary} />
        ))}
      </ScrollView>
      {summaries.flatMap(({ unsettled }) =>
        unsettled.map(({ id }) => <PullRequestReader key={id} threadId={id} />),
      )}
    </View>
  )
}

function PullRequestReader({ threadId }: { threadId: string }) {
  useReadPullRequests(usePullRequestsActive((state) => state.linksByThread[threadId], useActiveSignal()) ?? noLinks)
  return null
}

function ProjectTile({ summary }: { summary: ProjectSummary }) {
  const theme = useTheme()
  const { fontScale } = useWindowDimensions()
  const { project, conversation, waiting } = summary
  const server = useProjectServer(project.id)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const needs = waiting > 0 ? copy("mobile_project_waiting", { count: String(waiting) }) : null
  const resting = restingState(summary)
  const several = useSeveralServers()
  const machine = several && server !== undefined ? serverLabel(server) : null
  const label = [project.name, copy("mobile_project"), needs, resting, machine]
    .filter((part) => part !== null)
    .join(", ")
  const width = TILE_WIDTH * Math.min(Math.max(fontScale, 1), LARGEST_TILE)

  const start = async () => {
    setStarting(true)
    setError(null)
    try {
      openThread((await createThread(project)).id)
    } catch (cause) {
      setError(errorText(cause))
    }
    setStarting(false)
  }

  const body = (pressed: boolean) => (
    <View
      style={[
        styles.tile,
        { width, minHeight: TILE_TEXT_HEIGHT * fontScale + 2 * (TILE_PADDING + 1) },
        { backgroundColor: pressed ? theme.surface : theme.card, borderColor: theme.border },
      ]}
    >
      <View style={styles.heading}>
        {starting ? (
          <Spinner size={ICON} color={theme.textMuted} />
        ) : (
          <ProjectIcon projectId={project.id} kind="bot" size={ICON} />
        )}
        <Text numberOfLines={1} style={[styles.name, { color: theme.text }]}>
          {project.name}
        </Text>
      </View>
      {needs !== null && (
        <Text numberOfLines={1} style={[styles.state, styles.needs, { color: theme.attention }]}>
          {needs}
        </Text>
      )}
      {resting !== null && (
        <Text numberOfLines={2} style={[styles.state, { color: theme.textMuted }]}>
          {resting}
        </Text>
      )}
      <ServerMark server={server} />
    </View>
  )

  if (conversation !== undefined)
    return (
      <ThreadActionsTarget thread={conversation} testID={`project-${project.id}`} accessibilityLabel={label}>
        {body}
      </ThreadActionsTarget>
    )
  return (
    <View style={{ width }}>
      <Pressable
        testID={`project-${project.id}`}
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={starting}
        onPress={() => void start()}
      >
        {({ pressed }) => body(pressed)}
      </Pressable>
      {error !== null && <Notice text={error} tone="danger" />}
    </View>
  )
}

const styles = StyleSheet.create({
  section: { gap: 10, paddingTop: 16 },
  title: { fontSize: 17, fontWeight: "600", paddingHorizontal: 8 },
  bleed: { marginHorizontal: -8 },
  rail: { gap: 10, paddingHorizontal: 16 },
  tile: { gap: 4, padding: TILE_PADDING, borderWidth: 1, borderRadius: radius.lg },
  heading: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: "600" },
  state: { fontSize: 13, lineHeight: 18, fontVariant: ["tabular-nums"] },
  needs: { fontWeight: "500" },
})
