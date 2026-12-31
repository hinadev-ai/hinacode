import { toast } from "sonner"
import type { Locale } from "../../shared/domain.ts"
import type { PipelineActionError, PipelineRunStatus, PipelineStageValidationError } from "../../shared/pipeline.ts"
import { m } from "../paraglide/messages.js"
import { RpcError } from "./rpc.ts"

type MessageOptions = { readonly locale: Locale } | undefined

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const formatPipelineRunStatus = (status: PipelineRunStatus, options?: MessageOptions): string => {
  switch (status) {
    case "queued":
      return m.pipelines_status_queued({}, options)
    case "running":
      return m.pipelines_status_running({}, options)
    case "awaiting_decision":
      return m.pipelines_status_awaiting_decision({}, options)
    case "waiting_limit":
      return m.pipelines_status_waiting_limit({}, options)
    case "completed":
      return m.pipelines_status_completed({}, options)
    case "failed":
      return m.pipelines_status_failed({}, options)
    case "cancelled":
      return m.pipelines_status_cancelled({}, options)
  }
}

export function formatPipelineStageError(issue: PipelineStageValidationError, locale?: Locale): string {
  const options = locale === undefined ? undefined : { locale }
  switch (issue.code) {
    case "empty":
      return m.pipelines_stage_error_empty({}, options)
    case "too_many":
      return m.pipelines_stage_error_too_many({ max: String(issue.max) }, options)
    case "missing_id":
      return m.pipelines_stage_error_missing_id({}, options)
    case "duplicate_id":
      return m.pipelines_stage_error_duplicate_id({ id: issue.id }, options)
    case "missing_name":
      return m.pipelines_stage_error_missing_name({}, options)
    case "missing_objective":
      return m.pipelines_stage_error_missing_objective({ name: issue.name }, options)
    case "missing_command":
      return m.pipelines_stage_error_missing_command({ name: issue.name }, options)
    case "invalid_timeout":
      return m.pipelines_stage_error_invalid_timeout({ name: issue.name }, options)
    case "invalid_max_files":
      return m.pipelines_stage_error_invalid_max_files({ name: issue.name }, options)
    case "missing_prompt":
      return m.pipelines_stage_error_missing_prompt({ name: issue.name }, options)
  }
}

const parseStageValidationError = (raw: unknown): PipelineStageValidationError | null => {
  if (!isRecord(raw) || typeof raw.code !== "string") return null
  switch (raw.code) {
    case "empty":
    case "missing_id":
    case "missing_name":
      return { code: raw.code }
    case "too_many":
      return typeof raw.max === "number" ? { code: "too_many", max: raw.max } : null
    case "duplicate_id":
      return typeof raw.id === "string" ? { code: "duplicate_id", id: raw.id } : null
    case "missing_objective":
    case "missing_command":
    case "invalid_timeout":
    case "invalid_max_files":
    case "missing_prompt":
      return typeof raw.name === "string" ? { code: raw.code, name: raw.name } : null
    default:
      return null
  }
}

const isPipelineRunStatus = (value: unknown): value is PipelineRunStatus =>
  value === "queued" ||
  value === "running" ||
  value === "awaiting_decision" ||
  value === "waiting_limit" ||
  value === "completed" ||
  value === "failed" ||
  value === "cancelled"

const parsePipelineActionError = (detail: string): PipelineActionError | null => {
  if (!detail.startsWith("{")) return null
  try {
    const raw: unknown = JSON.parse(detail)
    if (!isRecord(raw) || typeof raw.code !== "string") return null
    switch (raw.code) {
      case "pipeline_limit_reached":
        return typeof raw.limit === "number" ? { code: "pipeline_limit_reached", limit: raw.limit } : null
      case "pipeline_name_required":
      case "not_awaiting_decision":
      case "revision_note_required":
      case "checkpoint_stale":
      case "resume_awaiting_decision":
        return { code: raw.code }
      case "invalid_stage": {
        const issue = parseStageValidationError(raw.issue)
        return issue === null ? null : { code: "invalid_stage", issue }
      }
      case "revision_limit_reached":
        return typeof raw.limit === "number" ? { code: "revision_limit_reached", limit: raw.limit } : null
      case "resume_invalid_status":
        return isPipelineRunStatus(raw.status) ? { code: "resume_invalid_status", status: raw.status } : null
      default:
        return null
    }
  } catch {
    return null
  }
}

export function formatPipelineActionError(error: PipelineActionError, locale?: Locale): string {
  const options = locale === undefined ? undefined : { locale }
  switch (error.code) {
    case "pipeline_limit_reached":
      return m.pipelines_error_limit_reached({ limit: String(error.limit) }, options)
    case "pipeline_name_required":
      return m.pipelines_error_name_required({}, options)
    case "invalid_stage":
      return formatPipelineStageError(error.issue, locale)
    case "not_awaiting_decision":
      return m.pipelines_error_not_awaiting_decision({}, options)
    case "revision_note_required":
      return m.pipelines_revision_required({}, options)
    case "revision_limit_reached":
      return m.pipelines_error_revision_limit_reached({ limit: String(error.limit) }, options)
    case "checkpoint_stale":
      return m.pipelines_error_checkpoint_stale({}, options)
    case "resume_awaiting_decision":
      return m.pipelines_error_resume_awaiting_decision({}, options)
    case "resume_invalid_status":
      return m.pipelines_error_resume_invalid_status(
        { status: formatPipelineRunStatus(error.status, options) },
        options,
      )
  }
}

const formatPipelineErrorDetail = (detail: string, options?: MessageOptions): string => {
  const parsed = parsePipelineActionError(detail)
  return parsed === null ? detail : formatPipelineActionError(parsed, options?.locale)
}

const byTag: Readonly<Record<string, (detail: string, options?: MessageOptions) => string>> = {
  NotFoundError: (_detail, options) => m.error_not_found({}, options),
  AccountInUseError: (_detail, options) => m.error_account_in_use({}, options),
  PersistenceError: (_detail, options) => m.error_persistence({}, options),
  ProjectPathTakenError: (_detail, options) => m.error_project_path_taken({}, options),
  BotNameInvalidError: (_detail, options) => m.error_bot_name_invalid({}, options),
  ProjectRootInvalidError: (_detail, options) => m.error_project_root_invalid({}, options),
  ProjectRootDeniedError: (_detail, options) => m.error_project_root_denied({}, options),
  ProjectInWslError: (_detail, options) => m.error_project_in_wsl({}, options),
  ProjectFolderNotEmptyError: (_detail, options) => m.error_project_folder_not_empty({}, options),
  PullRequestUrlInvalidError: (_detail, options) => m.error_pull_request_url_invalid({}, options),
  PullRequestDiffTooLargeError: (_detail, options) => m.error_pull_request_diff_too_large({}, options),
  GitHubRateLimitedError: (_detail, options) => m.error_github_rate_limited({}, options),
  GitHubApiError: (detail, options) => m.error_github_api({ detail }, options),
  LinearRequestError: (_detail, options) => m.error_linear_request({}, options),
  SchemaError: (_detail, options) => m.error_schema({}, options),
  AgentError: (detail, options) => m.error_agent({ detail }, options),
  CommandError: (detail, options) => m.error_command({ detail }, options),
  GitCommandError: (detail, options) => m.error_command({ detail }, options),
  PortsError: (detail, options) => m.error_ports({ detail }, options),
  TerminalError: (detail, options) => m.error_terminal({ detail }, options),
  ThreadBusyError: (_detail, options) => m.error_thread_busy({}, options),
  BotChatPendingError: (_detail, options) => m.error_bot_chat_pending({}, options),
  SharedFileGoneError: (_detail, options) => m.error_shared_file_gone({}, options),
  FsAccessError: (_detail, options) => m.error_fs_access({}, options),
  FolderMissingError: (_detail, options) => m.error_folder_missing({}, options),
  BranchTakenError: (_detail, options) => m.error_branch_taken({}, options),
  WorktreeUnreachableError: (_detail, options) => m.error_worktree_unreachable({}, options),
  WorktreesChangingError: (_detail, options) => m.error_worktrees_changing({}, options),
  EnvironmentUnauthorized: (_detail, options) => m.error_environment_unauthorized({}, options),
  NoWaitingDeviceError: (_detail, options) => m.error_no_waiting_device({}, options),
  EnvironmentVersionMismatch: (name, options) => m.error_environment_version_mismatch({ name }, options),
  NoSshRouteError: (name, options) => m.error_no_ssh_route({ name }, options),
  SshUserUnsupportedError: (name, options) => m.error_ssh_user_unsupported({ name }, options),
  NoSshKeyError: (_detail, options) => m.error_no_ssh_key({}, options),
  BoatGitHubNotConnectedError: (_detail, options) => m.error_boat_github_not_connected({}, options),
  BoatGitHubWithheldError: (_detail, options) => m.error_boat_github_withheld({}, options),
  BoatNoEnvError: (_detail, options) => m.error_boat_no_env({}, options),
  GitHubLoginMissingError: (_detail, options) => m.error_github_login_missing({}, options),
  BoatRepositoryUnreadableError: (_detail, options) => m.error_boat_repository_unreadable({}, options),
  GitHubLoginUnreadableError: (_detail, options) => m.error_github_login_unreadable({}, options),
  InstaboxRepositoryUnreadableError: (_detail, options) => m.error_instabox_repository_unreadable({}, options),
  MachineStoppedError: (name, options) => m.error_machine_stopped({ name }, options),
  PipelineError: (detail, options) => formatPipelineErrorDetail(detail, options),
  Defect: (detail, options) => m.error_unexpected({ detail }, options),
}

export const isFolderMissing = (cause: unknown): boolean =>
  cause instanceof RpcError && cause.tag === "FolderMissingError"

export function formatErrorTag(tag: string, detail: string, locale?: Locale): string {
  const options = locale === undefined ? undefined : { locale }
  return byTag[tag]?.(detail, options) ?? detail
}

export function errorMessage(cause: unknown): string {
  if (cause instanceof RpcError) return formatErrorTag(cause.tag, cause.message)
  return cause instanceof Error ? cause.message : String(cause)
}

const commandTags = new Set(["CommandError", "GitCommandError"])

interface ErrorSummary {
  readonly message: string
  readonly detail: string | null
}

export function errorSummary(cause: unknown): ErrorSummary {
  if (cause instanceof RpcError && commandTags.has(cause.tag)) {
    const [command = ""] = cause.message.split(" ", 1)
    return { message: m.error_command_summary({ command }), detail: cause.message }
  }
  return { message: errorMessage(cause), detail: null }
}

export function toastError(cause: unknown): void {
  toast.error(errorMessage(cause))
}
