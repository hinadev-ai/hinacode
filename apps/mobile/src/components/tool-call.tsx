import { useAtomMount } from "@effect/atom-react"
import type { ActivityPart, ToolCall } from "@shared/toolActivity.ts"
import { startTransition, useState } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { Icon } from "@/components/icon"
import { FadeIn, Pulse, Rotate, Spinner } from "@/components/motion"
import { Button } from "@/components/ui"
import { HIT, mono, radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy, copyPlural } from "@/lib/copy"
import {
  describeToolCall,
  summarizeActivities,
  toolIconForCall,
  toolRowLabel,
  type ToolRowLabel,
} from "@/lib/tool-call"
import { loadToolOutputAtom, toolOutputKey, useToolOutputs } from "@/stores/tool-outputs"

const ROW_HEIGHT = 26
const ROW_SLOP = { top: (HIT - ROW_HEIGHT) / 2, bottom: (HIT - ROW_HEIGHT) / 2 }
const ICON_SIZE = 14

const statusLabel = {
  running: "mobile_chat_tool_running",
  error: "mobile_chat_tool_failed",
  done: "mobile_chat_tool_done",
} as const

const liveCaption = ({ verb, target }: ToolRowLabel) => [verb, target].filter((text) => text !== "").join(" ")

export function ToolGroup({ parts, threadId }: { parts: ReadonlyArray<ActivityPart>; threadId: string }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const calls = parts.filter((part): part is ToolCall => part.type === "tool_call")
  const running = calls.findLast((call) => call.status === "running")
  const failed = calls.filter((call) => call.status === "error").length

  const rows = (
    <View style={styles.groupList}>
      {parts.map((part, position) =>
        part.type === "tool_call" ? (
          <ToolCallRow key={part.callId} call={part} threadId={threadId} />
        ) : (
          <ReasoningRow key={position} text={part.text} />
        ),
      )}
    </View>
  )

  if (calls.length === 1) return rows

  const leadCall = running ?? calls[0]
  const iconName = leadCall === undefined ? "Tools" : toolIconForCall(leadCall)
  const summaryText = running ? liveCaption(toolRowLabel(running)) : summarizeActivities(calls)
  const failedText = failed > 0 ? copyPlural("tool_commands_failed", failed) : null

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[summaryText, failedText].filter(Boolean).join(", ")}
        aria-expanded={open}
        hitSlop={ROW_SLOP}
        onPress={() => startTransition(() => setOpen(!open))}
        style={styles.row}
      >
        <Icon name={iconName} size={ICON_SIZE} color={theme.textMuted} />
        {running ? (
          <Pulse numberOfLines={1} text={summaryText} style={styles.label} />
        ) : (
          <Text numberOfLines={1} style={[styles.label, styles.tabular, { color: theme.textMuted }]}>
            {summaryText}
          </Text>
        )}
        {failedText !== null && (
          <View style={styles.failedBadge}>
            <Icon name="Warning" size={ICON_SIZE} color={theme.danger} />
            <Text style={[styles.failure, styles.tabular, { color: theme.danger }]}>{failedText}</Text>
          </View>
        )}
        {running && <Spinner size={14} color={theme.textMuted} />}
        <Rotate turned={open}>
          <Icon name="ChevronRight" size={14} color={theme.textMuted} />
        </Rotate>
      </Pressable>
      {open && <FadeIn style={styles.groupBody}>{rows}</FadeIn>}
    </View>
  )
}

export function ToolCallRow({ call, threadId }: { call: ToolCall; threadId: string }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const label = toolRowLabel(call)
  const { summary } = describeToolCall(call)
  const command = call.name === "Bash" && summary !== ""
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[label.verb, label.target, copy(statusLabel[call.status])]
          .filter((text) => text !== "")
          .join(", ")}
        aria-expanded={open}
        hitSlop={ROW_SLOP}
        onPress={() => startTransition(() => setOpen(!open))}
        style={styles.row}
      >
        <Icon name={toolIconForCall(call)} size={ICON_SIZE} color={theme.textMuted} />
        <Text numberOfLines={1} style={[styles.label, { color: theme.textMuted }]}>
          {label.verb}
          {label.target !== "" && <Text style={label.code ? styles.mono : undefined}> {label.target}</Text>}
        </Text>
        {label.failure !== null && <Text style={[styles.failure, { color: theme.danger }]}>{label.failure}</Text>}
        {call.status === "running" && <Spinner size={14} color={theme.textMuted} />}
        <Rotate turned={open}>
          <Icon name="ChevronRight" size={14} color={theme.textMuted} />
        </Rotate>
      </Pressable>
      {open && (
        <FadeIn style={styles.details}>
          {command ? (
            <View style={[styles.block, { backgroundColor: theme.surface }]}>
              <Text selectable style={[styles.code, { color: theme.text }]}>
                {summary}
              </Text>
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
        </FadeIn>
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
        style={styles.row}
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
        <FadeIn style={styles.details}>
          <Text selectable style={[styles.reasoning, { color: theme.textMuted }]}>
            {text.trim()}
          </Text>
        </FadeIn>
      )}
    </View>
  )
}

function InputSection({ input }: { input: unknown }) {
  const theme = useTheme()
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
      {output.truncated && (
        <Text style={[styles.note, { color: theme.textMuted }]}>{copy("mobile_chat_tool_output_truncated")}</Text>
      )}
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
  label: { flex: 1, fontSize: 13 },
  tabular: { fontVariant: ["tabular-nums"] },
  mono: { fontFamily: mono, fontSize: 12 },
  failure: { fontSize: 12, fontWeight: "500" },
  failedBadge: { flexDirection: "row", alignItems: "center", gap: 4 },
  groupList: { gap: 4 },
  groupBody: { marginTop: 4, paddingStart: ICON_SIZE + 8 },
  details: { marginLeft: ICON_SIZE + 8, marginBottom: 4, gap: 4 },
  heading: { fontSize: 12, fontWeight: "500" },
  block: { borderRadius: radius.sm, padding: 8 },
  code: { fontFamily: mono, fontSize: 12, lineHeight: 17 },
  commandOutput: { marginTop: 8 },
  reasoning: { fontSize: 13, lineHeight: 19 },
  shown: { gap: 4 },
  note: { fontSize: 12 },
  failed: { flexDirection: "row", alignItems: "center", gap: 8 },
  failedText: { flex: 1 },
})
