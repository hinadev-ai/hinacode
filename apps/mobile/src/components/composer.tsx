import { useAtomMount, useAtomSubscribe, useAtomValue } from "@effect/atom-react"
import {
  type AccountLimits,
  type AgentCommand,
  type AgentProfile,
  presetModels,
  ProviderId,
  unlistedModel,
} from "@shared/agent.ts"
import { completionAt, type Suggestion, suggestionsFor } from "@shared/composerSyntax.ts"
import { isThreadBusy, type Settings, type Thread, toCheckoutTarget } from "@shared/domain.ts"
import { accessToSend } from "@shared/accessChanges.ts"
import { pressedStop } from "@shared/threadLifecycle.ts"
import { type NewOutboxMessage, OUTBOX_MAX_FILE_BYTES, OutboxFilesTooLargeError, seenOf } from "@shared/outbox.ts"
import { type AccountOption, accountOptions, formatResetIn } from "@shared/planLimits.ts"
import { providerInfo } from "@shared/providers.ts"
import { mentionableThreads, threadMention } from "@shared/mentions.ts"
import { Effect, Option } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { type ReactNode, type RefObject, useRef, useState } from "react"
import {
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"
import Animated, { useReducedMotion } from "react-native-reanimated"
import { AccessModeSection, accessLabel, accessModes } from "@/components/access-mode"
import { ComposerInput } from "@/components/composer-input"
import type { ComposerInputHandle } from "@/components/composer-input.types"
import { GlassFill, liquidGlass } from "@/components/glass"
import { LocationChip } from "@/components/draft-location"
import { Icon, type IconName } from "@/components/icon"
import { IconSwap, PressableScale, Spinner } from "@/components/motion"
import { PastedSecretsReview } from "@/components/pasted-secrets"
import { OptionRow, Section, Sheet, sheetStyles } from "@/components/sheet"
import { ProviderMark, Toggle } from "@/components/ui"
import { WorkspaceChip } from "@/components/workspace-picker"
import { cssEase, duration, PRESSED_OPACITY, PRESSED_SCALE } from "@/constants/motion"
import { BAR_TEXT_MAX_SCALE, HIT, mono, ProviderColors, radius } from "@/constants/theme"
import { useThreadsWhen } from "@/hooks/use-active"
import { useComposerFocus } from "@/hooks/use-composer-focus"
import { useNow } from "@/hooks/use-now"
import { serverName, useThreadServer } from "@/hooks/use-server"
import { useScheme, useTheme } from "@/hooks/use-theme"
import { call, request, type RpcError } from "@/lib/connection"
import { artifactSkillCommands } from "@/lib/artifact-skills"
import { dimOnPress } from "@/lib/dim-on-press"
import { resetThread } from "@/lib/reset-thread"
import { isResetCommand, resetCommand, withResetCommand } from "@shared/resetCommand.ts"
import { composerDecorations, draftPreview, editedRange, keepMentionsWhole, keepSkillWhole } from "@/lib/composer-text"
import { copy, locale } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { impactLight } from "@/lib/haptics"
import { familyOf, beforeFirstHandshake, reportFailure } from "@/lib/remote"
import { flushDocumentStorage } from "@/lib/storage"
import { holdImage, pickImages, stageImage } from "@/lib/stage-images"
import { type DraftImage, useDrafts } from "@/stores/drafts"
import { useMessages } from "@/stores/messages"
import { modelsLoadAtom, modelsOn, modelsSheetAtom, useModels } from "@/stores/models"
import {
  detectPastedSecrets,
  forgetSecrets,
  isSavingSecrets,
  saveSecrets,
  usePastedSecrets,
  useSavingSecrets,
} from "@/stores/pasted-secrets"
import { machineOf } from "@/lib/outbox-store"
import { outbox } from "@/stores/outbox"
import { updateThread, useThreads } from "@/stores/threads"

type OnError = (message: string) => void

const LINE_HEIGHT = 20
const INPUT_PADDING = 6
const MAX_LINES = 5
const INPUT_INSET = 8
const ROW_HEIGHT = LINE_HEIGHT + INPUT_PADDING * 2
const INPUT_MAX_HEIGHT = LINE_HEIGHT * MAX_LINES + INPUT_PADDING * 2
const BAR_PADDING = 10
const BAR_TOP = 12
const BAR_GAP = 10
const CHIP_GAP = 8
const CHIP_HEIGHT = 36
const SEND_SIZE = 40
const CLOSED_TEXT_SHIFT = CHIP_HEIGHT + CHIP_GAP - INPUT_INSET
const TARGET = Platform.OS === "android" ? 48 : HIT
const FULL_ACCESS_SLOP = {
  top: (TARGET - CHIP_HEIGHT) / 2,
  bottom: (TARGET - CHIP_HEIGHT) / 2,
  left: CHIP_GAP,
  right: TARGET - CHIP_HEIGHT - CHIP_GAP,
}
const COMPOSER_RADIUS = 28
const IMAGE_SIZE = 56
const SUGGESTION_HEIGHT = 48
const VISIBLE_SUGGESTIONS = 4.5
const CHIP_REVEAL_DELAY = 80

function useUnstarted(thread: Thread) {
  return useMessages((state) => {
    const history = state.byThread[thread.id]
    return history?.status === "ready" && history.messages.length === 0 && thread.worktreeId === null
  })
}

interface CompletionSource {
  readonly threadId: string
  readonly provider: ProviderId
  readonly accountId: string | null
  readonly worktreeId: string | null
  readonly busy: boolean
}

type FilesSource = Pick<CompletionSource, "threadId" | "worktreeId" | "busy">

const commandsAtom = familyOf((source: CompletionSource) =>
  Atom.make((get) => {
    if (beforeFirstHandshake(get)) return Effect.never
    return request("commands.list", { threadId: source.threadId })
  }),
)

const filesAtom = familyOf((source: FilesSource) =>
  Atom.make(request("files.list", { threadId: source.threadId })).pipe(Atom.setIdleTTL("10 minutes")),
)

const noFilesAtom: Atom.Atom<AsyncResult.AsyncResult<readonly string[], RpcError>> = Atom.make(AsyncResult.initial())
const noCommands: readonly AgentCommand[] = []
const noFiles: readonly string[] = []
const noImages: readonly DraftImage[] = []
const noThreads = { sameMachine: [] as readonly Thread[], otherMachines: [] as readonly Thread[] }
const emptySet = new Set<string>()
const combinedCommandsCache = new WeakMap<readonly AgentCommand[], readonly AgentCommand[]>()
const commandNamesCache = new WeakMap<readonly AgentCommand[], ReadonlySet<string>>()
const fileNamesCache = new WeakMap<readonly string[], ReadonlySet<string>>()

const resetDescription = copy("reset_command_description")
const appCommands: readonly AgentCommand[] = [...artifactSkillCommands, resetCommand(resetDescription)]

function withAppCommands(listed: readonly AgentCommand[]): readonly AgentCommand[] {
  if (listed.length === 0) return appCommands
  const cached = combinedCommandsCache.get(listed)
  if (cached !== undefined) return cached
  const combined = [...artifactSkillCommands, ...withResetCommand(listed, resetDescription)]
  combinedCommandsCache.set(listed, combined)
  return combined
}

function commandNameSet(commands: readonly AgentCommand[]): ReadonlySet<string> {
  if (commands.length === 0) return emptySet
  const cached = commandNamesCache.get(commands)
  if (cached !== undefined) return cached
  const names = new Set(commands.map((command) => command.trigger + command.name))
  commandNamesCache.set(commands, names)
  return names
}

function fileNameSet(files: readonly string[]): ReadonlySet<string> {
  if (files.length === 0) return emptySet
  const cached = fileNamesCache.get(files)
  if (cached !== undefined) return cached
  const names = new Set(files)
  fileNamesCache.set(files, names)
  return names
}

function useCompletions(
  thread: Thread,
  busy: boolean,
  hasMention: boolean,
  wantsFiles: boolean,
  onError: OnError,
) {
  const byId = useThreadsWhen((state) => state.byId, hasMention)
  const projects = useThreadsWhen((state) => state.projects, hasMention)
  const commands = commandsAtom({
    threadId: thread.id,
    provider: thread.provider,
    accountId: thread.accountId,
    worktreeId: thread.worktreeId,
    busy,
  })
  const listedCommands = AsyncResult.getOrElse(useAtomValue(commands), () => noCommands)
  useAtomSubscribe(commands, reportFailure((message) => onError(copy("mobile_composer_commands_failed", { message }))))

  const files = wantsFiles ? filesAtom({ threadId: thread.id, worktreeId: thread.worktreeId, busy }) : noFilesAtom
  const listedFiles = Option.getOrElse(AsyncResult.value(useAtomValue(files)), () => noFiles)
  useAtomSubscribe(files, reportFailure((message) => onError(copy("mobile_composer_files_failed", { message }))))

  const threads = hasMention ? mentionableThreads(thread, Object.values(byId), projects) : noThreads
  return { commands: withAppCommands(listedCommands), files: listedFiles, threads }
}

const notSavedText = (cause: unknown) =>
  cause instanceof OutboxFilesTooLargeError
    ? copy("outbox_files_too_large")
    : copy("outbox_not_saved", { message: errorText(cause) })

// oxlint-disable-next-line hinacode/no-comments
// Stop takes the place of Send as soon as the turn starts, so the second tap of a double tap lands on it.
const DOUBLE_TAP_MS = 500

export function Composer({ thread, onSent }: { thread: Thread; onSent: (messageId: string) => void }) {
  const theme = useTheme()
  const hasText = useDrafts((state) => (state.byThreadId[thread.id] ?? "").trim() !== "")
  const images = useDrafts((state) => state.images[thread.id]) ?? noImages
  const [staging, setStaging] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const sentAt = useRef(0)
  const saving = useRef(new Set<string>())
  const [error, setError] = useState<string | null>(null)
  const unstarted = useUnstarted(thread)
  const machine = useThreadServer(thread.id)
  const server = machine?.id
  const busy = isThreadBusy(thread.status)
  const steers = providerInfo[thread.provider].steersRunningTurn
  const hasDraft = hasText || images.length > 0
  const inputRef = useRef<ComposerInputHandle>(null)
  const focus = useComposerFocus(inputRef)

  useAtomMount(modelsLoadAtom(server, thread.provider))
  useAtomSubscribe(modelsLoadAtom(server, thread.provider), reportFailure(setError))

  const stop = async () => {
    if (Date.now() - sentAt.current < DOUBLE_TAP_MS) return
    setError(null)
    try {
      await Promise.all([outbox.hold(thread.id), call("threads.interrupt", { threadId: thread.id })])
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  const reset = async () => {
    const name = machine === undefined ? "" : serverName(machine)
    setError(null)
    try {
      const done = await resetThread(thread, name)
      if (done) useDrafts.getState().setText(thread.id, "")
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  const send = async () => {
    if (isSavingSecrets(thread.id) || saving.current.has(thread.id)) return
    if (isResetCommand(useDrafts.getState().byThreadId[thread.id] ?? "")) return reset()
    const drafts = useDrafts.getState()
    const sent = { text: drafts.byThreadId[thread.id] ?? "", images: drafts.images[thread.id] ?? noImages }
    const text = sent.text.trim()
    if (text === "" && sent.images.length === 0) return
    if (machine === undefined) return setError(copy("mobile_connection_no_server"))
    sentAt.current = Date.now()
    const workspace = unstarted ? drafts.workspaces[thread.id] : undefined
    const message: NewOutboxMessage = {
      machine: machineOf(machine),
      threadId: thread.id,
      text,
      attachments: sent.images.flatMap(({ attachment, file }) => (file === undefined ? [attachment] : [])),
      files: sent.images.flatMap(({ file }) => file ?? []),
      workspace: workspace ? { mode: workspace.mode, target: toCheckoutTarget(workspace.ref) } : null,
      steer: steers,
      seen: seenOf(thread),
      reopen: thread.status === "archived",
      access: accessToSend(thread),
      stop: pressedStop(thread),
    }
    setError(null)
    saving.current.add(thread.id)
    try {
      onSent(await outbox.enqueue(message))
      drafts.clearSent(thread.id, sent)
      flushDocumentStorage()
    } catch (cause) {
      setError(notSavedText(cause))
    }
    saving.current.delete(thread.id)
  }

  const stageImages = async (assets: readonly Parameters<typeof stageImage>[1][]) => {
    if (assets.length === 0) return
    setError(null)
    setStaging(true)
    const held = machine !== undefined && machine.status !== "connected"
    const results = await Promise.allSettled(
      assets.map((asset) => (held ? holdImage(asset) : stageImage(thread.id, asset))),
    )
    setStaging(false)
    const staged = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []))
    const heldBytes = [...(useDrafts.getState().images[thread.id] ?? noImages), ...staged]
      .filter(({ file }) => file !== undefined)
      .reduce((sum, { attachment }) => sum + attachment.bytes, 0)
    if (heldBytes > OUTBOX_MAX_FILE_BYTES) return setError(copy("outbox_files_too_large"))
    useDrafts.getState().addImages(thread.id, staged)
    const failed = results.find((result) => result.status === "rejected")
    if (failed) setError(errorText(failed.reason))
  }

  const attachImages = async () => {
    focus.cover()
    await stageImages(await pickImages().finally(focus.uncover))
  }

  const openSettings = () => {
    focus.cover()
    setSettingsOpen(true)
  }

  const leading = images.length > 0 && (
    <DraftImages images={images} onRemove={(id) => useDrafts.getState().removeImage(thread.id, id)} />
  )

  const toolbar = (open: boolean) => (
    <>
      <View style={[styles.chips, styles.passTouches]}>
        <AttachButton staging={staging} onPress={() => void attachImages()} />
        <SettingsChip thread={thread} hidden={!open} onPress={openSettings} />
      </View>
      <View style={[styles.actions, styles.passTouches]}>
        {thread.accessMode === "full" && <FullAccessButton thread={thread} onPress={openSettings} />}
        <SendButton
          busy={busy}
          steers={steers}
          hasDraft={hasDraft && !staging}
          onSend={() => void send()}
          onStop={() => void stop()}
        />
      </View>
    </>
  )

  return (
    <View style={styles.composer}>
      {unstarted && (
        <View testID="composer-start-options" style={[styles.chips, styles.startOptions]}>
          <LocationChip thread={thread} onError={setError} />
          <WorkspaceChip thread={thread} onError={setError} />
        </View>
      )}
      <ComposerDraftShell
        thread={thread}
        busy={busy}
        steers={steers}
        inputRef={inputRef}
        focus={focus}
        needsRows={unstarted || images.length > 0}
        onPasteImages={(pasted) => void stageImages(pasted)}
        onError={setError}
        leading={leading}
        toolbar={toolbar}
      />
      <SettingsSheet
        thread={thread}
        open={settingsOpen}
        onClose={() => {
          setSettingsOpen(false)
          focus.uncover()
        }}
        onError={setError}
      />
      {error !== null && (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          numberOfLines={3}
          style={[styles.error, { color: theme.danger }]}
        >
          {error}
        </Text>
      )}
    </View>
  )
}

function ComposerDraftShell({
  thread,
  busy,
  steers,
  inputRef,
  focus,
  needsRows,
  onPasteImages,
  onError,
  leading,
  toolbar,
}: {
  thread: Thread
  busy: boolean
  steers: boolean
  inputRef: RefObject<ComposerInputHandle | null>
  focus: ReturnType<typeof useComposerFocus>
  needsRows: boolean
  onPasteImages: (images: readonly Parameters<typeof stageImage>[1][]) => void
  onError: OnError
  leading: ReactNode
  toolbar: (open: boolean) => ReactNode
}) {
  const theme = useTheme()
  const text = useDrafts((state) => state.byThreadId[thread.id] ?? "")
  const reduced = useReducedMotion()
  const [row, setRow] = useState(ROW_HEIGHT)
  const [caret, setCaret] = useState(0)
  const [placedCaret, setPlacedCaret] = useState<{ start: number } | undefined>()
  const placeCaret = (position: number) => {
    setCaret(position)
    setPlacedCaret({ start: position })
  }
  const pasted = usePastedSecrets(thread.id, text)
  const savingSecrets = useSavingSecrets(thread.id)
  const hasMention = text.includes("@")
  const completion = completionAt(text, Math.min(caret, text.length))
  const wantsFiles = completion?.trigger === "@"
  const completions = useCompletions(thread, busy, hasMention, wantsFiles, onError)
  const { commands, files, threads } = completions
  const mentioned = [...threads.sameMachine, ...threads.otherMachines]
  const known = {
    commands: commandNameSet(commands),
    files: fileNameSet(files),
    threads: hasMention ? new Set(mentioned.map((other) => other.id)) : emptySet,
    terminals: emptySet,
    artifacts: emptySet,
  }
  const mentionLabels = new Map(mentioned.map((other) => [threadMention(other.id), other.title]))

  const open = Platform.OS === "web" || focus.open || needsRows || pasted.length > 0
  const timing = {
    transitionDuration: reduced || !focus.used ? 0 : duration.keyboard,
    transitionTimingFunction: cssEase.drawer,
  }
  const placeholder = busy
    ? copy(steers ? "mobile_composer_steer_placeholder" : "mobile_composer_queue_placeholder")
    : copy("mobile_composer_placeholder")
  const decorations = composerDecorations(text, commands, known, mentionLabels)
  const preview = draftPreview(text, decorations)

  return (
    <>
      {pasted.length > 0 && (
        <PastedSecretsReview
          secrets={pasted}
          saving={savingSecrets}
          onSave={async (named) => {
            await saveSecrets(thread.id, named).finally(() =>
              placeCaret((useDrafts.getState().byThreadId[thread.id] ?? "").length),
            )
            focus.refocus()
          }}
          onKeep={() => {
            focus.refocus()
            forgetSecrets(thread.id, pasted)
          }}
        />
      )}
      {open && completion !== null && (
        <Suggestions
          text={text}
          completion={completion}
          completions={completions}
          onPick={(next, position) => {
            useDrafts.getState().setText(thread.id, next)
            placeCaret(position)
            inputRef.current?.focus()
          }}
        />
      )}
      <Animated.View
        style={[
          styles.bar,
          { paddingBottom: open ? BAR_PADDING : BAR_TOP + (row - SEND_SIZE) / 2, transitionProperty: "paddingBottom" },
          timing,
          {
            backgroundColor: liquidGlass ? "transparent" : theme.background,
            borderColor: focus.focused ? theme.primary : theme.border,
          },
          styles.raised,
          focus.focused && { boxShadow: `0 0 0 2px ${theme.primary}` },
        ]}
      >
        <GlassFill style={styles.barGlass} />
        {leading}
        <Animated.View
          style={[styles.field, { maxHeight: open ? INPUT_MAX_HEIGHT : row, transitionProperty: "maxHeight" }, timing]}
        >
          <Animated.View
            style={[
              { transform: [{ translateX: open ? 0 : CLOSED_TEXT_SHIFT }], transitionProperty: "transform" },
              timing,
            ]}
          >
            {/* FIXME: Fabric flattens a View that loses its last style, which moves the native editor to another parent and drops its focus. */}
            <View collapsable={false} aria-hidden={!open} style={!open && styles.unseen}>
              <ComposerInput
                ref={inputRef}
                testID="composer-input"
                accessibilityLabel={copy("mobile_composer_message")}
                value={text}
                commands={commands}
                known={known}
                mentionLabels={mentionLabels}
                selection={placedCaret && { start: placedCaret.start, end: placedCaret.start }}
                onChangeText={(typed) => {
                  const next = keepMentionsWhole(text, keepSkillWhole(text, typed, commands), decorations)
                  // FIXME: react-native-web fires no selection event while typing, so the caret is derived from the edit.
                  const position = editedRange(text, next).end
                  // FIXME: The native input leaves the caret where a whole-chip deletion happened, so it is put back explicitly.
                  setPlacedCaret(next === typed ? undefined : { start: position })
                  setCaret(position)
                  useDrafts.getState().setText(thread.id, next)
                  detectPastedSecrets(thread.id, text, next)
                }}
                onChangeSelection={(selection) => {
                  setCaret(selection.end)
                  if (selection.end !== placedCaret?.start) setPlacedCaret(undefined)
                }}
                onFocus={focus.onFocus}
                onBlur={focus.onBlur}
                onPasteImages={onPasteImages}
                placeholder={placeholder}
                style={styles.input}
              />
            </View>
            <Text
              aria-hidden
              numberOfLines={1}
              allowFontScaling={Platform.OS === "android"}
              onLayout={({ nativeEvent }) => setRow(Math.round(nativeEvent.layout.height) + INPUT_PADDING * 2)}
              style={[
                styles.preview,
                thread.accessMode === "full" && styles.previewBesideAccess,
                { color: preview === "" ? theme.textMuted : theme.text },
                open && styles.unseen,
              ]}
            >
              {preview || placeholder}
            </Text>
          </Animated.View>
        </Animated.View>
        {!open && (
          <Pressable
            testID="composer-open"
            accessibilityRole="button"
            accessibilityLabel={copy("mobile_composer_message")}
            accessibilityValue={{ text: preview || placeholder }}
            onPress={() => inputRef.current?.focus()}
            style={StyleSheet.absoluteFill}
          />
        )}
        <Animated.View
          onFocus={focus.refocusWithin}
          onBlur={focus.onBlur}
          style={[
            styles.toolbar,
            styles.passTouches,
            { marginTop: open ? 0 : -(BAR_GAP + (row + SEND_SIZE) / 2), transitionProperty: "marginTop" },
            timing,
          ]}
        >
          {toolbar(open)}
        </Animated.View>
      </Animated.View>
    </>
  )
}

function AttachButton({ staging, onPress }: { staging: boolean; onPress: () => void }) {
  const theme = useTheme()
  return (
    <PressableScale
      testID="composer-attach"
      accessibilityRole="button"
      accessibilityLabel={copy("mobile_composer_attach_images")}
      accessibilityState={{ busy: staging, disabled: staging }}
      disabled={staging}
      onPress={onPress}
      hitSlop={(TARGET - CHIP_HEIGHT) / 2}
      style={styles.attach}
    >
      {staging ? <Spinner size={18} color={theme.textMuted} /> : <Icon name="Plus" size={20} color={theme.textMuted} />}
    </PressableScale>
  )
}

function DraftImages({ images, onRemove }: { images: readonly DraftImage[]; onRemove: (id: string) => void }) {
  const theme = useTheme()
  const scheme = useScheme()
  const imageOutline = scheme === "dark" ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.1)"
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.images}>
      {images.map(({ attachment, preview }) => (
        <View key={attachment.id} testID="composer-image">
          <View style={styles.imageFrame}>
            <Image
              source={{ uri: preview }}
              accessibilityLabel={attachment.name}
              style={[styles.image, { backgroundColor: theme.surfaceStrong }]}
            />
            <View pointerEvents="none" style={[styles.imageOutline, { borderColor: imageOutline }]} />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copy("mobile_composer_remove_image", { name: attachment.name })}
            onPress={() => onRemove(attachment.id)}
            hitSlop={12}
            style={dimOnPress(styles.removeImage)}
          >
            <Icon name="XCircleFill" size={20} color={theme.text} />
          </Pressable>
        </View>
      ))}
    </ScrollView>
  )
}

function Suggestions({
  text,
  completion,
  completions,
  onPick,
}: {
  text: string
  completion: NonNullable<ReturnType<typeof completionAt>>
  completions: ReturnType<typeof useCompletions>
  onPick: (text: string, caret: number) => void
}) {
  const theme = useTheme()
  const suggestions = suggestionsFor(completion, completions.commands, completions.files, completions.threads, [], [], [])
  if (suggestions.length === 0) return null

  const pick = (suggestion: Suggestion) => {
    const insert = `${suggestion.insert} `
    const rest = text.slice(completion.end).replace(/^ /, "")
    onPick(text.slice(0, completion.start) + insert + rest, completion.start + insert.length)
  }

  return (
    <ScrollView
      testID="composer-suggestions"
      accessibilityLabel={completion.trigger === "@" ? copy("mobile_composer_mentions") : copy("mobile_composer_commands")}
      keyboardShouldPersistTaps="always"
      style={[
        styles.suggestions,
        {
          maxHeight: SUGGESTION_HEIGHT * VISIBLE_SUGGESTIONS,
          backgroundColor: theme.surface,
          borderColor: theme.border,
        },
      ]}
    >
      {suggestions.map((suggestion) => (
        <Pressable
          key={suggestion.insert}
          accessibilityRole="button"
          accessibilityLabel={suggestion.type === "thread" ? suggestion.thread.title : suggestion.insert}
          accessibilityHint={suggestion.type === "command" ? suggestion.command.description || undefined : undefined}
          onPress={() => pick(suggestion)}
          style={({ pressed }) => [styles.suggestion, pressed && { backgroundColor: theme.surfaceStrong }]}
        >
          <SuggestionRow suggestion={suggestion} />
        </Pressable>
      ))}
    </ScrollView>
  )
}

function SuggestionRow({ suggestion }: { suggestion: Suggestion }) {
  const theme = useTheme()
  switch (suggestion.type) {
    case "command": {
      const { command } = suggestion
      return (
        <>
          <Text numberOfLines={1} style={[styles.suggestionName, { color: theme.text }]}>
            {suggestion.insert}
            {command.argumentHint !== "" && <Text style={{ color: theme.textMuted }}> {command.argumentHint}</Text>}
          </Text>
          {command.description !== "" && (
            <Text numberOfLines={1} style={[styles.suggestionDescription, { color: theme.textMuted }]}>
              {command.description}
            </Text>
          )}
        </>
      )
    }
    case "thread": {
      const { thread } = suggestion
      return (
        <View style={styles.suggestionLine}>
          <ProviderMark provider={thread.provider} size={14} />
          <Text numberOfLines={1} style={[styles.suggestionTitle, { color: theme.text }]}>
            {thread.title}
          </Text>
          <Text numberOfLines={1} style={[styles.suggestionDescription, { color: theme.textMuted }]}>
            {thread.model}
          </Text>
        </View>
      )
    }
    case "file": {
      const slash = suggestion.path.lastIndexOf("/")
      return (
        <View style={styles.suggestionLine}>
          <Icon name="File" size={14} color={theme.textMuted} />
          <Text numberOfLines={1} style={[styles.suggestionFile, { color: theme.text }]}>
            {suggestion.path.slice(slash + 1)}
          </Text>
          <Text numberOfLines={1} style={[styles.suggestionFolder, { color: theme.textMuted }]}>
            {suggestion.path.slice(0, slash + 1)}
          </Text>
        </View>
      )
    }
  }
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable)

function SendButton({
  busy,
  steers,
  hasDraft,
  onSend,
  onStop,
}: {
  busy: boolean
  steers: boolean
  hasDraft: boolean
  onSend: () => void
  onStop: () => void
}) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const [pressed, setPressed] = useState(false)
  const action = !busy ? "send" : hasDraft ? (steers ? "steer" : "queue") : "stop"
  const label = copy(`mobile_composer_${action}`)
  const disabled = action !== "stop" && !hasDraft
  const background = disabled ? theme.inkWash : theme.primary
  const iconColor = disabled ? theme.textMuted : theme.haloInk

  return (
    <AnimatedPressable
      testID={`composer-${action}`}
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-disabled={disabled}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={() => {
        impactLight()
        if (action === "stop") onStop()
        else onSend()
      }}
      hitSlop={(TARGET - SEND_SIZE) / 2}
      pressRetentionOffset={16}
      style={[
        styles.send,
        {
          backgroundColor: background,
          borderColor: disabled ? theme.border : "transparent",
          transform: [{ scale: pressed && !reduced ? PRESSED_SCALE : 1 }],
          opacity: pressed && reduced ? PRESSED_OPACITY : 1,
          transitionProperty: [reduced ? "opacity" : "transform", "backgroundColor"],
          transitionDuration: [duration.press, duration.base],
          transitionTimingFunction: [cssEase.out, cssEase.swap],
        },
      ]}
    >
      {!disabled && <SendHalo />}
      <IconSwap
        showSecond={action === "stop"}
        first={<Icon name="ArrowUp" size={20} color={iconColor} />}
        second={<Icon name="Stop" size={16} color={iconColor} />}
      />
    </AnimatedPressable>
  )
}

const spin = { from: { transform: [{ rotate: "0deg" }] }, to: { transform: [{ rotate: "360deg" }] } }

function SendHalo() {
  const theme = useTheme()
  const reduced = useReducedMotion()
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View
        style={[
          styles.haloSweep,
          {
            experimental_backgroundImage: `linear-gradient(135deg, ${theme.haloA}, ${theme.haloB} 35%, ${theme.haloC} 65%, ${theme.haloD})`,
          },
          !reduced && {
            animationName: spin,
            animationDuration: 1200,
            animationIterationCount: 1,
            animationTimingFunction: cssEase.out,
          },
        ]}
      />
      <View
        style={[
          StyleSheet.absoluteFill,
          { experimental_backgroundImage: `radial-gradient(circle, ${theme.haloCore}b3 0%, transparent 70%)` },
        ]}
      />
      <Image source={require("../../assets/images/send-grain.png")} style={styles.haloGrain} />
    </View>
  )
}

export function useThreadModels(thread: Thread) {
  const server = useThreadServer(thread.id)?.id
  const listed = useModels((state) => modelsOn(state, server, thread.provider))
  const current = listed?.find((model) => model.id === thread.model)
  return current
    ? { models: listed ?? [], current }
    : { models: [unlistedModel(thread.model, thread.provider), ...(listed ?? [])], current: undefined }
}

export const providers: Record<ProviderId, { label: string; icon: IconName }> = {
  claude: { label: copy("mobile_provider_claude"), icon: "RiClaudeFill" },
  codex: { label: copy("mobile_provider_codex"), icon: "RiOpenaiFill" },
  muse: { label: copy("mobile_provider_muse"), icon: "RiMetaFill" },
  opencode: { label: copy("mobile_provider_opencode"), icon: "OpencodeMark" },
  magpie: { label: copy("mobile_provider_magpie"), icon: "MagpieMark" },
  pi: { label: copy("mobile_provider_pi"), icon: "PiMark" },
  antigravity: { label: copy("mobile_provider_antigravity"), icon: "AntigravityMark" },
  sakana: { label: copy("mobile_provider_sakana"), icon: "SakanaMark" },
  grok: { label: copy("mobile_provider_grok"), icon: "RiGrokAiFill" },
}

const effortLabels: Record<string, string> = {
  none: copy("mobile_composer_effort_none"),
  minimal: copy("mobile_composer_effort_minimal"),
  low: copy("mobile_composer_effort_low"),
  medium: copy("mobile_composer_effort_medium"),
  high: copy("mobile_composer_effort_high"),
  xhigh: copy("mobile_composer_effort_xhigh"),
  max: copy("mobile_composer_effort_max"),
  ultra: copy("mobile_composer_effort_ultra"),
}
export const effortLabel = (effort: string) => effortLabels[effort] ?? effort

const DEFAULT_EFFORT = "default"

const serverOptionsAtom = familyOf((server: string | null) =>
  Atom.make((get) => {
    if (beforeFirstHandshake(get)) return Effect.never
    const on = server === null ? undefined : { server }
    return Effect.all(
      {
        profiles: request("accounts.list", undefined, on),
        limits: request("limits.list", undefined, on).pipe(Effect.orElseSucceed((): readonly AccountLimits[] => [])),
        settings: request("settings.get", undefined, on),
      },
      { concurrency: "unbounded" },
    )
  }),
)

interface ServerOptions {
  readonly profiles: readonly AgentProfile[]
  readonly limits: readonly AccountLimits[]
  readonly settings: Pick<Settings, "defaultAccountName" | "modelPresets">
}

const closedOptionsAtom: Atom.Atom<AsyncResult.AsyncResult<ServerOptions, RpcError>> = Atom.make(AsyncResult.initial())

function useServerOptions(server: string | undefined, open: boolean, onError: OnError) {
  const options = open ? serverOptionsAtom(server ?? null) : closedOptionsAtom
  useAtomSubscribe(options, reportFailure(onError))
  return AsyncResult.getOrElse(useAtomValue(options), () => null)
}

const accountHint = (option: AccountOption, now: number) =>
  option.spent !== undefined
    ? option.spent.resetsAt === null
      ? copy("mobile_thread_account_limit_reached_no_reset")
      : copy("mobile_thread_account_limit_reached", { duration: formatResetIn(option.spent.resetsAt, now, locale) })
    : option.mostUsed !== undefined
      ? copy("mobile_thread_account_used", { percent: String(Math.round(option.mostUsed.usedPercent)) })
      : undefined

const switchAccount = async (thread: Thread, accountId: string | null, onError: OnError) => {
  try {
    useThreads.getState().upsert(await call("threads.switchAccount", { id: thread.id, accountId }))
  } catch (cause) {
    onError(errorText(cause))
  }
}

export function useSettingsSummary(thread: Thread) {
  const { models, current } = useThreadModels(thread)
  const modelLabel = models.find((model) => model.id === thread.model)?.label ?? thread.model
  const effort = current?.efforts.length ? (thread.effort ?? current.defaultEffort) : null
  return { providerLabel: providers[thread.provider].label, modelLabel, effortText: effort ? effortLabel(effort) : null }
}

function FullAccessButton({ thread, onPress }: { thread: Thread; onPress: () => void }) {
  const theme = useTheme()
  return (
    <PressableScale
      testID="composer-full-access"
      accessibilityRole="button"
      accessibilityLabel={copy("mobile_composer_access")}
      accessibilityValue={{ text: accessLabel(thread.provider, "full") }}
      onPress={onPress}
      hitSlop={FULL_ACCESS_SLOP}
      style={styles.attach}
    >
      <Icon name={accessModes.full.icon} size={18} color={theme.danger} />
    </PressableScale>
  )
}

function SettingsChip({ thread, hidden, onPress }: { thread: Thread; hidden: boolean; onPress: () => void }) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const { providerLabel, modelLabel, effortText } = useSettingsSummary(thread)
  return (
    <Animated.View
      aria-hidden={hidden}
      pointerEvents={hidden ? "none" : "auto"}
      style={[
        styles.chipSlot,
        {
          opacity: hidden ? 0 : 1,
          transitionProperty: "opacity",
          transitionDuration: reduced ? 0 : duration.press,
          transitionDelay: reduced || hidden ? 0 : CHIP_REVEAL_DELAY,
          transitionTimingFunction: cssEase.swap,
        },
      ]}
    >
      <PressableScale
        testID="composer-settings"
        focusable={!hidden}
        accessibilityRole="button"
        accessibilityLabel={copy("mobile_composer_settings")}
        accessibilityValue={{
          text: [providerLabel, modelLabel, effortText].filter(Boolean).join(", "),
        }}
        onPress={onPress}
        hitSlop={{ top: (TARGET - CHIP_HEIGHT) / 2, bottom: (TARGET - CHIP_HEIGHT) / 2 }}
        style={styles.chip}
      >
        <ProviderMark provider={thread.provider} size={14} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={BAR_TEXT_MAX_SCALE}
          style={[styles.chipLabel, { color: theme.text }]}
        >
          {modelLabel}
          {effortText !== null && <Text style={{ color: theme.textMuted }}>{` · ${effortText}`}</Text>}
        </Text>
        <Icon name="ChevronDown" size={12} color={theme.textMuted} />
      </PressableScale>
    </Animated.View>
  )
}

export function SettingsSheet({
  thread,
  open,
  onClose,
  onError,
  isNew = false,
}: {
  thread: Thread
  open: boolean
  onClose: () => void
  onError: OnError
  isNew?: boolean
}) {
  if (!open) return null
  return <SettingsSheetBody thread={thread} onClose={onClose} onError={onError} isNew={isNew} />
}

function SettingsSheetBody({
  thread,
  onClose,
  onError,
  isNew = false,
}: {
  thread: Thread
  onClose: () => void
  onError: OnError
  isNew?: boolean
}) {
  const now = useNow()
  const scheme = useScheme()
  const { models, current } = useThreadModels(thread)
  const unstarted = useUnstarted(thread) || isNew
  const server = useThreadServer(thread.id)?.id
  const options = useServerOptions(server, true, onError)
  useAtomSubscribe(modelsSheetAtom(server, thread.provider, true), reportFailure(onError))
  const shownModels = presetModels(models, options?.settings.modelPresets[thread.provider] ?? [], thread.model)
  const accounts =
    options === null
      ? []
      : accountOptions(
          thread,
          options.settings.defaultAccountName[thread.provider] ?? copy("mobile_thread_account_default"),
          options.profiles,
          options.limits,
        )

  const changeModel = (id: string) => {
    const next = models.find((model) => model.id === id)
    if (next === undefined || next.id === thread.model) return
    void updateThread(
      {
        id: thread.id,
        model: next.id,
        ...(thread.effort !== null && !next.efforts.includes(thread.effort) ? { effort: null } : {}),
        ...(thread.fastMode && !next.fastMode ? { fastMode: false } : {}),
      },
      onError,
    )
  }

  const defaultEffort = current?.defaultEffort
    ? copy("mobile_composer_effort_default_named", { effort: effortLabel(current.defaultEffort) })
    : copy("mobile_composer_effort_default")

  return (
    <Sheet title={copy("mobile_composer_settings")} open onClose={onClose} fit>
          {unstarted && (
            <Section title={copy("mobile_composer_agent")}>
              {ProviderId.literals.map((provider) => (
                <OptionRow
                  key={provider}
                  label={providers[provider].label}
                  icon={providers[provider].icon}
                  iconColor={ProviderColors[scheme][provider]}
                  selected={provider === thread.provider}
                  onPress={() => provider !== thread.provider && void updateThread({ id: thread.id, provider }, onError)}
                />
              ))}
            </Section>
          )}
          <Section title={copy("mobile_composer_model")}>
            {shownModels.map((model) => (
              <OptionRow
                key={model.id}
                label={model.label}
                selected={model.id === thread.model}
                onPress={() => changeModel(model.id)}
              />
            ))}
          </Section>
          {accounts.length > 1 && (
            <Section title={copy("mobile_thread_account")}>
              {accounts.map((account) => (
                <OptionRow
                  key={account.id ?? "cli"}
                  label={account.name}
                  hint={accountHint(account, now)}
                  selected={account.id === thread.accountId}
                  disabled={isThreadBusy(thread.status)}
                  onPress={() => account.id !== thread.accountId && void switchAccount(thread, account.id, onError)}
                />
              ))}
            </Section>
          )}
          {current !== undefined && current.efforts.length > 0 && (
            <Section title={copy("mobile_composer_effort")}>
              {[
                { value: DEFAULT_EFFORT, label: defaultEffort },
                ...current.efforts.map((effort) => ({ value: effort, label: effortLabel(effort) })),
              ].map((option) => {
                const selected = (thread.effort ?? DEFAULT_EFFORT) === option.value
                return (
                  <OptionRow
                    key={option.value}
                    label={option.label}
                    selected={selected}
                    onPress={() =>
                      !selected &&
                      void updateThread(
                        { id: thread.id, effort: option.value === DEFAULT_EFFORT ? null : option.value },
                        onError,
                      )
                    }
                  />
                )
              })}
            </Section>
          )}
          {current?.fastMode && (
            <Section title={copy("mobile_composer_speed")} role="group">
              <ToggleRow
                icon="Bolt"
                label={copy("mobile_composer_fast_mode")}
                hint={copy("mobile_composer_fast_mode_hint")}
                value={thread.fastMode}
                onValueChange={(fastMode) => void updateThread({ id: thread.id, fastMode }, onError)}
              />
            </Section>
          )}
          <AccessModeSection thread={thread} model={current} onError={onError} />
    </Sheet>
  )
}

function ToggleRow({
  icon,
  label,
  hint,
  value,
  onValueChange,
}: {
  icon: IconName
  label: string
  hint: string
  value: boolean
  onValueChange: (value: boolean) => void
}) {
  const theme = useTheme()
  return (
    <View style={sheetStyles.option}>
      <Icon name={icon} size={18} color={theme.text} />
      <View style={sheetStyles.optionText}>
        <Text style={[sheetStyles.optionLabel, { color: theme.text }]}>{label}</Text>
        <Text style={[sheetStyles.optionHint, { color: theme.textMuted }]}>{hint}</Text>
      </View>
      <Toggle accessibilityLabel={label} value={value} onValueChange={onValueChange} />
    </View>
  )
}

const styles = StyleSheet.create({
  composer: { paddingHorizontal: 12, paddingBottom: 12, paddingTop: 4, gap: 6 },
  bar: { borderRadius: COMPOSER_RADIUS, borderWidth: StyleSheet.hairlineWidth, padding: BAR_PADDING, paddingTop: BAR_TOP, gap: BAR_GAP },
  raised: { boxShadow: "0 4px 16px rgba(0, 0, 0, 0.06)" },
  barGlass: { borderRadius: COMPOSER_RADIUS, overflow: "hidden" },
  field: { overflow: "hidden" },
  unseen: { opacity: 0 },
  preview: {
    pointerEvents: "none",
    position: "absolute",
    top: INPUT_PADDING,
    left: INPUT_INSET,
    right: CLOSED_TEXT_SHIFT + CHIP_GAP + SEND_SIZE,
    fontSize: 17,
    lineHeight: LINE_HEIGHT,
  },
  previewBesideAccess: { right: CLOSED_TEXT_SHIFT + CHIP_GAP * 2 + CHIP_HEIGHT + SEND_SIZE },
  input: {
    minHeight: ROW_HEIGHT,
    maxHeight: INPUT_MAX_HEIGHT,
    paddingHorizontal: INPUT_INSET,
    paddingVertical: INPUT_PADDING,
    fontSize: 17,
    lineHeight: LINE_HEIGHT,
    textAlignVertical: "top",
    // FIXME: react-native-web renders a fixed-height textarea; field-sizing lets the browser grow it with its text.
    ...Platform.select({ web: { fieldSizing: "content", outlineStyle: "none" } as object }),
  },
  toolbar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  passTouches: { pointerEvents: "box-none" },
  chips: { flexShrink: 1, flexDirection: "row", alignItems: "center", gap: CHIP_GAP },
  chipSlot: { flexShrink: 1 },
  actions: { flexDirection: "row", alignItems: "center", gap: CHIP_GAP },
  startOptions: { paddingHorizontal: 10 },
  suggestions: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth },
  suggestion: { minHeight: SUGGESTION_HEIGHT, justifyContent: "center", gap: 2, paddingHorizontal: 12, paddingVertical: 6 },
  suggestionName: { fontFamily: mono, fontSize: 14 },
  suggestionDescription: { fontSize: 13 },
  suggestionLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  suggestionTitle: { flexShrink: 1, fontSize: 15 },
  suggestionFile: { flexShrink: 0, maxWidth: "70%", fontFamily: mono, fontSize: 14 },
  suggestionFolder: { flex: 1, fontSize: 13 },
  chip: {
    minHeight: CHIP_HEIGHT,
    paddingVertical: 4,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: radius.full,
  },
  attach: {
    width: CHIP_HEIGHT,
    height: CHIP_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.full,
  },
  images: { gap: 8, paddingHorizontal: 6, paddingTop: 6 },
  imageFrame: { width: IMAGE_SIZE, height: IMAGE_SIZE, borderRadius: radius.md, overflow: "hidden" },
  image: { width: "100%", height: "100%" },
  imageOutline: { ...StyleSheet.absoluteFill, borderRadius: radius.md, borderWidth: 1 },
  removeImage: { position: "absolute", top: -6, right: -6 },
  chipLabel: { flexShrink: 1, fontFamily: mono, fontSize: 13 },
  send: {
    width: SEND_SIZE,
    height: SEND_SIZE,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  haloSweep: {
    position: "absolute",
    width: SEND_SIZE * Math.SQRT2,
    height: SEND_SIZE * Math.SQRT2,
    left: (SEND_SIZE - SEND_SIZE * Math.SQRT2) / 2,
    top: (SEND_SIZE - SEND_SIZE * Math.SQRT2) / 2,
  },
  haloGrain: { ...StyleSheet.absoluteFill, width: SEND_SIZE, height: SEND_SIZE, mixBlendMode: "overlay", opacity: 0.55 },
  error: { fontSize: 13, paddingHorizontal: 4 },
})
