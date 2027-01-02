import type { Project, Thread } from "@shared/domain.ts"
import { router } from "expo-router"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { BackHandler, type FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native"
import Animated, {
  LayoutAnimationConfig,
  type SharedValue,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"
import { Icon, type IconName } from "@/components/icon"
import { Reveal, Rotate, Spinner } from "@/components/motion"
import { ProjectRail } from "@/components/project-rail"
import { SearchField } from "@/components/search-field"
import { HomeOverview } from "@/components/home-summary"
import { ServerMark } from "@/components/server-mark"
import { SectionLabel, ThreadRow } from "@/components/thread-row"
import { resetThreadFilter, ThreadFilterPill } from "@/components/thread-filter"
import { SearchResults } from "@/components/thread-search"
import { Button, EmptyState, IconButton, Notice, type Tab, UnderlineTabs } from "@/components/ui"
import { UsageSheet } from "@/components/usage-sheet"
import { duration, ease, listLayout } from "@/constants/motion"
import { HIT, radius } from "@/constants/theme"
import { useActiveSignal, useThreadsActive } from "@/hooks/use-active"
import { HeldHistoriesContext, useHeldWhileTouched } from "@/hooks/use-held-while-touched"
import { useRowSignals } from "@/hooks/use-row-signals"
import { serverName, useProjectServer, useThreadFilter } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { useConnection } from "@/lib/connection"
import { errorText } from "@/lib/error-text"
import { type HomeGroups, homeGroups } from "@/lib/home-groups"
import { homeStatus } from "@/lib/home-status"
import { openThread } from "@/lib/navigation"
import type { HomeTab } from "@/lib/preferences"
import { projectIcon } from "@/lib/projects"
import { placesWithTile, type ProjectPlaces, projectPlaces, projectSummaries } from "@/lib/project-threads"
import { type RowSignals, type RowStatus, rowStatus } from "@/lib/row-reason"
import { createThread } from "@/lib/start-thread"
import { withinFilter } from "@/lib/thread-filter"
import { usePreferences } from "@/stores/preferences"
import {
  archivedThreads,
  listedThreads,
  sortThreads,
  useThreads,
} from "@/stores/threads"

export function HomeActions({ onNewThread }: { onNewThread: () => void }) {
  const [usageOpen, setUsageOpen] = useState(false)
  return (
    <View style={styles.actions}>
      <IconButton
        testID="usage-button"
        icon="RiProgress4Line"
        accessibilityLabel={copy("usage_title")}
        onPress={() => setUsageOpen(true)}
      />
      <IconButton
        testID="pull-requests-button"
        icon="RiGitPullRequestLine"
        accessibilityLabel={copy("mobile_overview_pull_requests")}
        onPress={() => router.dismissTo("/pull-requests")}
      />
      <IconButton
        testID="new-thread-button"
        icon="Plus"
        accessibilityLabel={copy("mobile_home_new_thread")}
        onPress={onNewThread}
      />
      <IconButton
        testID="settings-button"
        icon="Settings"
        accessibilityLabel={copy("mobile_settings_title")}
        onPress={() => router.dismissTo("/settings")}
      />
      <UsageSheet open={usageOpen} onClose={() => setUsageOpen(false)} />
    </View>
  )
}

export function HomeContent({
  selectedId,
  searchable = false,
  transparent = false,
}: {
  selectedId?: string
  searchable?: boolean
  transparent?: boolean
}) {
  const theme = useTheme()
  const loadStatus = useThreads((state) => state.status)
  const loadError = useThreads((state) => state.error)
  const hasProjects = useThreads((state) => state.projects.length > 0)
  const connection = useConnection((state) => state.status)
  const awaiting = useConnection((state) => state.servers.find((server) => server.approval?.accepted === false))
  const [query, setQuery] = useState("")
  const [searchHeight, setSearchHeight] = useState(0)
  const searchHeightValue = useSharedValue(0)
  const searchProgress = useSharedValue(1)
  const reduced = useReducedMotion()

  useEffect(() => {
    if (query.trim() === "") return
    searchProgress.set(reduced ? 1 : withTiming(1, { duration: duration.base, easing: ease.out }))
  }, [query, reduced, searchProgress])

  const searchBarStyle = useAnimatedStyle(() => ({
    opacity: searchProgress.get(),
    transform: [{ translateY: (1 - searchProgress.get()) * -searchHeightValue.get() }],
  }))

  useEffect(() => {
    if (query === "") return
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (router.canGoBack()) return false
      setQuery("")
      return true
    })
    return () => subscription.remove()
  }, [query])

  const shown = homeStatus(loadStatus, hasProjects, connection)
  const connectionSettings = (
    <Button
      testID="connection-settings-button"
      label={copy("mobile_home_connection_settings")}
      icon="Settings"
      onPress={() => router.navigate("/settings")}
    />
  )
  const status = shown === "connecting" ? (
    <EmptyState
      icon="Computer"
      title={copy("mobile_home_connecting")}
      hint={copy("mobile_home_connecting_hint")}
      action={connectionSettings}
    />
  ) : shown === "approval" ? (
    <EmptyState
      icon="ShieldKeyhole"
      title={copy("mobile_connection_approval")}
      hint={
        awaiting?.approval
          ? copy("mobile_server_enter_code", { code: awaiting.approval.code, machine: serverName(awaiting) })
          : copy("mobile_home_approval_hint")
      }
      action={connectionSettings}
    />
  ) : shown === "loading" ? (
    <Reveal style={styles.loading}>
      <Spinner size={20} color={theme.textMuted} />
      <Text style={{ color: theme.textMuted }}>{copy("mobile_home_loading")}</Text>
    </Reveal>
  ) : shown === "noProjects" ? (
    <EmptyState
      icon="FolderAdd"
      title={copy("mobile_home_no_projects")}
      hint={copy("mobile_home_no_projects_hint")}
      action={
        <Button
          testID="add-project-button"
          label={copy("mobile_home_add_project")}
          icon="FolderAdd"
          variant="primary"
          onPress={() => router.push("/project/new")}
        />
      }
    />
  ) : null
  const notice = loadStatus === "error" && loadError !== null && (
    <View style={styles.notice}>
      <Notice text={loadError} tone="danger" />
      <Button
        label={copy("mobile_home_retry")}
        icon="Refresh"
        style={styles.retry}
        onPress={() => void useThreads.getState().load()}
      />
    </View>
  )

  const filterRow = (
    <View style={[styles.filter, searchHeight > 0 && { paddingTop: searchHeight + 6 }]}>
      <ThreadFilterPill />
    </View>
  )

  if (!searchable) {
    if (!hasProjects)
      return (
        <ScrollView
          style={[styles.screen, { backgroundColor: theme.background }]}
          contentInsetAdjustmentBehavior="automatic"
        >
          {notice}
          {status}
        </ScrollView>
      )

    return (
      <HomeList
        selectedId={selectedId}
        nativeHeader
        header={notice}
      />
    )
  }

  return (
    <View style={[styles.screen, { backgroundColor: transparent ? "transparent" : theme.background }]}>
      {notice}
      {status}
      {hasProjects && (
        <View style={styles.listArea}>
          {query.trim() === "" ? (
            <HomeList selectedId={selectedId} header={filterRow} searchProgress={searchProgress} />
          ) : (
            <SearchResults query={query} header={filterRow} />
          )}
          <Animated.View
            onLayout={(event) => {
              const measured = event.nativeEvent.layout.height
              if (measured > 0 && measured !== searchHeight) {
                setSearchHeight(measured)
                searchHeightValue.set(measured)
              }
            }}
            style={[
              styles.searchBar,
              !transparent && { backgroundColor: theme.background },
              searchBarStyle,
            ]}
          >
            <View style={styles.search}>
              <SearchField
                testID="thread-search"
                value={query}
                onChange={setQuery}
                placeholder={copy("mobile_search_placeholder")}
                clearLabel={copy("mobile_search_clear")}
              />
            </View>
          </Animated.View>
        </View>
      )}
    </View>
  )
}

type HomeItem =
  | { readonly kind: "label"; readonly key: string; readonly label: string }
  | { readonly kind: "tabs"; readonly key: string }
  | {
      readonly kind: "thread"
      readonly key: string
      readonly thread: Thread
      readonly status: RowStatus
      readonly showProject: boolean
    }
  | { readonly kind: "project"; readonly key: string; readonly project: Project; readonly open: boolean }
  | { readonly kind: "note"; readonly key: string; readonly text: string }
  | {
      readonly kind: "empty"
      readonly key: string
      readonly icon: IconName
      readonly title: string
      readonly hint?: string
      readonly resettable?: boolean
    }

function homeItems(
  tab: HomeTab,
  allProjects: readonly Project[],
  projects: readonly Project[],
  threads: readonly Thread[],
  collapsed: ReadonlySet<string>,
  groups: HomeGroups,
  signals: RowSignals,
  places: ProjectPlaces,
): HomeItem[] {
  const threadItems = (prefix: string, listed: readonly Thread[], showProject: boolean): HomeItem[] =>
    listed.map((thread) => ({
      kind: "thread",
      key: `${prefix}:${thread.id}`,
      thread,
      status: rowStatus(thread, signals),
      showProject,
    }))
  const { pinned, inbox, settled } = groups
  const items: HomeItem[] = []
  if (pinned.length > 0) {
    items.push({ kind: "label", key: "label:pinned", label: copy("mobile_home_pinned") })
    items.push(...threadItems("pinned", pinned, true))
  }
  items.push({ kind: "tabs", key: "tabs" })

  if (tab === "inbox") {
    if (inbox.length === 0)
      items.push({
        kind: "empty",
        key: "empty:inbox",
        icon: "RiInboxLine",
        title: copy("mobile_home_inbox_empty"),
        hint: copy("mobile_home_inbox_empty_hint"),
      })
    items.push(...threadItems("thread", inbox, true))
  } else if (tab === "settled") {
    if (settled.length === 0)
      items.push({
        kind: "empty",
        key: "empty:settled",
        icon: "CheckCircle",
        title: copy("mobile_home_settled_empty"),
        hint: copy("mobile_home_settled_empty_hint"),
      })
    items.push(...threadItems("thread", settled, true))
  } else if (tab === "archived") {
    const archived = archivedThreads(threads)
    if (archived.length === 0)
      items.push({
        kind: "empty",
        key: "empty:archived",
        icon: "Archive",
        title: copy("mobile_home_archived_empty"),
      })
    items.push(...threadItems("thread", archived, true))
  } else {
    const withThreads = new Set(threads.filter(({ id }) => !places.has(id)).map(({ projectId }) => projectId))
    const folders = allProjects.filter(
      (project) => project.kind !== "bot" && (projects.includes(project) || withThreads.has(project.id)),
    )
    if (folders.length === 0)
      items.push({
        kind: "empty",
        key: "empty:filtered",
        icon: "Filter",
        title: copy(projects.length === 0 ? "mobile_home_filter_empty" : "mobile_home_project_empty"),
        resettable: projects.length === 0,
      })
    const pinnedThreads = new Set(pinned)
    for (const project of folders) {
      const open = !collapsed.has(project.id)
      items.push({ kind: "project", key: `project:${project.id}`, project, open })
      if (!open) continue
      const active = threads.filter(
        ({ id, projectId, status }) => projectId === project.id && status !== "archived" && !places.has(id),
      )
      if (active.length === 0)
        items.push({ kind: "note", key: `note:${project.id}`, text: copy("mobile_home_project_empty") })
      items.push(...threadItems("thread", sortThreads(active.filter((thread) => !pinnedThreads.has(thread))), false))
    }
  }
  return items
}

const SCROLL_INTENT = 4

function HomeList({
  selectedId,
  nativeHeader = false,
  header,
  searchProgress,
}: {
  selectedId?: string
  nativeHeader?: boolean
  header?: ReactNode
  searchProgress?: SharedValue<number>
}) {
  const theme = useTheme()
  const signal = useActiveSignal()
  const reduced = useReducedMotion()
  const tab = usePreferences((state) => state.homeTab)
  const projects = useThreadsActive((state) => state.projects, signal)
  const byId = useThreadsActive((state) => state.byId, signal)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const signals = useRowSignals()
  const { value: shown, histories, listProps } = useHeldWhileTouched({ projects, byId, signals })
  const threads = listedThreads(shown.byId)
  const places = projectPlaces(shown.projects, threads)
  const filter = useThreadFilter()
  const listed = withinFilter(filter, shown.projects, threads, places)
  const summaries = projectSummaries(listed.projects, listed.threads, places, shown.signals)
  const tiled = placesWithTile(places, summaries, filter.projectIds)
  const groups = homeGroups(listed.threads, shown.signals, tiled)
  const rail = <ProjectRail summaries={summaries} />
  const items = homeItems(
    tab,
    shown.projects,
    listed.projects,
    listed.threads,
    collapsed,
    groups,
    shown.signals,
    tiled,
  )
  const list = useRef<FlatList<HomeItem>>(null)
  const scrollY = useSharedValue(0)
  const searchVisible = useSharedValue(1)
  const restoreY = useRef<number | null>(null)
  const jumping = useRef(false)

  const selectTab = (homeTab: HomeTab) => {
    restoreY.current = scrollY.get()
    usePreferences.getState().set({ homeTab })
  }

  const scrollToTabs = () =>
    list.current?.scrollToIndex({
      index: items.findIndex((item) => item.kind === "tabs"),
      animated: !reduced,
    })

  const showWaiting = () => {
    if (tab === "inbox") return scrollToTabs()
    jumping.current = true
    usePreferences.getState().set({ homeTab: "inbox" })
  }

  const toggle = (projectId: string) => {
    const next = new Set(collapsed)
    if (!next.delete(projectId)) next.add(projectId)
    setCollapsed(next)
  }

  const onScroll = useAnimatedScrollHandler((event) => {
    const y = event.contentOffset.y
    const moved = y - scrollY.get()
    const pastEnd = y + event.layoutMeasurement.height > event.contentSize.height
    scrollY.set(y)
    if (searchProgress === undefined) return
    const next = y <= 0 ? 1 : !pastEnd && Math.abs(moved) > SCROLL_INTENT ? (moved < 0 ? 1 : 0) : searchVisible.get()
    if (next === searchVisible.get()) return
    searchVisible.set(next)
    searchProgress.set(reduced ? next : withTiming(next, { duration: duration.base, easing: ease.out }))
  })

  return (
    <LayoutAnimationConfig key={tab} skipEntering>
      <Animated.FlatList
        {...listProps}
        testID="home-list"
        style={nativeHeader ? { backgroundColor: theme.background } : undefined}
        contentInsetAdjustmentBehavior={nativeHeader ? "automatic" : "never"}
        data={items}
        extraData={selectedId}
        keyExtractor={(item) => item.key}
        itemLayoutAnimation={reduced ? undefined : listLayout}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ref={list}
        onContentSizeChange={() => {
          if (jumping.current) {
            jumping.current = false
            requestAnimationFrame(scrollToTabs)
          }
          if (restoreY.current === null) return
          list.current?.scrollToOffset({ offset: restoreY.current, animated: false })
          restoreY.current = null
        }}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={[styles.list, nativeHeader && styles.belowNewThread]}
        ListHeaderComponent={
          <HeldHistoriesContext value={histories}>
            {header}
            {nativeHeader ? (
              <HomeOverview
                threads={listed.threads}
                groups={groups}
                signals={shown.signals}
                places={tiled}
                onShowWaiting={showWaiting}
                projects={rail}
              />
            ) : (
              rail
            )}
          </HeldHistoriesContext>
        }
        renderItem={({ item }) => (
          <HomeRow
            item={item}
            tab={tab}
            selectedId={selectedId}
            onToggleProject={toggle}
            onSelectTab={selectTab}
          />
        )}
      />
    </LayoutAnimationConfig>
  )
}

function HomeRow({
  item,
  tab,
  selectedId,
  onToggleProject,
  onSelectTab,
}: {
  item: HomeItem
  tab: HomeTab
  selectedId?: string
  onToggleProject: (projectId: string) => void
  onSelectTab: (tab: HomeTab) => void
}) {
  const theme = useTheme()
  switch (item.kind) {
    case "label":
      return <SectionLabel label={item.label} />
    case "tabs":
      return (
        <UnderlineTabs
          tabs={homeTabs}
          value={tab}
          onChange={onSelectTab}
          accessibilityLabel={copy("mobile_home_tabs")}
          style={styles.tabs}
        />
      )
    case "thread": {
      const row = <ThreadRow thread={item.thread} status={item.status} showProject={item.showProject} />
      return item.thread.id === selectedId ? (
        <View style={[styles.selected, { backgroundColor: theme.surface }]}>{row}</View>
      ) : (
        row
      )
    }
    case "project":
      return <ProjectHeader project={item.project} open={item.open} onToggle={() => onToggleProject(item.project.id)} />
    case "note":
      return <Text style={[styles.note, { color: theme.textMuted }]}>{item.text}</Text>
    case "empty":
      return (
        <EmptyState
          icon={item.icon}
          title={item.title}
          hint={item.hint}
          action={
            item.resettable === true && (
              <Button
                testID="thread-filter-empty-reset"
                label={copy("mobile_home_filter_reset")}
                onPress={resetThreadFilter}
              />
            )
          }
        />
      )
  }
}

const homeTabs: readonly Tab<HomeTab>[] = [
  { value: "inbox", label: copy("mobile_home_tab_inbox") },
  { value: "threads", label: copy("mobile_home_tab_threads") },
  { value: "settled", label: copy("mobile_home_tab_settled") },
  { value: "archived", label: copy("mobile_home_tab_archived") },
]

function ProjectHeader({ project, open, onToggle }: { project: Project; open: boolean; onToggle: () => void }) {
  const theme = useTheme()
  const server = useProjectServer(project.id)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const create = async () => {
    setCreating(true)
    setError(null)
    try {
      openThread((await createThread(project)).id)
    } catch (cause) {
      setError(errorText(cause))
    }
    setCreating(false)
  }

  return (
    <View style={styles.project}>
      <View style={styles.projectRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copy("mobile_home_toggle_project", { project: project.name })}
          aria-expanded={open}
          onPress={onToggle}
          style={({ pressed }) => [styles.projectToggle, pressed && { backgroundColor: theme.surface }]}
        >
          <Rotate turned={open}>
            <Icon name="ChevronRight" size={16} color={theme.textMuted} />
          </Rotate>
          <Icon name={projectIcon(project)} size={16} color={theme.textMuted} />
          <Text numberOfLines={1} style={[styles.projectName, { color: theme.text }]}>
            {project.name}
          </Text>
          <ServerMark server={server} />
        </Pressable>
        <IconButton
          testID={`new-thread-in-${project.id}`}
          icon="Plus"
          accessibilityLabel={copy("mobile_home_new_in_project", { project: project.name })}
          busy={creating}
          onPress={() => void create()}
        />
      </View>
      {error !== null && <Notice text={error} tone="danger" />}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  actions: { flexDirection: "row" },
  notice: { gap: 8, paddingHorizontal: 16, paddingTop: 8 },
  retry: { alignSelf: "flex-start" },
  loading: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 32 },
  listArea: { flex: 1, overflow: "hidden" },
  searchBar: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 1 },
  search: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 4 },
  filter: { alignItems: "flex-start", paddingHorizontal: 8, paddingVertical: 6 },
  list: { paddingHorizontal: 8, paddingBottom: 32 },
  belowNewThread: { paddingBottom: 96 },
  tabs: { marginTop: 4, marginBottom: 6 },
  selected: { borderRadius: radius.md },
  project: { gap: 6, paddingTop: 6 },
  projectRow: { flexDirection: "row", alignItems: "center" },
  projectToggle: {
    flex: 1,
    minHeight: HIT,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 6,
    borderRadius: radius.md,
  },
  projectName: { flexShrink: 1, fontSize: 15, fontWeight: "500" },
  note: { fontSize: 13, paddingLeft: 34, paddingBottom: 8 },
})
