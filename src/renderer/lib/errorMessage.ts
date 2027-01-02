import { Schema } from "effect"
import { toast } from "sonner"
import { RemoteServiceProblem } from "../../shared/domain.ts"
import { m } from "../paraglide/messages.js"
import { RpcError } from "./rpc.ts"

const problemMessages: Readonly<Record<RemoteServiceProblem, () => string>> = {
  invalidUrl: () => m.services_problem_invalid_url(),
  insecureUrl: () => m.services_problem_insecure_url(),
  blockedAddress: () => m.services_problem_blocked_address(),
  notMcp: () => m.services_problem_not_mcp(),
  unreachable: () => m.services_problem_unreachable(),
  needsSignIn: () => m.services_problem_needs_sign_in(),
  rejected: () => m.services_problem_rejected(),
  denied: () => m.services_problem_denied(),
  timedOut: () => m.services_problem_timed_out(),
  untrusted: () => m.services_problem_untrusted(),
  unsupported: () => m.services_problem_unsupported(),
  signInFailed: () => m.services_problem_sign_in_failed(),
  tooLarge: () => m.services_problem_too_large(),
  secretInUrl: () => m.services_problem_secret_in_url(),
  browserNotOpened: () => m.services_problem_browser_not_opened(),
}

export const serviceProblemMessage = (problem: RemoteServiceProblem) => problemMessages[problem]()

const isServiceProblem = Schema.is(RemoteServiceProblem)

const byTag: Readonly<Record<string, (detail: string) => string>> = {
  NotFoundError: () => m.error_not_found(),
  AccountInUseError: () => m.error_account_in_use(),
  PersistenceError: () => m.error_persistence(),
  ProjectPathTakenError: () => m.error_project_path_taken(),
  BotNameInvalidError: () => m.error_bot_name_invalid(),
  ProjectRootInvalidError: () => m.error_project_root_invalid(),
  ProjectRootDeniedError: () => m.error_project_root_denied(),
  ProjectInWslError: () => m.error_project_in_wsl(),
  ProjectFolderNotEmptyError: () => m.error_project_folder_not_empty(),
  PullRequestUrlInvalidError: () => m.error_pull_request_url_invalid(),
  PullRequestDiffTooLargeError: () => m.error_pull_request_diff_too_large(),
  GitHubRateLimitedError: () => m.error_github_rate_limited(),
  GitHubApiError: (detail) => m.error_github_api({ detail }),
  LinearRequestError: () => m.error_linear_request(),
  SchemaError: () => m.error_schema(),
  AgentError: (detail) => m.error_agent({ detail }),
  CommandError: (detail) => m.error_command({ detail }),
  GitCommandError: (detail) => m.error_command({ detail }),
  PortsError: (detail) => m.error_ports({ detail }),
  TerminalError: (detail) => m.error_terminal({ detail }),
  ThreadBusyError: () => m.error_thread_busy(),
  BotChatPendingError: () => m.error_bot_chat_pending(),
  SharedFileGoneError: () => m.error_shared_file_gone(),
  FsAccessError: () => m.error_fs_access(),
  FolderMissingError: () => m.error_folder_missing(),
  BranchTakenError: () => m.error_branch_taken(),
  WorktreeUnreachableError: () => m.error_worktree_unreachable(),
  WorktreesChangingError: () => m.error_worktrees_changing(),
  EnvironmentUnauthorized: () => m.error_environment_unauthorized(),
  NoWaitingDeviceError: () => m.error_no_waiting_device(),
  EnvironmentVersionMismatch: (name) => m.error_environment_version_mismatch({ name }),
  NoSshRouteError: (name) => m.error_no_ssh_route({ name }),
  SshUserUnsupportedError: (name) => m.error_ssh_user_unsupported({ name }),
  NoSshKeyError: () => m.error_no_ssh_key(),
  BoatGitHubNotConnectedError: () => m.error_boat_github_not_connected(),
  BoatGitHubWithheldError: () => m.error_boat_github_withheld(),
  BoatNoEnvError: () => m.error_boat_no_env(),
  GitHubLoginMissingError: () => m.error_github_login_missing(),
  BoatRepositoryUnreadableError: () => m.error_boat_repository_unreadable(),
  GitHubLoginUnreadableError: () => m.error_github_login_unreadable(),
  InstaboxRepositoryUnreadableError: () => m.error_instabox_repository_unreadable(),
  MachineStoppedError: (name) => m.error_machine_stopped({ name }),
  RemoteServiceError: (problem) => (isServiceProblem(problem) ? serviceProblemMessage(problem) : problem),
  Defect: (detail) => m.error_unexpected({ detail }),
}

export const isFolderMissing = (cause: unknown): boolean =>
  cause instanceof RpcError && cause.tag === "FolderMissingError"

export function errorMessage(cause: unknown): string {
  if (cause instanceof RpcError) return byTag[cause.tag]?.(cause.message) ?? cause.message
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
