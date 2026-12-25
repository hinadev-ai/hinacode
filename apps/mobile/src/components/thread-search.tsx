import type { Thread, ThreadSearchHit } from "@shared/domain.ts"
import { useAtomValue } from "@effect/atom-react"
import { Cause, Effect } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import type { ReactNode } from "react"
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import Animated, { useReducedMotion } from "react-native-reanimated"
import { GroupedCard, SectionHeading } from "@/components/grouped-card"
import { Icon } from "@/components/icon"
import { PressableScale, Reveal, Spinner } from "@/components/motion"
import { ThreadActionsTarget } from "@/components/thread-actions"
import { EmptyState, Notice } from "@/components/ui"
import { cssEase, duration } from "@/constants/motion"
import { HIT, type Palette, radius } from "@/constants/theme"
import { threadStatusLabel } from "@/constants/thread-status"
import { useNow } from "@/hooks/use-now"
import { useProjectOfThread } from "@/hooks/use-project-of-thread"
import { useThreadFilter } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { request, type RpcError } from "@/lib/connection"
import { useMentionNames } from "@/hooks/use-mention-names"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { selectionTap } from "@/lib/haptics"
import { matchParts } from "@/lib/match-parts"
import { hitPreview } from "@/lib/message-preview"
import { openThread } from "@/lib/navigation"
import { placeLabel, projectPlaces } from "@/lib/project-threads"
import { familyOf, beforeFirstHandshake } from "@/lib/remote"
import { relativeTime } from "@/lib/relative-time"
import { hitsWithinFilter, withinFilter } from "@/lib/thread-filter"
import { listedThreads, matchThreads, useThreads } from "@/stores/threads"

const THREAD_LIMIT = 20
const MESSAGE_LIMIT = 30
const MIN_MESSAGE_QUERY = 2
const DEBOUNCE_MS = 150

type MessageSearch =
  | { readonly state: "idle" }
  | { readonly state: "loading" }
  | { readonly state: "done"; readonly hits: readonly ThreadSearchHit[] }
  | { readonly state: "error"; readonly error: string }

const messageSearch = familyOf((query: string) =>
  Atom.make((get) => {
    if (beforeFirstHandshake(get)) return Effect.never
    return Effect.sleep(DEBOUNCE_MS).pipe(Effect.andThen(request("search.threads", { query, limit: MESSAGE_LIMIT })))
  }),
)

const idleSearch = Atom.make(AsyncResult.initial<readonly ThreadSearchHit[], RpcError>())

function useMessageSearch(query: string): MessageSearch {
  const trimmed = query.trim()
  const searched = trimmed.length >= MIN_MESSAGE_QUERY
  const result = useAtomValue(searched ? messageSearch(trimmed) : idleSearch)
  if (!searched) return { state: "idle" }
  if (AsyncResult.isSuccess(result)) return { state: "done", hits: result.value }
  if (AsyncResult.isFailure(result)) return { state: "error", error: errorText(Cause.squash(result.cause)) }
  return { state: "loading" }
}

export type SearchScope = "all" | "threads" | "messages"

const scopes: readonly { value: SearchScope; label: string }[] = [
  { value: "all", label: copy("mobile_search_scope_all") },
  { value: "threads", label: copy("mobile_search_threads") },
  { value: "messages", label: copy("mobile_search_messages") },
]

export function ScopeChips({ value, onChange }: { value: SearchScope; onChange: (scope: SearchScope) => void }) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const transition = {
    transitionDuration: reduced ? 0 : duration.fast,
    transitionTimingFunction: cssEase.out,
  }
  return (
    <View accessibilityRole="tablist" accessibilityLabel={copy("mobile_search_scope")} style={styles.chips}>
      {scopes.map((scope) => {
        const selected = scope.value === value
        return (
          <PressableScale
            key={scope.value}
            testID={`search-scope-${scope.value}`}
            accessibilityRole="tab"
            accessibilityLabel={scope.label}
            accessibilityState={{ selected }}
            aria-selected={selected}
            hitSlop={{ top: 4, bottom: 4 }}
            onPress={() => {
              if (!selected) selectionTap()
              onChange(scope.value)
            }}
          >
            <Animated.View
              style={[
                styles.chip,
                {
                  backgroundColor: selected ? theme.text : theme.card,
                  borderColor: selected ? theme.text : theme.border,
                  transitionProperty: ["backgroundColor", "borderColor"],
                  ...transition,
                },
              ]}
            >
              <Animated.Text
                style={[
                  styles.chipLabel,
                  {
                    color: selected ? theme.background : theme.text,
                    transitionProperty: "color",
                    ...transition,
                  },
                ]}
              >
                {scope.label}
              </Animated.Text>
            </Animated.View>
          </PressableScale>
        )
      })}
    </View>
  )
}

export function SearchResults({
  query,
  scope = "all",
  nativeHeader = false,
  header,
}: {
  query: string
  scope?: SearchScope
  nativeHeader?: boolean
  header?: ReactNode
}) {
  const theme = useTheme()
  const projects = useThreads((state) => state.projects)
  const byId = useThreads((state) => state.byId)
  const filter = useThreadFilter()
  const all = listedThreads(byId)
  const places = projectPlaces(projects, all)
  const listed = withinFilter(filter, projects, all, places)
  const threads =
    scope === "messages" ? [] : matchThreads(listed.threads, projects, query, places).slice(0, THREAD_LIMIT)
  const search = useMessageSearch(scope === "threads" ? "" : query)
  const messages =
    search.state === "done" ? { ...search, hits: hitsWithinFilter(filter, projects, search.hits, places) } : search
  const hits = messages.state === "done" ? messages.hits : []
  const empty = threads.length === 0 && hits.length === 0 && messages.state !== "loading"

  return (
    <ScrollView
      testID="search-results"
      style={nativeHeader ? { backgroundColor: theme.background } : undefined}
      contentInsetAdjustmentBehavior={nativeHeader ? "automatic" : "never"}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={styles.list}
    >
      {header}
      {query.trim() === "" ? (
        <EmptyState icon="Search" title={copy("mobile_search_start")} />
      ) : (
        <>
          {threads.length > 0 && (
            <View>
              <SectionHeading label={copy("mobile_search_threads")} count={threads.length} />
              <GroupedCard>
                {threads.map((thread) => (
                  <ThreadHitRow key={thread.id} thread={thread} query={query} />
                ))}
              </GroupedCard>
            </View>
          )}
          {hits.length > 0 && (
            <View>
              <SectionHeading label={copy("mobile_search_messages")} count={hits.length} />
              <GroupedCard>
                {hits.map((hit) => (
                  <MessageHitRow key={hit.messageId} hit={hit} query={query} />
                ))}
              </GroupedCard>
            </View>
          )}
          {messages.state === "loading" && (
            <Reveal style={styles.status}>
              <Spinner color={theme.textMuted} />
              <Text style={[styles.statusText, { color: theme.textMuted }]}>{copy("mobile_search_searching")}</Text>
            </Reveal>
          )}
          {messages.state === "error" && <Notice text={messages.error} tone="danger" />}
          {empty && messages.state !== "error" && (
            <EmptyState icon="Search" title={copy("mobile_search_empty")} hint={copy("mobile_search_empty_hint")} />
          )}
        </>
      )}
    </ScrollView>
  )
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const theme = useTheme()
  return matchParts(text, query).map((part) =>
    part.match ? (
      <Text key={part.start} style={[styles.match, { color: theme.primary }]}>
        {part.text}
      </Text>
    ) : (
      part.text
    ),
  )
}

const dotColor = (theme: Palette, status: Thread["status"]) =>
  status === "awaiting_approval" ? theme.attention : status === "running" ? theme.running : theme.surfaceStrong

function ThreadHitRow({ thread, query }: { thread: Thread; query: string }) {
  const theme = useTheme()
  const now = useNow()
  const folder = useThreads((state) => state.projects.find((entry) => entry.id === thread.projectId)?.name)
  const owner = useProjectOfThread(thread)
  const project = placeLabel(thread, owner, folder)
  const title = thread.title || copy("mobile_home_untitled")
  const status =
    thread.status === "awaiting_approval" || thread.status === "running"
      ? threadStatusLabel[thread.status]
      : relativeTime(thread.updatedAt, now)
  return (
    <ThreadActionsTarget
      thread={thread}
      testID={`thread-hit-${thread.id}`}
      accessibilityLabel={[title, project, status].filter(Boolean).join(", ")}
    >
      {(pressed) => (
        <View style={[styles.row, styles.threadRow, pressed && { backgroundColor: theme.surface }]}>
          <View
            importantForAccessibility="no"
            accessibilityElementsHidden
            style={[styles.dot, { backgroundColor: dotColor(theme, thread.status) }]}
          />
          <View style={styles.rowBody}>
            <Text numberOfLines={2} style={[styles.title, { color: theme.text }]}>
              <Highlighted text={title} query={query} />
            </Text>
            <Text numberOfLines={1} style={[styles.meta, { color: theme.textMuted }]}>
              {project !== undefined && project !== "" && (
                <>
                  <Highlighted text={project} query={query} />
                  {" · "}
                </>
              )}
              {status}
            </Text>
          </View>
        </View>
      )}
    </ThreadActionsTarget>
  )
}

function MessageHitRow({ hit, query }: { hit: ThreadSearchHit; query: string }) {
  const theme = useTheme()
  const now = useNow()
  const title = hit.threadTitle || copy("mobile_home_untitled")
  const time = relativeTime(hit.at, now)
  const snippet = hitPreview(hit, useMentionNames(hit.snippet))
  return (
    <Pressable
      testID={`message-hit-${hit.messageId}`}
      accessibilityRole="button"
      accessibilityLabel={[title, snippet, time].join(", ")}
      onPress={() => openThread(hit.threadId, hit.messageId, query.trim())}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.surface }]}
    >
      <View style={styles.hitHeader}>
        <Icon name="Chat" size={13} color={theme.textMuted} />
        <Text numberOfLines={1} style={[styles.hitTitle, { color: theme.textMuted }]}>
          {title}
        </Text>
        <Text style={[styles.hitTime, { color: theme.textMuted }]}>{time}</Text>
      </View>
      <Text numberOfLines={3} style={[styles.snippet, { color: theme.text }]}>
        <Highlighted text={snippet} query={query} />
      </Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: 16, paddingBottom: 32 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 4, paddingBottom: 4 },
  chip: {
    minHeight: HIT - 8,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipLabel: { fontSize: 15, fontWeight: "500" },
  status: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 20 },
  statusText: { fontSize: 13 },
  row: { minHeight: HIT, paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
  threadRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  dot: { width: 10, height: 10, borderRadius: radius.full, marginTop: 6 },
  rowBody: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 16, lineHeight: 22 },
  meta: { fontSize: 13, lineHeight: 18 },
  hitHeader: { flexDirection: "row", alignItems: "center", gap: 6 },
  hitTitle: { flex: 1, fontSize: 13 },
  hitTime: { fontSize: 13, fontVariant: ["tabular-nums"] },
  snippet: { fontSize: 15, lineHeight: 21 },
  match: { fontWeight: "700" },
})
