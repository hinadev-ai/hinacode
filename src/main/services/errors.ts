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
    "terminal",
    "account",
    "fork point",
    "tool call",
    "artifact",
    "document",
    "whiteboard",
    "repository",
  ]),
  id: Schema.String,
}) {
  override get message(): string {
    return `No ${this.entity} with id ${this.id}`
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
    return "A bot's name must be 1 to 64 characters on one line, with no spaces at either end"
  }
}

export class ProjectRootInvalidError extends Schema.TaggedError<ProjectRootInvalidError>()("ProjectRootInvalidError", {
  rootPath: Schema.String,
}) {
  override get message(): string {
    return `${this.rootPath} is not a directory`
  }
}

const repositoryFolderProblems = {
  relative: (path: string) => `${path} is not an absolute path`,
  notRepository: (path: string) => `${path} is not the top folder of a git repository`,
  insideProject: (path: string) => `${path} is inside the project folder, where repositories are found on their own`,
  alreadyAdded: (path: string) => `${path} is already added`,
  projectIsRepository: () => "A project in a subfolder of a repository cannot add repositories.",
} as const

export class RepositoryFolderInvalidError extends Schema.TaggedError<RepositoryFolderInvalidError>()(
  "RepositoryFolderInvalidError",
  {
    path: Schema.String,
    reason: Schema.Literals(["relative", "notRepository", "insideProject", "alreadyAdded", "projectIsRepository"]),
  },
) {
  override get message(): string {
    return repositoryFolderProblems[this.reason](this.path)
  }
}

const environmentVariableProblems = {
  name: (name: string) =>
    `${name || "An empty name"} is not a valid variable name. Use letters, digits and underscores, and do not start with a digit.`,
  reserved: (name: string) => `${name} starts with HINACODE_, which HinaCode sets itself.`,
  tooLong: (name: string) => `The value of ${name} is longer than 32 KiB.`,
} as const

export class EnvironmentVariableInvalidError extends Schema.TaggedError<EnvironmentVariableInvalidError>()(
  "EnvironmentVariableInvalidError",
  { name: Schema.String, reason: Schema.Literals(["name", "reserved", "tooLong"]) },
) {
  override get message(): string {
    return environmentVariableProblems[this.reason](this.name)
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

export class MultiRepositoryUnsupportedError extends Schema.TaggedError<MultiRepositoryUnsupportedError>()(
  "MultiRepositoryUnsupportedError",
  { operation: Schema.String },
) {
  override get message(): string {
    return `Multi-repository projects do not support ${this.operation} yet.`
  }
}

export class NoRepositorySelectedError extends Schema.TaggedError<NoRepositorySelectedError>()(
  "NoRepositorySelectedError",
  {},
) {
  override get message(): string {
    return "Pick at least one repository for this thread."
  }
}

export class RepositoryChoiceRequiredError extends Schema.TaggedError<RepositoryChoiceRequiredError>()(
  "RepositoryChoiceRequiredError",
  {},
) {
  override get message(): string {
    return "This thread has several repositories. Choose the one to open the pull request in."
  }
}

export class RepositoryGoneError extends Schema.TaggedError<RepositoryGoneError>()("RepositoryGoneError", {
  path: Schema.String,
}) {
  override get message(): string {
    return `${this.path} is no longer a repository`
  }
}

export class LinkReplacedError extends Schema.TaggedError<LinkReplacedError>()("LinkReplacedError", {
  path: Schema.String,
}) {
  override get message(): string {
    return `${this.path} in the thread folder is no longer the link HinaCode made. Move it out of the way, then add the repository again.`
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
