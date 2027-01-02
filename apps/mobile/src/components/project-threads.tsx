import type { Project, Thread } from "@shared/domain.ts"
import { useState } from "react"
import { FlatList, Pressable, StyleSheet, Text } from "react-native"
import { Icon } from "@/components/icon"
import { Rotate } from "@/components/motion"
import { ThreadRow } from "@/components/thread-row"
import { EmptyState } from "@/components/ui"
import { HIT, radius, subheading } from "@/constants/theme"
import { useActiveSignal, usePullRequestsActive, useThreadsActive } from "@/hooks/use-active"
import { useRowSignals } from "@/hooks/use-row-signals"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { projectPlaces, type ProjectThreadGroup, projectThreadGroups } from "@/lib/project-threads"
import { rowStatus } from "@/lib/row-reason"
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
  const threads = listedThreads(byId)
  const groups = projectThreadGroups(
    project.id,
    conversation.id,
    threads,
    projectPlaces(projects, threads),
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
      ListEmptyComponent={<EmptyState icon="Flow" title={copy("project_threads_empty")} />}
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
  count: { fontWeight: "400", fontVariant: ["tabular-nums"] },
})
