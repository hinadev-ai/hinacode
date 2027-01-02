import type { Project, Thread } from "@shared/domain.ts"
import { router, useNavigation } from "expo-router"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { ProjectIcon } from "@/components/project-icon"
import { BAR_TEXT_MAX_SCALE, HIT, radius } from "@/constants/theme"
import { useActiveSignal, useThreadsActive } from "@/hooks/use-active"
import { useProjectOfThread } from "@/hooks/use-project-of-thread"
import { useRowSignals } from "@/hooks/use-row-signals"
import { useShownServers } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { openThread } from "@/lib/navigation"
import { conversationOf, nextWaiting, projectPlaces } from "@/lib/project-threads"
import { threadsOnServers } from "@/lib/thread-filter"
import { screensAbove } from "@/lib/thread-stack"
import { listedThreads } from "@/stores/threads"

export function ProjectBar({ thread }: { thread: Thread }) {
  const project = useProjectOfThread(thread)
  return project === undefined ? null : <Bar thread={thread} project={project} />
}

function Bar({ thread, project }: { thread: Thread; project: Project }) {
  const theme = useTheme()
  const navigation = useNavigation()
  const signal = useActiveSignal()
  const projects = useThreadsActive((state) => state.projects, signal)
  const byId = useThreadsActive((state) => state.byId, signal)
  const signals = useRowSignals()
  const servers = useShownServers()
  const threads = listedThreads(byId)
  const places = projectPlaces(projects, threads)
  const inConversation = thread.projectId === project.id
  const conversation = inConversation ? undefined : conversationOf(thread, project.id, threads, places)
  const { next, count } = nextWaiting(
    project.id,
    thread.id,
    threadsOnServers(servers, projects, threads),
    places,
    signals,
  )
  if (conversation === undefined && next === undefined) return null

  const returnTo = (id: string) => {
    const above = screensAbove(navigation.getState()?.routes ?? [], id)
    if (above !== null) router.dismiss(above)
    return above !== null
  }
  const openConversation = (id: string) => {
    if (!returnTo(id)) openThread(id)
  }
  const openNext = (id: string) => {
    if (inConversation) openThread(id)
    else if (!returnTo(id)) router.replace({ pathname: "/thread/[id]", params: { id } })
  }

  return (
    <View style={styles.bar}>
      {conversation !== undefined && (
        <Pressable
          testID="project-bar-conversation"
          accessibilityRole="link"
          accessibilityLabel={copy("mobile_home_open_ticket", { title: project.name })}
          onPress={() => openConversation(conversation.id)}
          style={({ pressed }) => [styles.link, styles.project, pressed && { backgroundColor: theme.surface }]}
        >
          <ProjectIcon projectId={project.id} kind="bot" size={14} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={BAR_TEXT_MAX_SCALE}
            style={[styles.label, { color: theme.textResting }]}
          >
            {project.name}
          </Text>
        </Pressable>
      )}
      {next !== undefined && (
        <Pressable
          testID="project-bar-next"
          accessibilityRole="button"
          accessibilityLabel={copy("mobile_project_waiting", { count: String(count) })}
          accessibilityHint={copy("mobile_home_open_ticket", { title: next.title || copy("mobile_home_untitled") })}
          onPress={() => openNext(next.id)}
          style={({ pressed }) => [styles.link, styles.next, pressed && { backgroundColor: theme.surface }]}
        >
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={BAR_TEXT_MAX_SCALE}
            style={[styles.label, styles.count, { color: theme.attention }]}
          >
            {copy("mobile_project_waiting", { count: String(count) })}
          </Text>
          <Icon name="ChevronRight" size={16} color={theme.attention} />
        </Pressable>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8 },
  link: {
    minHeight: HIT,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 8,
    borderRadius: radius.md,
  },
  project: { flexShrink: 1, minWidth: 0 },
  next: { flexShrink: 0, marginLeft: "auto" },
  label: { flexShrink: 1, fontSize: 14, lineHeight: 19, fontWeight: "500" },
  count: { fontVariant: ["tabular-nums"] },
})
