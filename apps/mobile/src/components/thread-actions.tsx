import type { Project, Thread } from "@shared/domain.ts"
import { setStringAsync } from "expo-clipboard"
import { Link, router, useNavigationContainerRef } from "expo-router"
import { type ReactNode, useEffect, useEffectEvent, useState } from "react"
import { AccessibilityInfo, Alert, Platform, Pressable, Text, View, type ViewProps } from "react-native"
import { isIOS } from "@/components/glass"
import { Icon } from "@/components/icon"
import { IconSwap, Spinner } from "@/components/motion"
import { GroupedCard } from "@/components/grouped-card"
import { RenameForm } from "@/components/rename-form"
import { ActionRow, Sheet, sheetStyles } from "@/components/sheet"
import { Notice } from "@/components/ui"
import { useActiveSignal, useThreadsActive } from "@/hooks/use-active"
import { useThreadFeature } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { useThreadTitle } from "@/hooks/use-thread-title"
import { call } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { notifySuccess } from "@/lib/haptics"
import { leaveThread, openThread } from "@/lib/navigation"
import {
  actionGroups,
  botChatActions,
  isServerAction,
  leavesThread,
  requestThreadAction,
  type ThreadActionName,
  threadActions,
  threadActionSymbols,
} from "@/lib/thread-actions"
import { createThread } from "@/lib/start-thread"
import { useBanner } from "@/stores/banner"
import { useThreads } from "@/stores/threads"

const promptTitle = (current: string) =>
  new Promise<string | null>((resolve) => {
    if (Platform.OS === "web") return resolve(window.prompt(copy("mobile_thread_rename_title"), current))
    Alert.prompt(
      copy("mobile_thread_rename_title"),
      undefined,
      [
        { text: copy("mobile_thread_actions_cancel"), style: "cancel", onPress: () => resolve(null) },
        { text: copy("mobile_thread_rename_save"), onPress: (value) => resolve(value ?? null) },
      ],
      "plain-text",
      current,
    )
  })

const confirmDelete = (threadTitle: string) =>
  new Promise<boolean>((resolve) => {
    const title = copy("mobile_thread_delete_title", { title: threadTitle })
    const body = copy("mobile_thread_delete_body")
    if (Platform.OS === "web") return resolve(window.confirm(`${title}\n\n${body}`))
    Alert.alert(
      title,
      body,
      [
        { text: copy("mobile_thread_actions_cancel"), style: "cancel", onPress: () => resolve(false) },
        { text: copy("mobile_thread_actions_delete"), style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    )
  })

const succeeds = async (action: () => Promise<void>, onError: (message: string) => void) => {
  try {
    await action()
    return true
  } catch (cause) {
    onError(errorText(cause))
    return false
  }
}

type Navigation = ReturnType<typeof useNavigationContainerRef>

const openedThreadId = (navigation: Navigation) =>
  (navigation.getCurrentRoute() as { params?: { id?: string } } | undefined)?.params?.id

const switchThread = (navigation: Navigation, from: string, to: string) => {
  if (openedThreadId(navigation) === from) router.replace({ pathname: "/thread/[id]", params: { id: to } })
  else openThread(to)
}

const restoreBotChat = async (navigation: Navigation, bot: Project, chatId: string, draftId: string) => {
  try {
    switchThread(navigation, draftId, chatId)
    useThreads.getState().upsert(await call("threads.unarchive", { threadId: chatId }))
  } catch (cause) {
    useBanner
      .getState()
      .show({ kind: "failed", title: bot.name, body: copy("bots_reset_failed", { message: errorText(cause) }) })
  }
}

export function useThreadActions(thread: Thread) {
  const navigation = useNavigationContainerRef()
  const isOpen = () => openedThreadId(navigation) === thread.id
  const bot = useThreadsActive(
    (state) => state.projects.find((project) => project.id === thread.projectId && project.kind === "bot"),
    useActiveSignal(),
  )
  const revealable = useThreadFeature(thread.id, "reveal")
  const [running, setRunning] = useState<ThreadActionName | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [renaming, setRenaming] = useState(false)
  const title = useThreadTitle(thread, copy("mobile_home_untitled"))

  const attempt = async (name: ThreadActionName, action: () => Promise<void>) => {
    setRunning(name)
    setError(null)
    const succeeded = await succeeds(action, setError)
    setRunning(null)
    return succeeded
  }

  const rename = (title: string) =>
    attempt("rename", async () => {
      const trimmed = title.trim()
      if (trimmed !== "" && trimmed !== thread.title) {
        useThreads.getState().upsert(await call("threads.update", { id: thread.id, title: trimmed }))
      }
      setRenaming(false)
    })

  const run = async (name: ThreadActionName) => {
    const done = await perform(name)
    if (done && leavesThread(name) && isOpen()) leaveThread()
    return done
  }

  const perform = async (name: ThreadActionName): Promise<boolean> => {
    if (isServerAction(name)) {
      return attempt(name, async () => useThreads.getState().upsert(await requestThreadAction(thread, name)))
    }
    switch (name) {
      case "copy-id":
        return attempt(name, async () => {
          await setStringAsync(thread.id)
          notifySuccess()
          AccessibilityInfo.announceForAccessibility(copy("mobile_thread_actions_copied"))
        })
      case "rename": {
        if (Platform.OS === "android") {
          setError(null)
          setRenaming(true)
          return false
        }
        const next = await promptTitle(thread.title)
        return next === null ? false : rename(next)
      }
      case "fork":
        return attempt(name, async () => {
          const forked = await call("threads.fork", { threadId: thread.id })
          useThreads.getState().upsert(forked)
          openThread(forked.id)
        })
      case "reveal":
        return attempt(name, () => call("threads.reveal", { threadId: thread.id }))
      case "reset":
        if (bot === undefined) return false
        return attempt(name, async () => {
          useThreads.getState().upsert(await call("threads.archive", { threadId: thread.id }))
          const draft = await createThread(bot)
          switchThread(navigation, thread.id, draft.id)
          useBanner.getState().show({
            kind: "reset",
            title: bot.name,
            body: copy("bots_reset_done", { bot: bot.name }),
            action: {
              label: copy("common_undo"),
              run: () => void restoreBotChat(navigation, bot, thread.id, draft.id),
            },
          })
        })
      case "delete":
        if (!(await confirmDelete(title))) return false
        return attempt(name, async () => {
          await call("threads.delete", { id: thread.id, removeWorktree: false })
          useThreads.getState().remove(thread.id)
        })
    }
  }

  return {
    actions: bot === undefined ? threadActions(thread, revealable) : botChatActions(thread, revealable),
    running,
    error,
    renaming,
    run,
    rename,
    clearError: () => {
      setError(null)
      setRenaming(false)
    },
  }
}

// FIXME: expo-router's Link finds its menu by the element's type, so the menu is built by a call rather than as a component.
const threadContextMenu = (thread: Thread, state: ReturnType<typeof useThreadActions>) => (
  <Link.Menu>
    <Link.MenuAction icon="arrow.up.right" onPress={() => openThread(thread.id)}>
      {copy("mobile_thread_actions_open")}
    </Link.MenuAction>
    {actionGroups(state.actions).map((group) => (
      <Link.Menu key={group[0]!.name} inline>
        {group.map((action) => (
          <Link.MenuAction
            key={action.name}
            icon={threadActionSymbols[action.name]}
            destructive={action.destructive}
            disabled={state.running !== null}
            onPress={() => void state.run(action.name)}
          >
            {action.label}
          </Link.MenuAction>
        ))}
      </Link.Menu>
    ))}
  </Link.Menu>
)

// FIXME: expo-router's Link merges style objects onto its trigger and drops a style function, so `children` draws the pressed look.
export function ThreadActionsTarget({
  thread,
  testID,
  accessibilityLabel,
  children,
}: {
  thread: Thread
  testID: string
  accessibilityLabel: string
  children: (pressed: boolean) => ReactNode
}) {
  const actions = useThreadActions(thread)
  const [open, setOpen] = useState(false)

  const runFromAccessibility = async (name: string) => {
    const action = actions.actions.find((candidate) => candidate.name === name)
    if (action !== undefined && !(await actions.run(action.name))) setOpen(true)
  }

  const semantics: ViewProps = {
    testID,
    accessibilityRole: "button",
    accessibilityLabel,
    accessibilityHint: copy("mobile_thread_actions_hint"),
    accessibilityActions: actions.actions.map((action) => ({ name: action.name, label: action.label })),
    onAccessibilityAction: (event) => void runFromAccessibility(event.nativeEvent.actionName),
  }

  const row = (
    <Pressable
      {...(isIOS ? undefined : semantics)}
      onPress={isIOS ? undefined : () => openThread(thread.id)}
      onLongPress={isIOS ? undefined : () => setOpen(true)}
    >
      {({ pressed }) => children(pressed)}
    </Pressable>
  )

  return (
    <>
      {isIOS ? (
        // FIXME: expo-router's native link view hides its child from VoiceOver, so the wrapper carries the row's semantics.
        <View accessible {...semantics} onAccessibilityTap={() => openThread(thread.id)}>
          <Link
            href={{ pathname: "/thread/[id]", params: { id: thread.id } }}
            asChild
            onPress={(event) => {
              event.preventDefault()
              openThread(thread.id)
            }}
          >
            <Link.Trigger>{row}</Link.Trigger>
            {threadContextMenu(thread, actions)}
          </Link>
        </View>
      ) : (
        row
      )}
      {isIOS && actions.error !== null && <Notice text={actions.error} tone="danger" />}
      {open && <ThreadActionsSheet thread={thread} open onClose={() => setOpen(false)} state={actions} />}
    </>
  )
}

const COPIED_MS = 800

export function ThreadActionsSheet({
  thread,
  open,
  onClose,
  state,
  onOpenTerminal,
  onOpenVm,
  onOpenOutline,
  onOpenRuns,
}: {
  thread: Thread
  open: boolean
  onClose: () => void
  state: ReturnType<typeof useThreadActions>
  onOpenTerminal?: () => void
  onOpenVm?: (() => void) | undefined
  onOpenOutline?: () => void
  onOpenRuns?: (() => void) | undefined
}) {
  const theme = useTheme()
  const title = useThreadTitle(thread, copy("mobile_home_untitled"))
  const close = () => {
    state.clearError()
    onClose()
  }
  const [copied, setCopied] = useState(false)

  const finishCopy = useEffectEvent(() => {
    setCopied(false)
    onClose()
  })
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(finishCopy, COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])

  const run = async (name: ThreadActionName) => {
    if (!(await state.run(name))) return
    if (name === "copy-id") setCopied(true)
    else onClose()
  }
  const busy = state.running !== null || copied
  return (
    <Sheet title={title} open={open} onClose={close} fit>
      {state.renaming ? (
        <RenameForm
          initial={thread.title}
          label={copy("mobile_thread_rename_title")}
          testID="thread-rename"
          busy={state.running === "rename"}
          onSave={(next) => void state.rename(next).then((done) => done && onClose())}
        />
      ) : (
        <>
          {onOpenTerminal !== undefined && (
            <GroupedCard inset={16}>
              <ActionRow
                testID="thread-action-terminal"
                label={copy("mobile_thread_tab_terminal")}
                icon="Terminal"
                onPress={() => {
                  onClose()
                  onOpenTerminal()
                }}
              />
              {onOpenVm !== undefined && (
                <ActionRow
                  testID="thread-action-vm"
                  label={copy("mobile_vm_title")}
                  icon="Computer"
                  onPress={() => {
                    onClose()
                    onOpenVm()
                  }}
                />
              )}
              {onOpenOutline !== undefined && (
                <ActionRow
                  testID="thread-action-outline"
                  label={copy("mobile_chat_outline")}
                  icon="RiListUnordered"
                  onPress={() => {
                    onClose()
                    onOpenOutline()
                  }}
                />
              )}
              {onOpenRuns !== undefined && (
                <ActionRow
                  testID="thread-action-runs"
                  label={copy("overview_runs")}
                  icon="Clock"
                  onPress={() => {
                    onClose()
                    onOpenRuns()
                  }}
                />
              )}
            </GroupedCard>
          )}
          {actionGroups(state.actions).map((group) => (
            <GroupedCard key={group[0]!.name} inset={16}>
              {group.map((action) => {
                const done = copied && action.name === "copy-id"
                const label = done ? copy("mobile_thread_actions_copied") : action.label
                const color = action.destructive === true ? theme.danger : theme.text
                return (
                  <Pressable
                    key={action.name}
                    testID={`thread-action-${action.name}`}
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    aria-busy={state.running === action.name}
                    aria-disabled={busy}
                    disabled={busy}
                    onPress={() => void run(action.name)}
                    style={({ pressed }) => [sheetStyles.option, pressed && { backgroundColor: theme.sheetRaised }]}
                  >
                    <Text style={[sheetStyles.actionLabel, { color }]}>{label}</Text>
                    {state.running === action.name ? (
                      <Spinner size={18} color={color} />
                    ) : (
                      <IconSwap
                        showSecond={done}
                        first={<Icon name={action.icon} size={20} color={color} />}
                        second={<Icon name="Check" size={20} color={theme.running} />}
                      />
                    )}
                  </Pressable>
                )
              })}
            </GroupedCard>
          ))}
        </>
      )}
      {state.error !== null && <Notice text={state.error} tone="danger" />}
    </Sheet>
  )
}

