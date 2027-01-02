import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { formatForDisplay } from "@tanstack/react-hotkeys"
import { Cause } from "effect"
import { toast } from "sonner"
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
import {
  checkoutRef,
  isThreadBusy,
  type PlacedDraft,
  type Project,
  type Thread,
  toCheckoutTarget,
} from "../../shared/domain.ts"
import { accessToSend } from "../../shared/accessChanges.ts"
import { pressedStop } from "../../shared/threadLifecycle.ts"
import { isLocalFile, OUTBOX_MAX_FILE_BYTES, OutboxFilesTooLargeError, seenOf } from "../../shared/outbox.ts"
import { providerInfo } from "../../shared/providers.ts"
import type { Artifact } from "../../shared/artifact.ts"
import { isResetCommand, withResetCommand } from "../../shared/resetCommand.ts"
import { mentionableArtifacts, mentionableThreads, secretMention } from "../../shared/mentions.ts"
import { type DetectedSecret, detectSecrets } from "../../shared/secretDetection.ts"
import { errorMessage, isFolderMissing } from "../lib/errorMessage.ts"
import { useDraftPlace } from "../lib/draftPlace.ts"
import { pathToken, splitDropped } from "../lib/droppedFiles.ts"
import { dropLocalFiles, holdLocalFile, splitLocalFiles, stageLocalFiles } from "../lib/localFiles.ts"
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
import { useBotName } from "../lib/useIsChat.ts"
import { askSidechat, sidechatCommand, sidechatQuestion } from "../lib/sidechat.ts"
import { useDictationEnabled } from "../lib/settings.ts"
import { useIsChat } from "../lib/useIsChat.ts"
import { m } from "../paraglide/messages.js"
import { cancelRecording, finishDictation, showComposer, startDictation, useDictation } from "../stores/dictation.ts"
import { saveOpenEdits } from "../stores/changes.ts"
import { type Draft, emptyDraft, flushDrafts, useDrafts } from "../stores/drafts.ts"
import { placeDraft } from "../lib/startThread.ts"
import { stopThread } from "../lib/stopThread.ts"
import { useFollowDraft } from "../lib/useFollowDraft.ts"
import { isMachineReachable, outbox, useOutbox } from "../stores/outbox.ts"
import { trackSend } from "../stores/sending.ts"
import { useMessages } from "../stores/messages.ts"
import { takesPaneRequests, useProjectPanels } from "../stores/projectPanels.ts"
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
import { OutboxBar } from "./OutboxBar.tsx"
import { QueueBar } from "./QueueBar.tsx"
import { ResetDialog } from "./ResetDialog.tsx"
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

const PLACING_SHOWN_AFTER_MS = 500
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
  { attachments, workspace }: Omit<PlacedDraft, "thread">,
  { busy, contenders, delivery }: { busy: boolean; contenders: Draft["raceContenders"]; delivery: Delivery },
) => {
  if (busy) {
    return callPromise(delivery === "queue" ? "threads.queue" : "threads.steer", {
      threadId,
      text: prompt,
      attachments,
    })
  }
  if (contenders.length > 0) {
    return trackSend(threadId, async () => {
      const participants = await callPromise("threads.race", {
        threadId,
        prompt,
        attachments,
        workspace,
        contenders,
      })
      const store = useThreads.getState()
      for (const participant of participants) store.upsert(participant)
    })
  }
  return trackSend(threadId, () => callPromise("threads.send", { threadId, prompt, attachments, workspace }))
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
  const offersSidechat = useBotName(thread.projectId) === null && !isSidechat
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
  const isPlacing = useDrafts((state) => state.placing[thread.id] !== undefined)
  const isSaving = useDrafts((state) => state.saving[thread.id] !== undefined)
  const follow = useFollowDraft(thread.id)
  const savingSecrets = useRef(new Set<string>())
  const inputRef = useRef<ComposerInputHandle>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const key = completionKey(thread)
  const commandsResult = useAtomValue(commandsAtom(key))
  const listedCommands = AsyncResult.getOrElse(commandsResult, (): ReadonlyArray<AgentCommand> => [])
  const agentCommands = isSidechat ? listedCommands : withResetCommand(listedCommands, m.reset_command_description())
  const commands = [...(offersSidechat ? [sidechatCommand()] : []), ...artifactSkillCommands(), ...agentCommands]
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
  const canSend = hasDraft && !isSending && !isStaging && !isPlacing && !isSaving && dictation === null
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
  const isDelivering = useOutbox(({ messages, sending }) =>
    messages.some(({ id, threadId }) => threadId === thread.id && sending.has(id)),
  )
  const canStop = (busy || isSending || isDelivering) && !isPlacing
  const sendMode: SendGlyphMode = !canStop ? "send" : hasDraft ? clickDelivery : "stop"

  const sendToMachine = (machine: string, text: string, delivery: Delivery) => {
    const sent = useDrafts.getState().take(thread.id)
    const workspace = choosesWorkspace ? sent.workspace : null
    void trackSending(async () => {
      try {
        await useDrafts.getState().save(thread.id, sent, () => {
          flushDrafts()
          return outbox.enqueue({
            machine,
            threadId: thread.id,
            text,
            ...splitLocalFiles(sent.attachments),
            workspace: workspace && { mode: workspace.mode, target: toCheckoutTarget(workspace.ref) },
            steer: delivery === "steer",
            seen: seenOf(thread),
            reopen: thread.status === "archived",
            access: accessToSend(thread),
            stop: pressedStop(thread),
          })
        })
        flushDrafts()
        dropLocalFiles(sent.attachments)
      } catch (cause) {
        useDrafts.getState().restore(thread.id, sent)
        const message =
          cause instanceof OutboxFilesTooLargeError
            ? m.outbox_files_too_large()
            : m.outbox_not_saved({ message: errorMessage(cause) })
        setErrorState({ threadId: thread.id, message })
      }
    })
  }

  const isReset = useDrafts((state) => isResetCommand(state.byThreadId[thread.id]?.text ?? ""))
  const [resettingThreadId, setResettingThreadId] = useState<string | null>(null)

  const send = (delivery: Delivery) => {
    if (dictation !== null) return void finishDictation()
    if (!canSend || savingSecrets.current.has(thread.id)) return
    if (useDrafts.getState().saving[thread.id] !== undefined) return
    if (isReset) {
      if (isSidechat) setError(m.reset_sidechat())
      else setResettingThreadId(thread.id)
      return
    }
    saveOpenEdits(thread.id)
    const draft = useDrafts.getState().byThreadId[thread.id] ?? emptyDraft
    const prompt = promptWithComments(promptWithQuotes(draft.text, draft.quotes), draft.comments)
    const question = offersSidechat ? sidechatQuestion(prompt) : null
    const races = choosesWorkspace && draft.raceContenders.length > 0
    setError(null)
    if (environment !== null && question === null && !races) return sendToMachine(environment, prompt, delivery)
    const sent = useDrafts.getState().take(thread.id)
    void trackSending(async () => {
      const chosen = choosesWorkspace ? sent.workspace : null
      let placed: PlacedDraft = {
        thread,
        attachments: sent.attachments,
        workspace: chosen ? { mode: chosen.mode, target: toCheckoutTarget(chosen.ref) } : undefined,
      }
      let { raceContenders } = sent
      try {
        placed = { ...placed, attachments: await stageLocalFiles(thread.id, sent.attachments) }
        if (question !== null) await askSidechat(thread.id, question, placed.attachments)
        else {
          if (thread.status === "draft" && environment === null) {
            const { thread: _thread, ...draft } = placed
            const count = 1 + (choosesWorkspace ? sent.raceContenders.length : 0)
            placed = await useDrafts
              .getState()
              .place(thread.id, sent, () => placeDraft(thread, { ...draft, count, runOn: sent.runOn }, follow))
            if (placed.thread.id !== thread.id)
              raceContenders = raceContenders.map((contender) => ({ ...contender, accountId: null }))
          }
          await deliver(placed.thread.id, prompt, placed, {
            busy,
            contenders: choosesWorkspace ? raceContenders : [],
            delivery,
          })
          const attached = useThreads.getState().byId[placed.thread.id]?.worktreeId
          if (attached && placed.workspace?.mode === "local" && raceContenders.length === 0)
            toast(m.thread_works_in_existing_worktree())
        }
      } catch (cause) {
        const { id } = placed.thread
        const { attachments, workspace } = placed
        useDrafts.getState().restore(id, {
          ...sent,
          raceContenders,
          attachments,
          workspace: workspace ? { mode: workspace.mode, ref: checkoutRef(workspace.target) } : null,
        })
        const message = errorMessage(cause)
        setErrorState({ threadId: id, message })
        if (!follow.isShown() && !follow.isShown(id)) toast.error(message)
      }
      if (sent.workspace?.mode === "local") refreshRootBranch()
    })
  }

  const attachFiles = (picked: ReadonlyArray<File>) => {
    if (environment === null || isMachineReachable(environment)) return stage(picked.map(sourceOf))
    if (picked.length === 0) return
    setError(null)
    void trackStaging(async () => {
      try {
        const held = useDrafts.getState().byThreadId[thread.id]?.attachments ?? []
        const bytes = [...held.filter(isLocalFile).map((file) => file.bytes), ...picked.map((file) => file.size)]
        if (bytes.reduce((sum, size) => sum + size, 0) > OUTBOX_MAX_FILE_BYTES)
          return setErrorState({ threadId: thread.id, message: m.outbox_files_too_large() })
        const files = await Promise.all(
          picked.map(async (file) => ({ name: file.name || "pasted.png", dataUrl: await readAsDataUrl(file) })),
        )
        useDrafts.getState().addAttachments(thread.id, files.map(holdLocalFile))
      } catch (cause) {
        setErrorState({ threadId: thread.id, message: errorMessage(cause) })
      }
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
    if (inBrowser() || (environment !== null && !isMachineReachable(environment))) fileInputRef.current?.click()
    else void trackStaging(pickFiles)
  }

  const stagePicked = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = [...(event.target.files ?? [])]
    event.target.value = ""
    attachFiles(picked)
  }

  const [pastedByThread, setPastedByThread] = useState<Readonly<Record<string, ReadonlyArray<DetectedSecret>>>>({})
  const pastedSecrets = pastedByThread[thread.id] ?? NO_SECRETS
  const updatePasted = (update: (current: ReadonlyArray<DetectedSecret>) => ReadonlyArray<DetectedSecret>) => {
    const target = thread.id
    setPastedByThread((all) => ({ ...all, [target]: update(all[target] ?? NO_SECRETS) }))
  }
  const reviewing = useDrafts(
    useShallow((state) => {
      if (pastedSecrets.length === 0) return NO_SECRETS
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
    attachFiles(images)
  }

  const place = useDraftPlace(thread, projects)
  const foldersRefused = inBrowser()
    ? m.composer_folder_no_path()
    : environment !== null || place === "cloud"
      ? m.composer_folder_elsewhere()
      : null

  const insertFolders = (folders: ReadonlyArray<File>) => {
    if (foldersRefused !== null) return setError(foldersRefused)
    const paths = folders.map((folder) => window.hinacode.pathForFile(folder)).filter((path) => path !== "")
    setError(paths.length < folders.length ? m.composer_folder_no_path() : null)
    if (paths.length === 0) return
    const tokens = paths.map(pathToken).join(" ")
    if (inputRef.current) inputRef.current.insertAfterSelection(tokens)
    else useDrafts.getState().appendText(thread.id, tokens)
    if (place === "auto") toast(m.composer_folder_may_move())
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
      const { files: droppedFiles, folders } = splitDropped(event.dataTransfer)
      if (droppedFiles.length === 0 && folders.length === 0) return
      event.preventDefault()
      attachFiles(droppedFiles)
      if (folders.length > 0) insertFolders(folders)
    },
  }

  const canWarm = !busy && !isSidechat && !(choosesWorkspace && workspace !== null)
  const changeText = (next: string) => {
    const previous = useDrafts.getState().byThreadId[thread.id]?.text ?? ""
    if (previous === "" && next !== "" && canWarm)
      callPromise("threads.warm", { threadId: thread.id }).catch(() => undefined)
    useDrafts.getState().setText(thread.id, next, { fromEditor: true })
  }

  const stop = () => {
    stopThread(thread.id).catch((cause: unknown) => setError(errorMessage(cause)))
  }

  const focusWhenReady = useComposerRequests(thread.id, inputRef, isSidechat)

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
  useEffect(() => {
    if (!dictationEnabled) cancelRecording()
  }, [dictationEnabled])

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
      <ResetDialog
        key={`reset-${thread.id}`}
        thread={thread}
        open={resettingThreadId === thread.id}
        onOpenChange={(open) => setResettingThreadId(open ? thread.id : null)}
        onReset={() => {
          setError(null)
          useDrafts.getState().setText(thread.id, "")
        }}
      />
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
        className="pointer-events-auto flex max-h-[60cqh] min-h-0 shrink-0 flex-col"
      >
        <ComposerRoot className="mx-auto flex min-h-0 max-w-3xl flex-col [--composer-edge:color-mix(in_oklab,var(--border)_60%,transparent)] has-[[data-slot=composer-bar]:focus-within]:[--composer-edge:var(--ring)]">
          <ActivityIndicator thread={thread}>
            <OutboxBar threadId={thread.id} onEdit={() => inputRef.current?.focus()} onError={setError} />
            <QueueBar thread={thread} onEdit={() => inputRef.current?.focus()} onError={setError} />
            <ScheduledBar thread={thread} onEdit={() => inputRef.current?.focus()} onError={setError} />
            {isPlacing && <PlacingNote />}
          </ActivityIndicator>
          <ComposerBar
            {...dropZone}
            dragActive={dragging}
            className="composer-edge min-h-0 has-[[role=listbox]]:z-20 data-drag-active:[--composer-edge:var(--ring)]"
          >
            {dragging && <DropHint takesFolders={foldersRefused === null} />}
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
                      onRemove={() => {
                        useDrafts.getState().removeAttachment(thread.id, attachment.id)
                        dropLocalFiles([attachment])
                      }}
                      onEdit={
                        isLocalFile(attachment)
                          ? undefined
                          : () => useImageEditor.getState().open(thread.id, attachment, environment)
                      }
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
                <ScheduleButton
                  thread={thread}
                  unstarted={unstarted}
                  disabled={!canSend || isReset}
                  onError={setError}
                />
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
  return (
    <div className="pointer-events-auto mx-auto flex min-h-0 w-full max-w-3xl flex-col bg-background empty:hidden">
      {children}
    </div>
  )
}

function useComposerRequests(threadId: string, inputRef: RefObject<ComposerInputHandle | null>, isSidechat: boolean) {
  const [focusWhenReady, setFocusWhenReady] = useState(false)
  const focus = useEffectEvent(() => {
    if (inputRef.current) inputRef.current.focus()
    else setFocusWhenReady(true)
  })

  useEffect(() => {
    if (isSidechat) return
    return useUi.subscribe((state, previous) => {
      const request = state.threadFocusRequest
      if (request !== previous.threadFocusRequest && request?.threadId === threadId) return focus()
      if (!takesPaneRequests(threadId, useProjectPanels.getState())) return
      if (state.composerFocusRequest !== previous.composerFocusRequest) focus()
    })
  }, [isSidechat, threadId])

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

function PlacingNote() {
  const [isSlow, setIsSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), PLACING_SHOWN_AFTER_MS)
    return () => clearTimeout(timer)
  }, [])
  return isSlow && <output className="px-2 py-1 text-xs text-muted-foreground">{m.composer_placing()}</output>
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

function DropHint({ takesFolders }: { takesFolders: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[inherit] bg-background/90 text-sm transition-opacity duration-150 ease-out motion-reduce:transition-none starting:opacity-0">
      <UploadIcon aria-hidden className="size-4 text-muted-foreground" />
      {takesFolders ? m.composer_drop_hint() : m.attachment_drop_hint()}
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

const readDraftText = (threadId: string, _version: number) => useDrafts.getState().byThreadId[threadId]?.text ?? ""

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
  const version = useDrafts((state) => state.revisionByThreadId[threadId] ?? 0)
  const text = readDraftText(threadId, version)
  return (
    <Suspense fallback={<DraftPreview text={text} placeholder={placeholder} />}>
      <ComposerInput
        ref={inputRef}
        threadId={threadId}
        aria-label={label}
        placeholder={placeholder}
        value={text}
        valueVersion={version}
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
