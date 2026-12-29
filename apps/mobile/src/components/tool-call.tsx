import { useAtomMount } from "@effect/atom-react"
import {
  activeActivityState,
  countUnfinished,
  activityOf,
  hasCollapsibleToolDetails,
  type IndexedActivityPart,
  isCollapsibleActivityGroup,
  type ToolCall,
} from "@shared/toolActivity.ts"
import { Fragment, startTransition, useState } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { Disclosure, Pulse, Rotate, Spinner } from "@/components/motion"
import { Button, CopyButton } from "@/components/ui"
import { HIT, mono, radius } from "@/constants/theme"
import { useNow } from "@/hooks/use-now"
import { useTheme } from "@/hooks/use-theme"
import { copy, copyPlural } from "@/lib/copy"
import {
  type ActivitySummaryPhrase,
  describeToolCall,
  formatActivityDuration,
  formatActivityPhrase,
  runningActivityLabel,
  summarizeActivityPhrases,
  toolIconForCall,
  toolRowLabel,
} from "@/lib/tool-call"
import { dimOnPress } from "@/lib/dim-on-press"
import { loadToolOutputAtom, toolOutputKey, useToolOutputs } from "@/stores/tool-outputs"

const ROW_HEIGHT = 26
const ROW_SLOP = { top: (HIT - ROW_HEIGHT) / 2, bottom: (HIT - ROW_HEIGHT) / 2 }
const ICON_SIZE = 14

const statusLabel = {
  running: "mobile_chat_tool_running",
  error: "mobile_chat_tool_failed",
  done: "mobile_chat_tool_done",
} as const

function RunningDuration({ startedAt }: { startedAt: string }) {
  const theme = useTheme()
  const now = useNow(1000)
  const parsed = Date.parse(startedAt)
  if (Number.isNaN(parsed)) return null
  const label = formatActivityDuration(Math.max(0, now - parsed))
  if (label === null) return null
  return <Text style={[styles.duration, styles.tabular, { color: theme.textMuted }]}>{label}</Text>
}

function SummaryPhrases({ phrases }: { phrases: ReadonlyArray<ActivitySummaryPhrase> }) {
  const theme = useTheme()
  return (
    <Text numberOfLines={1} style={[styles.label, styles.tabular, { color: theme.textMuted }]}>
      {phrases.map((phrase, position) => (
        <Fragment key={position}>
          {position > 0 && ", "}
          {phrase.prefix}
          {phrase.target !== undefined && (
            <>
              {" "}
              <Text style={{ color: theme.text }}>{phrase.target}</Text>
            </>
          )}
        </Fragment>
      ))}
    </Text>
  )
}

export function ActivityGroup({
  parts,
  threadId,
  streaming = false,
  trailing = false,
  waitingOnUser = false,
  startedAt,
  showElapsedTime = true,
}: {
  parts: ReadonlyArray<IndexedActivityPart>
  threadId: string
  streaming?: boolean
  trailing?: boolean
  waitingOnUser?: boolean
  startedAt?: string
  showElapsedTime?: boolean
}) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const activityParts = parts.map(({ part }) => part)
  const active = activeActivityState(activityParts, {
    streaming,
    trailing,
    waitingOnUser,
    fallbackStartedAt: startedAt,
  })
  const { failed, denied } = countUnfinished(activityParts)
  const editedPaths = new Set(
    activityParts.flatMap((part) => {
      if (part.type !== "tool_call") return []
      const { category, target } = activityOf(part, () => "")
      return (category === "edit" || category === "write") && target !== null ? [target] : []
    }),
  )

  const phrases = active.kind !== "done" ? [runningActivityLabel(active)] : summarizeActivityPhrases(activityParts)
  const summaryText = phrases.map(formatActivityPhrase).join(", ")
  const failedText = active.kind === "done" && failed > 0 ? copyPlural("tool_commands_failed", failed) : null
  const deniedText = active.kind === "done" && denied > 0 ? copyPlural("tool_commands_denied", denied) : null
  const busy = active.kind === "running" || active.kind === "thinking"
  const labelRow = (
  <>
    {busy ? (
      <>
        <Spinner size={14} color={theme.primary} />
        <Pulse numberOfLines={1} text={summaryText} style={styles.label} />
      </>
    ) : (
      <SummaryPhrases phrases={phrases} />
    )}
    {busy && showElapsedTime && active.startedAt !== undefined && (
      <RunningDuration startedAt={active.startedAt} />
    )}
    {failedText !== null && (
      <View style={styles.badge}>
        <Icon name="Warning" size={ICON_SIZE} color={theme.danger} />
        <Text style={[styles.failure, styles.tabular, { color: theme.danger }]}>{failedText}</Text>
      </View>
    )}
    {deniedText !== null && (
      <View style={styles.badge}>
        <Text style={[styles.failure, styles.tabular, { color: theme.textMuted }]}>{deniedText}</Text>
      </View>
    )}
  </>
)

  if (!isCollapsibleActivityGroup(activityParts)) {
    return <View style={styles.groupRow}>{labelRow}</View>
  }

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[summaryText, failedText, deniedText].filter(Boolean).join(", ")}
        aria-expanded={open}
        hitSlop={ROW_SLOP}
        onPress={() => startTransition(() => setOpen(!open))}
        style={dimOnPress(styles.groupRow)}
      >
        {labelRow}
        <Rotate turned={open}>
          <Icon name="ChevronRight" size={14} color={theme.textMuted} />
        </Rotate>
      </Pressable>
      {open && (
        <Disclosure style={[styles.groupBody, { borderStartColor: theme.border }]}>
          <View style={styles.groupList}>
            {parts.map(({ part, index }) =>
              part.type === "tool_call" ? (
                <ToolCallRow key={part.callId} call={part} threadId={threadId} />
              ) : part.type === "file_change" ? (
                !editedPaths.has(part.path) && <FileChangeRow key={index} path={part.path} />
              ) : (
                <ReasoningRow key={index} text={part.text} />
              ),
            )}
          </View>
        </Disclosure>
      )}
    </View>
  )
}

export function ToolCallRow({ call, threadId }: { call: ToolCall; threadId: string }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const label = toolRowLabel(call)
  const { summary } = describeToolCall(call)
  const command = call.name === "Bash" && summary !== ""
  const rowContent = (
    <>
      <Icon name={toolIconForCall(call)} size={ICON_SIZE} color={theme.textMuted} />
      <Text numberOfLines={1} style={[styles.label, { color: theme.textMuted }]}>
        {label.verb}
        {label.target !== "" && <Text style={label.code ? styles.mono : undefined}> {label.target}</Text>}
      </Text>
      {label.failure !== null && <Text style={[styles.failure, { color: theme.danger }]}>{label.failure}</Text>}
      {label.denied !== null && <Text style={[styles.failure, { color: theme.textMuted }]}>{label.denied}</Text>}
      {call.status === "running" && <Spinner size={14} color={theme.textMuted} />}
    </>
  )
  if (!hasCollapsibleToolDetails(call)) {
    return <View style={styles.row}>{rowContent}</View>
  }
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[label.verb, label.target, label.denied ?? copy(statusLabel[call.status])]
          .filter((text) => text !== "")
          .join(", ")}
        aria-expanded={open}
        hitSlop={ROW_SLOP}
        onPress={() => startTransition(() => setOpen(!open))}
        style={dimOnPress(styles.row)}
      >
        {rowContent}
        <Rotate turned={open}>
          <Icon name="ChevronRight" size={14} color={theme.textMuted} />
        </Rotate>
      </Pressable>
      {open && (
        <Disclosure style={styles.details}>
          {command ? (
            <View style={[styles.block, { backgroundColor: theme.surface }]}>
              <View style={styles.codeHeader}>
                <Text selectable style={[styles.code, styles.codeFlex, { color: theme.text }]}>
                  {summary}
                </Text>
                <CopyButton
                  compact
                  size={14}
                  text={summary}
                  label={copy("mobile_copy_command")}
                  testID="tool-copy-command"
                />
              </View>
              {call.status !== "running" && (
                <View style={styles.commandOutput}>
                  <ToolOutput call={call} threadId={threadId} />
                </View>
              )}
            </View>
          ) : (
            <>
              <InputSection input={call.input} />
              <Text style={[styles.heading, { color: theme.textMuted }]}>{copy("mobile_chat_tool_output")}</Text>
              <View style={[styles.block, { backgroundColor: theme.surface }]}>
                {call.status === "running" ? (
                  <Spinner size={14} color={theme.textMuted} />
                ) : (
                  <ToolOutput call={call} threadId={threadId} />
                )}
              </View>
            </>
          )}
        </Disclosure>
      )}
    </View>
  )
}

export function ReasoningRow({ text }: { text: string }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        aria-expanded={open}
        accessibilityLabel={copy("mobile_chat_reasoning")}
        hitSlop={ROW_SLOP}
        onPress={() => startTransition(() => setOpen(!open))}
        style={dimOnPress(styles.row)}
      >
        <Icon name="Brain" size={ICON_SIZE} color={theme.textMuted} />
        <Text numberOfLines={1} style={[styles.label, { color: theme.textMuted }]}>
          {copy(open ? "mobile_chat_hide_reasoning" : "mobile_chat_reasoning")}
        </Text>
        <Rotate turned={open}>
          <Icon name="ChevronRight" size={14} color={theme.textMuted} />
        </Rotate>
      </Pressable>
      {open && (
        <Disclosure style={styles.details}>
          <Text selectable style={[styles.reasoning, { color: theme.textMuted }]}>
            {text.trim()}
          </Text>
        </Disclosure>
      )}
    </View>
  )
}

function InputSection({ input }: { input: unknown }) {
  const theme = useTheme()
  // oxlint-disable-next-line hinacode/no-json-stringify-in-render -- formats expanded tool call input for display
  const text = JSON.stringify(input, null, 2)
  if (text === undefined || text === "{}") return null
  return (
    <>
      <Text style={[styles.heading, { color: theme.textMuted }]}>{copy("mobile_chat_tool_input")}</Text>
      <Text selectable style={[styles.code, styles.block, { color: theme.text, backgroundColor: theme.surface }]}>
        {text}
      </Text>
    </>
  )
}

function ToolOutput({ call, threadId }: { call: ToolCall; threadId: string }) {
  const theme = useTheme()
  const output = useToolOutputs((state) => state.byCall[toolOutputKey(threadId, call.callId)])
  const load = () => void useToolOutputs.getState().load(threadId, call.callId)
  useAtomMount(loadToolOutputAtom(threadId, call.callId))

  if (output === undefined || output.status === "loading")
    return (
      <View accessible accessibilityLabel={copy("mobile_chat_tool_loading_output")}>
        <Spinner size={14} color={theme.textMuted} />
      </View>
    )
  if (output.status === "error")
    return (
      <View style={styles.failed}>
        <Text style={[styles.note, styles.failedText, { color: theme.danger }]}>
          {copy("mobile_chat_tool_output_failed", { message: output.message })}
        </Text>
        <Button label={copy("mobile_chat_retry")} variant="ghost" onPress={load} />
      </View>
    )
  if (output.text === "")
    return (
      <Text style={[styles.note, { color: theme.textMuted }]}>{copy("mobile_chat_tool_no_output")}</Text>
    )
  return (
    <View style={styles.shown}>
      <View style={styles.outputHeader}>
        {output.truncated ? (
          <Text style={[styles.note, styles.codeFlex, { color: theme.textMuted }]}>
            {copy("mobile_chat_tool_output_truncated")}
          </Text>
        ) : (
          <View style={styles.codeFlex} />
        )}
        <CopyButton
          compact
          size={14}
          text={output.text}
          label={copy("mobile_copy_output")}
          testID="tool-copy-output"
        />
      </View>
      <Text selectable style={[styles.code, { color: theme.textMuted }]}>
        {output.text}
      </Text>
    </View>
  )
}

export function FileChangeRow({ path }: { path: string }) {
  const theme = useTheme()
  return (
    <View style={styles.row}>
      <Icon name="FileDiff" size={ICON_SIZE} color={theme.textMuted} />
      <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.label, { color: theme.textMuted }]}>
        {copy("mobile_chat_edited", { path })}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { minHeight: ROW_HEIGHT, flexDirection: "row", alignItems: "center", gap: 8 },
  groupRow: { minHeight: ROW_HEIGHT, flexDirection: "row", alignItems: "center", alignSelf: "flex-start", maxWidth: "100%", gap: 6 },
  label: { flexShrink: 1, fontSize: 13 },
  duration: { fontSize: 13 },
  tabular: { fontVariant: ["tabular-nums"] },
  mono: { fontFamily: mono, fontSize: 12 },
  failure: { fontSize: 12, fontWeight: "500" },
  badge: { flexDirection: "row", alignItems: "center", gap: 4 },
  groupList: { gap: 4 },
  groupBody: {
    marginStart: 6,
    marginTop: 4,
    borderStartWidth: StyleSheet.hairlineWidth,
    paddingStart: 12,
  },
  details: { marginLeft: ICON_SIZE + 8, marginBottom: 4, gap: 4 },
  heading: { fontSize: 12, fontWeight: "500" },
  block: { borderRadius: radius.sm, padding: 8 },
  codeHeader: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  outputHeader: { flexDirection: "row", alignItems: "center", gap: 6 },
  codeFlex: { flex: 1, minWidth: 0 },
  code: { fontFamily: mono, fontSize: 12, lineHeight: 17 },
  commandOutput: { marginTop: 8 },
  reasoning: { fontSize: 13, lineHeight: 19 },
  shown: { gap: 4 },
  note: { fontSize: 12 },
  failed: { flexDirection: "row", alignItems: "center", gap: 8 },
  failedText: { flex: 1 },
})
