import type { Project, Thread } from "@shared/domain.ts"
import { allEnvironments } from "@shared/environmentFilter.ts"
import { useState } from "react"
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { Rotate } from "@/components/motion"
import { ThreadRow } from "@/components/thread-row"
import { Button, EmptyState } from "@/components/ui"
import { HIT, radius, subheading } from "@/constants/theme"
import { useActiveSignal, usePullRequestsActive, useThreadsActive } from "@/hooks/use-active"
import { useRowSignals } from "@/hooks/use-row-signals"
import { useShownServers } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { projectMembers, projectPlaces, type ProjectThreadGroup, projectThreadGroups } from "@/lib/project-threads"
import { rowStatus } from "@/lib/row-reason"
import { threadsOnServers } from "@/lib/thread-filter"
import { usePreferences } from "@/stores/preferences"
import { listedThreads } from "@/stores/threads"

const groupTitles: Record<ProjectThreadGroup, string> = {
  needsYou: copy("project_threads_needs_you"),
  review: copy("project_threads_review"),
  working: copy("project_threads_working"),
  finished: copy("project_threads_finished"),
  conversations: copy("mobile_project_conversations"),
  settled: copy("mobile_home_tab_settled"),
}

type Item =
  | { readonly key: string; readonly id: ProjectThreadGroup; readonly count: number; readonly open: boolean }
  | { readonly key: string; readonly thread: Thread }

export function ProjectThreads({ project, conversation }: { project: Project; conversation: Thread }) {
  const signal = useActiveSignal()
  const projects = useThreadsActive((state) => state.projects, signal)
  const byId = useThreadsActive((state) => state.byId, signal)
  const links = usePullRequestsActive((state) => state.linksByThread, signal)
  const summaries = usePullRequestsActive((state) => state.summaries, signal)
  const signals = useRowSignals()
  const [folded, setFolded] = useState<ReadonlySet<ProjectThreadGroup>>(() => new Set(["settled"]))
  const servers = useShownServers()
  const threads = listedThreads(byId)
  const places = projectPlaces(projects, threads)
  const shown = threadsOnServers(servers, projects, threads)
  const others = projectMembers(project.id, threads, places).filter(({ id }) => id !== conversation.id)
  const hidden = others.length - threadsOnServers(servers, projects, others).length
  const groups = projectThreadGroups(
    project.id,
    conversation.id,
    shown,
    places,
    signals,
    ({ id }) =>
      (links[id] ?? []).map(({ url }) => {
        const summary = summaries[url]
        return summary?.status === "ready" ? summary.value : undefined
      }),
  )
  const items = groups.flatMap((group): Item[] => {
    const open = !folded.has(group.id)
    return [
      { key: group.id, id: group.id, count: group.threads.length, open },
      ...(open ? group.threads.map((thread) => ({ key: thread.id, thread })) : []),
    ]
  })
  const toggle = (id: ProjectThreadGroup) => {
    const next = new Set(folded)
    if (!next.delete(id)) next.add(id)
    setFolded(next)
  }

  return (
    <FlatList
      testID="project-threads"
      data={items}
      keyExtractor={(item) => item.key}
      contentContainerStyle={styles.list}
      ListHeaderComponent={hidden === 0 ? undefined : <HiddenThreads count={hidden} />}
      ListEmptyComponent={hidden === 0 ? <EmptyState icon="Flow" title={copy("project_threads_empty")} /> : undefined}
      renderItem={({ item }) =>
        "thread" in item ? (
          <ThreadRow thread={item.thread} status={rowStatus(item.thread, signals)} showProject withinProject />
        ) : (
          <GroupHeading id={item.id} count={item.count} open={item.open} onToggle={() => toggle(item.id)} />
        )
      }
    />
  )
}

function HiddenThreads({ count }: { count: number }) {
  const theme = useTheme()
  return (
    <View style={styles.hidden}>
      <Text style={[styles.hiddenLabel, { color: theme.textMuted }]}>
        {copy("mobile_project_hidden", { count: String(count) })}
      </Text>
      <Button
        testID="project-show-hidden"
        label={copy("mobile_home_filter_reset")}
        onPress={() => usePreferences.getState().set({ environmentFilter: allEnvironments })}
      />
    </View>
  )
}

function GroupHeading({
  id,
  count,
  open,
  onToggle,
}: {
  id: ProjectThreadGroup
  count: number
  open: boolean
  onToggle: () => void
}) {
  const theme = useTheme()
  return (
    <Pressable
      testID={`project-group-${id}`}
      accessibilityRole="button"
      accessibilityLabel={`${groupTitles[id]}, ${count}`}
      aria-expanded={open}
      onPress={onToggle}
      style={({ pressed }) => [styles.heading, pressed && { backgroundColor: theme.surface }]}
    >
      <Text {...subheading} style={[styles.title, { color: theme.textResting }]}>
        {groupTitles[id]}
        <Text style={[styles.count, { color: theme.textMuted }]}>{`  ${count}`}</Text>
      </Text>
      <Rotate turned={open}>
        <Icon name="ChevronRight" size={16} color={theme.textMuted} />
      </Rotate>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: 8, paddingBottom: 24 },
  heading: {
    minHeight: HIT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    marginTop: 4,
    borderRadius: radius.md,
  },
  title: { flexShrink: 1, fontSize: 15, fontWeight: "600" },
  hidden: { flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 10 },
  hiddenLabel: { flex: 1, fontSize: 13, lineHeight: 18, fontVariant: ["tabular-nums"] },
  count: { fontWeight: "400", fontVariant: ["tabular-nums"] },
})
