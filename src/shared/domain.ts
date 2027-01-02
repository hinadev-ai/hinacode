import { Cron, Effect, Predicate, Result, Schema } from "effect"
import {
  AccountProviderId,
  AgentBinary,
  AgentProfileName,
  Compaction,
  ForkPoint,
  isCreateThreadTool,
  isPublishArtifactTool,
  isRunAgentTool,
  isSaveRoutineTool,
  isShareFileTool,
  isVmHandOverTool,
  isWriteProjectNoteTool,
  ProviderId,
  Question,
  TokenUsage,
  toolArgument,
} from "./agent.ts"
import { PickedDeviceElement } from "./device.ts"
import { parsePullRequestSelector, PullRequestSelector } from "./github.ts"
import { UsageLimit } from "./limits.ts"
import { sendsToProject } from "./peerMessage.ts"
import { EntrySource } from "./relayMachines.ts"

export const Timestamp = Schema.String
export type Timestamp = typeof Timestamp.Type

export const ProjectKind = Schema.Literals(["folder", "chats", "bot"])
export type ProjectKind = typeof ProjectKind.Type

export const BotName = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isNonEmpty(),
  Schema.isMaxLength(64),
  Schema.isPattern(/^\P{Cc}*$/u),
)

export const ProjectAction = Schema.Struct({ name: Schema.String, command: Schema.String })
export type ProjectAction = typeof ProjectAction.Type

export const ProjectPlacement = Schema.Literals(["local", "cloud", "auto"])
export type ProjectPlacement = typeof ProjectPlacement.Type

export const ProjectThreadModel = Schema.Struct({
  provider: ProviderId,
  model: Schema.String,
  effort: Schema.NullOr(Schema.String),
})
export type ProjectThreadModel = typeof ProjectThreadModel.Type

export const ProjectAccounts = Schema.Struct({
  claude: Schema.optionalKey(Schema.String),
  codex: Schema.optionalKey(Schema.String),
})
export type ProjectAccounts = typeof ProjectAccounts.Type

export const ProjectAccountsPatch = Schema.Struct({
  claude: Schema.optionalKey(Schema.NullOr(Schema.String)),
  codex: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type ProjectAccountsPatch = typeof ProjectAccountsPatch.Type

export const holdsPatch = (accounts: ProjectAccounts, patch: ProjectAccountsPatch) =>
  AccountProviderId.literals.every((provider) => {
    const value = patch[provider]
    return value === undefined || (accounts[provider] ?? null) === value
  })

export const patchProjectAccounts = (current: ProjectAccounts, patch: ProjectAccountsPatch): ProjectAccounts => {
  const next: { -readonly [K in AccountProviderId]?: string } = { ...current }
  for (const provider of AccountProviderId.literals) {
    const value = patch[provider]
    if (value === null) delete next[provider]
    else if (value !== undefined) next[provider] = value
  }
  return next
}

export const ProjectBrief = Schema.Struct({
  name: Schema.String,
  instructions: Schema.NullOr(Schema.String),
  memory: Schema.NullOr(Schema.String),
})
export type ProjectBrief = typeof ProjectBrief.Type

export const RepoConfig = Schema.Struct({
  setupScript: Schema.optional(Schema.String),
  settleScript: Schema.optional(Schema.String),
  actions: Schema.optional(Schema.Array(ProjectAction)),
})
export type RepoConfig = typeof RepoConfig.Type

export const Project = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  rootPath: Schema.String,
  setupScript: Schema.NullOr(Schema.String),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  environmentId: Schema.optionalKey(Schema.String),
  repository: Schema.optionalKey(Schema.String),
  linearReview: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  kind: ProjectKind.pipe(Schema.withDecodingDefaultKey(Effect.succeed("folder" as const))),
  actions: Schema.Array(ProjectAction).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  folderIds: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  peerMessages: Schema.optional(Schema.Boolean),
  placement: Schema.optional(Schema.NullOr(ProjectPlacement)),
  threadModel: Schema.optional(Schema.NullOr(ProjectThreadModel)),
  defaultAccount: Schema.optional(ProjectAccounts),
  archivedAt: Schema.optional(Schema.NullOr(Timestamp)),
  icon: Schema.optional(Schema.NullOr(Schema.String)),
})
export type Project = typeof Project.Type

export const isProjectArchived = ({ archivedAt }: Pick<Project, "archivedAt">) => (archivedAt ?? null) !== null

export const worksIn = (project: Pick<Project, "id" | "folderIds">, projectId: string) =>
  project.id === projectId || project.folderIds.includes(projectId)

export const CloneProgress = Schema.Struct({ phase: Schema.String, percent: Schema.Number })
export type CloneProgress = typeof CloneProgress.Type

export const chatFolder = (chatsRoot: string, threadId: string) =>
  `${chatsRoot.replace(/[\\/]+$/, "")}${chatsRoot.includes("\\") ? "\\" : "/"}${threadId}`

export const threadFolder = (project: Pick<Project, "kind" | "rootPath">, threadId: string) =>
  project.kind === "chats" ? chatFolder(project.rootPath, threadId) : project.rootPath

export const WorktreeStatus = Schema.Literals(["preparing", "ready", "failed", "removed"])
export type WorktreeStatus = typeof WorktreeStatus.Type

export const SetupNotice = Schema.Literals(["backgroundOutput", "timedOut", "restoreFailed"])
export type SetupNotice = typeof SetupNotice.Type

export const KeyringBackend = Schema.Literals(["keychain", "dpapi", "libsecret", "kwallet", "none"])
export type KeyringBackend = typeof KeyringBackend.Type

export const Worktree = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  path: Schema.String,
  branch: Schema.String,
  baseRef: Schema.String,
  status: WorktreeStatus,
  setupLog: Schema.String,
  createdAt: Timestamp,
})
export type Worktree = typeof Worktree.Type

export const CheckoutState = Schema.Literals(["clean", "dirty", "missing"])
export type CheckoutState = typeof CheckoutState.Type

export type WorkspaceStatus = WorktreeStatus | "missing"

export const workspaceStatus = (status: WorktreeStatus, checkout: CheckoutState | null): WorkspaceStatus =>
  status === "ready" && checkout === "missing" ? "missing" : status

export const WorktreeCheckout = Schema.Struct({ id: Schema.String, state: CheckoutState })
export type WorktreeCheckout = typeof WorktreeCheckout.Type

export const ChangedFileStatus = Schema.Literals(["added", "modified", "deleted", "untracked", "conflict"])
export type ChangedFileStatus = typeof ChangedFileStatus.Type

export const Changes = Schema.Struct({
  files: Schema.Array(Schema.Struct({ path: Schema.String, status: ChangedFileStatus })),
  patch: Schema.String,
})
export type Changes = typeof Changes.Type

export const UndoneTurn = Schema.Struct({
  undone: Schema.Array(Schema.String),
  kept: Schema.Array(Schema.String),
})
export type UndoneTurn = typeof UndoneTurn.Type

export const RewindFilesMode = Schema.Literals(["restore", "keep"])
export type RewindFilesMode = typeof RewindFilesMode.Type

export const ChangesScope = Schema.Literals(["worktree", "turn"])
export type ChangesScope = typeof ChangesScope.Type

export const FsEntryKind = Schema.Literals(["file", "dir", "symlink"])
export type FsEntryKind = typeof FsEntryKind.Type

export const FsEntry = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  kind: FsEntryKind,
  ignored: Schema.Boolean,
  gitStatus: Schema.NullOr(ChangedFileStatus),
})
export type FsEntry = typeof FsEntry.Type

export const DirectorySuggestion = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  repository: Schema.Boolean,
})
export type DirectorySuggestion = typeof DirectorySuggestion.Type

export const FsFileContent = Schema.Struct({
  content: Schema.String,
  truncated: Schema.Boolean,
  binary: Schema.Boolean,
})
export type FsFileContent = typeof FsFileContent.Type

export const GitCommit = Schema.Struct({
  hash: Schema.String,
  parents: Schema.Array(Schema.String),
  subject: Schema.String,
  author: Schema.String,
  authoredAt: Timestamp,
  refs: Schema.Array(Schema.String),
})
export type GitCommit = typeof GitCommit.Type

export const CommitDiff = Schema.Struct({
  patch: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String, status: ChangedFileStatus })),
})
export type CommitDiff = typeof CommitDiff.Type

export const GitHubAuth = Schema.Union([
  Schema.Struct({ type: Schema.Literal("missing") }),
  Schema.Struct({ type: Schema.Literal("signedOut") }),
  Schema.Struct({ type: Schema.Literal("signedIn"), host: Schema.String, login: Schema.String }),
])
export type GitHubAuth = typeof GitHubAuth.Type

export const GitHubRateLimit = Schema.Struct({
  resource: Schema.String,
  limit: Schema.Number,
  remaining: Schema.Number,
  used: Schema.Number,
  resetsAt: Schema.Number,
})
export type GitHubRateLimit = typeof GitHubRateLimit.Type

export const UpdateState = Schema.Union([
  Schema.Struct({ type: Schema.Literal("unsupported") }),
  Schema.Struct({ type: Schema.Literal("idle") }),
  Schema.Struct({ type: Schema.Literal("checking") }),
  Schema.Struct({ type: Schema.Literal("upToDate") }),
  Schema.Struct({ type: Schema.Literal("downloading"), version: Schema.String }),
  Schema.Struct({ type: Schema.Literal("ready"), version: Schema.String }),
  Schema.Struct({ type: Schema.Literal("failed"), message: Schema.String }),
])
export type UpdateState = typeof UpdateState.Type

export const UpdateStatus = Schema.Struct({ current: Schema.String, state: UpdateState })
export type UpdateStatus = typeof UpdateStatus.Type

export const PullRequestStatus = Schema.Literals(["draft", "open", "merged", "closed"])
export type PullRequestStatus = typeof PullRequestStatus.Type

export const ChecksStatus = Schema.Literals(["passing", "failing", "pending"])
export type ChecksStatus = typeof ChecksStatus.Type

export const ReviewStatus = Schema.Literals(["approved", "changesRequested", "reviewRequired"])
export type ReviewStatus = typeof ReviewStatus.Type

export const Mergeable = Schema.Literals(["mergeable", "conflicting", "unknown"])
export type Mergeable = typeof Mergeable.Type

export const ViewerReview = Schema.Literals(["requested", "approved", "changesRequested"])
export type ViewerReview = typeof ViewerReview.Type

export const PullRequest = Schema.Struct({
  url: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  status: PullRequestStatus,
  checks: Schema.NullOr(ChecksStatus),
  review: Schema.NullOr(ReviewStatus),
  mergeable: Mergeable.pipe(Schema.withDecodingDefaultKey(Effect.succeed("unknown" as const))),
  author: Schema.String,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  mergedAt: Schema.optional(Schema.NullOr(Schema.String)),
  viewerReview: Schema.NullOr(ViewerReview).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
})
export type PullRequest = typeof PullRequest.Type

export const IssueStatus = Schema.Literals(["open", "completed", "notPlanned"])
export type IssueStatus = typeof IssueStatus.Type

export const Issue = Schema.Struct({
  url: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  status: IssueStatus,
  author: Schema.String,
})
export type Issue = typeof Issue.Type

export const CheckRunStatus = Schema.Literals(["passing", "failing", "pending", "skipped"])
export type CheckRunStatus = typeof CheckRunStatus.Type

export const CheckRun = Schema.Struct({
  name: Schema.String,
  status: CheckRunStatus,
  url: Schema.NullOr(Schema.String),
  cancelled: Schema.optional(Schema.Boolean),
})
export type CheckRun = typeof CheckRun.Type

export const DiffSide = Schema.Literals(["LEFT", "RIGHT"])
export type DiffSide = typeof DiffSide.Type

const CommentAuthorKind = Schema.Literals(["you", "human", "bot"])
type CommentAuthorKind = typeof CommentAuthorKind.Type

export const PullRequestComment = Schema.Struct({
  id: Schema.String,
  author: Schema.String,
  authorKind: CommentAuthorKind.pipe(Schema.withDecodingDefaultKey(Effect.succeed("human" as const))),
  body: Schema.String,
  createdAt: Schema.String,
  url: Schema.String,
  location: Schema.NullOr(
    Schema.Struct({ path: Schema.String, line: Schema.NullOr(Schema.Number), side: Schema.optional(DiffSide) }),
  ),
  pending: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
})
export type PullRequestComment = typeof PullRequestComment.Type

export const ReviewThread = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  side: DiffSide,
  resolved: Schema.Boolean,
  canReply: Schema.Boolean,
  canToggleResolved: Schema.Boolean,
  comments: Schema.Array(PullRequestComment),
})
export type ReviewThread = typeof ReviewThread.Type

export const ReviewLineComment = Schema.Struct({
  body: Schema.String.check(Schema.isNonEmpty()),
  path: Schema.String,
  side: DiffSide,
  startLine: Schema.Int,
  endLine: Schema.Int,
})
export type ReviewLineComment = typeof ReviewLineComment.Type

export const ReviewSubmission = Schema.Union([
  Schema.Struct({ verdict: Schema.Literal("comment"), body: Schema.String }),
  Schema.Struct({ verdict: Schema.Literal("approve"), body: Schema.String }),
  Schema.Struct({ verdict: Schema.Literal("requestChanges"), body: Schema.String.check(Schema.isNonEmpty()) }),
])
export type ReviewSubmission = typeof ReviewSubmission.Type
export type ReviewVerdict = ReviewSubmission["verdict"]

export const LineComment = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  startLine: Schema.Int,
  endLine: Schema.Int,
  code: Schema.String,
  body: Schema.String,
  side: Schema.optional(Schema.Literal("LEFT")),
  partlyRemoved: Schema.optional(Schema.Literal(true)),
  before: Schema.optional(Schema.Array(Schema.String)),
  after: Schema.optional(Schema.Array(Schema.String)),
})
export type LineComment = typeof LineComment.Type

export const PullRequestLabel = Schema.Struct({ name: Schema.String, color: Schema.String })
export type PullRequestLabel = typeof PullRequestLabel.Type

export const ReviewerState = Schema.Literals(["requested", "approved", "changesRequested", "commented"])
export type ReviewerState = typeof ReviewerState.Type

export const PullRequestReviewer = Schema.Struct({ login: Schema.String, state: ReviewerState })
export type PullRequestReviewer = typeof PullRequestReviewer.Type

export const PullRequestEditField = Schema.Literals(["labels", "assignees", "reviewers"])
export type PullRequestEditField = typeof PullRequestEditField.Type

export const PullRequestEdit = Schema.Struct({
  field: PullRequestEditField,
  add: Schema.Array(Schema.String.check(Schema.isNonEmpty())),
  remove: Schema.Array(Schema.String.check(Schema.isNonEmpty())),
})
export type PullRequestEdit = typeof PullRequestEdit.Type

export const PullRequestCandidates = Schema.Struct({
  labels: Schema.Array(PullRequestLabel),
  users: Schema.Array(Schema.String),
})
export type PullRequestCandidates = typeof PullRequestCandidates.Type

export const PullRequestDetail = Schema.Struct({
  ...PullRequest.fields,
  body: Schema.String,
  baseRef: Schema.String,
  headRef: Schema.String,
  head: Schema.String,
  checkRuns: Schema.Array(CheckRun),
  changedFiles: Schema.Number.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  comments: Schema.Array(PullRequestComment).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  reviewThreads: Schema.Array(ReviewThread).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  labels: Schema.Array(PullRequestLabel).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  assignees: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  reviewers: Schema.Array(PullRequestReviewer).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  autoMerge: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
})
export type PullRequestDetail = typeof PullRequestDetail.Type

export const PullRequestFileStatus = Schema.Literals(["added", "removed", "modified", "renamed", "copied"])
export type PullRequestFileStatus = typeof PullRequestFileStatus.Type

export const PullRequestFile = Schema.Struct({
  path: Schema.String,
  previousPath: Schema.NullOr(Schema.String),
  status: PullRequestFileStatus,
  additions: Schema.Int,
  deletions: Schema.Int,
  binary: Schema.Boolean,
  patch: Schema.String,
})
export type PullRequestFile = typeof PullRequestFile.Type

export const GuideCategory = Schema.Literals([
  "ui",
  "api",
  "core",
  "data",
  "cli",
  "security",
  "tests",
  "docs",
  "examples",
  "deps",
  "build",
  "scripts",
  "config",
  "i18n",
  "assets",
  "other",
])
export type GuideCategory = typeof GuideCategory.Type

const GuideNoteFields = {
  path: Schema.String,
  text: Schema.String,
  critical: Schema.optional(Schema.Boolean),
}

export const GuideFileNote = Schema.Struct(GuideNoteFields)
export type GuideFileNote = typeof GuideFileNote.Type

export const GuideLineNote = Schema.Struct({
  ...GuideNoteFields,
  side: Schema.Literals(["additions", "deletions"]),
  line: Schema.Number,
})
export type GuideLineNote = typeof GuideLineNote.Type

const GuideGroupFields = {
  key: Schema.String,
  label: Schema.String,
  summary: Schema.optional(Schema.String),
  category: GuideCategory,
  critical: Schema.optional(Schema.Boolean),
  filePaths: Schema.Array(Schema.String),
  fileNotes: Schema.optional(Schema.Array(GuideFileNote)),
  lineNotes: Schema.optional(Schema.Array(GuideLineNote)),
}

export const GuideGroup = Schema.Struct({
  ...GuideGroupFields,
  children: Schema.optional(Schema.Array(Schema.Struct(GuideGroupFields))),
})
export type GuideGroup = typeof GuideGroup.Type

export const PullRequestGuide = Schema.Struct({
  head: Schema.String,
  model: Schema.String,
  generatedAt: Timestamp,
  summary: Schema.String,
  groups: Schema.Array(GuideGroup),
})
export type PullRequestGuide = typeof PullRequestGuide.Type

export const PullRequestGuideJob = Schema.Union([
  Schema.Struct({ status: Schema.Literal("running"), head: Schema.String }),
  Schema.Struct({ status: Schema.Literal("failed"), head: Schema.String, message: Schema.String }),
])
export type PullRequestGuideJob = typeof PullRequestGuideJob.Type

export const PullRequestGuideState = Schema.Struct({
  guide: Schema.NullOr(PullRequestGuide),
  job: Schema.NullOr(PullRequestGuideJob),
})
export type PullRequestGuideState = typeof PullRequestGuideState.Type

export const MergeMethod = Schema.Literals(["squash", "merge", "rebase"])
export type MergeMethod = typeof MergeMethod.Type

export const CheckoutTarget = Schema.Union([
  Schema.TaggedStruct("branch", { ref: Schema.String }),
  Schema.TaggedStruct("pullRequest", { selector: PullRequestSelector }),
])
export type CheckoutTarget = typeof CheckoutTarget.Type

export const toCheckoutTarget = (ref: string): CheckoutTarget => {
  const selector = parsePullRequestSelector(ref)
  return selector === undefined ? { _tag: "branch", ref: ref.trim() } : { _tag: "pullRequest", selector }
}

export const checkoutRef = (target: CheckoutTarget) => (target._tag === "branch" ? target.ref : target.selector)

export const WorkspaceChoice = Schema.Struct({
  mode: Schema.Literals(["local", "worktree"]),
  target: CheckoutTarget,
})
export type WorkspaceChoice = typeof WorkspaceChoice.Type

export const OpenPullRequest = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  headRefName: Schema.String,
  author: Schema.String,
  isDraft: Schema.Boolean,
})
export type OpenPullRequest = typeof OpenPullRequest.Type

export const PullRequestListItem = Schema.Struct({
  url: Schema.String,
  number: Schema.Int,
  title: Schema.String,
  status: PullRequestStatus,
  checks: Schema.NullOr(ChecksStatus),
  review: Schema.NullOr(ReviewStatus),
  author: Schema.String,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  updatedAt: Schema.String,
  viewerIsAuthor: Schema.Boolean,
  viewerReviewRequested: Schema.Boolean,
})
export type PullRequestListItem = typeof PullRequestListItem.Type

export const RepositoryPullRequests = Schema.Struct({
  repository: Schema.String,
  folder: Schema.NullOr(Schema.String),
  host: Schema.Literals(["github", "gitlab"]),
  pullRequests: Schema.Array(PullRequestListItem),
})
export type RepositoryPullRequests = typeof RepositoryPullRequests.Type

export const PullRequestCommit = Schema.Struct({
  oid: Schema.String,
  headline: Schema.String,
  author: Schema.String,
  committedAt: Schema.String,
  url: Schema.String,
})
export type PullRequestCommit = typeof PullRequestCommit.Type

export const PullRequestTimeline = Schema.Struct({ commits: Schema.Array(PullRequestCommit) })
export type PullRequestTimeline = typeof PullRequestTimeline.Type

export const PullRequestMatch = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  status: PullRequestStatus,
  author: Schema.String,
})
export type PullRequestMatch = typeof PullRequestMatch.Type

export const ThreadStatus = Schema.Literals([
  "draft",
  "idle",
  "running",
  "awaiting_approval",
  "interrupted",
  "limited",
  "archived",
])
export type ThreadStatus = typeof ThreadStatus.Type

export const isThreadBusy = (status: ThreadStatus) => status === "running" || status === "awaiting_approval"

export const isThreadPutAway = (thread: {
  readonly status: ThreadStatus
  readonly settledAt?: string | null | undefined
}) => thread.status === "archived" || (thread.settledAt ?? null) !== null

export const AccessMode = Schema.Literals(["supervised", "auto", "full"])
export type AccessMode = typeof AccessMode.Type

export const isWiderAccess = (mode: AccessMode, than: AccessMode) =>
  AccessMode.literals.indexOf(mode) > AccessMode.literals.indexOf(than)

export const narrowerAccess = (a: AccessMode, b: AccessMode) =>
  AccessMode.literals.indexOf(a) < AccessMode.literals.indexOf(b) ? a : b

export const ToolCallStatus = Schema.Literals(["running", "done", "error"])
export type ToolCallStatus = typeof ToolCallStatus.Type

export const PickedElement = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(2048)),
  selector: Schema.String.check(Schema.isMaxLength(1000)),
  html: Schema.String.check(Schema.isMaxLength(4000)),
  text: Schema.String.check(Schema.isMaxLength(500)),
  components: Schema.Array(Schema.String.check(Schema.isMaxLength(200))).check(Schema.isMaxLength(5)),
})
export type PickedElement = typeof PickedElement.Type

export const Attachment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  path: Schema.String,
  mime: Schema.String,
  kind: Schema.Literals(["image", "file"]),
  bytes: Schema.Number,
  element: Schema.optional(PickedElement),
  deviceElement: Schema.optional(PickedDeviceElement),
})
export type Attachment = typeof Attachment.Type

export const QueuedMessage = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  attachments: Schema.Array(Attachment),
  steer: Schema.optionalKey(Schema.Literal(true)),
})
export type QueuedMessage = typeof QueuedMessage.Type

export const ScheduledMessage = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  attachments: Schema.Array(Attachment),
  workspace: Schema.optionalKey(WorkspaceChoice),
  sendAt: Timestamp,
  failure: Schema.optionalKey(Schema.String),
  by: Schema.optionalKey(Schema.String),
})
export type ScheduledMessage = typeof ScheduledMessage.Type

export const StopReason = Schema.Literals(["finished", "failed", "limited", "interrupted", "stopped", "waiting"])
export type StopReason = typeof StopReason.Type

export const LastStop = Schema.Struct({
  seq: Schema.Int,
  reason: Schema.NullOr(StopReason),
  askedBy: Schema.NullOr(Schema.String),
  askedAt: Schema.optional(Schema.Int),
  failures: Schema.optional(Schema.Int),
})
export type LastStop = typeof LastStop.Type

export const Thread = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  worktreeId: Schema.NullOr(Schema.String),
  title: Schema.String,
  provider: ProviderId,
  model: Schema.String,
  effort: Schema.NullOr(Schema.String),
  fastMode: Schema.Boolean,
  accessMode: AccessMode,
  accountId: Schema.NullOr(Schema.String),
  providerSessionId: Schema.NullOr(Schema.String),
  forkedFrom: Schema.NullOr(ForkPoint).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  sideOf: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  parentId: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  raceId: Schema.optional(Schema.NullOr(Schema.String)),
  status: ThreadStatus,
  usageLimit: Schema.NullOr(UsageLimit),
  sortIndex: Schema.Number,
  pinnedAt: Schema.NullOr(Timestamp),
  snoozedUntil: Schema.NullOr(Timestamp).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  settledAt: Schema.NullOr(Timestamp).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  turnEndedAt: Schema.NullOr(Timestamp).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  lastStop: Schema.optional(Schema.NullOr(LastStop)),
  queue: Schema.Array(QueuedMessage),
  scheduled: Schema.Array(ScheduledMessage).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  ownerProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  projectBrief: Schema.optional(Schema.NullOr(ProjectBrief)),
  createdBy: Schema.String,
  createdAt: Timestamp,
  updatedAt: Timestamp,
})
export type Thread = typeof Thread.Type

export const ThreadReset = Schema.Struct({ thread: Thread, archived: Schema.NullOr(Thread) })
export type ThreadReset = typeof ThreadReset.Type

export const MessagePart = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("text"),
    text: Schema.String,
    lowMemory: Schema.optionalKey(Schema.Struct({ availableBytes: Schema.Number })),
  }),
  Schema.Struct({ type: Schema.Literal("reasoning"), text: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("tool_call"),
    callId: Schema.String,
    name: Schema.String,
    input: Schema.Unknown,
    output: Schema.optional(Schema.Unknown),
    fullOutputBytes: Schema.optional(Schema.Number),
    status: ToolCallStatus,
    denied: Schema.optionalKey(Schema.Literal(true)),
    startedAt: Schema.optional(Timestamp),
    parentCallId: Schema.optional(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("file_change"), path: Schema.String, diff: Schema.String }),
  Schema.Struct({ type: Schema.Literal("attachment"), attachment: Attachment }),
  Schema.Struct({ type: Schema.Literal("questions"), text: Schema.String, questions: Schema.Array(Question) }),
  Schema.Struct({ type: Schema.Literal("compaction"), compaction: Compaction }),
  Schema.Struct({ type: Schema.Literal("agent_switch"), from: ProviderId, to: ProviderId }),
  Schema.Struct({
    type: Schema.Literal("signed_out"),
    message: Schema.String,
    loginCommand: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("session_import"),
    provider: AccountProviderId,
    history: Schema.Literals(["replayed", "unavailable"]),
  }),
])
export type MessagePart = typeof MessagePart.Type

// FIXME: Claude Code named its sub-agent tool Task before it became Agent
export const spawnsSubagent = (call: { readonly name: string }) =>
  call.name === "Agent" || call.name === "Task" || isRunAgentTool(call.name)

export const publishesArtifact = (call: { readonly name: string; readonly status: ToolCallStatus }) =>
  isPublishArtifactTool(call.name) && call.status !== "error"

export const sharesFile = (call: { readonly name: string; readonly status: ToolCallStatus }) =>
  isShareFileTool(call.name) && call.status === "done"

export const createsThread = (call: { readonly name: string; readonly status: ToolCallStatus }) =>
  isCreateThreadTool(call.name) && call.status !== "error"

export const handsOverVm = (call: { readonly name: string; readonly status: ToolCallStatus }) =>
  isVmHandOverTool(call.name) && call.status !== "error"

export const savesRoutine = (call: { readonly name: string; readonly status: ToolCallStatus }) =>
  isSaveRoutineTool(call.name) && call.status !== "error"

export const rewritesInstructions = (call: {
  readonly name: string
  readonly status: ToolCallStatus
  readonly input: unknown
}) => {
  const path = toolArgument(call.input, "path")
  return (
    isWriteProjectNoteTool(call.name) &&
    call.status === "done" &&
    typeof path === "string" &&
    path.trim() === INSTRUCTIONS_FILE
  )
}

export const rendersAsCard = (call: {
  readonly name: string
  readonly status: ToolCallStatus
  readonly input: unknown
}) =>
  publishesArtifact(call) ||
  sharesFile(call) ||
  createsThread(call) ||
  rewritesInstructions(call) ||
  handsOverVm(call) ||
  savesRoutine(call) ||
  sendsToProject(call)

const MessageRole = Schema.Literals(["user", "assistant"])
type MessageRole = typeof MessageRole.Type

export const Message = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  role: MessageRole,
  parts: Schema.Array(MessagePart),
  createdAt: Timestamp,
  completedAt: Schema.NullOr(Timestamp),
  usage: Schema.NullOr(TokenUsage),
  forkPoint: Schema.NullOr(ForkPoint).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  hasCheckpoint: Schema.optional(Schema.Boolean),
})
export type Message = typeof Message.Type

export const RewoundTurn = Schema.Struct({
  thread: Thread,
  restoredPrompt: Schema.String,
  restoredFiles: Schema.Array(Schema.String),
  removedMessageIds: Schema.Array(Schema.String),
})
export type RewoundTurn = typeof RewoundTurn.Type

export const RaceContender = Schema.Struct({
  provider: ProviderId,
  model: Schema.String,
  effort: Schema.optional(Schema.NullOr(Schema.String)),
  fastMode: Schema.optional(Schema.Boolean),
  accountId: Schema.optional(Schema.NullOr(Schema.String)),
})
export type RaceContender = typeof RaceContender.Type

export const RaceWinnerResult = Schema.Struct({
  winner: Thread,
  archived: Schema.Array(Thread),
})
export type RaceWinnerResult = typeof RaceWinnerResult.Type

export const Locale = Schema.Literals(["en", "zh-TW", "zh-CN", "ja"])
export type Locale = typeof Locale.Type

export const ThemeId = Schema.Literals([
  "system",
  "light",
  "default",
  "catppuccin-mocha",
  "catppuccin-latte",
  "tokyo-night",
  "rose-pine",
  "gruvbox-dark",
  "github-dark",
  "github-light",
  "one-dark-pro",
  "dracula",
  "material-theme",
  "pinky",
  "hina-light",
  "hina-dark",
])
export type ThemeId = typeof ThemeId.Type

export const Appearance = Schema.Struct({
  theme: ThemeId,
  fontSize: Schema.Int.check(Schema.isBetween({ minimum: 12, maximum: 20 })),
  uiFont: Schema.NullOr(Schema.String),
  monoFont: Schema.NullOr(Schema.String),
  contrast: Schema.Int.check(Schema.isBetween({ minimum: -100, maximum: 100 })),
})
export type Appearance = typeof Appearance.Type

export const ThreadAlert = Schema.Literals(["completed", "needsInput", "failed"])
export type ThreadAlert = typeof ThreadAlert.Type

export const NotificationSettings = Schema.Struct({
  completed: Schema.Boolean,
  needsInput: Schema.Boolean,
  failed: Schema.Boolean,
  sound: Schema.Boolean,
  dockBounce: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  mutedUntil: Schema.NullOr(Timestamp).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
})
export type NotificationSettings = typeof NotificationSettings.Type

export const TrayThreadStatus = Schema.Literals(["attention", "working"])
export type TrayThreadStatus = typeof TrayThreadStatus.Type

export const TrayThreadItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  project: Schema.String,
  status: TrayThreadStatus,
  detail: Schema.NullOr(Schema.String),
  icon: Schema.optional(Schema.String),
})
export type TrayThreadItem = typeof TrayThreadItem.Type

export const NativeNotification = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  title: Schema.String,
  subtitle: Schema.NullOr(Schema.String),
  body: Schema.String,
  kind: ThreadAlert,
  sound: Schema.Boolean,
  bounce: Schema.Boolean,
  replyPlaceholder: Schema.NullOr(Schema.String),
  questionId: Schema.NullOr(Schema.String),
  actions: Schema.Array(Schema.String),
})
export type NativeNotification = typeof NativeNotification.Type

export const NotificationPermission = Schema.Literals(["granted", "denied", "notDetermined", "unknown"])
export type NotificationPermission = typeof NotificationPermission.Type

export const PermissionRequestOutcome = Schema.Literals(["shown", "refused", "noAnswer"])
export type PermissionRequestOutcome = typeof PermissionRequestOutcome.Type

export const DAYS_RANGE = { minimum: 1, maximum: 365 } as const
const Days = Schema.NullOr(Schema.Int.check(Schema.isBetween(DAYS_RANGE)))

export const ArchiveSettings = Schema.Struct({
  whenMerged: Schema.Boolean,
  removeWorktree: Schema.Boolean,
  settleAfterIdleDays: Days.pipe(Schema.withDecodingDefaultKey(Effect.succeed(7))),
  archiveAfterSettledDays: Days.pipe(Schema.withDecodingDefaultKey(Effect.succeed(14))),
})
export type ArchiveSettings = typeof ArchiveSettings.Type

export const VmProvider = Schema.Literals(["sbx", "boat"])
export type VmProvider = typeof VmProvider.Type
export const vmProviderBeforeTheChoice: VmProvider = "sbx"

export const BoatVmSize = Schema.Literals(["small", "default", "large", "xlarge"])
export type BoatVmSize = typeof BoatVmSize.Type

export const BOAT_AUTO_STOP_RANGE = { minimum: 1, maximum: 720 } as const
const BoatAutoStopHours = Schema.Number.check(Schema.isBetween(BOAT_AUTO_STOP_RANGE))

export const BoatMachineCreate = Schema.Struct({
  name: Schema.String,
  type: BoatVmSize,
  from: Schema.String,
  environment: Schema.String,
  autoStopHours: Schema.NullOr(BoatAutoStopHours),
  noEnv: Schema.Boolean,
  snapshots: Schema.Boolean,
  monitoring: Schema.Boolean,
  setupScript: Schema.String,
})
export type BoatMachineCreate = typeof BoatMachineCreate.Type

export const BOAT_SHARE_CODE_PREFIX = "bsh_"

export const STOP_AFTER_IDLE_RANGE = { minimum: 5, maximum: 240 } as const

export const MAX_RUNNING_RANGE = { minimum: 1, maximum: 300 } as const

export const RunsOn = Schema.Literals(["here", "cloud"])
export type RunsOn = typeof RunsOn.Type

export const ThreadPlacement = Schema.Literals(["local", "cloud", "auto"])
export type ThreadPlacement = typeof ThreadPlacement.Type

export const SandboxSettings = Schema.Struct({
  snapshot: Schema.NullOr(Schema.String),
  size: BoatVmSize,
  environment: Schema.NullOr(Schema.String),
  autoStopHours: BoatAutoStopHours,
  stopAfterIdleMinutes: Schema.Int.check(Schema.isBetween(STOP_AFTER_IDLE_RANGE)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(10)),
  ),
  placement: ThreadPlacement.pipe(Schema.withDecodingDefaultKey(Effect.succeed("local" as const))),
  maxRunning: Schema.Int.check(Schema.isBetween(MAX_RUNNING_RANGE)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(10)),
  ),
  sendGitHubLogin: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
})
export type SandboxSettings = typeof SandboxSettings.Type

const defaultSandboxSettings: SandboxSettings = {
  snapshot: null,
  size: "small",
  environment: null,
  autoStopHours: 8,
  stopAfterIdleMinutes: 10,
  placement: "local",
  maxRunning: 10,
  sendGitHubLogin: false,
}

export const SandboxProvider = Schema.Literals(["boat", "instabox"])
export type SandboxProvider = typeof SandboxProvider.Type

export const SandboxUse = Schema.Literals(["machine", "thread", "oneShot"])
export type SandboxUse = typeof SandboxUse.Type

export const SandboxState = Schema.Literals(["starting", "running", "paused", "stopping", "stopped", "failed"])
export type SandboxState = typeof SandboxState.Type

export const SandboxAction = Schema.Literals(["start", "stop", "delete"])
export type SandboxAction = typeof SandboxAction.Type

export const SandboxRef = Schema.Struct({ provider: SandboxProvider, id: Schema.String })
export type SandboxRef = typeof SandboxRef.Type

export const SandboxSnapshotSave = Schema.Struct({
  sandbox: SandboxRef,
  name: Schema.String.check(Schema.isNonEmpty()),
})
export type SandboxSnapshotSave = typeof SandboxSnapshotSave.Type

export const SandboxKept = Schema.Union([
  Schema.Struct({
    reason: Schema.Literal("work"),
    uncommitted: Schema.Number,
    stashes: Schema.Number,
    unpushed: Schema.Number,
  }),
  Schema.Struct({ reason: Schema.Literal("failed"), message: Schema.String }),
])
export type SandboxKept = typeof SandboxKept.Type

export const Sandbox = Schema.Struct({
  ...SandboxRef.fields,
  name: Schema.String,
  state: SandboxState,
  cpus: Schema.NullOr(Schema.Number),
  memoryMiB: Schema.NullOr(Schema.Number),
  use: Schema.NullOr(SandboxUse),
  environmentId: Schema.NullOr(Schema.String),
  kept: Schema.NullOr(SandboxKept),
})
export type Sandbox = typeof Sandbox.Type

export const SandboxAccount = Schema.Union([
  Schema.Struct({ provider: SandboxProvider, status: Schema.Literal("notConfigured") }),
  Schema.Struct({ provider: SandboxProvider, status: Schema.Literal("failed"), message: Schema.String }),
  Schema.Struct({ provider: SandboxProvider, status: Schema.Literal("ready"), sandboxes: Schema.Array(Sandbox) }),
])
export type SandboxAccount = typeof SandboxAccount.Type

export const InstaboxSource = Schema.Union([
  Schema.Struct({ template: Schema.String }),
  Schema.Struct({ snapshot: Schema.String }),
])
export type InstaboxSource = typeof InstaboxSource.Type

export const InstaboxMachineCreate = Schema.Struct({
  name: Schema.String,
  from: InstaboxSource,
  secrets: Schema.Boolean,
  setupScript: Schema.String,
})
export type InstaboxMachineCreate = typeof InstaboxMachineCreate.Type

export const SandboxCreate = Schema.Union([
  Schema.Struct({ provider: Schema.Literal("boat"), ...BoatMachineCreate.fields }),
  Schema.Struct({ provider: Schema.Literal("instabox"), ...InstaboxMachineCreate.fields }),
])
export type SandboxCreate = typeof SandboxCreate.Type

export const SandboxMachineConnect = Schema.Union([
  Schema.Struct({ sandbox: SandboxRef }),
  Schema.Struct({ create: SandboxCreate }),
])
export type SandboxMachineConnect = typeof SandboxMachineConnect.Type

export const SandboxThreadCreate = Schema.Union([
  Schema.Struct({ provider: Schema.Literal("boat"), ...BoatMachineCreate.fields, autoStopHours: BoatAutoStopHours }),
  Schema.Struct({ provider: Schema.Literal("instabox"), ...InstaboxMachineCreate.fields }),
])
export type SandboxThreadCreate = typeof SandboxThreadCreate.Type

export const SandboxThread = Schema.Struct({
  use: Schema.Literals(["thread", "oneShot"]),
  repository: Schema.String,
  projectName: Schema.String,
  setupScript: Schema.NullOr(Schema.String),
  create: SandboxThreadCreate,
})
export type SandboxThread = typeof SandboxThread.Type

export const SandboxCreateOptions = Schema.Union([
  Schema.Struct({ provider: SandboxProvider, configured: Schema.Literal(false) }),
  Schema.Struct({
    provider: Schema.Literal("boat"),
    configured: Schema.Literal(true),
    environments: Schema.Array(Schema.Struct({ name: Schema.String, isDefault: Schema.Boolean })),
    snapshots: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    provider: Schema.Literal("instabox"),
    configured: Schema.Literal(true),
    templates: Schema.Array(
      Schema.Struct({ id: Schema.String, description: Schema.String, isDefault: Schema.Boolean }),
    ),
    snapshots: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  }),
])
export type SandboxCreateOptions = typeof SandboxCreateOptions.Type

export const ExperimentalSettings = Schema.Struct({
  tinyVm: Schema.Boolean,
  tinyVmProvider: VmProvider.pipe(Schema.withDecodingDefaultKey(Effect.succeed(vmProviderBeforeTheChoice))),
  tinyVmBoatSize: BoatVmSize.pipe(Schema.withDecodingDefaultKey(Effect.succeed("default" as const))),
  tinyVmBoatSnapshot: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  tinyVmTemplate: Schema.String,
  tinyVmProfile: Schema.Boolean,
  tinyVmEnv: Schema.Record(Schema.String, Schema.String),
  tinyVmSetupScript: Schema.String,
  devices: Schema.Boolean,
  devicesOn: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  messageUi: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
})
export type ExperimentalSettings = typeof ExperimentalSettings.Type

export const OpenerId = Schema.Literals([
  "vscode",
  "cursor",
  "windsurf",
  "zed",
  "sublime",
  "xcode",
  "terminal",
  "iterm",
  "ghostty",
  "warp",
])
export type OpenerId = typeof OpenerId.Type

export const Opener = Schema.Struct({
  id: OpenerId,
  name: Schema.String,
  opensFiles: Schema.Boolean,
  opensRemote: Schema.Boolean,
  icon: Schema.NullOr(Schema.String),
})
export type Opener = typeof Opener.Type

export const OpenTarget = Schema.Struct({
  path: Schema.String,
  kind: Schema.Literals(["folder", "file"]),
  environmentId: Schema.NullOr(Schema.String),
})
export type OpenTarget = typeof OpenTarget.Type

export const SidebarGroup = Schema.Struct({ id: Schema.String, name: Schema.String, collapsed: Schema.Boolean })
export type SidebarGroup = typeof SidebarGroup.Type

export const SidebarGroups = Schema.Struct({
  groups: Schema.Array(SidebarGroup),
  groupOf: Schema.Record(Schema.String, Schema.String),
})
export type SidebarGroups = typeof SidebarGroups.Type

export type SettingsPatch<A> = {
  readonly [K in keyof A]?: A[K] extends ReadonlyArray<unknown> ? A[K] : A[K] extends object ? Partial<A[K]> : A[K]
}

export const applySettingsPatch = <A extends object>(current: A, patch: SettingsPatch<A>): A => {
  const merged = Object.entries(patch).map(([key, value]) => {
    const group: unknown = current[key as keyof A]
    const isGroup = Predicate.isObject(group) && !Array.isArray(group) && Predicate.isObject(value)
    return [key, isGroup ? { ...group, ...value } : value]
  })
  return { ...current, ...Object.fromEntries(merged.filter(([, value]) => value !== undefined)) }
}

export const ClientSettings = Schema.Struct({
  locale: Locale,
  openWith: Schema.NullOr(OpenerId),
  keybindings: Schema.Record(Schema.String, Schema.String),
  appearance: Appearance,
  notifications: NotificationSettings,
  sidebarGroups: SidebarGroups,
  menuBarIcon: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  quitGuard: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
})
export type ClientSettings = typeof ClientSettings.Type

export const defaultClientSettings: ClientSettings = {
  locale: "en",
  openWith: null,
  keybindings: {},
  appearance: { theme: "system", fontSize: 16, uiFont: null, monoFont: null, contrast: 0 },
  notifications: { completed: true, needsInput: true, failed: true, sound: true, dockBounce: true, mutedUntil: null },
  sidebarGroups: { groups: [], groupOf: {} },
  menuBarIcon: true,
  quitGuard: true,
}

// FIXME: Claude Code ignores an auto-compact window outside this range
export const AUTO_COMPACT_RANGE = { minimum: 100_000, maximum: 1_000_000 } as const
const AutoCompactTokens = Schema.Int.check(Schema.isBetween(AUTO_COMPACT_RANGE))

export const PRIVATE_NETWORKS = "private"

export const BindHost = Schema.String.check(Schema.isPattern(/^(?!(?:0\.0\.0\.0|::|::0|\[::\])$)\S+$/))

const ListenPort = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))

export const perProvider = <S extends Schema.Top>(value: S, fallback: S["Encoded"]) => {
  const field = value.pipe(Schema.withDecodingDefaultKey(Effect.succeed(fallback)))
  return Schema.Struct({
    claude: field,
    codex: field,
    muse: field,
    opencode: field,
    magpie: field,
    pi: field,
    antigravity: field,
    sakana: field,
    grok: field,
  })
}

const eachProvider = <A>(value: A): Record<ProviderId, A> => ({
  claude: value,
  codex: value,
  muse: value,
  opencode: value,
  magpie: value,
  pi: value,
  antigravity: value,
  sakana: value,
  grok: value,
})

export const DEFAULT_BRANCH_NAMING_INSTRUCTIONS = "Start with hinacode/."

export const RELAY_AUTHORITY = /[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?/i

const WHOLE_RELAY_AUTHORITY = new RegExp(`^${RELAY_AUTHORITY.source}$`, "i")

export const isSelfHostedRelayUrl = (text: string) => {
  const url = URL.parse(text)
  return url !== null && url.protocol === "https:" && url.origin === text && WHOLE_RELAY_AUTHORITY.test(url.host)
}

export const SelfHostedRelayUrl = Schema.String.check(
  Schema.makeFilter((text) => isSelfHostedRelayUrl(text) || "an https:// relay with a dotted host name"),
)

export const Settings = Schema.Struct({
  defaultProvider: ProviderId,
  providerEnabled: perProvider(Schema.Boolean, true),
  defaultModel: perProvider(Schema.NullOr(Schema.String), null),
  defaultEffort: perProvider(Schema.NullOr(Schema.String), null),
  defaultFastMode: perProvider(Schema.Boolean, false),
  defaultWorkspaceMode: WorkspaceChoice.fields.mode,
  modelPresets: perProvider(Schema.Array(Schema.String), []),
  defaultAccount: perProvider(Schema.NullOr(Schema.String), null),
  defaultAccountName: perProvider(Schema.NullOr(AgentProfileName), null).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(eachProvider(null))),
  ),
  autoCompactTokens: perProvider(Schema.NullOr(AutoCompactTokens), null).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(eachProvider(null))),
  ),
  providerBinary: perProvider(Schema.NullOr(AgentBinary), null).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(eachProvider(null))),
  ),
  routines: Schema.Struct({ bindHost: BindHost, port: ListenPort }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({ bindHost: "127.0.0.1", port: 48080 })),
  ),
  remote: Schema.Struct({ enabled: Schema.Boolean, bindHost: BindHost, port: ListenPort }),
  selfHostedRelay: Schema.NullOr(SelfHostedRelayUrl),
  textGenerationModel: Schema.String,
  branchNamingInstructions: Schema.String.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_BRANCH_NAMING_INSTRUCTIONS)),
  ),
  pullRequestGuide: Schema.Struct({
    enabled: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    model: Schema.String,
    effort: Schema.String,
  }),
  defaultAccessMode: AccessMode,
  archive: ArchiveSettings,
  experimental: ExperimentalSettings,
  sandboxes: SandboxSettings.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultSandboxSettings))),
  worktreeRoot: Schema.NullOr(Schema.String.check(Schema.isPattern(/^\//))),
  actions: Schema.Array(ProjectAction).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  magpieEndpoint: Schema.NullOr(Schema.String.check(Schema.isPattern(/^https?:\/\/\S+$/))).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
})
export type Settings = typeof Settings.Type

export type InstalledProviders = Readonly<Record<ProviderId, boolean>>

export const enabledProviders = (settings: Pick<Settings, "providerEnabled">, installed?: InstalledProviders) =>
  ProviderId.literals.filter((provider) => settings.providerEnabled[provider] && installed?.[provider] !== false)

export const startingProvider = (
  settings: Pick<Settings, "defaultProvider" | "providerEnabled">,
  installed?: InstalledProviders,
) => {
  const enabled = enabledProviders(settings, installed)
  return enabled.includes(settings.defaultProvider)
    ? settings.defaultProvider
    : (enabled[0] ?? settings.defaultProvider)
}

export const defaultSettings: Settings = {
  defaultProvider: "claude",
  providerEnabled: eachProvider(true),
  defaultModel: eachProvider(null),
  defaultEffort: eachProvider(null),
  defaultFastMode: eachProvider(false),
  defaultWorkspaceMode: "local",
  modelPresets: eachProvider([]),
  defaultAccount: eachProvider(null),
  defaultAccountName: eachProvider(null),
  autoCompactTokens: eachProvider(null),
  providerBinary: eachProvider(null),
  routines: { bindHost: "127.0.0.1", port: 48080 },
  remote: { enabled: false, bindHost: PRIVATE_NETWORKS, port: 48081 },
  textGenerationModel: "claude-sonnet-5-5",
  branchNamingInstructions: DEFAULT_BRANCH_NAMING_INSTRUCTIONS,
  pullRequestGuide: { enabled: false, model: "claude-sonnet-5-5", effort: "high" },
  defaultAccessMode: "full",
  archive: { whenMerged: true, removeWorktree: true, settleAfterIdleDays: 7, archiveAfterSettledDays: 14 },
  experimental: {
    tinyVm: false,
    tinyVmProvider: "boat",
    tinyVmBoatSize: "default",
    tinyVmBoatSnapshot: null,
    tinyVmTemplate: "default",
    tinyVmProfile: false,
    devices: false,
    messageUi: false,
    devicesOn: null,
    tinyVmEnv: {},
    tinyVmSetupScript: "",
  },
  sandboxes: defaultSandboxSettings,
  worktreeRoot: null,
  selfHostedRelay: null,
  actions: [],
  magpieEndpoint: null,
}

export const Machine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  projectIds: Schema.Array(Schema.String),
})
export type Machine = typeof Machine.Type

export const MachineName = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(80))

export const Environment = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  host: Schema.String,
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  relay: Schema.NullOr(Schema.String),
  source: EntrySource,
  createdAt: Timestamp,
})
export type Environment = typeof Environment.Type

export const RelayAccountStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("signedOut") }),
  Schema.Struct({
    state: Schema.Literal("signedIn"),
    serviceUrl: Schema.String,
    environmentId: Schema.String,
    name: Schema.NullOr(Schema.String),
    email: Schema.NullOr(Schema.String),
    avatar: Schema.NullOr(Schema.String),
    machines: Schema.Int,
    syncedAt: Schema.NullOr(Timestamp),
    error: Schema.NullOr(Schema.String),
  }),
])
export type RelayAccountStatus = typeof RelayAccountStatus.Type

export const EnvironmentStatus = Schema.Literals([
  "connecting",
  "approval",
  "connected",
  "offline",
  "stopped",
  "starting",
  "unauthorized",
  "incompatible",
])
export type EnvironmentStatus = typeof EnvironmentStatus.Type

export const isSwitchedOff = (status: EnvironmentStatus) => status === "stopped" || status === "starting"

export const HostApproval = Schema.Struct({ code: Schema.String, accepted: Schema.Boolean })
export type HostApproval = typeof HostApproval.Type

export const HostRefusal = Schema.Literals(["refused", "removed", "reset", "predates"])
export type HostRefusal = typeof HostRefusal.Type

export const Environments = Schema.Struct({
  clouds: Schema.Array(
    Schema.Struct({
      ...Environment.fields,
      status: EnvironmentStatus,
      lastSeenAt: Schema.NullOr(Timestamp),
      protocol: Schema.optional(Schema.Int),
      approval: Schema.optional(HostApproval),
      refusal: Schema.optional(HostRefusal),
    }),
  ),
})
export type Environments = typeof Environments.Type

export const VmControl = Schema.Literals(["agent", "user"])
export type VmControl = typeof VmControl.Type

export const VmProfile = Schema.Literals(["off", "owner", "copy"])
export type VmProfile = typeof VmProfile.Type

export const ThreadVm = Schema.Union([
  Schema.Struct({ status: Schema.Literal("none") }),
  Schema.Struct({ status: Schema.Literal("starting") }),
  Schema.Struct({
    status: Schema.Literal("running"),
    provider: VmProvider,
    sandboxId: Schema.String,
    template: Schema.String,
    profile: VmProfile,
    control: Schema.Literal("agent"),
  }),
  Schema.Struct({
    status: Schema.Literal("running"),
    provider: VmProvider,
    sandboxId: Schema.String,
    template: Schema.String,
    profile: VmProfile,
    control: Schema.Literal("user"),
    agentWaiting: Schema.Boolean,
    request: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ status: Schema.Literal("failed"), message: Schema.String }),
])
export type ThreadVm = typeof ThreadVm.Type

export const VmScreenOffset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const VmScreenChunk = Schema.Union([
  Schema.Struct({ status: Schema.Literal("open"), data: Schema.Uint8ArrayFromBase64 }),
  Schema.Struct({ status: Schema.Literal("closed") }),
])
export type VmScreenChunk = typeof VmScreenChunk.Type

export const VmAudioEncoding = Schema.Literals(["opus", "pcm-s16le"])
export type VmAudioEncoding = typeof VmAudioEncoding.Type

export const VmAudioChunk = Schema.Struct({
  sequence: Schema.Int,
  data: Schema.String.check(Schema.isMaxLength(1024 * 1024)),
})
export type VmAudioChunk = typeof VmAudioChunk.Type

export const VmAudio = Schema.Struct({
  encoding: VmAudioEncoding,
  rate: Schema.Int,
  channels: Schema.Int,
  frameMs: Schema.Int,
  chunks: Schema.Array(VmAudioChunk),
})
export type VmAudio = typeof VmAudio.Type

export const VmTemplate = Schema.Struct({
  name: Schema.String,
  cpus: Schema.Number,
  memoryMiB: Schema.Number,
})
export type VmTemplate = typeof VmTemplate.Type

export const VmHostStatus = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("connected"),
    provider: VmProvider,
    url: Schema.String,
    sandboxes: Schema.Number,
    maxSandboxes: Schema.Number,
    templates: Schema.Array(VmTemplate),
    snapshots: Schema.NullOr(Schema.Array(Schema.String)).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  }),
  Schema.Struct({ status: Schema.Literal("notConfigured"), provider: VmProvider }),
  Schema.Struct({
    status: Schema.Literal("unreachable"),
    provider: VmProvider,
    url: Schema.String,
    message: Schema.String,
  }),
])
export type VmHostStatus = typeof VmHostStatus.Type

export const VmDesktopUrl = Schema.Struct({ url: Schema.String })
export type VmDesktopUrl = typeof VmDesktopUrl.Type

export const WatchEventKind = Schema.Literals([
  "checksFailed",
  "checksPassed",
  "reviewChanged",
  "conflicting",
  "mergedOrClosed",
  "commented",
])
export type WatchEventKind = typeof WatchEventKind.Type

export const allWatchEventKinds: ReadonlyArray<WatchEventKind> = WatchEventKind.literals

export const PullRequestWatchSnapshot = Schema.Struct({
  status: PullRequestStatus,
  checks: Schema.NullOr(ChecksStatus),
  review: Schema.NullOr(ReviewStatus),
  mergeable: Mergeable,
  head: Schema.String,
  failingChecks: Schema.Array(Schema.String),
  comments: Schema.NullOr(Schema.Array(Schema.String)).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
})
export type PullRequestWatchSnapshot = typeof PullRequestWatchSnapshot.Type

const ToldCheck = Schema.Struct({
  name: Schema.String,
  url: Schema.NullOr(Schema.String),
  over: Schema.optional(Schema.Boolean),
})

export const CiRounds = Schema.Struct({
  failed: Schema.Int,
  head: Schema.NullOr(Schema.String),
  told: Schema.Array(ToldCheck),
  askedRerun: Schema.optional(Schema.String),
})
export type CiRounds = typeof CiRounds.Type

export const PullRequestAlert = Schema.Struct({
  url: Schema.String,
  reason: Schema.Literals(["ciLimit", "capped", "unreadable"]),
  check: Schema.NullOr(Schema.String),
})
export type PullRequestAlert = typeof PullRequestAlert.Type

export const PullRequestWatch = Schema.Struct({
  generation: Schema.String,
  events: Schema.Array(WatchEventKind),
  snapshot: Schema.NullOr(PullRequestWatchSnapshot),
  wakes: Schema.Int,
  failures: Schema.Int,
  lastPolledAt: Schema.NullOr(Timestamp),
  lastWokeAt: Schema.NullOr(Timestamp),
  ci: Schema.optional(CiRounds),
})
export type PullRequestWatch = typeof PullRequestWatch.Type

export const PullRequestLink = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  url: Schema.String,
  createdAt: Timestamp,
  watch: Schema.NullOr(PullRequestWatch),
})
export type PullRequestLink = typeof PullRequestLink.Type

export const ThreadExport = Schema.Struct({
  thread: Thread,
  messages: Schema.Array(Message),
  pullRequests: Schema.Array(PullRequestLink),
  worktree: Schema.NullOr(Schema.Struct({ worktree: Worktree, head: Schema.NullOr(Schema.String) })),
  folders: Schema.Array(
    Schema.Struct({ kind: Schema.Literals(["attachments", "scratch", "artifact"]), path: Schema.String }),
  ),
})
export type ThreadExport = typeof ThreadExport.Type

export const PlacedDraft = Schema.Struct({
  thread: Thread,
  attachments: Schema.Array(Attachment),
  workspace: Schema.optional(WorkspaceChoice),
})
export type PlacedDraft = typeof PlacedDraft.Type

export const LinearIssue = Schema.Struct({
  id: Schema.String,
  identifier: Schema.String,
  title: Schema.String,
  url: Schema.String,
  state: Schema.Struct({ name: Schema.String, type: Schema.String }),
  priority: Schema.Number,
  updatedAt: Timestamp,
})
export type LinearIssue = typeof LinearIssue.Type
export const OpenPort = Schema.Struct({
  port: Schema.Number,
  pid: Schema.Number,
  command: Schema.String,
  cwd: Schema.NullOr(Schema.String),
})
export type OpenPort = typeof OpenPort.Type

export const TerminalSession = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  cwd: Schema.String,
  cols: Schema.Number,
  rows: Schema.Number,
  status: Schema.Literals(["running", "exited"]),
  exitCode: Schema.NullOr(Schema.Number),
  title: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  command: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  lastExitCode: Schema.NullOr(Schema.Number).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
})
export type TerminalSession = typeof TerminalSession.Type

export const TerminalOffset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const TerminalAttachment = Schema.Struct({
  session: TerminalSession,
  offset: TerminalOffset,
  data: Schema.String,
})
export type TerminalAttachment = typeof TerminalAttachment.Type

const everMatches = (cron: Cron.Cron) => {
  try {
    Cron.next(cron)
    return true
  } catch {
    return false
  }
}

export const isCronExpression = (cron: string, timezone: string) =>
  Result.match(Cron.parse(cron, timezone), { onFailure: () => false, onSuccess: everMatches })

export const RoutineSchedule = Schema.Struct({
  cron: Schema.String,
  timezone: Schema.String,
}).check(Schema.makeFilter(({ cron, timezone }) => isCronExpression(cron, timezone) || `Invalid schedule "${cron}"`))
export type RoutineSchedule = typeof RoutineSchedule.Type

export const RoutineWorkspace = Schema.Literals(["local", "worktree"])
export type RoutineWorkspace = typeof RoutineWorkspace.Type

const WebhookFilterValues = (maxLength: number) =>
  Schema.NonEmptyArray(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(maxLength))).check(
    Schema.isMaxLength(32),
  )

export const GitHubWebhookFilter = Schema.Struct({
  kind: Schema.Literal("github"),
  events: WebhookFilterValues(64),
  actions: Schema.optionalKey(WebhookFilterValues(64)),
  conclusions: Schema.optionalKey(WebhookFilterValues(64)),
  branches: Schema.optionalKey(WebhookFilterValues(255)),
  workflows: Schema.optionalKey(WebhookFilterValues(200)),
})
export type GitHubWebhookFilter = typeof GitHubWebhookFilter.Type

export const RoutineWebhookFilter = Schema.Union([GitHubWebhookFilter])
export type RoutineWebhookFilter = typeof RoutineWebhookFilter.Type

const GITHUB_CONCLUSION_EVENTS: ReadonlyArray<string> = ["workflow_run", "workflow_job", "check_run", "check_suite"]
export const hasGitHubConclusion = (event: string) => GITHUB_CONCLUSION_EVENTS.includes(event)

export const asksCheckSuiteForWorkflow = ({ events, workflows }: RoutineWebhookFilter) =>
  workflows !== undefined && events.includes("check_suite")

export const RoutineRunSource = Schema.Literals(["schedule", "webhook", "manual"])
export type RoutineRunSource = typeof RoutineRunSource.Type

export const RoutineRunStatus = Schema.Literals(["started", "skipped", "failed"])
export type RoutineRunStatus = typeof RoutineRunStatus.Type

export const RoutineRun = Schema.Struct({
  id: Schema.String,
  routineId: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  source: RoutineRunSource,
  status: RoutineRunStatus,
  error: Schema.NullOr(Schema.String),
  createdAt: Timestamp,
})
export type RoutineRun = typeof RoutineRun.Type

export const Routine = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  ownerProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  enabled: Schema.Boolean,
  prompt: Schema.String,
  provider: ProviderId,
  model: Schema.String,
  effort: Schema.NullOr(Schema.String),
  workspace: RoutineWorkspace,
  schedule: Schema.NullOr(RoutineSchedule),
  webhookFilter: Schema.NullOr(RoutineWebhookFilter).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  webhookNeedsSecret: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  nextRunAt: Schema.NullOr(Timestamp),
  lastRun: Schema.NullOr(RoutineRun),
  createdAt: Timestamp,
  updatedAt: Timestamp,
})
export type Routine = typeof Routine.Type

export const INSTRUCTIONS_FILE = "INSTRUCTIONS.md"
export const MEMORY_FILE = "MEMORY.md"
export const MEMORY_LINE_CAP = 200
export const memoryLineCount = (memory: string) => (memory.trim() === "" ? 0 : memory.trimEnd().split("\n").length)

const ROUTINE_AUTHOR = "routine:"
export const routineAuthor = (routineId: string) => `${ROUTINE_AUTHOR}${routineId}`
const THREAD_AUTHOR = "thread:"
export const threadAuthor = (threadId: string) => `${THREAD_AUTHOR}${threadId}`
export const authorThreadIdOf = ({ createdBy }: Pick<Thread, "createdBy">) =>
  createdBy.startsWith(THREAD_AUTHOR) ? createdBy.slice(THREAD_AUTHOR.length) : null

export const routineIdOf = ({ createdBy }: Pick<Thread, "createdBy">) =>
  createdBy.startsWith(ROUTINE_AUTHOR) ? createdBy.slice(ROUTINE_AUTHOR.length) : null

export const ThreadTodo = Schema.Struct({
  text: Schema.String,
  status: Schema.Literals(["pending", "in_progress", "completed", "cancelled"]),
})
export type ThreadTodo = typeof ThreadTodo.Type

export const NativeSessionId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
)

export const ExternalSession = Schema.Struct({
  provider: AccountProviderId,
  sessionId: NativeSessionId,
  accountId: Schema.NullOr(Schema.String),
  title: Schema.String,
  preview: Schema.String,
  branch: Schema.NullOr(Schema.String),
  updatedAt: Timestamp,
  threadId: Schema.NullOr(Schema.String),
})
export type ExternalSession = typeof ExternalSession.Type

export const ThreadSearchHit = Schema.Struct({
  threadId: Schema.String,
  threadTitle: Schema.String,
  projectId: Schema.String,
  messageId: Schema.String,
  snippet: Schema.String,
  at: Timestamp,
})
export type ThreadSearchHit = typeof ThreadSearchHit.Type

export const FileSearchHit = Schema.Struct({
  path: Schema.String,
  line: Schema.Number,
  column: Schema.Number,
  text: Schema.String,
})
export type FileSearchHit = typeof FileSearchHit.Type

export const RelayStatus = Schema.Union([
  Schema.Struct({ state: Schema.Literal("off") }),
  Schema.Struct({ state: Schema.Literal("linking"), url: Schema.String, userCode: Schema.String }),
  Schema.Struct({ state: Schema.Literals(["paused", "connected"]), hostname: Schema.String }),
  Schema.Struct({ state: Schema.Literal("connecting"), hostname: Schema.String, error: Schema.NullOr(Schema.String) }),
])
export type RelayStatus = typeof RelayStatus.Type

export const RemoteStatus = Schema.Struct({
  listening: Schema.Boolean,
  listenError: Schema.NullOr(Schema.String),
  connected: Schema.Int,
  relay: RelayStatus,
})
export type RemoteStatus = typeof RemoteStatus.Type

export const NetworkAddress = Schema.Struct({
  name: Schema.String,
  address: Schema.String,
})
export type NetworkAddress = typeof NetworkAddress.Type

export const SshAccess = Schema.Struct({ user: Schema.String, tailscaleAddress: Schema.NullOr(Schema.String) })
export type SshAccess = typeof SshAccess.Type

export const ResourceSample = Schema.Struct({
  at: Schema.Number,
  cpu: Schema.Number,
  memoryUsed: Schema.Number,
  load: Schema.NullOr(Schema.Number),
})
export type ResourceSample = typeof ResourceSample.Type

export const DiskUsage = Schema.Struct({
  path: Schema.String,
  used: Schema.Number,
  free: Schema.Number,
})
export type DiskUsage = typeof DiskUsage.Type

export const diskFullness = ({ used, free }: DiskUsage) => used / (used + free || 1)

export const MachineResources = Schema.Struct({
  cpuCount: Schema.Int,
  memoryTotal: Schema.Number,
  samples: Schema.Array(ResourceSample),
  disks: Schema.Array(DiskUsage),
})
export type MachineResources = typeof MachineResources.Type

export const RemotePairing = Schema.Struct({
  hosts: Schema.NonEmptyArray(Schema.String),
  port: Schema.Int,
  relay: Schema.NullOr(Schema.String),
  key: Schema.String,
  secret: Schema.String,
})
export type RemotePairing = typeof RemotePairing.Type

export const RemoteDevice = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  createdAt: Schema.Number,
  lastSeenAt: Schema.NullOr(Schema.Number),
  source: EntrySource,
  connected: Schema.Boolean,
})
export type RemoteDevice = typeof RemoteDevice.Type

export const RemoteDevices = Schema.Struct({ devices: Schema.Array(RemoteDevice), waiting: Schema.Int })
export type RemoteDevices = typeof RemoteDevices.Type

export const RemoteDevicesChange = Schema.Literals(["enrolled", "approved", "waiting", "removed", "reset"])
export type RemoteDevicesChange = typeof RemoteDevicesChange.Type

export const RemoteServiceProblem = Schema.Literals([
  "invalidUrl",
  "insecureUrl",
  "blockedAddress",
  "notMcp",
  "unreachable",
  "needsSignIn",
  "rejected",
  "denied",
  "timedOut",
  "untrusted",
  "unsupported",
  "signInFailed",
  "tooLarge",
  "secretInUrl",
  "browserNotOpened",
])
export type RemoteServiceProblem = typeof RemoteServiceProblem.Type

export const RemoteServiceTool = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: Schema.String,
  inputSchemaCut: Schema.Boolean,
  labels: Schema.String,
  digest: Schema.String,
  readOnly: Schema.Boolean,
  nowReadOnly: Schema.Boolean,
  alwaysAllowed: Schema.Boolean,
})
export type RemoteServiceTool = typeof RemoteServiceTool.Type

export const RemoteService = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  auth: Schema.Literals(["oauth", "none"]),
  status: Schema.Literals(["signedOut", "signingIn", "ready", "expired"]),
  problem: Schema.NullOr(RemoteServiceProblem),
  tools: Schema.Array(RemoteServiceTool),
})
export type RemoteService = typeof RemoteService.Type

export const AppConnection = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  createdAt: Timestamp,
  lastUsedAt: Schema.NullOr(Timestamp),
})
export type AppConnection = typeof AppConnection.Type

export const AppConnectionsStatus = Schema.Struct({
  url: Schema.NullOr(Schema.String),
  waitingUntil: Schema.NullOr(Timestamp),
  requests: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, redirectHost: Schema.String })),
  connections: Schema.Array(AppConnection),
})
export type AppConnectionsStatus = typeof AppConnectionsStatus.Type

export const MediaKind = Schema.Literals(["image", "video", "audio", "captions"])
export type MediaKind = typeof MediaKind.Type

export const MediaStatus = Schema.Literals(["ready", "missing", "blocked", "unsupported"])
export type MediaStatus = typeof MediaStatus.Type
