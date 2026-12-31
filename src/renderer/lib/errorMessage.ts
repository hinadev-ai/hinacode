import { toast } from "sonner"
import type { Locale } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"
import { RpcError } from "./rpc.ts"

type MessageOptions = { readonly locale: Locale } | undefined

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
