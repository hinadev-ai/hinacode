import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { type FsFileContent, isThreadBusy, type Thread } from "@shared/domain.ts"
import { Effect } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { Stack, useFocusEffect, useLocalSearchParams, usePreventRemove } from "expo-router"
import { useHeaderHeight } from "expo-router/react-navigation"
import { useEffect, useRef, useState, useTransition } from "react"
import { ScrollView, StyleSheet, Text, TextInput, View } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { Failure, Loading } from "@/components/files"
import { KeyboardPadding } from "@/components/keyboard-padding"
import { Markdown } from "@/components/markdown"
import { Footnote } from "@/components/settings-rows"
import { Button, EmptyState, IconButton, Notice } from "@/components/ui"
import { mono, READABLE_WIDTH } from "@/constants/theme"
import { useThreadConnection, useThreadServer } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { confirmAction } from "@/lib/confirm"
import { call, RpcError } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { memoryLines, type ProjectNote, projectNotes, saveNote, withoutTitle } from "@/lib/project-notes"
import { asLoaded, registry, rpcFamily } from "@/lib/remote"
import { useThreadRoot, useThreads } from "@/stores/threads"

const noteText = rpcFamily("fs.read")

export default function NoteScreen() {
  const theme = useTheme()
  const { id, file } = useLocalSearchParams<{ id: string; file: string }>()
  const thread = useThreads((state) => state.byId[id])
  const loaded = useThreads((state) => state.status === "ready")
  const note = projectNotes.find((candidate) => candidate.file === file)
  return (
    <SafeAreaView edges={["bottom"]} style={[styles.fill, { backgroundColor: theme.background }]}>
      <Stack.Screen options={{ title: note?.title ?? "" }} />
      {thread !== undefined && note !== undefined ? (
        <Located thread={thread} note={note} />
      ) : loaded ? (
        <EmptyState icon="Question" title={copy("mobile_files_thread_missing")} />
      ) : (
        <Loading label={copy("bot_file_loading")} />
      )}
    </SafeAreaView>
  )
}

function Located({ thread, note }: { thread: Thread; note: ProjectNote }) {
  const root = useThreadRoot(thread)
  const server = useThreadServer(thread.id)
  if (root === null || server === undefined) return <Loading label={copy("bot_file_loading")} />
  return <Note thread={thread} note={note} root={root} server={server.id} />
}

interface NoteProps {
  readonly thread: Thread
  readonly note: ProjectNote
  readonly root: string
  readonly server: string
}

function Note({ thread, note, root, server }: NoteProps) {
  const text = noteText({ root, path: note.file }, server)
  const result = asLoaded(useAtomValue(text))
  const reload = useAtomRefresh(text)
  const [editing, setEditing] = useState(false)
  const connected = useThreadConnection(thread.id) === "connected"

  useFocusEffect(reload)
  const busy = isThreadBusy(thread.status)
  const wasBusy = useRef(busy)
  useEffect(() => {
    if (wasBusy.current && !busy) reload()
    wasBusy.current = busy
  }, [busy, reload])

  const missing = result !== null && "error" in result && result.tag === "FsAccessError"
  const content = result !== null && "value" in result ? result.value : null

  if (editing)
    return (
      <NoteEditor
        note={note}
        root={root}
        server={server}
        initial={content?.content ?? null}
        onClose={() => setEditing(false)}
        onSaved={async () => {
          registry.refresh(text)
          await Effect.runPromise(
            Effect.ignore(AtomRegistry.getResult(registry, text, { suspendOnWaiting: true })),
          )
          setEditing(false)
        }}
      />
    )
  if (result === null) return <Loading label={copy("bot_file_loading")} />
  if ("error" in result && !missing)
    return (
      <Failure message={copy("bot_file_read_failed", { file: note.file, message: result.error })} onRetry={reload} />
    )

  const editable = connected && (content === null || (!content.truncated && !content.binary))
  return (
    <>
      <Stack.Screen
        options={{
          headerRight: editable
            ? () => (
                <IconButton
                  testID="note-edit"
                  icon="Pencil"
                  accessibilityLabel={copy("bot_file_edit_label", { file: note.file })}
                  onPress={() => setEditing(true)}
                />
              )
            : undefined,
        }}
      />
      <NoteText thread={thread} note={note} root={root} content={content} />
    </>
  )
}

function NoteText({
  thread,
  note,
  root,
  content,
}: Pick<NoteProps, "thread" | "note" | "root"> & { content: FsFileContent | null }) {
  const theme = useTheme()
  const body = content === null ? "" : withoutTitle(content.content)
  const lines = memoryLines(note.file, content?.content ?? "")
  return (
    <ScrollView testID="note-text" contentContainerStyle={styles.page}>
      <View style={styles.column}>
        {body.trim() === "" ? (
          <Text style={[styles.empty, { color: theme.textMuted }]}>
            {content === null ? copy("bot_file_missing", { file: note.file }) : note.empty}
          </Text>
        ) : (
          <Markdown text={body} root={root} threadId={thread.id} gutter={GUTTER} />
        )}
        {lines !== null && <Footnote text={lines} />}
      </View>
    </ScrollView>
  )
}

type Problem = { readonly kind: "conflict" } | { readonly kind: "failed"; readonly message: string }

function NoteEditor({
  note,
  root,
  server,
  initial,
  onClose,
  onSaved,
}: Omit<NoteProps, "thread"> & {
  initial: string | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const theme = useTheme()
  const headerHeight = useHeaderHeight()
  const [base, setBase] = useState(initial)
  const [text, setText] = useState(initial ?? "")
  const [problem, setProblem] = useState<Problem | null>(null)
  const [saving, startSaving] = useTransition()
  const dirty = text !== (base ?? "")

  usePreventRemove(dirty, ({ repeat }) =>
    confirmAction(
      copy("viewer_discard_title", { names: note.title }),
      copy("viewer_discard_body"),
      copy("viewer_discard"),
      () => {
        onClose()
        repeat()
      },
      { destructive: true },
    ),
  )

  const save = () => {
    if (!dirty) return onClose()
    startSaving(async () => {
      setProblem(null)
      try {
        await saveNote(
          {
            create: (payload) => call("fs.create", payload, { server }),
            write: (payload) => call("fs.write", payload, { server }),
          },
          { root, path: note.file },
          { base, text },
        )
        setBase(text)
        await onSaved()
      } catch (cause) {
        setProblem(
          cause instanceof RpcError && cause.tag === "FsWriteConflict"
            ? { kind: "conflict" }
            : { kind: "failed", message: errorText(cause) },
        )
      }
    })
  }
  const loadLatest = () =>
    startSaving(async () => {
      try {
        const { content } = await call("fs.read", { root, path: note.file }, { server })
        setBase(content)
        setText(content)
        setProblem(null)
      } catch (cause) {
        setProblem({ kind: "failed", message: errorText(cause) })
      }
    })
  const lines = memoryLines(note.file, text)

  return (
    <KeyboardPadding top={headerHeight}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <IconButton
              testID="note-save"
              icon="Check"
              busy={saving}
              accessibilityLabel={copy("bot_file_save")}
              onPress={save}
            />
          ),
        }}
      />
      {problem !== null && (
        <View style={styles.problem}>
          <Notice
            tone="danger"
            text={
              problem.kind === "conflict"
                ? copy("bot_file_conflict", { file: note.file })
                : copy("bot_file_save_failed", { file: note.file, message: problem.message })
            }
          />
          {problem.kind === "conflict" && (
            <Button testID="note-load-latest" label={copy("bot_file_load_latest")} disabled={saving} onPress={loadLatest} />
          )}
        </View>
      )}
      <TextInput
        testID="note-input"
        accessibilityLabel={copy("bot_file_text_label", { file: note.file })}
        multiline
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        editable={!saving}
        value={text}
        onChangeText={setText}
        style={[styles.input, { color: theme.text }]}
      />
      {lines !== null && <Footnote text={lines} />}
    </KeyboardPadding>
  )
}

const GUTTER = 16

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { padding: GUTTER, paddingBottom: 32 },
  column: { width: "100%", maxWidth: READABLE_WIDTH, alignSelf: "center", gap: 12 },
  empty: { fontSize: 15, lineHeight: 21 },
  problem: { gap: 8, paddingHorizontal: GUTTER, paddingTop: 8 },
  input: {
    flex: 1,
    width: "100%",
    maxWidth: READABLE_WIDTH,
    alignSelf: "center",
    padding: GUTTER,
    fontFamily: mono,
    fontSize: 15,
    lineHeight: 22,
    textAlignVertical: "top",
  },
})
