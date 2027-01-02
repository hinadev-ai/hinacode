import { router, Stack, useIsFocused, useLocalSearchParams, useNavigation } from "expo-router"
import { useHeaderHeight } from "expo-router/react-navigation"
import { type ReactNode, useRef, useState } from "react"
import { StyleSheet, Text, useWindowDimensions, View } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { ArtifactList } from "@/components/artifact-list"
import { Chat, type ChatHandle } from "@/components/chat"
import { ConversationOutline } from "@/components/conversation-outline"
import { FilesPanel } from "@/components/files"
import { isIOS } from "@/components/glass"
import { ProjectBar } from "@/components/project-bar"
import { ProjectContext } from "@/components/project-context"
import { ProjectThreads } from "@/components/project-threads"
import { KeyboardPadding } from "@/components/keyboard-padding"
import { PullRequests } from "@/components/pull-requests"
import { RaceBar } from "@/components/race-bar"
import { TerminalPanel } from "@/components/terminal"
import { ThreadActionsSheet, useThreadActions } from "@/components/thread-actions"
import { ThreadRuns } from "@/components/thread-runs"
import { ThreadControlBar } from "@/components/thread-control-bar"
import { threadActionSymbols } from "@/lib/thread-actions"
import { type ThreadTab, threadTabOf, threadTabs } from "@/lib/thread-tabs"
import { SidebarButton, SidebarToolbarButton } from "@/components/thread-sidebar"
import { IconButton, Notice } from "@/components/ui"
import { useThreadConnection, useVmScreenServed } from "@/hooks/use-server"
import { BAR_TEXT_MAX_SCALE, type Palette, radius, READABLE_WIDTH } from "@/constants/theme"
import { threadStatusColor, threadStatusLabel } from "@/constants/thread-status"
import { headerStatus } from "@/lib/header-status"
import { ActiveContext, useActiveSource } from "@/hooks/use-active"
import { useNow } from "@/hooks/use-now"
import { useSeenThread } from "@/hooks/use-seen-thread"
import { useSplitLayout } from "@/hooks/use-split-layout"
import { useTheme } from "@/hooks/use-theme"
import { useThreadTitle } from "@/hooks/use-thread-title"
import { copy } from "@/lib/copy"
import { relativeTime } from "@/lib/relative-time"
import { routineIdOf, type Thread } from "@shared/domain.ts"
import { pendingRequestCount } from "@shared/pendingRequests.ts"
import { useMessages } from "@/stores/messages"
import { useThreads } from "@/stores/threads"
import { useThreadVm } from "@/lib/vm"

const HEADER_ITEMS_WIDTH = 72

export default function ThreadScreen() {
  const theme = useTheme()
  const split = useSplitLayout()
  const navigation = useNavigation<{ setParams: (params: { tab: ThreadTab }) => void }>()
  const {
    id,
    message,
    query,
    tab: tabParam,
  } = useLocalSearchParams<{ id: string; message?: string; query?: string; tab?: string }>()
  const thread = useThreads((state) => state.byId[id])
  const project = useThreads((state) =>
    state.projects.find(({ id: projectId, kind }) => projectId === thread?.projectId && kind === "bot"),
  )
  const tab = threadTabOf(tabParam, project !== undefined)
  const waiting = useMessages((state) => {
    const history = state.byThread[id]
    return history?.status === "ready" && pendingRequestCount(history) > 0
  })
  const loaded = useThreads((state) => state.status === "ready")
  const status = useThreadConnection(id)
  const headerHeight = useHeaderHeight()
  const [visited, setVisited] = useState<ReadonlySet<ThreadTab>>(() => new Set([tab]))
  const opened = new Set([...visited, tab])
  const vm = useThreadVm(id)
  const vmScreenServed = useVmScreenServed(id)
  const openVm =
    vm?.status === "running" && vmScreenServed
      ? () => router.push({ pathname: "/thread/[id]/vm", params: { id } })
      : undefined

  useSeenThread(id)

  const select = (next: ThreadTab) => {
    navigation.setParams({ tab: next })
    if (!visited.has(next)) setVisited(new Set([...visited, next]))
  }
  const chat = useRef<ChatHandle>(null)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const openOutline = () => {
    useMessages.getState().flush(id)
    setOutlineOpen(true)
  }
  const [runsOpen, setRunsOpen] = useState(false)
  const openRuns = thread !== undefined && routineIdOf(thread) !== null ? () => setRunsOpen(true) : undefined
  const jumpToMessage = (messageId: string) => {
    select("chat")
    chat.current?.jumpTo(messageId)
  }

  const focused = useIsFocused()
  const screenActive = useActiveSource(focused)
  const threadsActive = useActiveSource(focused && tab === "threads")
  const contextActive = useActiveSource(focused && tab === "context")

  const title = useThreadTitle(thread, copy("mobile_notify_untitled"))

  return (
    <SafeAreaView
      edges={isIOS ? ["bottom"] : ["top", "bottom"]}
      style={[styles.screen, { backgroundColor: theme.background }]}
    >
      {isIOS ? (
        <>
          <Stack.Screen
            options={{
              headerShown: true,
              title,
              headerBackVisible: !split,
              headerTitle: () => <ThreadTitle title={title} thread={thread} tab={tab} waiting={waiting} />,
            }}
          />
          {split && <SidebarToolbarButton />}
          {thread !== undefined && (
            <ThreadMenu
              thread={thread}
              onOpenTerminal={() => select("terminal")}
              onOpenVm={openVm}
              onOpenOutline={openOutline}
              onOpenRuns={openRuns}
            />
          )}
        </>
      ) : (
        <Stack.Screen options={{ headerShown: false }} />
      )}
      {!isIOS && (
        <View style={styles.header}>
          {split ? (
            <SidebarButton />
          ) : (
            <IconButton
              testID="back-button"
              icon="ArrowLeft"
              accessibilityLabel={copy("mobile_thread_back")}
              onPress={leave}
              style={roundButton(theme)}
            />
          )}
          <ThreadTitle title={title} thread={thread} tab={tab} waiting={waiting} />
          {thread === undefined ? (
            <View style={styles.headerSlot} />
          ) : (
            <ThreadActionsButton
              thread={thread}
              onOpenTerminal={() => select("terminal")}
              onOpenVm={openVm}
              onOpenOutline={openOutline}
              onOpenRuns={openRuns}
            />
          )}
        </View>
      )}
      {status !== "connected" && (
        <View style={[styles.readable, styles.banner]}>
          <Notice text={copy("mobile_reconnecting_banner")} tone="attention" />
        </View>
      )}
      {thread !== undefined && (
        <View style={styles.readable}>
          {tab !== "threads" && (
            <ActiveContext value={screenActive}>
              <ProjectBar thread={thread} />
            </ActiveContext>
          )}
          <RaceBar thread={thread} />
        </View>
      )}
      {thread === undefined ? (
        <View style={styles.missing}>
          <Text style={{ color: theme.textMuted, fontSize: 15 }}>
            {loaded ? copy("mobile_thread_missing") : copy("mobile_thread_loading")}
          </Text>
        </View>
      ) : (
        // FIXME: Android draws edge to edge, so the window no longer shrinks for the keyboard and needs padding too.
        <KeyboardPadding top={headerHeight}>
          <View style={styles.flex}>
            <TabPanel shown={tab === "chat"} readable>
              <Chat ref={chat} thread={thread} active={tab === "chat"} focusMessageId={message} focusQuery={query} />
            </TabPanel>
            {thread !== undefined && project !== undefined && opened.has("threads") && (
              <TabPanel shown={tab === "threads"} readable>
                <ActiveContext value={threadsActive}>
                  <ProjectThreads project={project} conversation={thread} />
                </ActiveContext>
              </TabPanel>
            )}
            {project !== undefined && opened.has("context") && (
              <TabPanel shown={tab === "context"} readable>
                <ActiveContext value={contextActive}>
                  <ProjectContext project={project} conversation={thread} onSelect={select} />
                </ActiveContext>
              </TabPanel>
            )}
            {opened.has("files") && (
              <TabPanel shown={tab === "files"} readable>
                <FilesPanel thread={thread} />
              </TabPanel>
            )}
            {tab === "prs" && <PullRequests thread={thread} />}
            {tab === "artifacts" && (
              <TabPanel shown readable>
                <ArtifactList threadId={thread.id} />
              </TabPanel>
            )}
            {opened.has("terminal") && (
              <TabPanel shown={tab === "terminal"}>
                <TerminalPanel threadId={thread.id} />
              </TabPanel>
            )}
          </View>
        </KeyboardPadding>
      )}
      {thread !== undefined && <ThreadControlBar tab={tab} inProject={project !== undefined} onSelect={select} />}
      {thread !== undefined && (
        <ConversationOutline
          thread={thread}
          open={outlineOpen}
          onClose={() => setOutlineOpen(false)}
          onSelect={jumpToMessage}
        />
      )}
      {thread !== undefined && <ThreadRuns thread={thread} open={runsOpen} onClose={() => setRunsOpen(false)} />}
    </SafeAreaView>
  )
}

// FIXME: `display: none` collapses a hidden tab's list to no height and loses its scroll position, so hidden tabs stay laid out.
function TabPanel({ shown, readable = false, children }: { shown: boolean; readable?: boolean; children: ReactNode }) {
  return (
    <View
      pointerEvents={shown ? "auto" : "none"}
      accessibilityElementsHidden={!shown}
      importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
      style={[StyleSheet.absoluteFill, !shown && styles.offstage]}
    >
      <View style={[styles.flex, readable && styles.readable]}>{children}</View>
    </View>
  )
}

interface ThreadMenuProps {
  readonly thread: Thread
  readonly onOpenTerminal: () => void
  readonly onOpenVm: (() => void) | undefined
  readonly onOpenOutline: () => void
  readonly onOpenRuns: (() => void) | undefined
}

function ThreadMenu({ thread, onOpenTerminal, onOpenVm, onOpenOutline, onOpenRuns }: ThreadMenuProps) {
  const state = useThreadActions(thread)
  return (
    <>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Menu icon="ellipsis.circle" accessibilityLabel={copy("mobile_thread_actions")}>
          <Stack.Toolbar.Menu inline>
            <Stack.Toolbar.MenuAction icon="apple.terminal" onPress={onOpenTerminal}>
              {copy("mobile_thread_tab_terminal")}
            </Stack.Toolbar.MenuAction>
            {onOpenVm !== undefined && (
              <Stack.Toolbar.MenuAction icon="display" onPress={onOpenVm}>
                {copy("mobile_vm_title")}
              </Stack.Toolbar.MenuAction>
            )}
            <Stack.Toolbar.MenuAction icon="list.bullet.indent" onPress={onOpenOutline}>
              {copy("mobile_chat_outline")}
            </Stack.Toolbar.MenuAction>
            {onOpenRuns !== undefined && (
              <Stack.Toolbar.MenuAction icon="clock" onPress={onOpenRuns}>
                {copy("overview_runs")}
              </Stack.Toolbar.MenuAction>
            )}
          </Stack.Toolbar.Menu>
          {state.actions.map((action) => (
            <Stack.Toolbar.MenuAction
              key={action.name}
              icon={threadActionSymbols[action.name]}
              destructive={action.destructive}
              disabled={state.running !== null}
              onPress={() => void state.run(action.name)}
            >
              {action.label}
            </Stack.Toolbar.MenuAction>
          ))}
        </Stack.Toolbar.Menu>
      </Stack.Toolbar>
      {state.error !== null && (
        <View style={styles.banner}>
          <Notice text={state.error} tone="danger" />
        </View>
      )}
    </>
  )
}

const leave = () => (router.canGoBack() ? router.back() : router.replace("/"))

function ThreadActionsButton({ thread, onOpenTerminal, onOpenVm, onOpenOutline, onOpenRuns }: ThreadMenuProps) {
  const theme = useTheme()
  const state = useThreadActions(thread)
  const [open, setOpen] = useState(false)
  return (
    <>
      <IconButton
        testID="thread-actions-button"
        icon="More"
        accessibilityLabel={copy("mobile_thread_actions")}
        onPress={() => setOpen(true)}
        style={roundButton(theme)}
      />
      <ThreadActionsSheet
        thread={thread}
        open={open}
        onClose={() => setOpen(false)}
        state={state}
        onOpenTerminal={onOpenTerminal}
        onOpenVm={onOpenVm}
        onOpenOutline={onOpenOutline}
        onOpenRuns={onOpenRuns}
      />
    </>
  )
}

function ThreadTitle({
  title,
  thread,
  tab,
  waiting,
}: {
  title: string
  thread: Thread | undefined
  tab: ThreadTab
  waiting: boolean
}) {
  const theme = useTheme()
  const now = useNow(30_000, { paused: !useIsFocused() })
  const { width } = useWindowDimensions()
  const status = thread === undefined ? undefined : headerStatus(thread.status, waiting)
  const color = status === undefined ? theme.textMuted : threadStatusColor(theme, status)
  const tabLabel = threadTabs.find((item) => item.value === tab)?.label ?? ""
  return (
    <View style={[styles.titleBlock, isIOS ? { maxWidth: width - HEADER_ITEMS_WIDTH * 2 } : styles.flex]}>
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        maxFontSizeMultiplier={BAR_TEXT_MAX_SCALE}
        style={[styles.title, { color: theme.text }]}
      >
        {title}
      </Text>
      {thread !== undefined && status !== undefined && (
        <View style={styles.subtitle}>
          <View
            importantForAccessibility="no"
            accessibilityElementsHidden
            style={[styles.dot, { backgroundColor: color }]}
          />
          <Text numberOfLines={1} maxFontSizeMultiplier={BAR_TEXT_MAX_SCALE} style={[styles.subtitleText, { color }]}>
            {copy("mobile_thread_subtitle", {
              tab: tabLabel,
              status: threadStatusLabel[status],
              age: relativeTime(thread.updatedAt, now),
            })}
          </Text>
        </View>
      )}
    </View>
  )
}

const BUTTON_SHADOW = "0 2px 8px rgba(0, 0, 0, 0.08)"

const roundButton = (theme: Palette) => ({
  borderRadius: radius.full,
  backgroundColor: theme.background,
  borderColor: theme.border,
  boxShadow: BUTTON_SHADOW,
})

const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  offstage: { opacity: 0 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  headerSlot: { width: 44 },
  readable: { width: "100%", maxWidth: READABLE_WIDTH, alignSelf: "center" },
  titleBlock: { alignItems: "center", gap: 2 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: "600", textAlign: "center" },
  subtitle: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  dot: { width: 7, height: 7, borderRadius: radius.full },
  subtitleText: { flexShrink: 1, fontSize: 13, lineHeight: 17 },
  banner: { paddingHorizontal: 12, paddingBottom: 8 },
  missing: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
})
