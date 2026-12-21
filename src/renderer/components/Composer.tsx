import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { formatForDisplay } from "@tanstack/react-hotkeys"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  type ChangeEvent,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  lazy,
  startTransition,
  Suspense,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react"
import { useShallow } from "zustand/react/shallow"
import { cn } from "../lib/utils.ts"
import type { AgentCommand } from "../../shared/agent.ts"
import type { RpcRequest } from "../../shared/contract.ts"
import { isThreadBusy, type Project, type Thread, toCheckoutTarget } from "../../shared/domain.ts"
import { providerInfo } from "../../shared/providers.ts"
import type { Artifact } from "../../shared/artifact.ts"
import { mentionableArtifacts, mentionableThreads, secretMention } from "../../shared/mentions.ts"
import { type DetectedSecret, detectSecrets } from "../../shared/secretDetection.ts"
import { errorMessage, isFolderMissing } from "../lib/errorMessage.ts"
import { promptWithComments } from "../lib/lineComments.ts"
import { promptWithQuotes } from "../lib/replyQuote.ts"
import { mentionableTerminals } from "../lib/terminalLabel.ts"
import { inBrowser } from "../lib/runtime.ts"
import {
  callPromise,
  commandsAtom,
  completionKey,
  currentBranchAtom,
  filesAtom,
  noFilesAtom,
  artifactsAtom,
  projectsAtom,
} from "../lib/rpc.ts"
import { artifactSkillCommands } from "../lib/artifactSkills.ts"
import { askSidechat, sidechatCommand, sidechatQuestion } from "../lib/sidechat.ts"
import { useDictationEnabled } from "../lib/settings.ts"
import { useIsChat } from "../lib/useIsChat.ts"
import { m } from "../paraglide/messages.js"
import { finishDictation, showComposer, startDictation, useDictation } from "../stores/dictation.ts"
import { type Draft, emptyDraft, useDrafts } from "../stores/drafts.ts"
import { trackSend } from "../stores/sending.ts"
import { useMessages } from "../stores/messages.ts"
import { useTerminals } from "../stores/terminals.ts"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { useImageEditor } from "../stores/imageEditor.ts"
import { useThreadEnvironment } from "../lib/environments.ts"
import {
  ComposerActions,
  ComposerAttachButton,
  ComposerBar,
  Composer as ComposerRoot,
  ComposerSend,
  ComposerToolbar,
} from "./assistant-ui/elements/composer.tsx"
import { PendingAttachment } from "./AttachmentView.tsx"
import { ThreadPicker, WorkspacePicker } from "./ComposerControls.tsx"
import { AttachSecretButton, PastedSecretsReview } from "./ComposerSecrets.tsx"
import { ComposerStatusLine } from "./ComposerStatusLine.tsx"
import { DictateButton, DictationStatus } from "./ComposerDictation.tsx"
import type { ComposerInputHandle } from "./ComposerInput.tsx"
import { ContextRing } from "./ContextRing.tsx"
import { PendingLineComment } from "./LineComment.tsx"
import { PendingQuote } from "./PendingQuote.tsx"
import { ActivityIndicator } from "./ActivityIndicator.tsx"
import { QueueBar } from "./QueueBar.tsx"
import { ScheduleButton, ScheduledBar } from "./ScheduledMessages.tsx"
import { FieldError } from "./ui/field.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"
import { useModifierHeld } from "../lib/useModifierHeld.ts"
import type { SendGlyphMode } from "./icons/SendGlyph.tsx"
import { CloseIcon, UploadIcon } from "@hinacode/icons"
import { ProviderIcon } from "./ProviderIcon.tsx"
import { ChordKeys } from "./ChordKeys.tsx"
import { useKeymap } from "../keybindings/useKeybindings.ts"
import { readAsDataUrl } from "../lib/dataUrl.ts"

const carriesFiles = (event: ReactDragEvent) => event.dataTransfer.types.includes("Files")

type StageSource = RpcRequest<"attachments.stage">["source"]

type Delivery = "queue" | "steer"

const STEER_CHORD = "Mod+Enter"
const EMPTY_THREADS: Readonly<Record<string, Thread>> = {}
const NO_SECRETS: ReadonlyArray<DetectedSecret> = []
const EMPTY_MENTIONABLE: {
  readonly sameMachine: ReadonlyArray<Thread>
  readonly otherMachines: ReadonlyArray<Thread>
} = { sameMachine: [], otherMachines: [] }

const composerInputModule = import("./ComposerInput.tsx")
const ComposerInput = lazy(() => composerInputModule.then((module) => ({ default: module.ComposerInput })))

const deliveryOf = (event: KeyboardEvent) => (event.metaKey || event.ctrlKey ? "steer" : "queue")

const deliver = (
  threadId: string,
  prompt: string,
  sent: Draft,
  { busy, choosesWorkspace, delivery }: { busy: boolean; choosesWorkspace: boolean; delivery: Delivery },
) => {
  if (busy) {
    return callPromise(delivery === "queue" ? "threads.queue" : "threads.steer", {
      threadId,
      text: prompt,
      attachments: sent.attachments,
    })
  }
  const workspace =
    choosesWorkspace && sent.workspace
      ? { mode: sent.workspace.mode, target: toCheckoutTarget(sent.workspace.ref) }
      : undefined
  if (choosesWorkspace && sent.raceContenders.length > 0) {
    return trackSend(threadId, async () => {
      const participants = await callPromise("threads.race", {
        threadId,
        prompt,
        attachments: sent.attachments,
        workspace,
        contenders: sent.raceContenders,
      })
      const store = useThreads.getState()
      for (const participant of participants) store.upsert(participant)
    })
  }
  return trackSend(threadId, () =>
    callPromise("threads.send", { threadId, prompt, attachments: sent.attachments, workspace }),
  )
}

// FIXME: React keeps an async transition pending until every pending one in the app settles, so a send waiting on another thread's setup script would hold this composer on Stop
const usePending = (threadId: string) => {
  const [counts, setCounts] = useState<Readonly<Record<string, number>>>({})
  const track = async (work: () => Promise<void>) => {
    const target = threadId
    setCounts((current) => ({ ...current, [target]: (current[target] ?? 0) + 1 }))
    try {
      await work()
    } finally {
      setCounts((current) => {
        const next = (current[target] ?? 1) - 1
        if (next > 0) return { ...current, [target]: next }
        const { [target]: _, ...rest } = current
        return rest
      })
    }
  }
  return [(counts[threadId] ?? 0) > 0, track] as const
}

const sourceOf = async (file: File): Promise<StageSource> => {
  const path = window.hinacode.pathForFile(file)
  if (path !== "") return { path }
  return { dataUrl: await readAsDataUrl(file), name: file.name || "pasted.png" }
}

export function Composer({ thread, children }: { thread: Thread; children?: ReactNode }) {
  const { hasText, hasMention, attachments, workspace, comments, quotes, raceContenders } = useDrafts(
    useShallow((state) => {
      const draft = state.byThreadId[thread.id] ?? emptyDraft
      return {
        hasText: draft.text.trim() !== "",
        hasMention: draft.text.includes("@"),
        attachments: draft.attachments,
        workspace: draft.workspace,
        comments: draft.comments,
        quotes: draft.quotes,
        raceContenders: draft.raceContenders,
      }
    }),
  )
  const isSidechat = thread.sideOf !== null
  const unstarted = useMessages((state) => {
    const history = state.byThread[thread.id]
    return history?.status === "ready" && history.messages.length === 0 && thread.worktreeId === null && !isSidechat
  })
  const isChat = useIsChat(thread.projectId)
  const inRepository = !AsyncResult.isFailure(useAtomValue(currentBranchAtom(thread.projectId)))
  const choosesWorkspace = unstarted && !isChat && inRepository
  const environment = useThreadEnvironment(thread.id)
  const [errorState, setErrorState] = useState<{ readonly threadId: string; readonly message: string } | null>(null)
  const error = errorState?.threadId === thread.id ? errorState.message : null
  const setError = (message: string | null) => setErrorState(message === null ? null : { threadId: thread.id, message })
  const [isSending, trackSending] = usePending(thread.id)
  const [isStaging, trackStaging] = usePending(thread.id)
  const savingSecrets = useRef(new Set<string>())
  const inputRef = useRef<ComposerInputHandle>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const key = completionKey(thread)
  const commandsResult = useAtomValue(commandsAtom(key))
  const agentCommands = AsyncResult.getOrElse(commandsResult, (): ReadonlyArray<AgentCommand> => [])
  const commands = [...(isSidechat ? [] : [sidechatCommand()]), ...artifactSkillCommands(), ...agentCommands]
  const commandsFailure = AsyncResult.isFailure(commandsResult) ? Cause.squash(commandsResult.cause) : null
  const folderMissing = thread.worktreeId !== null && isFolderMissing(commandsFailure)
  const commandsError =
    commandsFailure === null || folderMissing
      ? null
      : m.composer_commands_failed({ message: errorMessage(commandsFailure) })
  const filesSource = hasMention ? filesAtom(key) : noFilesAtom
  const files = AsyncResult.getOrElse(useAtomValue(filesSource), (): ReadonlyArray<string> => [])
  const refreshFiles = useAtomRefresh(filesSource)
  const threadsById = useThreads((state) => (hasMention ? state.byId : EMPTY_THREADS))
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), (): ReadonlyArray<Project> => [])
  const mentionable = hasMention ? mentionableThreads(thread, Object.values(threadsById), projects) : EMPTY_MENTIONABLE
  const terminalSessions = useTerminals((state) => state.byThreadId[thread.id]?.sessions)
  const terminals = mentionableTerminals(terminalSessions ?? [])
  const allArtifacts = AsyncResult.getOrElse(useAtomValue(artifactsAtom), (): ReadonlyArray<Artifact> => [])
  const artifacts = mentionableArtifacts(thread, allArtifacts, projects)
  const refreshCommands = useAtomRefresh(commandsAtom(key))
  const refreshRootBranch = useAtomRefresh(currentBranchAtom(thread.projectId))
  const busy = isThreadBusy(thread.status)
  const hasDraft = hasText || attachments.length > 0 || comments.length > 0 || quotes.length > 0
  const dictationEnabled = useDictationEnabled()
  const dictation = useDictation(({ current }) => (current?.threadId === thread.id ? current : null))
  const canSend = hasDraft && !isSending && !isStaging && dictation === null
  const steers = providerInfo[thread.provider].steersRunningTurn
  const placeholder =
    !steers && busy
      ? m.thread_composer_queue_only_placeholder()
      : thread.status === "awaiting_approval"
        ? m.thread_composer_approval_placeholder({ steer: formatForDisplay(STEER_CHORD) })
        : busy
          ? m.thread_composer_queue_placeholder({ steer: formatForDisplay(STEER_CHORD) })
          : isSidechat
            ? m.sidechat_placeholder()
            : m.thread_composer_placeholder()
  const modifierHeld = useModifierHeld()
  const clickDelivery: Delivery = modifierHeld && steers ? "steer" : "queue"
  const sendMode: SendGlyphMode = !(busy || isSending) ? "send" : hasDraft ? clickDelivery : "stop"

  const send = (delivery: Delivery) => {
    if (dictation !== null) return void finishDictation()
    if (!canSend || savingSecrets.current.has(thread.id)) return
    const sent = useDrafts.getState().take(thread.id)
    const prompt = promptWithComments(promptWithQuotes(sent.text, sent.quotes), sent.comments)
    const question = isSidechat ? null : sidechatQuestion(prompt)
    setError(null)
    void trackSending(async () => {
      const delivered =
        question === null
          ? deliver(thread.id, prompt, sent, { busy, choosesWorkspace, delivery })
          : askSidechat(thread.id, question, sent.attachments)
      await delivered.catch((cause: unknown) => {
        useDrafts.getState().restore(thread.id, sent)
        setError(errorMessage(cause))
      })
      if (sent.workspace?.mode === "local") refreshRootBranch()
    })
  }

  const stage = (sources: ReadonlyArray<Promise<StageSource> | StageSource>) => {
    if (sources.length === 0) return
    setError(null)
    void trackStaging(async () => {
      const results = await Promise.allSettled(
        sources.map(async (source) => callPromise("attachments.stage", { threadId: thread.id, source: await source })),
      )
      const staged = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []))
      useDrafts.getState().addAttachments(thread.id, staged)
      const failed = results.find((result) => result.status === "rejected")
      if (failed) setError(errorMessage(failed.reason))
    })
  }

  const pickFiles = async () => {
    try {
      const paths = await callPromise("dialog.pickFiles", undefined)
      stage(paths.map((path) => ({ path })))
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  const attach = () => {
    if (inBrowser()) fileInputRef.current?.click()
    else void trackStaging(pickFiles)
  }

  const stagePicked = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = [...(event.target.files ?? [])]
    event.target.value = ""
    stage(picked.map(sourceOf))
  }

  const [pastedByThread, setPastedByThread] = useState<Readonly<Record<string, ReadonlyArray<DetectedSecret>>>>({})
  const pastedSecrets = pastedByThread[thread.id] ?? NO_SECRETS
  const updatePasted = (update: (current: ReadonlyArray<DetectedSecret>) => ReadonlyArray<DetectedSecret>) => {
    const target = thread.id
    setPastedByThread((all) => ({ ...all, [target]: update(all[target] ?? NO_SECRETS) }))
  }
  const reviewing = useDrafts(
    useShallow((state) => {
      const text = state.byThreadId[thread.id]?.text ?? ""
      return pastedSecrets.filter((secret) => text.includes(secret.match))
    }),
  )
  const forgetPasted = (done: ReadonlyArray<DetectedSecret>) =>
    updatePasted((current) => current.filter((secret) => !done.some((other) => other.match === secret.match)))
  const replacePasted = (saved: ReadonlyArray<DetectedSecret>) => {
    const text = useDrafts.getState().byThreadId[thread.id]?.text ?? ""
    useDrafts.getState().setText(
      thread.id,
      saved.reduce((next, secret) => next.replaceAll(secret.match, secretMention(secret.name)), text),
    )
    forgetPasted(saved)
    inputRef.current?.focus()
  }

  const savePasted = async (named: ReadonlyArray<DetectedSecret>) => {
    const target = thread.id
    savingSecrets.current.add(target)
    try {
      const results = await Promise.allSettled(
        named.map(({ name, value }) => callPromise("secrets.attach", { threadId: target, name, value })),
      )
      replacePasted(named.filter((_, index) => results[index]?.status === "fulfilled"))
      const failed = results.find((result) => result.status === "rejected")
      return failed === undefined ? null : errorMessage(failed.reason)
    } finally {
      savingSecrets.current.delete(target)
    }
  }

  const onPaste = (event: ClipboardEvent) => {
    const found = detectSecrets(event.clipboardData?.getData("text/plain") ?? "")
    if (found.length > 0)
      startTransition(() =>
        updatePasted((current) => [
          ...current,
          ...found.filter((secret) => !current.some((other) => other.match === secret.match)),
        ]),
      )
    const images = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith("image/"))
    if (images.length === 0) return
    event.preventDefault()
    stage(images.map(sourceOf))
  }

  const [draggingThreadId, setDraggingThreadId] = useState<string | null>(null)
  const dragging = draggingThreadId === thread.id
  const dropZone = {
    onDragOver: (event: ReactDragEvent<HTMLDivElement>) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      if (!dragging) setDraggingThreadId(thread.id)
    },
    onDragLeave: (event: ReactDragEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingThreadId(null)
    },
    onDropCapture: (event: ReactDragEvent<HTMLDivElement>) => {
      setDraggingThreadId(null)
      const dropped = [...event.dataTransfer.files]
      if (dropped.length === 0) return
      event.preventDefault()
      stage(dropped.map(sourceOf))
    },
  }

  const canWarm = !busy && !isSidechat && !(choosesWorkspace && workspace !== null)
  const changeText = (next: string) => {
    const previous = useDrafts.getState().byThreadId[thread.id]?.text ?? ""
    if (previous === "" && next !== "" && canWarm)
      callPromise("threads.warm", { threadId: thread.id }).catch(() => undefined)
    useDrafts.getState().setText(thread.id, next)
  }

  const stop = () => {
    callPromise("threads.interrupt", { threadId: thread.id }).catch((cause: unknown) => setError(errorMessage(cause)))
  }

  const focusWhenReady = useComposerRequests(inputRef, isSidechat, () => {
    if (busy || isSending) stop()
  })

  const dictate = () => {
    if (!dictationEnabled) return
    setError(null)
    const threadId = thread.id
    const insertAtPlace = inputRef.current?.holdPlace()
    void startDictation({
      threadId,
      insert: (text) => {
        if (!insertAtPlace?.(text)) useDrafts.getState().appendText(threadId, text)
      },
      onError: (message) =>
        setErrorState((shown) => (shown !== null && shown.threadId !== threadId ? shown : { threadId, message })),
    })
  }
  useDictationRequests(thread.id, dictate)

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    send(clickDelivery)
  }

  const wasBusy = useRef({ threadId: thread.id, busy })
  useEffect(() => {
    if (wasBusy.current.threadId === thread.id && wasBusy.current.busy && !busy) {
      refreshFiles()
      refreshCommands()
    }
    wasBusy.current = { threadId: thread.id, busy }
  }, [thread.id, busy, refreshFiles, refreshCommands])

  return (
    <div className="flex min-h-0 flex-col px-3 pb-3">
      <ComposerNotices>
        {children}
        {reviewing.length > 0 && (
          <PastedSecretsReview
            key={thread.id}
            secrets={reviewing}
            onSave={savePasted}
            onKeep={() => {
              forgetPasted(reviewing)
              inputRef.current?.focus()
            }}
          />
        )}
      </ComposerNotices>
      <form
        data-composer-form
        data-thread-id={thread.id}
        onSubmit={onSubmit}
        className="flex max-h-[60cqh] min-h-0 shrink-0 flex-col"
      >
        <ComposerRoot className="mx-auto flex min-h-0 max-w-3xl flex-col [--composer-edge:color-mix(in_oklab,var(--border)_60%,transparent)] has-[[data-slot=composer-bar]:focus-within]:[--composer-edge:var(--ring)]">
          <ActivityIndicator thread={thread}>
            <QueueBar thread={thread} onEdit={() => inputRef.current?.focus()} onError={setError} />
            <ScheduledBar thread={thread} onEdit={() => inputRef.current?.focus()} onError={setError} />
          </ActivityIndicator>
          <ComposerBar
            {...dropZone}
            dragActive={dragging}
            className="composer-edge min-h-0 has-[[role=listbox]]:z-20 data-drag-active:[--composer-edge:var(--ring)]"
          >
            {dragging && <DropHint />}
            {quotes.length > 0 && (
              <ul
                aria-label={m.quote_pending_label()}
                className="flex max-h-20 min-h-0 scrollbar-gutter-stable flex-wrap gap-1.5 overflow-y-auto px-1 pt-1.5 pb-1"
              >
                {quotes.map((quote) => (
                  <li key={quote.id} className="min-w-0">
                    <PendingQuote
                      quote={quote}
                      onRemove={() => useDrafts.getState().removeQuote(thread.id, quote.id)}
                    />
                  </li>
                ))}
              </ul>
            )}
            {comments.length > 0 && (
              <ul
                aria-label={m.comment_pending_label()}
                className="flex max-h-20 min-h-0 scrollbar-gutter-stable flex-wrap gap-2 overflow-y-auto px-1 pt-1.5"
              >
                {comments.map((comment) => (
                  <li key={comment.id}>
                    <PendingLineComment
                      comment={comment}
                      onRemove={() => useDrafts.getState().removeComment(thread.id, comment.id)}
                    />
                  </li>
                ))}
              </ul>
            )}
            {attachments.length > 0 && (
              <ul
                aria-label={m.attachment_pending_label()}
                className="flex max-h-20 min-h-0 scrollbar-gutter-stable flex-wrap gap-2 overflow-y-auto px-1 pt-1.5"
              >
                {attachments.map((attachment) => (
                  <li key={attachment.id}>
                    <PendingAttachment
                      attachment={attachment}
                      onRemove={() => useDrafts.getState().removeAttachment(thread.id, attachment.id)}
                      onEdit={() => useImageEditor.getState().open(thread.id, attachment, environment)}
                    />
                  </li>
                ))}
              </ul>
            )}
            {choosesWorkspace && raceContenders.length > 0 && (
              <section
                aria-label={m.race_bar_label()}
                className="flex flex-wrap items-center gap-1.5 px-1 pt-1.5 text-xs text-muted-foreground"
              >
                <span>{m.composer_race_vs()}</span>
                {raceContenders.map((contender) => (
                  <span
                    key={`${contender.provider}:${contender.model}:${contender.accountId ?? ""}`}
                    className="inline-flex max-w-48 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-foreground"
                  >
                    <ProviderIcon provider={contender.provider} className="size-3 shrink-0" />
                    <span className="truncate">{contender.model}</span>
                    <button
                      type="button"
                      aria-label={m.composer_race_remove({ model: contender.model })}
                      onClick={() => useDrafts.getState().removeRaceContender(thread.id, contender)}
                      className="rounded-full p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <CloseIcon aria-hidden className="size-3" />
                    </button>
                  </span>
                ))}
              </section>
            )}
            <DraftComposerInput
              threadId={thread.id}
              inputRef={inputRef}
              aria-label={isSidechat ? m.panel_tab_sidechat() : m.thread_composer_label()}
              placeholder={placeholder}
              onValueChange={changeText}
              commands={commands}
              files={files}
              onMentionStart={refreshFiles}
              threads={mentionable}
              terminals={terminals}
              artifacts={artifacts}
              projectId={thread.projectId}
              onEnter={(event) => send(steers ? deliveryOf(event) : "queue")}
              onPaste={onPaste}
              focusOnMount={focusWhenReady}
            />
            <ComposerToolbar className="relative shrink-0 gap-2">
              <ComposerActions className="min-w-0 flex-1">
                <AttachButton onClick={attach} disabled={isStaging} />
                <input ref={fileInputRef} type="file" multiple hidden onChange={stagePicked} />
                <AttachSecretButton
                  threadId={thread.id}
                  onAttached={(name) => inputRef.current?.insertToken(secretMention(name))}
                />
                {dictationEnabled && <DictateButton dictation={dictation} onStart={dictate} />}
                {dictation === null ? (
                  <ThreadPicker
                    thread={thread}
                    canSwitchAgent={!busy && !isSidechat}
                    canRace={choosesWorkspace}
                    onError={setError}
                  />
                ) : (
                  <DictationStatus dictation={dictation} />
                )}
              </ComposerActions>
              <ContextRing threadId={thread.id} provider={thread.provider} />
              {!isSidechat && (
                <ScheduleButton thread={thread} unstarted={unstarted} disabled={!canSend} onError={setError} />
              )}
              <SendButton mode={sendMode} canSend={canSend} onStop={stop} />
            </ComposerToolbar>
          </ComposerBar>
        </ComposerRoot>
        {error !== null ? (
          <FieldError className="mx-auto w-full max-w-3xl bg-background px-3 pt-1">{error}</FieldError>
        ) : (
          commandsError !== null && <CommandsError message={commandsError} />
        )}
        {unstarted ? (
          choosesWorkspace && <WorkspacePicker thread={thread} workspace={workspace} />
        ) : (
          <ComposerStatusLine thread={thread} folderMissing={folderMissing} />
        )}
      </form>
    </div>
  )
}

export function ComposerNotices({ children }: { children?: ReactNode }) {
  return <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-col bg-background empty:hidden">{children}</div>
}

function useComposerRequests(
  inputRef: RefObject<ComposerInputHandle | null>,
  isSidechat: boolean,
  onInterrupt: () => void,
) {
  const interrupt = useEffectEvent(onInterrupt)
  const [focusWhenReady, setFocusWhenReady] = useState(false)
  const focus = useEffectEvent(() => {
    if (inputRef.current) inputRef.current.focus()
    else setFocusWhenReady(true)
  })

  useEffect(() => {
    if (isSidechat) return
    return useUi.subscribe((state, previous) => {
      if (state.composerFocusRequest !== previous.composerFocusRequest) focus()
      if (state.interruptRequest !== previous.interruptRequest) interrupt()
    })
  }, [isSidechat])

  const sidechatFocusRequested = useUi((state) => isSidechat && state.viewFocusRequest === "sidechat")
  useEffect(() => {
    if (!sidechatFocusRequested) return
    useUi.getState().clearViewFocusRequest()
    // FIXME: Base UI Dialog places its initial focus a frame late, which would take focus back
    requestAnimationFrame(() => focus())
  }, [sidechatFocusRequested])

  return focusWhenReady
}

function useDictationRequests(threadId: string, onRequest: () => void) {
  const dictate = useEffectEvent(onRequest)
  useEffect(
    () =>
      useUi.subscribe(({ dictationRequest }, previous) => {
        if (dictationRequest !== previous.dictationRequest && dictationRequest?.threadId === threadId) dictate()
      }),
    [threadId],
  )
  useEffect(() => showComposer(threadId), [threadId])
}

function DraftPreview({ text, placeholder }: { text: string; placeholder: string }) {
  return (
    <p
      className={cn(
        "max-h-60 min-h-[calc(1lh+1rem)] overflow-hidden px-2.5 py-2 text-sm whitespace-pre-wrap",
        text === "" && "truncate text-muted-foreground",
      )}
    >
      {text === "" ? placeholder : text}
    </p>
  )
}

function AttachButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ComposerAttachButton
            onClick={onClick}
            disabled={disabled}
            aria-label={m.attachment_add()}
            className="shrink-0"
          />
        }
      />
      <TooltipContent>{m.attachment_add_hint()}</TooltipContent>
    </Tooltip>
  )
}

function DropHint() {
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[inherit] bg-background/90 text-sm transition-opacity duration-150 ease-out motion-reduce:transition-none starting:opacity-0">
      <UploadIcon aria-hidden className="size-4 text-muted-foreground" />
      {m.attachment_drop_hint()}
    </div>
  )
}

function StopTooltip({ children }: { children: ReactElement }) {
  const chord = useKeymap()["turn.interrupt"]
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>
        {m.thread_composer_stop()}
        {chord && <ChordKeys chord={chord} />}
      </TooltipContent>
    </Tooltip>
  )
}

function SendButton({ mode, canSend, onStop }: { mode: SendGlyphMode; canSend: boolean; onStop: () => void }) {
  const button = (label: string) => (
    <ComposerSend
      type={mode === "stop" ? "button" : "submit"}
      onClick={mode === "stop" ? onStop : undefined}
      mode={mode}
      idle={!canSend}
      disabled={mode !== "stop" && !canSend}
      aria-label={label}
    />
  )
  if (mode === "stop") return <StopTooltip>{button(m.thread_composer_stop())}</StopTooltip>
  const label = {
    send: m.thread_composer_send(),
    queue: m.thread_composer_queue(),
    steer: m.thread_composer_steer(),
  }[mode]
  return (
    <Tooltip>
      <TooltipTrigger render={button(label)} />
      <TooltipContent>
        {label}
        <ChordKeys chord={mode === "steer" ? STEER_CHORD : "Enter"} />
      </TooltipContent>
    </Tooltip>
  )
}

function DraftComposerInput({
  threadId,
  inputRef,
  "aria-label": label,
  placeholder,
  onValueChange,
  commands,
  files,
  onMentionStart,
  threads,
  terminals,
  artifacts,
  projectId,
  onEnter,
  onPaste,
  focusOnMount,
}: {
  readonly threadId: string
  readonly inputRef: RefObject<ComposerInputHandle | null>
  readonly "aria-label": string
  readonly placeholder: string
  readonly onValueChange: (value: string) => void
  readonly commands: ReadonlyArray<AgentCommand>
  readonly files: ReadonlyArray<string>
  readonly onMentionStart: () => void
  readonly threads: { readonly sameMachine: ReadonlyArray<Thread>; readonly otherMachines: ReadonlyArray<Thread> }
  readonly terminals: ReturnType<typeof mentionableTerminals>
  readonly artifacts: ReadonlyArray<Artifact>
  readonly projectId: string
  readonly onEnter: (event: KeyboardEvent) => void
  readonly onPaste: (event: ClipboardEvent) => void
  readonly focusOnMount: boolean
}) {
  const text = useDrafts((state) => state.byThreadId[threadId]?.text ?? "")
  return (
    <Suspense fallback={<DraftPreview text={text} placeholder={placeholder} />}>
      <ComposerInput
        ref={inputRef}
        threadId={threadId}
        aria-label={label}
        placeholder={placeholder}
        value={text}
        onValueChange={onValueChange}
        commands={commands}
        files={files}
        onMentionStart={onMentionStart}
        threads={threads}
        terminals={terminals}
        artifacts={artifacts}
        projectId={projectId}
        onEnter={onEnter}
        onPaste={onPaste}
        focusOnMount={focusOnMount}
      />
    </Suspense>
  )
}

function CommandsError({ message }: { message: string }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <FieldError className="mx-auto flex w-full max-w-3xl items-start gap-2 bg-background px-3 pt-1 text-xs">
      <span className={cn("min-w-0 flex-1 select-text", expanded ? "whitespace-pre-wrap" : "truncate")}>{message}</span>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => startTransition(() => setExpanded(!expanded))}
        className="shrink-0 rounded-sm underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {expanded ? m.composer_commands_failed_hide() : m.composer_commands_failed_details()}
      </button>
    </FieldError>
  )
}
