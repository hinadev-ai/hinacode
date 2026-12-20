import { isThreadBusy, type Thread } from "@shared/domain.ts"
import { inFlight } from "@shared/subagents.ts"
import { visibleTodos } from "@shared/todos.ts"
import { useState } from "react"
import { StyleSheet, View } from "react-native"
import { SubagentActivity } from "@/components/subagents"
import { TodoActivity } from "@/components/todo-tray"
import { radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { useMessages } from "@/stores/messages"
import { useThreadSubagents } from "@/stores/subagents"

type Line = "subagents" | "todos"

const readThreadMessages = (threadId: string, version: number) => {
  if (version < 0) return undefined
  const history = useMessages.getState().byThread[threadId]
  return history?.status === "ready" ? history.messages : undefined
}

export function ActivityTray({ thread }: { thread: Thread }) {
  const theme = useTheme()
  const [open, setOpen] = useState<Line | null>(null)
  const subagents = inFlight(useThreadSubagents(thread.id))
  const busy = isThreadBusy(thread.status)
  const todoVersion = useMessages((state) => {
    const history = state.byThread[thread.id]
    return history?.status === "ready" ? history.todoVersion : -1
  })
  const messages = readThreadMessages(thread.id, todoVersion)
  const todos = messages === undefined ? [] : visibleTodos(messages, thread)
  if (subagents.length === 0 && todos.length === 0) return null
  const toggle = (line: Line) => setOpen(open === line ? null : line)

  return (
    <View
      testID="activity-tray"
      accessibilityLabel={copy("mobile_chat_activity_label")}
      style={[styles.tray, { borderColor: theme.border, backgroundColor: theme.background }]}
    >
      {subagents.length > 0 && (
        <SubagentActivity
          threadId={thread.id}
          subagents={subagents}
          expanded={open === "subagents"}
          onToggle={() => toggle("subagents")}
        />
      )}
      {subagents.length > 0 && todos.length > 0 && (
        <View style={[styles.divider, { backgroundColor: theme.border }]} />
      )}
      {todos.length > 0 && (
        <TodoActivity todos={todos} busy={busy} expanded={open === "todos"} onToggle={() => toggle("todos")} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  tray: {
    marginHorizontal: 32,
    marginBottom: -4,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    overflow: "hidden",
  },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 12 },
})
