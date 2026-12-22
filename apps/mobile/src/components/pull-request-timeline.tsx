import { useAtomMount } from "@effect/atom-react"
import type { PullRequestComment, PullRequestCommit, PullRequestDetail } from "@shared/domain.ts"
import { codeHostOfUrl } from "@shared/codeHost.ts"
import { cleanExcerpt, type TimelineFilter, timelineGroups } from "@shared/pullRequestTimeline.ts"
import { type ReactNode, useState } from "react"
import { StyleSheet, Text, View } from "react-native"
import { GitHubAvatar } from "@/components/avatar"
import { Icon } from "@/components/icon"
import { FadeIn, PressableScale, Reveal, Rotate, Spinner } from "@/components/motion"
import { Button, Notice, SegmentedControl } from "@/components/ui"
import { HIT, mono, radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { openWebUrl } from "@/lib/open-url"
import { relativeTime } from "@/lib/relative-time"
import { filesKey, loadTimelineAtom, usePullRequests } from "@/stores/pull-requests"

const filters = [
  { value: "all", label: copy("mobile_pr_timeline_filter_all") },
  { value: "humans", label: copy("mobile_pr_timeline_filter_humans") },
  { value: "commits", label: copy("mobile_pr_timeline_filter_commits") },
] as const

export function PullRequestTimeline({ detail }: { detail: PullRequestDetail }) {
  const theme = useTheme()
  const remote = usePullRequests((state) => state.timelines[filesKey(detail.url, detail.head)])
  const [filter, setFilter] = useState<TimelineFilter>("all")
  useAtomMount(loadTimelineAtom(detail.url, detail.head))

  if (remote === undefined || remote.status === "loading")
    return (
      <Reveal style={styles.loading}>
        <Spinner color={theme.textMuted} />
        <Text style={{ color: theme.textMuted }}>{copy("mobile_pr_timeline_loading")}</Text>
      </Reveal>
    )
  if (remote.status === "error")
    return (
      <View style={styles.stack}>
        <Notice tone="danger" text={copy("mobile_pr_timeline_failed", { message: remote.message })} />
        <Button
          label={copy("mobile_pr_retry")}
          icon="Refresh"
          style={styles.start}
          onPress={() => void usePullRequests.getState().loadTimeline(detail.url, detail.head, { force: true })}
        />
      </View>
    )

  const groups = timelineGroups(remote.value.commits, detail.comments, filter)
  const github = codeHostOfUrl(detail.url) === "github"
  return (
    <View style={styles.stack}>
      <SegmentedControl<TimelineFilter>
        segments={filters}
        value={filter}
        onChange={setFilter}
        accessibilityLabel={copy("mobile_pr_tab_timeline")}
      />
      {groups.length === 0 ? (
        <Text style={[styles.empty, { color: theme.textMuted }]}>{copy("mobile_pr_timeline_empty")}</Text>
      ) : (
        <View>
          {groups.map((group, index) => {
            const last = index === groups.length - 1
            if (group.kind === "commit") return <CommitRow key={group.commit.oid} commit={group.commit} last={last} />
            if (group.kind === "comment")
              return <CommentRow key={group.comment.id} comment={group.comment} github={github} last={last} />
            return <BotRow key={group.id} comments={group.comments} last={last} />
          })}
        </View>
      )}
    </View>
  )
}

function Node({ marker, last, children }: { marker: ReactNode; last: boolean; children: ReactNode }) {
  const theme = useTheme()
  return (
    <View style={styles.node}>
      <View style={styles.rail}>
        <View style={[styles.dot, { backgroundColor: theme.surface, borderColor: theme.border }]}>{marker}</View>
        {!last && <View style={[styles.line, { backgroundColor: theme.border }]} />}
      </View>
      <View style={styles.body}>{children}</View>
    </View>
  )
}

function Meta({ author, at }: { author: string; at: string }) {
  const theme = useTheme()
  return (
    <View style={styles.meta}>
      <Text numberOfLines={1} style={[styles.author, { color: theme.text }]}>
        {author}
      </Text>
      <Text style={[styles.time, { color: theme.textMuted }]}>{relativeTime(at)}</Text>
    </View>
  )
}

function CommitRow({ commit, last }: { commit: PullRequestCommit; last: boolean }) {
  const theme = useTheme()
  return (
    <Node marker={<Icon name="RiGitCommitLine" size={14} color={theme.textMuted} />} last={last}>
      <PressableScale accessibilityRole="link" onPress={() => openWebUrl(commit.url)} style={styles.press}>
        <Text numberOfLines={2} style={[styles.headline, { color: theme.text }]}>
          {commit.headline}
        </Text>
        <View style={styles.meta}>
          <Text style={[styles.sha, { color: theme.textMuted, backgroundColor: theme.surface }]}>
            {commit.oid.slice(0, 7)}
          </Text>
          <Text numberOfLines={1} style={[styles.time, styles.shrink, { color: theme.textMuted }]}>
            {commit.author}
          </Text>
          <Text style={[styles.time, { color: theme.textMuted }]}>{relativeTime(commit.committedAt)}</Text>
        </View>
      </PressableScale>
    </Node>
  )
}

function CommentRow({ comment, github, last }: { comment: PullRequestComment; github: boolean; last: boolean }) {
  const theme = useTheme()
  const excerpt = cleanExcerpt(comment.body)
  return (
    <Node
      marker={github ? <GitHubAvatar login={comment.author} size={DOT} /> : <Icon name="Chat" size={14} color={theme.text} />}
      last={last}
    >
      <PressableScale accessibilityRole="link" onPress={() => openWebUrl(comment.url)} style={styles.press}>
        <Meta author={comment.author} at={comment.createdAt} />
        {comment.location !== null && (
          <Text numberOfLines={1} style={[styles.location, { color: theme.textMuted }]}>
            {comment.location.line === null ? comment.location.path : `${comment.location.path}:${comment.location.line}`}
          </Text>
        )}
        {excerpt !== "" && (
          <Text numberOfLines={3} style={[styles.excerpt, { color: theme.textMuted }]}>
            {excerpt}
          </Text>
        )}
      </PressableScale>
    </Node>
  )
}

function BotRow({ comments, last }: { comments: ReadonlyArray<PullRequestComment>; last: boolean }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const newest = comments[0]!
  const authors = [...new Set(comments.map((comment) => comment.author))].join(", ")
  return (
    <Node marker={<Icon name="Robot" size={14} color={theme.textMuted} />} last={last}>
      <PressableScale
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={styles.press}
      >
        <View style={styles.meta}>
          <Rotate turned={open}>
            <Icon name="ChevronRight" size={14} color={theme.textMuted} />
          </Rotate>
          <Text numberOfLines={1} style={[styles.author, styles.shrink, { color: theme.textMuted }]}>
            {comments.length === 1
              ? newest.author
              : copy("mobile_pr_timeline_bot_updates", { count: String(comments.length) })}
          </Text>
          <Text style={[styles.time, { color: theme.textMuted }]}>{relativeTime(newest.createdAt)}</Text>
        </View>
        {!open && comments.length > 1 && (
          <Text numberOfLines={1} style={[styles.excerpt, { color: theme.textMuted }]}>
            {authors}
          </Text>
        )}
      </PressableScale>
      {open && (
        <FadeIn style={styles.bots}>
          {comments.map((comment) => (
            <PressableScale
              key={comment.id}
              accessibilityRole="link"
              onPress={() => openWebUrl(comment.url)}
              style={styles.bot}
            >
              <Text numberOfLines={1} style={[styles.author, { color: theme.textMuted }]}>
                {comment.author}
              </Text>
              <Text numberOfLines={2} style={[styles.excerpt, { color: theme.textMuted }]}>
                {cleanExcerpt(comment.body) || copy("mobile_pr_comment_bot")}
              </Text>
            </PressableScale>
          ))}
        </FadeIn>
      )}
    </Node>
  )
}

const DOT = 28

const styles = StyleSheet.create({
  stack: { gap: 16 },
  start: { alignSelf: "flex-start" },
  loading: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 32 },
  empty: { fontSize: 14 },
  node: { flexDirection: "row", gap: 12 },
  rail: { width: DOT, alignItems: "center" },
  dot: {
    width: DOT,
    height: DOT,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  line: { flex: 1, width: StyleSheet.hairlineWidth * 2, marginVertical: 2 },
  body: { flex: 1, minWidth: 0, paddingBottom: 16 },
  press: { minHeight: HIT - 8, gap: 4, paddingTop: 4 },
  meta: { flexDirection: "row", alignItems: "center", gap: 8 },
  author: { fontSize: 15, fontWeight: "600", flexShrink: 1 },
  shrink: { flex: 1 },
  time: { fontSize: 13 },
  headline: { fontSize: 15, fontWeight: "500", lineHeight: 20 },
  sha: { fontFamily: mono, fontSize: 12, paddingHorizontal: 6, paddingVertical: 1, borderRadius: radius.sm },
  location: { fontFamily: mono, fontSize: 12 },
  excerpt: { fontSize: 14, lineHeight: 19 },
  bots: { gap: 10, paddingTop: 8 },
  bot: { gap: 2 },
})
