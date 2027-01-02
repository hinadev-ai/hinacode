import { useAtomMount } from "@effect/atom-react"
import { completedFold, ownParts, type TranscriptBlock, transcriptBlocks } from "@shared/activityFold.ts"
import { parseCoordinatorEvent } from "@shared/coordinatorEvents.ts"
import { formatWorkDuration } from "@shared/workDuration.ts"
import { mentionToken, parseMention } from "@shared/mentions.ts"
import { pendingRequestCount } from "@shared/pendingRequests.ts"
import type { Compaction } from "@shared/agent.ts"
import {
  isThreadBusy,
  type Message,
  type MessagePart,
  type QueuedMessage,
  spawnsSubagent,
  type Thread,
} from "@shared/domain.ts"
import { lowMemoryOf, messageText } from "@shared/turns.ts"
import { useFocusEffect } from "expo-router"
import { type ReactNode, type Ref, type RefObject, startTransition, useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from "react"
import {
  AccessibilityInfo,
  ActivityIndicator,
  FlatList,
  type HostInstance,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"
import Animated, { type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue } from "react-native-reanimated"
import { DeliveredCards, isDelivered } from "@/components/delivered-cards"
import { ContactedThreads, contactsIn, ForwardedLine } from "@/components/thread-lines"
import { AttachmentView, formatBytes } from "@/components/attachment-view"
import { Flash } from "@/components/flash"
import { Composer } from "@/components/composer"
import { PeerMessageRow, ThreadReports } from "@/components/coordinator-events"
import { GlassFill, liquidGlass } from "@/components/glass"
import { Icon } from "@/components/icon"
import { Markdown } from "@/components/markdown"
import { MentionText, openMention } from "@/components/mention-text"
import { OutboxList } from "@/components/outbox-list"
import { MessageMenu } from "@/components/message-menu"
import { FadeIn, LiveDot, PressableScale, Pulse, Rotate } from "@/components/motion"
import { ActivityTray } from "@/components/activity-tray"
import { formatTokens, SubagentCall } from "@/components/subagents"
import { ActivityGroup, FileChangeRow, ReasoningRow, ToolCallRow } from "@/components/tool-call"
import { Button, Notice } from "@/components/ui"
import { cssEase, duration, ease } from "@/constants/motion"
import { HIT, mono, radius } from "@/constants/theme"
import { useMentionNames } from "@/hooks/use-mention-names"
import { useRevealedText } from "@/hooks/use-revealed-text"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { dimOnPress } from "@/lib/dim-on-press"
import { type MentionPart, mentionParts } from "@/lib/mentions"
import { messagePreview } from "@/lib/message-preview"
import { reportRuns } from "@/lib/report-runs"
import { selectionTap } from "@/lib/haptics"
import { screenReaderOn } from "@/lib/screen-reader"
import { motion } from "@/lib/motion"
import { call } from "@/lib/connection"
import {
  ApprovalCard,
  InterruptedCallout,
  PostedQuestionsCard,
  QuestionRequestCard,
  SecretCard,
  SetupFailedCallout,
  UsageLimitCallout,
  useAction,
  VmHandOverCard,
} from "@/components/request-cards"
import { handOverRequest, useThreadVm } from "@/lib/vm"
import { sentMessages } from "@/lib/sent-messages"
import { loadHistoryAtom, useMessages } from "@/stores/messages"
import { useQuestionDraft } from "@/stores/question-drafts"
import { loadSubagentsAtom } from "@/stores/subagents"
import { useThreadRoot, useThreads } from "@/stores/threads"

const CARD_PADDING = 12
const TRANSCRIPT_PADDING = 16
const JUMP_RETRY_MS = 50
const JUMP_ATTEMPTS = 60
const FLASH_MS = 2100
const SCROLL_TO_LATEST_THRESHOLD = 160
const TRANSCRIPT_GAP = 12

const flippedCellEnter = {
  from: { opacity: 0, transform: [{ translateY: -4 }] },
  to: { opacity: 1, transform: [{ translateY: 0 }] },
}
const flippedCellFade = {
  from: { opacity: 0 },
  to: { opacity: 1 },
}
const emptyIds: readonly string[] = []
const emptyIdSet: ReadonlySet<string> = new Set()
const emptyList: readonly never[] = []
const idKey = (id: string) => id

export interface ChatHandle {
  readonly jumpTo: (messageId: string) => void
}

export function Chat({
  thread,
  active,
  announces = true,
  focusMessageId,
  focusQuery,
  ref,
}: {
  thread: Thread
  active: boolean
  announces?: boolean
  focusMessageId?: string
  focusQuery?: string
  ref?: Ref<ChatHandle>
}) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const status = useMessages((state) => state.byThread[thread.id]?.status)
  const errorMessage = useMessages((state) => {
    const history = state.byThread[thread.id]
    return history?.status === "error" ? history.message : undefined
  })
  const messageIds = useMessages((state) => {
    const history = state.byThread[thread.id]
    return history?.status === "ready" ? history.messageIds : emptyIds
  })
  const hasEarlier = useMessages((state) => {
    const history = state.byThread[thread.id]
    return history?.status === "ready" && history.hasEarlier
  })
  const loadingEarlier = useMessages((state) => {
    const history = state.byThread[thread.id]
    return history?.status === "ready" && history.loadingEarlier
  })
  const hasPending = useMessages((state) => {
    const history = state.byThread[thread.id]
    return history?.status === "ready" && pendingRequestCount(history) > 0
  })
  const refreshing = useMessages((state) => state.refreshing.has(thread.id))
  const root = useThreadRoot(thread)

  useFocusEffect(() => {
    if (active) return useMessages.getState().watch(thread.id)
  })
  useAtomMount(loadHistoryAtom(thread.id))
  useAtomMount(loadSubagentsAtom(thread.id))

  const [seen, setSeen] = useState<{ ids: ReadonlySet<string>; fresh: ReadonlySet<string> } | null>(null)
  if (status === "ready") {
    if (seen === null) {
      // oxlint-disable-next-line hinacode/no-render-set-state -- tracks newly arrived mobile message ids
      setSeen({ ids: new Set(messageIds), fresh: emptyIdSet })
    } else if (messageIds.length > 0 && !seen.ids.has(messageIds[0]!)) {
      const fresh = new Set<string>()
      for (const id of messageIds) {
        if (seen.ids.has(id)) break
        fresh.add(id)
      }
      const ids = new Set(seen.ids)
      for (const id of messageIds) ids.add(id)
      // oxlint-disable-next-line hinacode/no-render-set-state -- tracks newly arrived mobile message ids
      setSeen({ ids, fresh })
    }
  }
  const fresh = seen?.fresh
  useEffect(() => {
    if (fresh === undefined || fresh.size === 0) return
    const timer = setTimeout(() => {
      setSeen((current) => (current === null || current.fresh.size === 0 ? current : { ids: current.ids, fresh: emptyIdSet }))
    }, duration.base + 50)
    return () => clearTimeout(timer)
  }, [fresh])
  const dockHeight = useSharedValue(0)
  const [chatHeight, setChatHeight] = useState(0)
  const [handledFocus, setHandledFocus] = useState<string>()
  const [flashingId, setFlashingId] = useState<string>()
  const pendingFocus = focusMessageId !== undefined && focusMessageId !== handledFocus ? focusMessageId : undefined
  const [scrolledUp, setScrolledUp] = useState(false)
  const scrolledUpRef = useRef(false)
  const transcript = useRef<FlatList<string>>(null)
  const cells = useRef(new Map<string, HostInstance>())
  const committedIds = useRef<readonly string[]>([])
  const scrollOffset = useRef(0)
  const { cells: cellIds, runs } = reportRuns(messageIds)
  const cellOf = (messageId: string) =>
    cellIds.includes(messageId) ? messageId : cellIds.find((cellId) => runs.get(cellId)?.includes(messageId))
  const focusCell = pendingFocus === undefined ? undefined : cellOf(pendingFocus)
  const [jumped, setJumped] = useState<{ messageId: string; count: number }>()
  const focusedCell = focusMessageId === undefined ? undefined : cellOf(focusMessageId)
  const jumpedCell = jumped === undefined ? undefined : cellOf(jumped.messageId)
  const jump = useRef<{ id: string; attempt: number; flash: boolean } | null>(null)
  const jumpTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const jumpFrame = useRef<number | null>(null)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [sent] = useState(sentMessages)
  const busy = isThreadBusy(thread.status)
  const awaitingInput = thread.status === "awaiting_approval" || hasPending
  const heard = active && announces
  const previousBusy = useRef(busy)
  const previousAwaiting = useRef(awaitingInput)

  useEffect(() => {
    if (heard && previousBusy.current && !busy && !awaitingInput) {
      AccessibilityInfo.announceForAccessibility(copy("mobile_chat_reply_ready"))
    }
    previousBusy.current = busy
  }, [heard, awaitingInput, busy])

  useEffect(() => {
    if (heard && !previousAwaiting.current && awaitingInput) {
      AccessibilityInfo.announceForAccessibility(copy("mobile_chat_needs_input"))
    }
    previousAwaiting.current = awaitingInput
  }, [heard, awaitingInput])

  useEffect(() => {
    committedIds.current = cellIds
  }, [cellIds])

  const stopJump = () => {
    jump.current = null
    if (jumpFrame.current !== null) {
      cancelAnimationFrame(jumpFrame.current)
      jumpFrame.current = null
    }
    if (jumpTimer.current !== null) {
      clearTimeout(jumpTimer.current)
      jumpTimer.current = null
    }
  }

  const triggerFlash = (messageId: string) => {
    setFlashingId(messageId)
    if (flashTimer.current !== null) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => {
      flashTimer.current = null
      setFlashingId(undefined)
    }, FLASH_MS)
  }
  const aimAtJump = () => {
    jumpTimer.current = null
    const target = jump.current
    const list = transcript.current
    if (target === null || list === null) {
      jump.current = null
      return
    }
    if (target.attempt >= JUMP_ATTEMPTS || (target.flash && useMessages.getState().refreshing.has(thread.id))) {
      jump.current = null
      return
    }
    const index = committedIds.current.indexOf(target.id)
    if (index === -1) {
      jump.current = null
      return
    }
    target.attempt += 1
    const cell = cells.current.get(target.id)
    if (cell === undefined) {
      list.scrollToIndex({ index, viewPosition: 1, viewOffset: -TRANSCRIPT_PADDING, animated: false })
    } else {
      if (target.flash) {
        target.flash = false
        triggerFlash(target.id)
        setHandledFocus(focusMessageId)
      }
      cell.measureInWindow((_cellX, cellTop) =>
        list.getNativeScrollRef()?.measureInWindow((_listX, listTop) => {
          const shift = listTop + TRANSCRIPT_PADDING - cellTop
          if (Math.abs(shift) > 1) list.scrollToOffset({ offset: scrollOffset.current + shift, animated: false })
        }),
      )
    }
    jumpTimer.current = setTimeout(aimAtJump, JUMP_RETRY_MS)
  }

  const startJump = (messageId: string, flash: boolean) => {
    if (committedIds.current.indexOf(messageId) === -1) return
    if (jump.current?.id === messageId) {
      jump.current.flash = flash
      return
    }
    stopJump()
    jump.current = { id: messageId, attempt: 0, flash }
    aimAtJump()
  }

  const focusJump = useEffectEvent(() => {
    if (pendingFocus === undefined || useMessages.getState().refreshing.has(thread.id)) return
    if (focusCell !== undefined) startJump(focusCell, true)
  })

  const holdLatest = (attempt: number) => {
    const list = transcript.current
    if (list === null || attempt >= JUMP_ATTEMPTS || screenReaderOn()) return
    list.scrollToOffset({ offset: 0, animated: false })
    jumpTimer.current = setTimeout(() => {
      jumpTimer.current = null
      if (scrollOffset.current > SCROLL_TO_LATEST_THRESHOLD) holdLatest(attempt + 1)
    }, JUMP_RETRY_MS)
  }

  const showSent = useEffectEvent((ids: readonly string[]) => {
    if (!sent.appearedIn(ids)) return
    stopJump()
    // FIXME: Android scrolls before it mounts what arrives in the same batch, then moves the list by the height of what it mounted. Scrolling a frame later, and again if a reply still pushed the list away, ends at the latest.
    jumpFrame.current = requestAnimationFrame(() => {
      jumpFrame.current = null
      holdLatest(0)
    })
  })

  useEffect(() => {
    showSent(messageIds)
  }, [messageIds])

  useEffect(
    () => () => {
      jump.current = null
      if (jumpFrame.current !== null) cancelAnimationFrame(jumpFrame.current)
      if (jumpTimer.current !== null) {
        clearTimeout(jumpTimer.current)
        jumpTimer.current = null
      }
      if (flashTimer.current !== null) {
        clearTimeout(flashTimer.current)
        flashTimer.current = null
      }
    },
    [],
  )

  const focusIndex = pendingFocus === undefined ? -1 : messageIds.indexOf(pendingFocus)
  const pageBeforeFocus =
    pendingFocus !== undefined && focusIndex === -1 && status === "ready" && !refreshing && hasEarlier
      ? messageIds.at(-1)
      : undefined

  useEffect(() => {
    if (pageBeforeFocus === undefined || useMessages.getState().refreshing.has(thread.id)) return
    void useMessages.getState().loadEarlier(thread.id)
  }, [pageBeforeFocus, thread.id])

  useEffect(() => {
    if (pendingFocus === undefined || focusCell === undefined || refreshing) return
    focusJump()
  }, [pendingFocus, focusCell, refreshing])

  useImperativeHandle(ref, () => ({
    jumpTo: (messageId) => {
      sent.clear()
      if (focusMessageId !== undefined) setHandledFocus(focusMessageId)
      const cell = cellOf(messageId) ?? messageId
      setJumped((last) => ({ messageId, count: (last?.count ?? 0) + 1 }))
      startJump(cell, false)
    },
  }))
  const handOver = handOverRequest(useThreadVm(thread.id))
  const failedSetup = useThreads((state) => {
    const worktree = thread.worktreeId === null ? undefined : state.worktrees[thread.worktreeId]
    return worktree?.status === "failed" ? worktree : undefined
  })
  const hasRequests =
    failedSetup !== undefined ||
    handOver !== undefined ||
    thread.status === "interrupted" ||
    thread.usageLimit !== null ||
    hasPending

  const jumpToLatest = () => {
    selectionTap()
    stopJump()
    transcript.current?.scrollToOffset({ offset: 0, animated: !reduced })
  }

  const renderMessage = ({ item, index }: { item: string; index: number }) => (
    <TranscriptCell
      threadId={thread.id}
      messageId={item}
      reportIds={runs.get(item)}
      root={root}
      animateEntry={seen !== null && seen.fresh.has(item)}
      flashing={item === flashingId}
      latest={index === 0}
      reveal={
        item === jumpedCell
          ? `${jumped?.messageId}:${jumped?.count}`
          : jumped === undefined && item === focusedCell
            ? focusMessageId
            : undefined
      }
      revealQuery={item === focusCell ? focusQuery : undefined}
      waitingOnUser={awaitingInput && index === 0}
      cells={cells}
    />
  )

  return (
    <View
      style={styles.flex}
      onLayout={(event) => {
        const measured = Math.round(event.nativeEvent.layout.height)
        if (measured !== chatHeight) setChatHeight(measured)
      }}
    >
      {status === "error" ? (
        <View style={styles.centered}>
          <Notice text={errorMessage ?? ""} tone="danger" />
          <Button label={copy("mobile_chat_retry")} onPress={() => void useMessages.getState().load(thread.id)} />
        </View>
      ) : status !== "ready" ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.textMuted} accessibilityLabel={copy("mobile_chat_loading")} />
        </View>
      ) : (
        <FlatList
          ref={transcript}
          testID="transcript"
          accessibilityLabel={copy("mobile_chat_transcript")}
          style={styles.flex}
          inverted
          // FIXME: The list adds 1 for its header, and only an anchor on the header keeps a list at the latest message there when a message arrives or the dock grows.
          maintainVisibleContentPosition={{ minIndexForVisible: -1 }}
          ListHeaderComponent={
            <LatestAnchor dockHeight={dockHeight} />
          }
          data={cellIds}
          keyExtractor={idKey}
          renderItem={renderMessage}
          initialNumToRender={6}
          maxToRenderPerBatch={4}
          updateCellsBatchingPeriod={16}
          windowSize={9}
          contentContainerStyle={styles.transcript}
          scrollEventThrottle={16}
          onScroll={(event) => {
            const y = event.nativeEvent.contentOffset.y
            scrollOffset.current = y
            const away = y > SCROLL_TO_LATEST_THRESHOLD
            if (away !== scrolledUpRef.current) {
              scrolledUpRef.current = away
              setScrolledUp(away)
            }
          }}
          onScrollBeginDrag={() => {
            stopJump()
            sent.clear()
            if (focusMessageId !== undefined) setHandledFocus(focusMessageId)
          }}
          onScrollToIndexFailed={({ highestMeasuredFrameIndex }) => {
            if (highestMeasuredFrameIndex >= 0 && highestMeasuredFrameIndex < committedIds.current.length) {
              transcript.current?.scrollToIndex({ index: highestMeasuredFrameIndex, viewPosition: 1, animated: false })
            }
          }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          // FIXME: On Android a tapped reply takes focus, and the ScrollView scrolls it into view by its unflipped position, which jumps an inverted list.
          scrollsChildToFocus={false}
          onEndReached={() => void useMessages.getState().loadEarlier(thread.id)}
          onEndReachedThreshold={1}
          ListFooterComponent={
            loadingEarlier ? (
              <ActivityIndicator
                style={styles.earlier}
                color={theme.textMuted}
                accessibilityLabel={copy("mobile_chat_loading")}
              />
            ) : undefined
          }
          ListEmptyComponent={
            <Text style={[styles.empty, { color: theme.textMuted }]}>{copy("mobile_chat_empty")}</Text>
          }
        />
      )}
      {scrolledUp && status === "ready" && (
        <ScrollToLatestPill
          streaming={busy && !awaitingInput}
          dockHeight={dockHeight}
          onPress={jumpToLatest}
        />
      )}
      <View
        style={liquidGlass ? styles.dockStack : styles.dock}
        onLayout={(event) => dockHeight.set(Math.round(event.nativeEvent.layout.height))}
      >
        {hasRequests && (
          <ScrollView
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            style={[styles.requests, chatHeight > 0 && { maxHeight: chatHeight * REQUESTS_MAX_SHARE }]}
            contentContainerStyle={styles.requestList}
          >
            {failedSetup !== undefined && <SetupFailedCallout key={failedSetup.id} worktree={failedSetup} />}
            {handOver !== undefined && <VmHandOverCard threadId={thread.id} request={handOver} />}
            {thread.status === "interrupted" && <InterruptedCallout key={thread.id} thread={thread} />}
            {thread.usageLimit !== null && (
              <UsageLimitCallout key={thread.id} thread={thread} limit={thread.usageLimit} />
            )}
            {hasPending && <PendingRequestCards threadId={thread.id} since={thread.updatedAt} />}
          </ScrollView>
        )}
        <ActivityTray thread={thread} />
        <OutboxList thread={thread} />
        <QueueList thread={thread} />
        <Composer thread={thread} onSent={sent.add} />
      </View>
    </View>
  )
}

function PendingRequestCards({ threadId, since }: { threadId: string; since: string }) {
  const approvals = useMessages((state) => {
    const history = state.byThread[threadId]
    return history?.status === "ready" ? history.approvals : emptyList
  })
  const questions = useMessages((state) => {
    const history = state.byThread[threadId]
    return history?.status === "ready" ? history.questions : emptyList
  })
  const secretRequests = useMessages((state) => {
    const history = state.byThread[threadId]
    return history?.status === "ready" ? history.secretRequests : emptyList
  })
  return (
    <>
      {approvals.map((request) => (
        <ApprovalCard key={request.id} request={request} since={since} />
      ))}
      {questions.map((request) => (
        <QuestionRequestCard key={request.id} request={request} since={since} />
      ))}
      {secretRequests.map((request) => (
        <SecretCard key={request.id} request={request} since={since} />
      ))}
    </>
  )
}

function TranscriptCell({
  threadId,
  messageId,
  reportIds,
  root,
  animateEntry,
  flashing,
  latest,
  reveal,
  revealQuery,
  waitingOnUser,
  cells,
}: {
  threadId: string
  messageId: string
  reportIds: readonly string[] | undefined
  root: string | null
  animateEntry: boolean
  flashing: boolean
  latest: boolean
  reveal: string | undefined
  revealQuery: string | undefined
  waitingOnUser: boolean
  cells: RefObject<Map<string, HostInstance>>
}) {
  const reduced = useReducedMotion()
  const [enters] = useState(animateEntry)
  const message = useMessages((state) => {
    const history = state.byThread[threadId]
    return history?.status === "ready" ? history.byId[messageId] : undefined
  })
  if (message === undefined) return null
  const body = (
    <>
      {flashing && <Flash style={styles.focusFlash} />}
      {reportIds === undefined ? (
        <MessageView
          message={message}
          root={root}
          latest={latest}
          reveal={reveal}
          revealQuery={revealQuery}
          waitingOnUser={waitingOnUser}
        />
      ) : (
        <ThreadReports
          threadId={threadId}
          messageIds={reportIds}
          reveal={reveal}
          renderMessage={(report) => <UserMessage message={report} />}
        />
      )}
    </>
  )
  return (
    <View
      collapsable={false}
      ref={(cell) => {
        if (cell === null) return
        cells.current.set(messageId, cell)
        return () => {
          cells.current.delete(messageId)
        }
      }}
    >
      {enters ? (
        <Animated.View
          style={{
            animationName: reduced ? flippedCellFade : flippedCellEnter,
            animationDuration: duration.base,
            animationTimingFunction: cssEase.out,
          }}
        >
          {body}
        </Animated.View>
      ) : (
        body
      )}
    </View>
  )
}

function LatestAnchor({ dockHeight }: { dockHeight: SharedValue<number> }) {
  const underDock = useAnimatedStyle(() => ({
    marginBottom: styles.latestAnchor.marginBottom + (liquidGlass ? dockHeight.get() : 0),
  }))
  return <Animated.View style={[styles.latestAnchor, underDock]} />
}

function ScrollToLatestPill({
  streaming,
  dockHeight,
  onPress,
}: {
  streaming: boolean
  dockHeight: SharedValue<number>
  onPress: () => void
}) {
  const theme = useTheme()
  const aboveDock = useAnimatedStyle(() => ({ bottom: dockHeight.get() + 12 }))
  return (
    <motion.View
      pointerEvents="box-none"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 6, transition: { duration: duration.fast } }}
      transition={{ duration: duration.fast, ease: ease.out }}
      style={[styles.jumpWrap, aboveDock]}
    >
      <PressableScale
        testID="scroll-to-latest"
        accessibilityRole="button"
        accessibilityLabel={streaming ? copy("mobile_chat_streaming_jump") : copy("mobile_chat_jump_to_latest")}
        hitSlop={4}
        onPress={onPress}
        style={[
          styles.jumpPill,
          liquidGlass
            ? styles.jumpGlass
            : [styles.jumpSolid, { backgroundColor: theme.card, borderColor: theme.border }],
        ]}
      >
        <GlassFill style={styles.jumpGlassFill} />
        {streaming && <LiveDot color={theme.running} />}
        <Text style={[styles.jumpLabel, { color: theme.text }]}>
          {copy(streaming ? "mobile_chat_streaming_pill" : "mobile_chat_jump_to_latest")}
        </Text>
        <Icon name="ArrowDown" size={14} color={theme.textMuted} />
      </PressableScale>
    </motion.View>
  )
}

function QueueList({ thread }: { thread: Thread }) {
  const theme = useTheme()
  if (thread.queue.length === 0) return null
  return (
    <View
      testID="queue"
      accessibilityLabel={copy("mobile_chat_queue_title")}
      style={[styles.queue, { borderColor: theme.border, backgroundColor: theme.card }]}
    >
      <Text style={[styles.queueTitle, { color: theme.textMuted }]}>
        {copy("mobile_chat_queue_title")} · {thread.queue.length}
      </Text>
      <ScrollView style={styles.queueRows} contentContainerStyle={styles.queueRowList}>
        {thread.queue.map((message) => (
          <QueuedRow key={message.id} threadId={thread.id} message={message} />
        ))}
      </ScrollView>
    </View>
  )
}

function QueuedRow({ threadId, message }: { threadId: string; message: QueuedMessage }) {
  const theme = useTheme()
  const { busy, error, run } = useAction()
  const names = useMentionNames(message.text)
  const summary =
    messagePreview(message.id, message.text, names).trim() ||
    copy("mobile_chat_queue_attachments", { count: String(message.attachments.length) })
  return (
    <View style={styles.queuedRow}>
      <View style={styles.queuedText}>
        <Text numberOfLines={2} style={[styles.queued, { color: theme.text }]}>
          {summary}
        </Text>
        {error !== null && <Text style={[styles.cardNote, { color: theme.danger }]}>{error}</Text>}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={copy("mobile_chat_queue_remove", { message: summary })}
        aria-disabled={busy}
        disabled={busy}
        hitSlop={QUEUE_REMOVE_SLOP}
        onPress={() => void run(() => call("threads.unqueue", { threadId, id: message.id }))}
        style={({ pressed }) => [styles.queueRemove, pressed && { backgroundColor: theme.surface }]}
      >
        {busy ? (
          <ActivityIndicator size="small" color={theme.textMuted} />
        ) : (
          <Icon name="Close" size={16} color={theme.textMuted} />
        )}
      </Pressable>
    </View>
  )
}

function MessageView({
  message,
  root,
  latest,
  reveal,
  revealQuery,
  waitingOnUser,
}: {
  message: Message
  root: string | null
  latest: boolean
  reveal: string | undefined
  revealQuery: string | undefined
  waitingOnUser: boolean
}) {
  const lowMemory = lowMemoryOf(message)
  if (lowMemory !== null) {
    return (
      <Notice tone="attention" text={copy("mobile_chat_low_memory", { free: formatBytes(lowMemory.availableBytes) })} />
    )
  }
  if (message.role !== "user") {
    return (
      <AssistantMessage
        message={message}
        root={root}
        latest={latest}
        revealQuery={revealQuery}
        waitingOnUser={waitingOnUser}
      />
    )
  }
  const event = parseCoordinatorEvent(message.id, messageText(message))
  if (event?.kind === "peer") return <PeerMessageRow peer={event.peer} threadId={message.threadId} reveal={reveal} />
  return <UserMessage message={message} />
}

function UserMessage({ message }: { message: Message }) {
  const theme = useTheme()
  const [menuOpen, setMenuOpen] = useState(false)
  const openMenu = () => {
    selectionTap()
    setMenuOpen(true)
  }
  const attachments = message.parts.flatMap((part) => (part.type === "attachment" ? [part.attachment] : []))
  const bodyParts = message.parts.filter(
    (part) => part.type !== "attachment" && (part.type !== "text" || part.text !== ""),
  )
  const text = messageText(message)
  const mentions = mentionParts(text, useMentionNames(text, message.threadId)).filter(
    (part) => typeof part !== "string" && part.opens,
  ) as Exclude<MentionPart, string>[]
  return (
    <View accessibilityLabel={copy("mobile_chat_you")} style={styles.userGroup}>
      {attachments.length > 0 && (
        <View style={styles.userAttachments}>
          {attachments.map((attachment) => (
            <AttachmentView
              key={attachment.id}
              attachment={attachment}
              threadId={message.threadId}
              compact={attachments.length > 1}
              onLongPress={openMenu}
            />
          ))}
        </View>
      )}
      {bodyParts.length > 0 && (
        <Pressable
          testID="user-message"
          accessibilityHint={copy("message_rewind_title")}
          accessibilityActions={[
            { name: "longpress" },
            ...mentions.map((mention) => ({
              name: mentionToken(mention),
              label: copy("mobile_home_open_ticket", { title: mention.label.slice(1) }),
            })),
          ]}
          onAccessibilityAction={({ nativeEvent: { actionName } }) => {
            const mention = parseMention(actionName)
            if (mention === null) setMenuOpen(true)
            else openMention(mention, message.threadId)
          }}
          onPress={Platform.OS === "web" ? openMenu : undefined}
          onLongPress={openMenu}
          style={[styles.user, { backgroundColor: theme.surface }]}
        >
          {bodyParts.map((part, index) => (
            <PartView
              key={index}
              part={part}
              threadId={message.threadId}
              selectable={false}
              onLongPressMention={openMenu}
            />
          ))}
        </Pressable>
      )}
      <ForwardedLine message={message} />
      {menuOpen && <MessageMenu message={message} open onClose={() => setMenuOpen(false)} />}
    </View>
  )
}

const WORKED_FOR_HEIGHT = 28
const WORKED_FOR_SLOP = { top: (HIT - WORKED_FOR_HEIGHT) / 2, bottom: (HIT - WORKED_FOR_HEIGHT) / 2 }

function WorkedFor({
  durationMs,
  open,
  onOpenChange,
  children,
}: {
  durationMs: number
  open: boolean
  onOpenChange: ((open: boolean) => void) | undefined
  children?: ReactNode
}) {
  const theme = useTheme()
  const label = copy("mobile_chat_worked_for", { duration: formatWorkDuration(durationMs) })
  if (onOpenChange === undefined) {
    return (
      <View style={styles.workedFor}>
        <Icon name="Clock" size={14} color={theme.textMuted} />
        <Text numberOfLines={1} style={[styles.workedForText, { color: theme.textMuted }]}>
          {label}
        </Text>
      </View>
    )
  }
  return (
    <View style={styles.workedForContainer}>
      <Pressable
        accessibilityRole="button"
        accessibilityHint={copy(open ? "mobile_chat_hide_activity" : "mobile_chat_show_activity")}
        aria-expanded={open}
        hitSlop={WORKED_FOR_SLOP}
        onPress={() => startTransition(() => onOpenChange(!open))}
        style={dimOnPress(styles.workedFor)}
      >
        <Text numberOfLines={1} style={[styles.workedForText, { color: theme.textMuted }]}>
          {label}
        </Text>
        <Rotate turned={open}>
          <Icon name="ChevronRight" size={14} color={theme.textMuted} />
        </Rotate>
      </Pressable>
      {open && <FadeIn style={[styles.workedForBody, { borderStartColor: theme.border }]}>{children}</FadeIn>}
    </View>
  )
}

function searchedText(part: MessagePart): string {
  switch (part.type) {
    case "text":
      return part.text
    case "tool_call":
      return `${part.name}\n${JSON.stringify(part.input)}`
    case "file_change":
      return part.path
    default:
      return ""
  }
}

const isRunningCall = (block: TranscriptBlock | undefined) =>
  block?.type === "part" && block.part.type === "tool_call" && block.part.status === "running"

const blockMentions = (block: TranscriptBlock, query: string) => {
  const needle = query.toLowerCase()
  const parts = block.type === "part" ? [block.part] : block.parts.map(({ part }) => part)
  return parts.some((part) => searchedText(part).toLowerCase().includes(needle))
}

export function AssistantMessage({
  message,
  root,
  foldsActivity = true,
  latest = false,
  revealQuery,
  waitingOnUser = false,
}: {
  message: Message
  root: string | null
  foldsActivity?: boolean
  latest?: boolean
  revealQuery?: string
  waitingOnUser?: boolean
}) {
  const fold = completedFold(message, foldsActivity)
  const revealsHidden =
    fold !== null && revealQuery !== undefined && fold.hidden.some((block) => blockMentions(block, revealQuery))
  const [activityShown, setActivityShown] = useState(revealsHidden)
  const [revealed, setRevealed] = useState(revealsHidden)
  if (revealsHidden !== revealed) {
    // oxlint-disable-next-line hinacode/no-render-set-state -- reveals folded activity block when search matches inside it
    setRevealed(revealsHidden)
    // oxlint-disable-next-line hinacode/no-render-set-state -- reveals folded activity block when search matches inside it
    if (revealsHidden) setActivityShown(true)
  }
  const parts = ownParts(message)
  const streaming = message.completedAt === null
  if (!streaming && parts.length === 0) return null
  const last = parts.at(-1)
  const writingIndex = streaming && last?.part.type === "text" ? last.index : undefined
  const allBlocks = fold === null ? transcriptBlocks(message) : fold.visible
  const contacted = new Set(contactsIn(message).map(({ partIndex }) => partIndex))
  const blocks = allBlocks.filter(
    (block) =>
      block.type === "activity" ||
      !(isDelivered(message, block.part) || contacted.has(block.index)),
  )
  return (
    <View aria-busy={streaming} style={styles.reply}>
      {fold !== null && (
        <WorkedFor
          durationMs={fold.durationMs}
          open={activityShown}
          onOpenChange={fold.hidden.length > 0 ? setActivityShown : undefined}
        >
          <AssistantParts
            blocks={fold.hidden}
            root={root}
            message={message}
            streaming={false}
            showElapsedTime={foldsActivity}
          />
        </WorkedFor>
      )}
      <AssistantParts
        blocks={blocks}
        root={root}
        message={message}
        streaming={streaming}
        showElapsedTime={foldsActivity}
        writingIndex={writingIndex}
        latest={latest}
        waitingOnUser={waitingOnUser}
        cardFollows={isRunningCall(allBlocks.at(-1))}
      />
      <DeliveredCards message={message} />
      <ContactedThreads message={message} />
      {streaming && parts.length === 0 && (
        <Pulse text={copy("mobile_chat_thinking")} style={styles.pulse} />
      )}
    </View>
  )
}

function AssistantParts({
  blocks,
  root,
  message,
  streaming,
  showElapsedTime,
  writingIndex,
  latest = false,
  waitingOnUser = false,
  cardFollows = false,
}: {
  blocks: ReadonlyArray<TranscriptBlock>
  root: string | null
  message: Message
  streaming: boolean
  showElapsedTime: boolean
  writingIndex?: number
  latest?: boolean
  waitingOnUser?: boolean
  cardFollows?: boolean
}) {
  const { threadId } = message
  return blocks.map((block, position) => {
    const { index } = block
    if (block.type === "activity") {
      return (
        <ActivityGroup
          key={index}
          parts={block.parts}
          threadId={threadId}
          streaming={streaming}
          trailing={position === blocks.length - 1 && writingIndex === undefined && !cardFollows}
          waitingOnUser={waitingOnUser}
          startedAt={message.createdAt}
          showElapsedTime={showElapsedTime}
        />
      )
    }
    const { part } = block
    if (part.type === "text")
      return (
        <ReplyText key={index} text={part.text} streaming={index === writingIndex} root={root} threadId={threadId} />
      )
    if (part.type === "questions" && latest)
      return <LatestQuestions key={index} id={`${message.id}:${index}`} message={message} part={part} />
    return <PartView key={index} part={part} threadId={threadId} />
  })
}

function LatestQuestions({
  id,
  message,
  part,
}: {
  id: string
  message: Message
  part: Extract<MessagePart, { type: "questions" }>
}) {
  const { answered } = useQuestionDraft(id)
  if (answered || part.questions.length === 0) return <PartView part={part} threadId={message.threadId} />
  return (
    <PostedQuestionsCard
      id={id}
      threadId={message.threadId}
      questions={part.questions}
      since={message.completedAt ?? message.createdAt}
    />
  )
}

function ReplyText({
  text,
  streaming,
  root,
  threadId,
}: {
  text: string
  streaming: boolean
  root: string | null
  threadId: string
}) {
  const revealed = useRevealedText(text, streaming)
  return <Markdown text={revealed} streaming={streaming} root={root} threadId={threadId} mentions gutter={TRANSCRIPT_PADDING} />
}

function PartView({
  part,
  threadId,
  selectable = true,
  onLongPressMention,
}: {
  part: MessagePart
  threadId: string
  selectable?: boolean
  onLongPressMention?: () => void
}) {
  const theme = useTheme()
  switch (part.type) {
    case "text":
      return (
        <Text selectable={selectable} style={[styles.text, { color: theme.text }]}>
          <MentionText text={part.text} threadId={threadId} onLongPress={onLongPressMention} />
        </Text>
      )
    case "reasoning":
      return <ReasoningRow text={part.text} />
    case "tool_call": {
      if (spawnsSubagent(part)) return <SubagentCall part={part} threadId={threadId} />
      return <ToolCallRow call={part} threadId={threadId} />
    }
    case "file_change":
      return <FileChangeRow path={part.path} />
    case "attachment":
      return <AttachmentView attachment={part.attachment} threadId={threadId} />
    case "questions":
      return (
        <Text style={[styles.text, { color: theme.text }]}>
          <MentionText text={part.text} threadId={threadId} />
        </Text>
      )
    case "compaction":
      return (
        <Text style={{ color: part.compaction.status === "failed" ? theme.danger : theme.textMuted }}>
          {compactionText(part.compaction)}
        </Text>
      )
    case "agent_switch":
      return (
        <Text style={{ color: theme.textMuted }}>
          {copy("mobile_chat_agent_switched", {
            from: copy(`mobile_provider_${part.from}`),
            to: copy(`mobile_provider_${part.to}`),
          })}
        </Text>
      )
    case "session_import":
      return (
        <Text style={{ color: theme.textMuted }}>
          {copy(part.history === "replayed" ? "mobile_chat_session_imported" : "mobile_chat_session_imported_unavailable", {
            agent: copy(`mobile_provider_${part.provider}`),
          })}
        </Text>
      )
    case "signed_out":
      return (
        <View style={[styles.card, { borderColor: theme.attention, backgroundColor: theme.attentionBg }]}>
          <Text selectable style={[styles.cardBody, { color: theme.text }]}>
            {part.message}
          </Text>
          <Text style={[styles.cardNote, { color: theme.textMuted }]}>
            {copy(part.loginCommand === undefined ? "mobile_chat_signed_out_docs_hint" : "mobile_chat_signed_out_hint")}
          </Text>
          {part.loginCommand !== undefined && (
            <Text selectable style={[styles.detail, { color: theme.text, backgroundColor: theme.surface }]}>
              {part.loginCommand}
            </Text>
          )}
        </View>
      )
  }
}

const compactionText = (compaction: Compaction): string => {
  switch (compaction.status) {
    case "running":
      return copy("compaction_running")
    case "done": {
      const done = copy(compaction.trigger === "auto" ? "compaction_done_auto" : "compaction_done")
      if (compaction.preTokens === null || compaction.postTokens === null) return done
      const tokens = copy("compaction_tokens", {
        before: formatTokens(compaction.preTokens),
        after: formatTokens(compaction.postTokens),
      })
      return `${done} · ${tokens}`
    }
    case "failed":
      return compaction.message === null
        ? copy("compaction_failed")
        : `${copy("compaction_failed")} · ${compaction.message}`
  }
}

const QUEUE_REMOVE_SIZE = 32
const QUEUE_REMOVE_SLOP = (HIT - QUEUE_REMOVE_SIZE) / 2
const QUEUE_MAX_HEIGHT = 168
const REQUESTS_MAX_SHARE = 0.5

const styles = StyleSheet.create({
  flex: { flex: 1 },
  focusFlash: { margin: -6, borderRadius: radius.lg },
  centered: { flex: 1, justifyContent: "center", alignItems: "center", padding: 20, gap: 12 },
  transcript: { padding: TRANSCRIPT_PADDING, paddingTop: 0, gap: TRANSCRIPT_GAP },
  latestAnchor: {
    height: SCROLL_TO_LATEST_THRESHOLD,
    marginBottom: TRANSCRIPT_PADDING - TRANSCRIPT_GAP - SCROLL_TO_LATEST_THRESHOLD,
  },
  dock: { flexShrink: 1 },
  dockStack: { position: "absolute", left: 0, right: 0, bottom: 0, maxHeight: "100%" },
  requests: { flexGrow: 0, flexShrink: 1 },
  requestList: { paddingHorizontal: 12, paddingBottom: 8, gap: 8 },
  earlier: { paddingVertical: 12 },
  queue: {
    marginHorizontal: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderRadius: radius.lg,
    paddingVertical: 8,
    paddingStart: CARD_PADDING,
    paddingEnd: 6,
    gap: 4,
  },
  queueTitle: { fontSize: 12, fontWeight: "600" },
  queueRows: { flexGrow: 0, maxHeight: QUEUE_MAX_HEIGHT },
  queueRowList: { gap: 4 },
  queuedRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  queuedText: { flex: 1, gap: 2 },
  queued: { fontSize: 14, lineHeight: 19 },
  queueRemove: {
    width: QUEUE_REMOVE_SIZE,
    height: QUEUE_REMOVE_SIZE,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  empty: { textAlign: "center", padding: 24, fontSize: 15 },
  userGroup: { alignSelf: "flex-end", maxWidth: "85%", alignItems: "flex-end", gap: 6 },
  userAttachments: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "flex-end", gap: 8 },
  user: {
    maxWidth: "100%",
    gap: 6,
    borderRadius: radius.xl,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  reply: { gap: 6 },
  workedForContainer: { gap: 2 },
  workedFor: { minHeight: WORKED_FOR_HEIGHT, flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 6 },
  workedForText: { flexShrink: 1, fontSize: 13, fontVariant: ["tabular-nums"] },
  workedForBody: {
    marginStart: 6,
    marginTop: 4,
    borderStartWidth: StyleSheet.hairlineWidth,
    paddingStart: 12,
    gap: 6,
  },
  text: { fontSize: 15, lineHeight: 22 },
  pulse: { fontSize: 12 },
  card: {
    marginHorizontal: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderRadius: radius.sm + CARD_PADDING,
    padding: CARD_PADDING,
    gap: 10,
  },
  cardBody: { fontSize: 15, lineHeight: 21 },
  cardNote: { fontSize: 13, lineHeight: 18 },
  detail: { fontFamily: mono, fontSize: 12, padding: 8, borderRadius: radius.sm },
  jumpWrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  jumpPill: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: radius.full,
    boxShadow: "0 4px 14px rgba(0, 0, 0, 0.14)",
  },
  jumpGlass: { overflow: "hidden" },
  jumpGlassFill: { borderRadius: radius.full, overflow: "hidden" },
  jumpSolid: { borderWidth: StyleSheet.hairlineWidth },
  jumpLabel: { fontSize: 13, fontWeight: "600" },
})
