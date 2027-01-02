import { pullRequestNumberLabelOfUrl } from "@shared/codeHost.ts"
import type { PullRequestLink, Thread } from "@shared/domain.ts"
import { openChecks, type RowState, rowEmphasis, rowStatusIndicator } from "@shared/threadStatus.ts"
import { StyleSheet, Text, useWindowDimensions, View } from "react-native"
import { Icon } from "@/components/icon"
import { AttentionRing } from "@/components/motion"
import { ServerMark, serverLabel } from "@/components/server-mark"
import { ProjectIcon } from "@/components/project-icon"
import { PullRequestMark, usePullRequestSummary, useReadPullRequests } from "@/components/pull-request-badge"
import { ThreadActionsTarget } from "@/components/thread-actions"
import { ProviderMark } from "@/components/ui"
import { BAR_TEXT_MAX_SCALE, indicatorGlyph, mono, radius, subheading, type Palette } from "@/constants/theme"
import { useActiveSignal, useMessagesActive, usePullRequestsActive, useThreadsActive } from "@/hooks/use-active"
import { useNow } from "@/hooks/use-now"
import { useProjectOfThread } from "@/hooks/use-project-of-thread"
import { useProjectServer, useSeveralServers } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { useWatchedHistory } from "@/hooks/use-watched-history"
import { copy } from "@/lib/copy"
import { placeLabel } from "@/lib/project-threads"
import { checksLabel, statusLabel as pullRequestStatusLabel } from "@/lib/pull-request-labels"
import { relativeTime } from "@/lib/relative-time"
import type { RowStatus } from "@/lib/row-reason"
import { type IndicatedState, isIndicated, statusLabel } from "@/lib/row-status"
import { requestLine } from "@/lib/waiting-card"
import { threadBranch } from "@/stores/threads"

const MARK_SIZE = 16
const MARK_GAP = 10
const STATUS_SIZE = 16
const REASON_ICON_SIZE = 14
const noLinks: readonly PullRequestLink[] = []

const titleColor = (theme: Palette, state: RowState, away: boolean) => {
  if (away) return theme.textMuted
  switch (rowEmphasis[state]) {
    case "attention":
      return theme.text
    case "resting":
      return theme.textResting
    case "working":
      return theme.textMuted
  }
}

export function ThreadRow({
  thread,
  status: { state, reason },
  showProject,
  withinProject = false,
  detail = null,
}: {
  thread: Thread
  status: RowStatus
  showProject: boolean
  withinProject?: boolean
  detail?: string | null
}) {
  const theme = useTheme()
  const signal = useActiveSignal()
  const now = useNow(30_000, { signal })
  const project = useThreadsActive(
    (threads) => (showProject ? threads.projects.find((candidate) => candidate.id === thread.projectId) : undefined),
    signal,
  )
  const owner = useProjectOfThread(thread)
  const shownOwner = withinProject ? undefined : owner
  const place = showProject ? placeLabel(thread, shownOwner, project?.name) : undefined
  const worktree = useThreadsActive(
    (threads) => (thread.worktreeId === null ? undefined : threads.worktrees[thread.worktreeId]),
    signal,
  )
  const rootBranch = useThreadsActive((threads) => threads.branches[thread.projectId], signal)
  const branch = threadBranch(worktree, rootBranch)
  const links = usePullRequestsActive((pullRequests) => pullRequests.linksByThread[thread.id], signal) ?? noLinks
  useReadPullRequests(links)
  const wraps = useWindowDimensions().fontScale > BAR_TEXT_MAX_SCALE
  const latest = links.at(-1)
  const number = latest === undefined ? null : pullRequestNumberLabelOfUrl(latest.url)
  const summary = usePullRequestSummary(latest?.url ?? null)
  const showChecks = state !== "pr_checksFailing"
  const checks = showChecks ? openChecks(summary ?? undefined) : null
  const watching = links.some((link) => link.watch !== null)
  const server = useProjectServer(thread.projectId)
  const away = server !== undefined && server.status !== "connected"
  const several = useSeveralServers()

  const asks = useMessagesActive(
    ({ byThread }) => (withinProject && state === "awaiting_approval" ? requestLine(byThread[thread.id]) : null),
    signal,
  )

  const line = asks ?? detail
  const title = thread.title || copy("mobile_home_untitled")
  const time = relativeTime(thread.updatedAt, now)
  const pullRequest =
    number === null
      ? undefined
      : links.length > 1
        ? copy("mobile_row_pull_request_stack", { number, count: String(links.length) })
        : copy("mobile_row_pull_request", { number })
  const label = [
    title,
    reason === null ? isIndicated(state) && statusLabel[state] : reason.label,
    line,
    several && server !== undefined && serverLabel(server),
    place,
    branch && copy("mobile_row_branch", { branch: branch.name }),
    pullRequest,
    pullRequest !== undefined && summary !== null && pullRequestStatusLabel(summary.status),
    pullRequest !== undefined && checks !== null && checksLabel(checks),
    watching && copy("mobile_row_watching"),
    time,
  ]
    .filter((part) => typeof part === "string" && part !== "")
    .join(", ")

  return (
    <ThreadActionsTarget thread={thread} testID={`thread-row-${thread.id}`} accessibilityLabel={label}>
      {(pressed) => (
        <View style={[styles.row, pressed && { backgroundColor: theme.surface }]}>
          {state === "awaiting_approval" && <RequestReader threadId={thread.id} />}
          {project !== undefined && (
            <View style={styles.projectLine}>
              <ProjectIcon projectId={(shownOwner ?? project).id} kind={(shownOwner ?? project).kind} size={12} />
              <Text numberOfLines={1} style={[styles.meta, styles.project, { color: theme.textMuted }]}>
                {place}
              </Text>
            </View>
          )}
          <View style={styles.titleLine}>
            <Text numberOfLines={1} style={[styles.title, { color: titleColor(theme, state, away) }]}>
              {title}
            </Text>
            <ProviderMark
              provider={thread.provider}
              size={MARK_SIZE}
              color={rowEmphasis[state] === "working" ? theme.textMuted : undefined}
            />
            {reason === null && isIndicated(state) && <StatusIndicator state={state} />}
          </View>
          {line !== null && (
            <Text numberOfLines={1} style={[styles.asks, { color: theme.textMuted }]}>
              {line}
            </Text>
          )}
          <View style={[styles.metaLine, wraps && styles.wraps]}>
            {reason !== null && (
              <View style={styles.reason}>
                <Icon name={reason.icon} size={REASON_ICON_SIZE} color={theme[reason.tone]} />
                <Text style={[styles.reasonLabel, { color: theme[reason.tone] }]}>{reason.label}</Text>
              </View>
            )}
            <ServerMark server={showProject ? server : undefined} />
            {branch !== null && (
              <View style={styles.branch}>
                <Icon name="Branch" size={12} color={theme.textMuted} />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.meta,
                    styles.mono,
                    styles.branchName,
                    { color: theme.textMuted },
                    branch.removed && styles.removed,
                  ]}
                >
                  {branch.name}
                </Text>
              </View>
            )}
            {number !== null && (
              <View style={styles.pullRequest}>
                <PullRequestMark
                  number={number}
                  summary={summary}
                  stacked={links.length > 1}
                  showChecks={showChecks}
                  size={12}
                  textStyle={[styles.meta, styles.mono]}
                />
              </View>
            )}
            {watching && <Icon name="Eye" size={12} color={theme.textMuted} />}
            <Text style={[styles.meta, styles.time, { color: theme.textMuted }]}>{time}</Text>
          </View>
        </View>
      )}
    </ThreadActionsTarget>
  )
}

function RequestReader({ threadId }: { threadId: string }) {
  useWatchedHistory(threadId)
  return null
}

export function StatusIndicator({ state }: { state: IndicatedState }) {
  const theme = useTheme()
  const glyph = indicatorGlyph(theme, rowStatusIndicator[state])
  return (
    <View style={styles.status}>
      <Icon {...glyph} size={STATUS_SIZE} />
      {state === "awaiting_approval" && <AttentionRing color={glyph.color} />}
    </View>
  )
}

export function SectionLabel({ label }: { label: string }) {
  const theme = useTheme()
  return (
    <Text accessibilityRole="header" {...subheading} style={[styles.sectionLabel, { color: theme.textMuted }]}>
      {label}
    </Text>
  )
}

const styles = StyleSheet.create({
  sectionLabel: { fontSize: 13, fontWeight: "500", paddingHorizontal: 10, paddingTop: 12, paddingBottom: 4 },
  row: { borderRadius: radius.md, paddingHorizontal: 10, paddingVertical: 8, gap: 2 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: MARK_GAP, minHeight: 22 },
  title: { flex: 1, fontSize: 16, lineHeight: 22 },
  asks: { fontSize: 14, lineHeight: 19 },
  metaLine: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 18 },
  wraps: { flexWrap: "wrap" },
  reason: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" },
  reasonLabel: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: "500" },
  meta: { fontSize: 12, lineHeight: 18 },
  mono: { fontFamily: mono },
  projectLine: { flexDirection: "row", alignItems: "center", gap: 4 },
  project: { flexShrink: 1 },
  branch: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 },
  branchName: { flexShrink: 1 },
  removed: { textDecorationLine: "line-through" },
  pullRequest: { flexShrink: 0 },
  time: { marginLeft: "auto", paddingLeft: 4, flexShrink: 0, fontVariant: ["tabular-nums"] },
  status: { width: STATUS_SIZE, height: STATUS_SIZE },
})
