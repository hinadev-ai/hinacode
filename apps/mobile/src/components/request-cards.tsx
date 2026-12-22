import type {
  ApprovalDecision,
  ApprovalRequest,
  Question,
  QuestionAnswers,
  QuestionRequest,
  SecretRequest,
} from "@shared/agent.ts"
import type { Thread, Worktree } from "@shared/domain.ts"
import { resetHasPassed, type UsageLimit } from "@shared/limits.ts"
import { answerText } from "@shared/questions.ts"
import { router } from "expo-router"
import { type ReactNode, useRef, useState } from "react"
import { Platform, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, TextInput, View } from "react-native"
import { Icon } from "@/components/icon"
import { Disclosure, FadeIn, PressableScale, Rotate } from "@/components/motion"
import { Button, CopyButton } from "@/components/ui"
import { duration, rise } from "@/constants/motion"
import { HIT, mono, radius, subheading } from "@/constants/theme"
import { useNow } from "@/hooks/use-now"
import { useVmScreenServed } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { approvalCommand } from "@/lib/approval-command"
import type { AskingItem, WaitingSender } from "@/lib/bots"
import { call } from "@/lib/connection"
import { copy, locale } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { logTail } from "@/lib/log-tail"
import { motion } from "@/lib/motion"
import { relativeTime } from "@/lib/relative-time"
import {
  forgetQuestionDraft,
  type QuestionDraft,
  updateQuestionDraft,
  useQuestionDraft,
} from "@/stores/question-drafts"
import { useThreads } from "@/stores/threads"

export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    let ok = true
    try {
      await action()
    } catch (cause) {
      setError(errorText(cause))
      ok = false
    }
    setBusy(false)
    return ok
  }
  return { busy, error, run }
}

function ResolvableCard({ children }: { children: ReactNode }) {
  return (
    <motion.View {...rise} exit={{ opacity: 0, transition: { duration: duration.fast } }} layout>
      {children}
    </motion.View>
  )
}

const AGE_FULL_MS = 10 * 60_000

function Ticket({
  testID,
  accessibilityLabel,
  accessibilityRole,
  since,
  ageBar = true,
  header,
  children,
}: {
  testID: string
  accessibilityLabel?: string
  accessibilityRole?: "summary"
  since?: string
  ageBar?: boolean
  header?: ReactNode
  children: ReactNode
}) {
  const theme = useTheme()
  const now = useNow()
  const waited = since === undefined ? AGE_FULL_MS : now - Date.parse(since)
  const filled = Math.min(1, Math.max(0, waited / AGE_FULL_MS))
  return (
    <ResolvableCard>
      <View
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        accessibilityRole={accessibilityRole}
        style={[styles.card, { borderColor: theme.border, backgroundColor: theme.card }]}
      >
        {ageBar && (
          <View style={[styles.ageBar, { backgroundColor: theme.surface }]}>
            <View style={[styles.ageFill, { width: `${filled * 100}%`, backgroundColor: theme.attention }]} />
          </View>
        )}
        {header !== undefined && <View style={styles.header}>{header}</View>}
        <View style={styles.body}>{children}</View>
      </View>
    </ResolvableCard>
  )
}

function TicketHead({ label, since, note }: { label: string; since?: string; note?: string }) {
  const theme = useTheme()
  const now = useNow()
  return (
    <View style={styles.head}>
      <Text numberOfLines={2} style={[styles.headLabel, { color: theme.text }]}>
        {label}
      </Text>
      {note !== undefined && <Text style={[styles.cardNote, { color: theme.textMuted }]}>{note}</Text>}
      <View style={styles.spacer} />
      {since !== undefined && (
        <View style={styles.age}>
          <Icon name="Clock" size={14} color={theme.attention} />
          <Text style={[styles.ageText, { color: theme.attention }]}>{relativeTime(since, now)}</Text>
        </View>
      )}
    </View>
  )
}

export function ApprovalCard({
  request,
  header,
  since,
}: {
  request: ApprovalRequest
  header?: ReactNode
  since?: string
}) {
  const theme = useTheme()
  const { busy, error, run } = useAction()
  const [note, setNote] = useState("")
  const [moreShown, setMoreShown] = useState(false)
  const respond = (decision: ApprovalDecision) => () => {
    const trimmed = note.trim()
    void run(() =>
      call("approvals.respond", { requestId: request.id, decision, ...(trimmed !== "" && { note: trimmed }) }),
    )
  }
  const command = request.kind === "command"
  const shown = command ? approvalCommand(request) : { command: request.detail, note: "" }
  const block = shown.command
  return (
    <Ticket
      testID="approval-card"
      accessibilityLabel={copy("mobile_chat_approval", { title: request.title })}
      since={since}
      header={header}
    >
      <TicketHead
        label={command ? copy("mobile_chat_wants_to_run") : request.title}
        since={header === undefined ? since : undefined}
      />
      {shown.note !== "" && <Text style={[styles.cardNote, { color: theme.textMuted }]}>{shown.note}</Text>}
      {block !== "" && (
        <View style={[styles.command, { backgroundColor: theme.surface }]}>
          {command && <Text style={[styles.commandText, { color: theme.textMuted }]}>$</Text>}
          <Text selectable style={[styles.commandText, styles.commandBody, { color: theme.text }]}>
            {block}
          </Text>
          <CopyButton
            compact
            size={14}
            text={block}
            label={copy(command ? "mobile_copy_command" : "mobile_copy_action")}
            testID="approval-copy-command"
          />
        </View>
      )}
      <View style={styles.decision}>
        <PressableScale
          testID="approval-deny"
          accessibilityRole="button"
          accessibilityLabel={copy("mobile_chat_deny")}
          aria-disabled={busy}
          disabled={busy}
          onPress={respond("deny")}
          style={[styles.deny, { borderColor: theme.border, backgroundColor: theme.card }]}
        >
          <Icon name="Close" size={20} color={busy ? theme.textMuted : theme.text} />
        </PressableScale>
        <Button
          testID="approval-allow"
          label={copy("mobile_chat_approve")}
          icon="Check"
          variant="primary"
          busy={busy}
          onPress={respond("allow")}
          style={styles.approve}
        />
      </View>
      <Pressable
        testID="approval-more"
        accessibilityRole="button"
        aria-expanded={moreShown}
        onPress={() => setMoreShown(!moreShown)}
        hitSlop={8}
        style={styles.more}
      >
        <Text style={[styles.moreLabel, { color: theme.textMuted }]}>
          {copy(moreShown ? "mobile_chat_fewer_options" : "mobile_chat_more_options")}
        </Text>
        <Rotate turned={moreShown}>
          <Icon name="ChevronRight" size={14} color={theme.textMuted} />
        </Rotate>
      </Pressable>
      {(moreShown || note.trim() !== "") && (
        <Disclosure style={styles.moreOptions}>
          <TextInput
            accessibilityLabel={copy("mobile_chat_approval_note_label")}
            value={note}
            onChangeText={setNote}
            onFocus={() => setMoreShown(true)}
            editable={!busy}
            placeholder={copy("mobile_chat_approval_note_placeholder")}
            placeholderTextColor={theme.textMuted}
            style={[styles.answer, { color: theme.text, backgroundColor: theme.surface, borderColor: theme.border }]}
          />
          {moreShown && request.allowForSession !== false && (
            <Button
              testID="approval-allow-session"
              label={copy("mobile_chat_allow_session")}
              disabled={busy}
              onPress={respond("allow_for_session")}
              style={styles.pillButton}
            />
          )}
        </Disclosure>
      )}
      {error !== null && (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.danger }}>
          {error}
        </Text>
      )}
    </Ticket>
  )
}

export function SecretCard({ request, header, since }: { request: SecretRequest; header?: ReactNode; since?: string }) {
  const theme = useTheme()
  const { busy, error, run } = useAction()
  const [value, setValue] = useState("")
  const trimmed = value.trim()
  const respond = (answer: string | null) =>
    void run(() => call("secrets.respond", { requestId: request.id, value: answer }))
  const save = () => {
    if (trimmed !== "") respond(trimmed)
  }
  return (
    <Ticket testID="secret-card" since={since} header={header}>
      <TicketHead label={copy("mobile_chat_needs_secret")} since={header === undefined ? since : undefined} />
      <Text selectable style={[styles.cardBody, { color: theme.text }]}>
        {request.description}
      </Text>
      <Text style={[styles.cardNote, { color: theme.textMuted }]}>
        {copy("secret_request_name")} <Text style={[styles.mono, { color: theme.text }]}>{request.name}</Text>
      </Text>
      <TextInput
        testID="secret-value"
        accessibilityLabel={copy("secret_request_value")}
        value={value}
        onChangeText={setValue}
        onSubmitEditing={save}
        editable={!busy}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        returnKeyType="done"
        placeholder={copy("secret_request_value")}
        placeholderTextColor={theme.textMuted}
        style={[styles.answer, styles.mono, { color: theme.text, backgroundColor: theme.surface, borderColor: theme.border }]}
      />
      <Text style={[styles.cardNote, { color: theme.textMuted }]}>{copy("secret_request_hint")}</Text>
      <View style={styles.decision}>
        <PressableScale
          testID="secret-decline"
          accessibilityRole="button"
          accessibilityLabel={copy("secret_request_decline")}
          aria-disabled={busy}
          disabled={busy}
          onPress={() => respond(null)}
          style={[styles.deny, { borderColor: theme.border, backgroundColor: theme.card }]}
        >
          <Icon name="Close" size={20} color={busy ? theme.textMuted : theme.text} />
        </PressableScale>
        <Button
          testID="secret-save"
          label={copy("secret_request_save")}
          icon="Check"
          variant="primary"
          busy={busy}
          disabled={trimmed === ""}
          onPress={save}
          style={styles.approve}
        />
      </View>
      {error !== null && (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.danger }}>
          {error}
        </Text>
      )}
    </Ticket>
  )
}

const formatResetTime = (at: string) => {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return null
  return date.toLocaleString(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
}

export function VmHandOverCard({ threadId, request }: { threadId: string; request: string }) {
  const theme = useTheme()
  const served = useVmScreenServed(threadId)
  return (
    <Ticket testID="vm-hand-over" accessibilityRole="summary" ageBar={false}>
      <View style={styles.cardHeading}>
        <Icon name="Computer" size={16} color={theme.attention} />
        <Text
          accessibilityRole="header"
          {...subheading}
          style={[styles.headLabel, styles.shrink, { color: theme.attention }]}
        >
          {copy("vm_hand_over_waiting")}
        </Text>
      </View>
      <Text selectable style={[styles.cardBody, { color: theme.text }]}>
        {request}
      </Text>
      {served ? (
        <Button
          testID="vm-hand-over-open"
          label={copy("mobile_vm_open")}
          variant="primary"
          onPress={() => router.push({ pathname: "/thread/[id]/vm", params: { id: threadId } })}
          style={styles.pillButton}
        />
      ) : (
        <Text style={[styles.cardBody, { color: theme.textMuted }]}>{copy("mobile_vm_update_desktop")}</Text>
      )}
    </Ticket>
  )
}

const resumeLabel = (autoResume: boolean, hasReset: boolean) => {
  if (autoResume) return "mobile_chat_usage_limit_cancel_resume"
  return hasReset ? "mobile_chat_usage_limit_try_again" : "mobile_chat_usage_limit_resume"
}

export function UsageLimitCallout({ thread, limit }: { thread: Thread; limit: UsageLimit }) {
  const theme = useTheme()
  const { busy, error, run } = useAction()
  const now = useNow()
  const { reset } = limit
  const resetTime = reset === null ? null : formatResetTime(reset.at)
  const hasReset = reset !== null && resetHasPassed(reset.at, now)
  const setAutoResume = (enabled: boolean) =>
    void run(async () => useThreads.getState().upsert(await call("threads.resumeAtReset", { id: thread.id, enabled })))
  return (
    <Ticket testID="usage-limit" accessibilityRole="summary" ageBar={false}>
      <View style={styles.cardHeading}>
        <Icon name="Warning" size={16} color={theme.attention} />
        <Text
          accessibilityRole="header"
          {...subheading}
          style={[styles.headLabel, styles.shrink, { color: theme.attention }]}
        >
          {copy(limit.kind === "org_spend" ? "mobile_chat_org_spend_limit_title" : "mobile_chat_usage_limit_title")}
        </Text>
      </View>
      <Text selectable style={[styles.cardBody, { color: theme.text }]}>
        {limit.message}
      </Text>
      {limit.kind === "org_spend" && (
        <Text style={[styles.cardNote, { color: theme.textMuted }]}>{copy("mobile_chat_org_spend_limit_hint")}</Text>
      )}
      {reset !== null && resetTime !== null && (
        <>
          <Text style={[styles.cardNote, { color: theme.textMuted }]}>
            {copy(hasReset ? "mobile_chat_usage_limit_was_reset" : "mobile_chat_usage_limit_reset", { time: resetTime })}
          </Text>
          {reset.autoResume && (
            <Text style={[styles.cardNote, { color: theme.attention }]}>{copy("mobile_chat_usage_limit_scheduled")}</Text>
          )}
          <View style={styles.actions}>
            <Button
              testID="usage-limit-resume"
              label={copy(resumeLabel(reset.autoResume, hasReset))}
              busy={busy}
              onPress={() => setAutoResume(!reset.autoResume)}
              style={styles.pillButton}
            />
          </View>
        </>
      )}
      {error !== null && <Text style={{ color: theme.danger }}>{error}</Text>}
    </Ticket>
  )
}

export function InterruptedCallout({ thread, header }: { thread: Thread; header?: ReactNode }) {
  const theme = useTheme()
  const { busy, error, run } = useAction()
  return (
    <Ticket testID="interrupted" accessibilityRole="summary" ageBar={false} header={header}>
      <View style={styles.cardHeading}>
        <Icon name="StopCircle" size={16} color={theme.attention} />
        <Text
          accessibilityRole="header"
          {...subheading}
          style={[styles.headLabel, styles.shrink, { color: theme.attention }]}
        >
          {copy("mobile_chat_interrupted_title")}
        </Text>
      </View>
      <Button
        testID="interrupted-continue"
        label={copy("mobile_chat_interrupted_continue")}
        icon="Play"
        variant="primary"
        busy={busy}
        onPress={() => void run(() => call("threads.continue", { threadId: thread.id }))}
        style={styles.pillButton}
      />
      {error !== null && <Text style={{ color: theme.danger }}>{error}</Text>}
    </Ticket>
  )
}

const SETUP_TAIL_LINES = 20
const SETUP_TAIL_CHARS = 2000
const ERROR_LINES = 6

export function SetupFailedCallout({ worktree }: { worktree: Worktree }) {
  const theme = useTheme()
  const { busy, error, run } = useAction()
  const log = useRef<ScrollViewInstance>(null)
  const tail = logTail(worktree.setupLog, SETUP_TAIL_LINES, SETUP_TAIL_CHARS)
  const retry = () => void run(() => call("worktrees.retrySetup", { id: worktree.id }))
  return (
    <Ticket testID="setup-failed" accessibilityRole="summary" ageBar={false}>
      <View style={styles.cardHeading}>
        <Icon name="Warning" size={16} color={theme.danger} />
        <Text accessibilityRole="header" {...subheading} style={[styles.headLabel, styles.shrink, { color: theme.danger }]}>
          {copy("panel_setup_failed")}
        </Text>
      </View>
      {tail !== "" && (
        <View style={[styles.command, { backgroundColor: theme.surface }]}>
          <ScrollView
            ref={log}
            nestedScrollEnabled
            accessibilityLabel={copy("panel_setup_log")}
            style={[styles.commandBody, styles.setupLog]}
            onContentSizeChange={() => log.current?.scrollToEnd({ animated: false })}
          >
            <Text selectable style={[styles.logText, { color: theme.text }]}>
              {tail}
            </Text>
          </ScrollView>
        </View>
      )}
      <Button
        testID="setup-retry"
        label={copy("panel_setup_retry")}
        icon="Refresh"
        variant="primary"
        busy={busy}
        onPress={retry}
        style={styles.pillButton}
      />
      {error !== null && (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          numberOfLines={ERROR_LINES}
          style={[styles.cardNote, { color: theme.danger }]}
        >
          {error}
        </Text>
      )}
    </Ticket>
  )
}

export function QuestionRequestCard({
  request,
  header,
  since,
}: {
  request: QuestionRequest
  header?: ReactNode
  since?: string
}) {
  return (
    <QuestionCard
      id={request.id}
      questions={request.questions}
      header={header}
      since={since}
      onAnswer={async (answers) => {
        await call("questions.respond", { requestId: request.id, answers })
        forgetQuestionDraft(request.id)
      }}
    />
  )
}

export function PostedQuestionsCard({
  id,
  threadId,
  questions,
  since,
}: {
  id: string
  threadId: string
  questions: readonly Question[]
  since: string
}) {
  return (
    <QuestionCard
      id={id}
      questions={questions}
      since={since}
      onAnswer={async (answers) => {
        await call("threads.steer", { threadId, text: answerText(questions, answers) })
        updateQuestionDraft(id, { answered: true })
      }}
    />
  )
}

const own = <T,>(record: Readonly<Record<string, T>>, id: string) => (Object.hasOwn(record, id) ? record[id] : undefined)

function QuestionCard({
  id,
  questions,
  header,
  since,
  onAnswer,
}: {
  id: string
  questions: readonly Question[]
  header?: ReactNode
  since?: string
  onAnswer: (answers: QuestionAnswers) => Promise<void>
}) {
  const theme = useTheme()
  const { busy, error, run } = useAction()
  const { picked, typed, step } = useQuestionDraft(id)
  const update = (change: Partial<QuestionDraft>) => updateQuestionDraft(id, change)

  const answers: QuestionAnswers = Object.fromEntries(
    questions
      .map((question) => {
        const text = own(typed, question.id)?.trim() ?? ""
        const options = own(picked, question.id) ?? []
        return [question.id, text === "" ? options : [...options, text]] as const
      })
      .filter(([, answer]) => answer.length > 0),
  )
  const respond = (value: QuestionAnswers) => void run(() => onAnswer(value))

  const total = questions.length
  const single = total === 1
  const last = step >= total - 1
  const question = questions[step]
  const skipLabel = single ? copy("mobile_chat_skip") : copy("mobile_chat_skip_all")

  const pick = (question: Question, label: string) => {
    if (question.multiSelect) {
      const selected = own(picked, question.id) ?? []
      const next = selected.includes(label) ? selected.filter((item) => item !== label) : [...selected, label]
      return update({ picked: { ...picked, [question.id]: next } })
    }
    const typedNothing = (own(typed, question.id)?.trim() ?? "") === ""
    update({
      picked: { ...picked, [question.id]: [label] },
      typed: { ...typed, [question.id]: "" },
      step: !last && typedNothing ? step + 1 : step,
    })
  }

  const type = (question: Question, text: string) => {
    update({
      typed: { ...typed, [question.id]: text },
      ...(!question.multiSelect && { picked: { ...picked, [question.id]: [] } }),
    })
  }

  return (
    <Ticket testID="question-card" since={since} header={header}>
      <TicketHead
        label={copy("mobile_chat_has_question")}
        note={single ? undefined : copy("mobile_chat_question_step", { current: String(step + 1), total: String(total) })}
        since={header === undefined ? since : undefined}
      />
      {question !== undefined && (
        <FadeIn key={question.id} style={styles.question}>
          {!single && question.header !== "" && (
            <Text style={[styles.cardNote, { color: theme.textMuted }]}>{question.header}</Text>
          )}
          <Text style={[styles.cardTitle, { color: theme.text }]}>
            {single && question.header !== "" ? `${question.header}: ` : ""}
            {question.question}
          </Text>
          <View style={styles.options}>
            {question.options.map((option) => {
              const selected = own(picked, question.id)?.includes(option.label) ?? false
              return (
                <Pressable
                  key={option.label}
                  accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                  aria-checked={selected}
                  accessibilityLabel={option.label}
                  accessibilityHint={option.description}
                  onPress={() => pick(question, option.label)}
                  style={({ pressed }) => [
                    styles.option,
                    {
                      borderColor: selected ? theme.primary : theme.border,
                      backgroundColor: pressed ? theme.surfaceStrong : theme.surface,
                    },
                  ]}
                >
                  {selected && <Icon name="Check" size={16} color={theme.primary} />}
                  <View style={styles.shrink}>
                    <Text style={[styles.optionLabel, { color: theme.text }]}>{option.label}</Text>
                    {option.description !== "" && (
                      <Text style={[styles.optionDescription, { color: theme.textMuted }]}>{option.description}</Text>
                    )}
                  </View>
                </Pressable>
              )
            })}
          </View>
          {question.allowsText && (
            <TextInput
              accessibilityLabel={copy("mobile_chat_answer_label", { question: question.question })}
              value={own(typed, question.id) ?? ""}
              onChangeText={(text) => type(question, text)}
              secureTextEntry={question.secret}
              placeholder={copy("mobile_chat_answer_placeholder")}
              placeholderTextColor={theme.textMuted}
              style={[styles.answer, { color: theme.text, backgroundColor: theme.surface, borderColor: theme.border }]}
            />
          )}
        </FadeIn>
      )}
      <View style={styles.decision}>
        {step > 0 && (
          <Button
            testID="question-back"
            label={copy("mobile_chat_back")}
            disabled={busy}
            onPress={() => update({ step: step - 1 })}
            style={styles.pillButton}
          />
        )}
        {last ? (
          <Button
            testID="question-submit"
            label={copy("mobile_chat_submit")}
            variant="primary"
            busy={busy}
            disabled={Object.keys(answers).length === 0}
            onPress={() => respond(answers)}
            style={styles.approve}
          />
        ) : (
          <Button
            testID="question-next"
            label={copy("mobile_chat_next")}
            variant="primary"
            disabled={busy}
            onPress={() => update({ step: step + 1 })}
            style={styles.approve}
          />
        )}
      </View>
      <Pressable
        testID="question-skip"
        accessibilityRole="button"
        accessibilityLabel={skipLabel}
        aria-disabled={busy}
        disabled={busy}
        onPress={() => respond({})}
        hitSlop={8}
        style={styles.more}
      >
        <Text style={[styles.moreLabel, { color: theme.textMuted }]}>{skipLabel}</Text>
      </Pressable>
      {error !== null && <Text style={{ color: theme.danger }}>{error}</Text>}
    </Ticket>
  )
}

export function BotAskCard({ item }: { item: AskingItem }) {
  const theme = useTheme()
  const { busy, error, run } = useAction()
  const [text, setText] = useState("")
  const { question, options } = item.ask
  const send = (reply: string) => {
    const answer = reply.trim()
    if (answer === "" || busy) return
    void run(() => call("bots.answer", { projectId: item.projectId, number: item.number, question, text: answer }))
  }
  return (
    <Ticket testID="bot-ask-card" accessibilityLabel={question} since={item.updatedAt}>
      <TicketHead label={`#${item.number} ${item.title}`} since={item.updatedAt} />
      <Text selectable style={[styles.cardBody, { color: theme.text }]}>
        {question}
      </Text>
      {options.length > 0 && (
        <View style={styles.options}>
          {options.map((option) => (
            <Pressable
              key={option}
              accessibilityRole="button"
              accessibilityLabel={option}
              aria-disabled={busy}
              disabled={busy}
              onPress={() => send(option)}
              style={({ pressed }) => [
                styles.option,
                { borderColor: theme.border, backgroundColor: pressed ? theme.surfaceStrong : theme.surface },
              ]}
            >
              <Text style={[styles.optionLabel, styles.grow, { color: theme.text }]}>{option}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <View style={styles.decision}>
        <TextInput
          testID="bot-ask-answer"
          accessibilityLabel={copy("bot_items_answer_label", { item: `#${item.number}` })}
          value={text}
          onChangeText={setText}
          onSubmitEditing={() => send(text)}
          editable={!busy}
          returnKeyType="send"
          placeholder={copy("bot_items_answer_placeholder")}
          placeholderTextColor={theme.textMuted}
          style={[styles.answer, styles.grow, { color: theme.text, backgroundColor: theme.surface, borderColor: theme.border }]}
        />
        <Button
          testID="bot-ask-send"
          label={copy("bot_items_send")}
          variant="primary"
          busy={busy}
          disabled={text.trim() === ""}
          onPress={() => send(text)}
        />
      </View>
      {error !== null && (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          numberOfLines={ASK_ERROR_LINES}
          style={{ color: theme.danger }}
        >
          {error}
        </Text>
      )}
    </Ticket>
  )
}

export function BotSenderCard({ sender }: { sender: WaitingSender }) {
  const theme = useTheme()
  const { busy, error, run } = useAction()
  const { projectId, connectorId, service, request } = sender
  const target = { projectId, connectorId, senderId: request.id }
  return (
    <Ticket
      testID="bot-sender-card"
      accessibilityLabel={`${copy("bot_connection_waiting")}: ${request.name}`}
      since={request.at}
    >
      <TicketHead label={copy("bot_connection_waiting")} since={request.at} />
      <View>
        <Text numberOfLines={1} style={[styles.cardTitle, { color: theme.text }]}>
          {request.name}
        </Text>
        <Text numberOfLines={1} style={[styles.cardNote, { color: theme.textMuted }]}>
          {service}
        </Text>
      </View>
      <Text selectable numberOfLines={REQUEST_LINES} style={[styles.cardBody, { color: theme.text }]}>
        {request.text}
      </Text>
      <View style={styles.decision}>
        <Button
          testID="bot-sender-dismiss"
          label={copy("bot_connection_dismiss")}
          disabled={busy}
          onPress={() => void run(() => call("bots.forget", target))}
          style={styles.approve}
        />
        <Button
          testID="bot-sender-allow"
          label={copy("bot_connection_allow")}
          variant="primary"
          busy={busy}
          onPress={() => void run(() => call("bots.allow", { ...target, requestId: request.requestId }))}
          style={styles.approve}
        />
      </View>
      {error !== null && (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          numberOfLines={ASK_ERROR_LINES}
          style={{ color: theme.danger }}
        >
          {error}
        </Text>
      )}
    </Ticket>
  )
}

const REQUEST_LINES = 6
const ASK_ERROR_LINES = 4
const CARD_RADIUS = 16
const CARD_PADDING = 16
const DECISION_HEIGHT = 52
const CONTROL_RADIUS = radius.md

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: CARD_RADIUS,
    overflow: "hidden",
    boxShadow: "0 4px 16px rgba(0, 0, 0, 0.06)",
  },
  ageBar: { height: 4 },
  ageFill: { height: "100%" },
  header: { paddingHorizontal: CARD_PADDING, paddingTop: CARD_PADDING },
  body: { padding: CARD_PADDING, gap: 12 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  headLabel: { flexShrink: 1, minWidth: 0, fontSize: 16, fontWeight: "600" },
  spacer: { flex: 1 },
  age: { flexDirection: "row", alignItems: "center", gap: 4 },
  ageText: { fontFamily: mono, fontSize: 13, fontVariant: ["tabular-nums"] },
  cardTitle: { fontSize: 15, fontWeight: "600" },
  cardHeading: { flexDirection: "row", alignItems: "center", gap: 8 },
  cardBody: { fontSize: 15, lineHeight: 21 },
  cardNote: { fontSize: 13, lineHeight: 18 },
  shrink: { flexShrink: 1 },
  grow: { flex: 1, minWidth: 0 },
  mono: { fontFamily: mono },
  command: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: CONTROL_RADIUS,
  },
  commandBody: { flex: 1, minWidth: 0 },
  commandText: { fontFamily: mono, fontSize: 14, lineHeight: 20 },
  setupLog: { maxHeight: 160 },
  logText: { fontFamily: mono, fontSize: 12, lineHeight: 17 },
  decision: { flexDirection: "row", alignItems: "center", gap: 10 },
  deny: {
    width: DECISION_HEIGHT,
    height: DECISION_HEIGHT,
    borderRadius: CONTROL_RADIUS,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  approve: { flex: 1, minHeight: DECISION_HEIGHT, borderRadius: CONTROL_RADIUS },
  pillButton: { minHeight: DECISION_HEIGHT, borderRadius: CONTROL_RADIUS },
  actions: { gap: 8 },
  more: { minHeight: HIT, flexDirection: "row", alignItems: "center", alignSelf: "center", gap: 4, marginVertical: -8 },
  moreLabel: { fontSize: 13, fontWeight: "500" },
  moreOptions: { gap: 10 },
  question: { gap: 10 },
  options: { gap: 8 },
  option: {
    minHeight: HIT,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: CONTROL_RADIUS,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  optionLabel: { fontSize: 15, fontWeight: "600" },
  optionDescription: { fontSize: 12, lineHeight: 16 },
  answer: {
    minHeight: HIT,
    borderWidth: 1,
    borderRadius: CONTROL_RADIUS,
    paddingHorizontal: 12,
    fontSize: Platform.OS === "web" ? 16 : 15,
  },
})
