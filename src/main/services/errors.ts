import { Schema } from "effect"

export class PersistenceError extends Schema.TaggedError<PersistenceError>()("PersistenceError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Database operation failed: ${this.operation}`
  }
}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()("NotFoundError", {
  entity: Schema.Literals([
    "project",
    "thread",
    "worktree",
    "routine",
    "pipeline",
    "pipelineRun",
    "terminal",
    "account",
    "fork point",
    "tool call",
    "artifact",
    "document",
    "whiteboard",
    "sheet",
    "message",
    "checkpoint",
    "secret",
    "service",
  ]),
  id: Schema.String,
}) {
  override get message(): string {
    return `No ${this.entity} with id ${this.id}`
  }
}

export class SecretReferenceError extends Schema.TaggedError<SecretReferenceError>()("SecretReferenceError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return `Could not read the 1Password reference. ${this.reason}`
  }
}

export class ThreadArchivedError extends Schema.TaggedError<ThreadArchivedError>()("ThreadArchivedError", {
  id: Schema.String,
}) {
  override get message(): string {
    return "This thread was archived after the message was written"
  }
}

export class ThreadAccessError extends Schema.TaggedError<ThreadAccessError>()("ThreadAccessError", {
  id: Schema.String,
}) {
  override get message(): string {
    return "This thread has wider access than when the message was written"
  }
}

export class ThreadStoppedError extends Schema.TaggedError<ThreadStoppedError>()("ThreadStoppedError", {
  id: Schema.String,
}) {
  override get message(): string {
    return "This thread was stopped after the message was written"
  }
}

export class ThreadResetError extends Schema.TaggedError<ThreadResetError>()("ThreadResetError", {
  id: Schema.String,
}) {
  override get message(): string {
    return "This thread was reset after the message was written"
  }
}

export class ProjectPathTakenError extends Schema.TaggedError<ProjectPathTakenError>()("ProjectPathTakenError", {
  rootPath: Schema.String,
}) {
  override get message(): string {
    return `A project already uses ${this.rootPath}`
  }
}

export class BotNameInvalidError extends Schema.TaggedError<BotNameInvalidError>()("BotNameInvalidError", {
  name: Schema.String,
}) {
  override get message(): string {
    return "A project's name must be 1 to 64 characters on one line, with no spaces at either end"
  }
}

export class UserOnlyApprovalError extends Schema.TaggedError<UserOnlyApprovalError>()("UserOnlyApprovalError", {
  requestId: Schema.String,
}) {
  override get message(): string {
    return "Only the user can allow this. Answer it in the HinaCode window on the machine that runs the thread, or in an up-to-date HinaCode app paired with it."
  }
}

export class ProjectRootInvalidError extends Schema.TaggedError<ProjectRootInvalidError>()("ProjectRootInvalidError", {
  rootPath: Schema.String,
}) {
  override get message(): string {
    return `${this.rootPath} is not a directory`
  }
}

export class ProjectRootDeniedError extends Schema.TaggedError<ProjectRootDeniedError>()("ProjectRootDeniedError", {
  rootPath: Schema.String,
}) {
  override get message(): string {
    return `Permission denied for ${this.rootPath}`
  }
}

export class ProjectInWslError extends Schema.TaggedError<ProjectInWslError>()("ProjectInWslError", {
  rootPath: Schema.String,
}) {
  override get message(): string {
    return `${this.rootPath} is inside WSL. Run hinacode serve in WSL and add the project on that machine`
  }
}

export class ProjectOriginTakenError extends Schema.TaggedError<ProjectOriginTakenError>()("ProjectOriginTakenError", {
  rootPath: Schema.String,
}) {
  override get message(): string {
    return `${this.rootPath} already has an origin remote, so it cannot be published as a new GitHub repository`
  }
}

export class ProjectFolderNotEmptyError extends Schema.TaggedError<ProjectFolderNotEmptyError>()(
  "ProjectFolderNotEmptyError",
  { rootPath: Schema.String },
) {
  override get message(): string {
    return `${this.rootPath} already holds other files`
  }
}

export class ProjectCloneCancelledError extends Schema.TaggedError<ProjectCloneCancelledError>()(
  "ProjectCloneCancelledError",
  { rootPath: Schema.String },
) {
  override get message(): string {
    return `Cancelled cloning into ${this.rootPath}`
  }
}

export class UnknownRootError extends Schema.TaggedError<UnknownRootError>()("UnknownRootError", {
  root: Schema.String,
}) {
  override get message(): string {
    return `${this.root} is not a project or worktree HinaCode knows`
  }
}

export class FolderMissingError extends Schema.TaggedError<FolderMissingError>()("FolderMissingError", {
  path: Schema.String,
}) {
  override get message(): string {
    return `The folder ${this.path} is missing. It was moved or deleted.`
  }
}

export class PullRequestElsewhereError extends Schema.TaggedError<PullRequestElsewhereError>()(
  "PullRequestElsewhereError",
  { url: Schema.String, repository: Schema.String },
) {
  override get message(): string {
    return `${this.url} is not a pull request of this project's repository, ${this.repository}`
  }
}

export class ThreadStartedError extends Schema.TaggedError<ThreadStartedError>()("ThreadStartedError", {
  id: Schema.String,
}) {
  override get message(): string {
    return "This thread has already started. Start a new thread to change its agent, account or workspace."
  }
}

export class RootBusyError extends Schema.TaggedError<RootBusyError>()("RootBusyError", {
  path: Schema.String,
}) {
  override get message(): string {
    return `Cannot switch branches in ${this.path}: another thread is still running in it`
  }
}

export class BranchTakenError extends Schema.TaggedError<BranchTakenError>()("BranchTakenError", {
  branch: Schema.String,
  path: Schema.String,
}) {
  override get message(): string {
    return `This thread's worktree is missing, and its branch ${this.branch} is now checked out in ${this.path}. Start a new thread on that branch, or switch that folder to another branch.`
  }
}

export class WorktreeUnreachableError extends Schema.TaggedError<WorktreeUnreachableError>()(
  "WorktreeUnreachableError",
  { branch: Schema.String, path: Schema.String },
) {
  override get message(): string {
    return `${this.branch} belongs to the worktree at ${this.path}, which is locked or on a drive that is not connected. Reconnect or unlock it, or pick another branch.`
  }
}

export class WorktreesChangingError extends Schema.TaggedError<WorktreesChangingError>()("WorktreesChangingError", {}) {
  override get message(): string {
    return "This project's worktrees are being changed by another program. Try again in a moment."
  }
}

export class AccountInUseError extends Schema.TaggedError<AccountInUseError>()("AccountInUseError", {
  id: Schema.String,
  threads: Schema.Number,
}) {
  override get message(): string {
    return `${this.threads} running ${this.threads === 1 ? "thread uses" : "threads use"} this account. Wait for them to finish.`
  }
}

export class ThreadBusyError extends Schema.TaggedError<ThreadBusyError>()("ThreadBusyError", {
  id: Schema.String,
}) {
  override get message(): string {
    return "This thread is still running. Stop it or wait for it to finish."
  }
}

export class WorkspaceSharedError extends Schema.TaggedError<WorkspaceSharedError>()("WorkspaceSharedError", {
  path: Schema.String,
}) {
  override get message(): string {
    return `Cannot restore files in ${this.path}: another open thread uses this folder. Rewind chat only, or finish and archive the other thread first.`
  }
}

export class CheckpointExpiredError extends Schema.TaggedError<CheckpointExpiredError>()("CheckpointExpiredError", {
  messageId: Schema.String,
}) {
  override get message(): string {
    return "The file snapshot for this turn is no longer available in git history. Rewind chat only instead."
  }
}

export class BotChatPendingError extends Schema.TaggedError<BotChatPendingError>()("BotChatPendingError", {
  id: Schema.String,
}) {
  override get message(): string {
    return "Messages are still queued or scheduled in this conversation. Send or remove them first."
  }
}

const busyReasons = {
  turn: "a thread is still running in it",
  shared: "another thread still uses it",
} as const

export class WorktreeBusyError extends Schema.TaggedError<WorktreeBusyError>()("WorktreeBusyError", {
  path: Schema.String,
  reason: Schema.Literals(["turn", "shared"]),
}) {
  override get message(): string {
    return `Cannot remove ${this.path}: ${busyReasons[this.reason]}`
  }
}

export const persistence =
  (operation: string) =>
  (cause: unknown): PersistenceError =>
    new PersistenceError({ operation, cause })

export class NoWaitingDeviceError extends Schema.TaggedError<NoWaitingDeviceError>()("NoWaitingDeviceError", {
  code: Schema.String,
}) {
  override get message(): string {
    return "No waiting device shows that code"
  }
}
