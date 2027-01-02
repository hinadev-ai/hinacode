import type { ApprovalDecision } from "@shared/agent.ts"
import type { Thread } from "@shared/domain.ts"
import { type ReactNode, useState } from "react"
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native"
import { Icon } from "@/components/icon"
import { Rotate, Spinner } from "@/components/motion"
import { ProjectIcon } from "@/components/project-icon"
import { ApprovalCard, CardShell, QuestionRequestCard, useAction } from "@/components/request-cards"
import { Button, IconButton } from "@/components/ui"
import { BAR_TEXT_MAX_SCALE, HIT, mono, radius, subheading } from "@/constants/theme"
import { useMentionNames } from "@/hooks/use-mention-names"
import { useNow } from "@/hooks/use-now"
import { useProjectOfThread } from "@/hooks/use-project-of-thread"
import { useTheme } from "@/hooks/use-theme"
import { useWatchedHistory } from "@/hooks/use-watched-history"
import { answerPress } from "@/lib/answer-press"
import { call } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { type OpenRequest, openRequests } from "@/lib/home-summary"
import { plainMentions } from "@/lib/mentions"
import { openThread } from "@/lib/navigation"
import { placeLabel } from "@/lib/project-threads"
import { relativeTime } from "@/lib/relative-time"
import type { RowReason } from "@/lib/row-reason"
import { answeredInThread, type CardText, cardText, questionText, quickQuestion } from "@/lib/waiting-card"
import { forgetQuestionDraft, useQuestionDraft } from "@/stores/question-drafts"
import { useThreadBranchName, useThreads } from "@/stores/threads"

const MAX_TICKETS = 5
const TEXT_LINES = 2
const NOTE_LINES = 1
const TEAR_DOT = 3
const TEAR_GAP = 7

export interface WaitingThread {
  readonly thread: Thread
  readonly reason: RowReason
}

export function WaitingSection({ waiting }: { waiting: readonly WaitingThread[] }) {
  const theme = useTheme()
  const [allShown, setAllShown] = useState(false)
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" {...subheading} style={[styles.heading, { color: theme.text }]}>
        {copy("mobile_home_summary_waiting")}
      </Text>
      {(allShown ? waiting : waiting.slice(0, MAX_TICKETS)).map(({ thread, reason }) => (
        <WaitingTicket key={thread.id} thread={thread} reason={reason} />
      ))}
      {!allShown && waiting.length > MAX_TICKETS && (
        <Pressable
          testID="waiting-show-all"
          accessibilityRole="button"
          accessibilityLabel={copy("mobile_home_show_all")}
          accessibilityHint={copy("mobile_home_show_all_hint", { count: String(waiting.length) })}
          onPress={() => setAllShown(true)}
          style={({ pressed }) => [styles.showAll, pressed && { backgroundColor: theme.surface }]}
        >
          <Text style={[styles.showAllLabel, { color: theme.primary }]}>{copy("mobile_home_show_all")}</Text>
          <Icon name="ChevronRight" size={16} color={theme.primary} />
        </Pressable>
      )}
    </View>
  )
}

function WaitingTicket({ thread, reason }: WaitingThread) {
  const theme = useTheme()
  const history = useWatchedHistory(thread.id)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const requests = openRequests(history)
  const first = requests[0]

  if (first === undefined && thread.status === "interrupted") return <InterruptedCard thread={thread} reason={reason} />
  if (first === undefined)
    return (
      <CardShell testID="waiting-ticket">
        <TicketHeader thread={thread} />
        <CardFooter reason={reason}>
          {history === undefined || history.status === "loading" ? (
            <View accessibilityLabel={copy("mobile_home_loading_request")} style={styles.loading}>
              <Spinner size={16} color={theme.textMuted} />
            </View>
          ) : (
            <Button label={copy("mobile_home_open")} onPress={() => openThread(thread.id)} />
          )}
        </CardFooter>
      </CardShell>
    )

  const { id } = first.request
  const toggle = () => setExpandedId(expandedId === id ? null : id)
  return (
    <View testID="waiting-ticket" style={styles.ticket}>
      {expandedId === id ? (
        <ExpandedCard open={first} header={<TicketHeader thread={thread} expanded onToggle={toggle} />} />
      ) : (
        <CompactCard
          key={id}
          thread={thread}
          reason={reason}
          open={first}
          onExpand={answeredInThread(first) ? undefined : toggle}
        />
      )}
      {requests.length > 1 && (
        <Text style={[styles.more, { color: theme.textMuted }]}>
          {copy("mobile_home_more_requests", { count: String(requests.length - 1) })}
        </Text>
      )}
    </View>
  )
}

function ExpandedCard({ open, header }: { open: OpenRequest; header: ReactNode }) {
  switch (open.kind) {
    case "approval":
      return <ApprovalCard key={open.request.id} request={open.request} header={header} />
    case "question":
      return <QuestionRequestCard key={open.request.id} request={open.request} header={header} />
    case "secret":
      return null
  }
}

function CompactCard({
  thread,
  reason,
  open,
  onExpand,
}: WaitingThread & { open: OpenRequest; onExpand: (() => void) | undefined }) {
  const secondary = [styles.action, styles.secondary, { borderColor: useTheme().border }]
  const { step } = useQuestionDraft(open.request.id)
  const [fits, setFits] = useState(false)
  const written = cardText(open, step)
  const names = useMentionNames(open.kind === "question" ? questionText(open.request.questions) : "")
  const text = open.kind === "question" ? { ...written, body: plainMentions(written.body, names) } : written
  const { busy, error, answer } = useAnswer()
  const question = quickQuestion(open, (label) => plainMentions(label, names))
  const showMore = onExpand ?? (() => openThread(thread.id))
  const decide = (decision: ApprovalDecision) => () =>
    answer(() => call("approvals.respond", { requestId: open.request.id, decision }))
  const pick = (questionId: string, label: string) => () =>
    answer(async () => {
      await call("questions.respond", { requestId: open.request.id, answers: { [questionId]: [label] } })
      forgetQuestionDraft(open.request.id)
    })
  return (
    <CardShell>
      <TicketHeader thread={thread} onToggle={onExpand} />
      <CardBody text={text} onFit={setFits} onPress={showMore} />
      <CardFooter reason={reason} error={error}>
        {fits && open.kind === "approval" ? (
          <>
            <IconButton
              testID="card-deny"
              icon="Close"
              variant="secondary"
              accessibilityLabel={copy("mobile_chat_deny")}
              disabled={busy}
              {...answerPress(decide("deny"))}
              style={secondary}
            />
            <Button
              testID="card-approve"
              label={copy("mobile_chat_approve")}
              icon="Check"
              variant="primary"
              busy={busy}
              {...answerPress(decide("allow"))}
              style={styles.action}
            />
          </>
        ) : fits && question !== null ? (
          question.options.map((option) => (
            <Button
              key={option.label}
              testID="card-option"
              label={plainMentions(option.label, names)}
              accessibilityHint={plainMentions(option.description, names)}
              disabled={busy}
              {...answerPress(pick(question.id, option.label))}
              style={secondary}
            />
          ))
        ) : (
          <Button testID="card-expand" label={moreLabel(open)} onPress={showMore} style={secondary} />
        )}
      </CardFooter>
    </CardShell>
  )
}

const moreLabel = (open: OpenRequest) => {
  if (answeredInThread(open)) return copy("mobile_home_open")
  return copy(open.kind === "approval" ? "mobile_home_show_all" : "mobile_home_card_answer")
}

function InterruptedCard({ thread, reason }: WaitingThread) {
  const theme = useTheme()
  const { busy, error, answer } = useAnswer()
  return (
    <CardShell testID="waiting-ticket">
      <TicketHeader thread={thread} />
      <Text style={[styles.body, styles.text, { color: theme.textMuted }]}>
        {copy("mobile_chat_interrupted_title")}
      </Text>
      <CardFooter reason={reason} error={error}>
        <Button
          testID="interrupted-continue"
          label={copy("mobile_chat_interrupted_continue")}
          icon="Play"
          variant="primary"
          busy={busy}
          {...answerPress(() => answer(() => call("threads.continue", { threadId: thread.id })))}
          style={styles.action}
        />
      </CardFooter>
    </CardShell>
  )
}

function useAnswer() {
  const { busy, error, run } = useAction()
  const [answered, setAnswered] = useState(false)
  const answer = (action: () => Promise<unknown>) =>
    void run(action).then((succeeded) => {
      if (succeeded) setAnswered(true)
    })
  return { busy: busy || answered, error, answer }
}

function CardBody({
  text: { body, note, code },
  onFit,
  onPress,
}: {
  text: CardText
  onFit: (fits: boolean) => void
  onPress: () => void
}) {
  const theme = useTheme()
  const lines = TEXT_LINES + (note === "" ? 0 : NOTE_LINES)
  const content = (
    <>
      <Text style={[code && styles.code, { color: theme.text }]}>{body}</Text>
      {note !== "" && <Text style={{ color: theme.textMuted }}>{`\n${note}`}</Text>}
    </>
  )
  return (
    <Pressable
      testID="card-text"
      accessibilityRole="text"
      accessibilityLabel={[body, note].filter((part) => part !== "").join(", ")}
      onPress={onPress}
      style={({ pressed }) => [styles.body, pressed && styles.pressed]}
    >
      <Text numberOfLines={lines} style={styles.text}>
        {content}
      </Text>
      <Text
        onTextLayout={(event) => onFit(event.nativeEvent.lines.length <= lines)}
        style={[styles.text, styles.measure]}
      >
        {content}
      </Text>
    </Pressable>
  )
}

function CardFooter({
  reason,
  error = null,
  children,
}: {
  reason: RowReason
  error?: string | null
  children: ReactNode
}) {
  const theme = useTheme()
  return (
    <View style={styles.footer}>
      <View style={styles.footerRow}>
        <View style={styles.reason}>
          <Icon name={reason.icon} size={14} color={theme[reason.tone]} />
          <Text style={[styles.reasonLabel, { color: theme[reason.tone] }]}>{reason.label}</Text>
        </View>
        <View style={styles.actions}>{children}</View>
      </View>
      {error !== null && (
        <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.danger }}>
          {error}
        </Text>
      )}
    </View>
  )
}

function TicketHeader({
  thread,
  expanded = false,
  onToggle,
}: {
  thread: Thread
  expanded?: boolean
  onToggle?: () => void
}) {
  const theme = useTheme()
  const now = useNow()
  const large = useWindowDimensions().fontScale > BAR_TEXT_MAX_SCALE
  const project = useThreads((state) => state.projects.find((candidate) => candidate.id === thread.projectId)?.name)
  const owner = useProjectOfThread(thread)
  const branch = useThreadBranchName(thread)
  const title = thread.title || copy("mobile_home_untitled")
  const age = relativeTime(thread.updatedAt, now)
  return (
    <View>
      {owner !== undefined && (
        <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={styles.owner}>
          <ProjectIcon projectId={owner.id} kind={owner.kind} size={12} />
          <Text numberOfLines={1} style={[styles.ownerName, { color: theme.textMuted }]}>
            {placeLabel(thread, owner, undefined)}
          </Text>
        </View>
      )}
      <View style={styles.headerRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copy("mobile_home_open_ticket", { title })}
          accessibilityHint={[placeLabel(thread, owner, project), branch, age].filter((part) => part !== undefined).join(", ")}
          onPress={() => openThread(thread.id)}
          style={({ pressed }) => [styles.header, pressed && styles.pressed]}
        >
          <Text numberOfLines={expanded || large ? 2 : 1} style={[styles.title, { color: theme.text }]}>
            {title}
          </Text>
          <Text style={[styles.age, { color: theme.textMuted }]}>{age}</Text>
        </Pressable>
        {onToggle === undefined ? (
          <View style={styles.headerEnd} />
        ) : (
          <Pressable
            testID="card-details"
            accessibilityRole="button"
            accessibilityLabel={copy("mobile_home_card_details", { title })}
            aria-expanded={expanded}
            onPress={onToggle}
            style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}
          >
            <Rotate turned={expanded}>
              <Icon name="ChevronRight" size={16} color={theme.textMuted} />
            </Rotate>
          </Pressable>
        )}
      </View>
      {expanded && (
        <View style={styles.place}>
          <Text numberOfLines={1} style={[styles.where, { color: theme.textMuted }]}>
            {project}
            {branch !== undefined && <Text style={styles.mono}>{` · ${branch}`}</Text>}
          </Text>
          <TearLine />
        </View>
      )}
    </View>
  )
}

function TearLine() {
  const theme = useTheme()
  const [width, setWidth] = useState(0)
  const count = Math.max(0, Math.floor((width + TEAR_GAP) / (TEAR_DOT + TEAR_GAP)))
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={styles.tear}
    >
      {Array.from({ length: count }, (_, index) => (
        <View key={index} style={[styles.tearDot, { backgroundColor: theme.border }]} />
      ))}
    </View>
  )
}

const CARD_INSET = 14

const styles = StyleSheet.create({
  section: { gap: 8, paddingHorizontal: 8, paddingTop: 16 },
  heading: { fontSize: 17, fontWeight: "600" },
  ticket: { gap: 6 },
  pressed: { opacity: 0.7 },
  headerRow: { flexDirection: "row" },
  header: {
    flex: 1,
    minHeight: HIT,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: CARD_INSET,
    paddingVertical: 10,
  },
  headerEnd: { width: CARD_INSET },
  toggle: { width: HIT, height: HIT, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "600" },
  age: { fontSize: 12, lineHeight: 18, fontVariant: ["tabular-nums"] },
  place: { gap: 6, paddingHorizontal: CARD_INSET },
  where: { fontSize: 13 },
  mono: { fontFamily: mono },
  tear: { height: TEAR_DOT, flexDirection: "row", justifyContent: "space-between", marginTop: 6, overflow: "hidden" },
  tearDot: { width: TEAR_DOT, height: TEAR_DOT, borderRadius: radius.full },
  body: { marginHorizontal: CARD_INSET },
  owner: { flexDirection: "row", alignItems: "center", gap: 4, marginHorizontal: CARD_INSET, marginTop: 10, marginBottom: -6 },
  ownerName: { flexShrink: 1, fontSize: 12, lineHeight: 18 },
  text: { fontSize: 14, lineHeight: 19 },
  code: { fontFamily: mono, fontSize: 13 },
  measure: { position: "absolute", left: 0, right: 0, opacity: 0 },
  footer: { gap: 6, paddingLeft: CARD_INSET, paddingRight: 8, paddingTop: 4, paddingBottom: 8 },
  footerRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 },
  reason: { flexGrow: 1, flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 4 },
  reasonLabel: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: "500" },
  actions: {
    flexShrink: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
    marginLeft: "auto",
  },
  action: { borderRadius: radius.md },
  secondary: { borderWidth: 1 },
  loading: { width: HIT, height: HIT, alignItems: "center", justifyContent: "center" },
  more: { fontSize: 13, paddingHorizontal: 4 },
  showAll: {
    minHeight: HIT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderRadius: radius.md,
  },
  showAllLabel: { fontSize: 15, fontWeight: "600" },
})
