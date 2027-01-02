import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { Clock, Context, Duration, Effect, Exit, Fiber, Layer, Option, Schema } from "effect"
import type { RpcRequest } from "../../../shared/contract.ts"
import {
  Attachment,
  BOAT_SHARE_CODE_PREFIX,
  type Environment,
  INSTRUCTIONS_FILE,
  MEMORY_FILE,
  type PlacedDraft,
  Project,
  type ProjectBrief,
  RelayStatus,
  type SandboxAccount,
  type SandboxAction,
  type SandboxCreate,
  type SandboxCreateOptions,
  type SandboxMachineConnect,
  SandboxProvider,
  type SandboxRef,
  type SandboxSettings,
  type SandboxSnapshotSave,
  type SandboxThread,
  SandboxUse,
  Thread,
} from "../../../shared/domain.ts"
import { GitHubRepository } from "../../../shared/github.ts"
import { pairingUrl, parsePairingUrl } from "../../../shared/remote.ts"
import { DEFAULT_RELAY_SERVICE_URL } from "../../remote/relay.ts"
import {
  type EnvironmentUnauthorized,
  type EnvironmentUnreachable,
  Environments,
  type ForwardedCall,
  type InvalidPairingUrl,
} from "../Environments.ts"
import { missingSnapshotMessage } from "../boat/Boat.ts"
import { skillEntries } from "../boat/skills.ts"
import { encodeTar } from "../tinyVm/tar.ts"
import type { NotFoundError, PersistenceError } from "../errors.ts"
import { GitHub } from "../GitHub.ts"
import { Projects } from "../Projects.ts"
import { RelayAccount } from "../RelayAccount.ts"
import { Settings } from "../Settings.ts"
import {
  type AnyHost,
  hostOf,
  type SandboxSsh,
  type ListedSandbox,
  PROVIDER_NAMES,
  SandboxError,
  type SandboxHosts,
  sandboxHosts,
  type SandboxNotConfiguredError,
} from "./hosts.ts"
import { type SandboxRecord, SandboxRecords } from "./records.ts"
import { type KeeperError, SandboxKeeper } from "./SandboxKeeper.ts"
import { branchScript } from "./branchScript.ts"
import { hasOwnGitHubLogin, machineGitHubLogin, sendGitHubLogin } from "./githubLogin.ts"
import { WORK_CHECK_TIMEOUT_SECONDS, workCheckLines, workCheckScript } from "./workCheck.ts"
import { DEV_PACKAGE_PATH, type MachineRelay, machineScript } from "./machineScript.ts"

export class SandboxMachineError extends Schema.TaggedError<SandboxMachineError>()("SandboxMachineError", {
  message: Schema.String,
  threadId: Schema.optionalKey(Schema.String),
}) {}

const BOAT_ENVIRONMENT_PAGE = "https://boat.dev/dashboard?tab=environment"

export class BoatGitHubNotConnectedError extends Schema.TaggedError<BoatGitHubNotConnectedError>()(
  "BoatGitHubNotConnectedError",
  { repository: Schema.String },
) {
  override get message(): string {
    return `The boat.dev account has no GitHub connected, so a sandbox cannot clone the private repository ${this.repository}. Ask the user to connect GitHub at ${BOAT_ENVIRONMENT_PAGE}, or to turn on "Send this machine's GitHub login" in Settings > Sandboxes.`
  }
}

export class BoatGitHubWithheldError extends Schema.TaggedError<BoatGitHubWithheldError>()("BoatGitHubWithheldError", {
  repository: Schema.String,
}) {
  override get message(): string {
    return `The sandbox's boat.dev environment passes no GitHub access, so it cannot clone the private repository ${this.repository}. Ask the user to pick an environment in Settings > Sandboxes that passes GitHub repositories and is not marked safe for third parties. Environments are set up at ${BOAT_ENVIRONMENT_PAGE}.`
  }
}

export class BoatNoEnvError extends Schema.TaggedError<BoatNoEnvError>()("BoatNoEnvError", {
  repository: Schema.String,
}) {
  override get message(): string {
    return `With No env on, the sandbox gets no GitHub access and cannot clone the private repository ${this.repository}. Turn off No env.`
  }
}

export class GitHubLoginMissingError extends Schema.TaggedError<GitHubLoginMissingError>()(
  "GitHubLoginMissingError",
  {},
) {
  override get message(): string {
    return "Cloud sandboxes use this machine's GitHub login, but gh is not installed or not signed in here. Ask the user to install the GitHub CLI if it is missing, then run gh auth login in a terminal on this machine."
  }
}

export class BoatRepositoryUnreadableError extends Schema.TaggedError<BoatRepositoryUnreadableError>()(
  "BoatRepositoryUnreadableError",
  { repository: Schema.String },
) {
  override get message(): string {
    return `The GitHub access that boat.dev gives the sandbox does not cover ${this.repository}. Ask the user to connect GitHub with access to it at ${BOAT_ENVIRONMENT_PAGE}. If the environment sets a GH_TOKEN or GITHUB_TOKEN, or the setup script signs in to GitHub, that login is used instead and has to be replaced or removed.`
  }
}

export class GitHubLoginUnreadableError extends Schema.TaggedError<GitHubLoginUnreadableError>()(
  "GitHubLoginUnreadableError",
  { repository: Schema.String },
) {
  override get message(): string {
    return `This machine's GitHub login, which the sandbox uses, cannot read ${this.repository}. Ask the user to run gh auth login on this machine with an account that can.`
  }
}

export class InstaboxRepositoryUnreadableError extends Schema.TaggedError<InstaboxRepositoryUnreadableError>()(
  "InstaboxRepositoryUnreadableError",
  { repository: Schema.String },
) {
  override get message(): string {
    return `The sandbox has no GitHub login that can read ${this.repository}. Ask the user to add a GH_TOKEN that can to their InstaBox secrets, and to keep "Use my InstaBox secrets" on.`
  }
}

const UNREADABLE_REPOSITORY =
  /could not read Username|Authentication failed|Bad credentials|Could not resolve to a Repository|Repository not found|repository '[^']*' not found|returned error: 403/i

const PROVIDERS: ReadonlyArray<SandboxProvider> = ["boat", "instabox"]
const MACHINE_SCRIPT_TIMEOUT_SECONDS = 300
const BRANCH_TIMEOUT_SECONDS = 60
const OUTPUT_TAIL_CHARS = 600
const LINK_POLL_INTERVAL = Duration.millis(500)
const LINK_DISCOVER_DEADLINE = Duration.seconds(15)
const LINK_FINISH_DEADLINE = Duration.seconds(20)

export interface CloudThreadStart {
  readonly projectId: string
  readonly options: Omit<RpcRequest<"threads.create">, "projectId">
  readonly prompt: string
  readonly fromProject?: boolean
}

export interface CloudDraftStart {
  readonly projectId: string
  readonly branch: string | null
  readonly ownerProjectId?: string | null | undefined
  readonly options: Pick<Thread, "provider" | "model" | "effort" | "fastMode" | "accessMode">
  readonly secrets: ReadonlyArray<{ readonly name: string; readonly value: string }>
  readonly files: ReadonlyArray<{ readonly attachment: Attachment; readonly dataUrl: string }>
}

export interface CloudThread {
  readonly thread: Thread
  readonly machine: Environment
}

export const NO_GITHUB_ORIGIN = "This project has no GitHub origin, so its threads can only run on this machine."

const createFrom = (settings: SandboxSettings): SandboxThread["create"] => ({
  provider: "boat",
  name: "",
  type: settings.size,
  from: settings.snapshot ?? "",
  environment: settings.environment ?? "",
  autoStopHours: settings.autoStopHours,
  noEnv: false,
  snapshots: true,
  monitoring: true,
  setupScript: "",
})

const decodeRemoteRelay = Schema.decodeUnknownOption(Schema.Struct({ relay: RelayStatus }))
const decodeProject = Schema.decodeUnknownOption(Project)
const decodeThread = Schema.decodeUnknownOption(Thread)
const decodeAttachment = Schema.decodeUnknownOption(Attachment)
const decodeRepository = Schema.decodeUnknownOption(GitHubRepository)

const withoutSecrets = (output: string) => output.replace(/(token|secret)=[^&\s]+/g, "$1=REDACTED")

const quietly =
  <E>(what: string) =>
  (effect: Effect.Effect<void, E>) =>
    effect.pipe(Effect.catchCause((cause) => Effect.logWarning(what, cause)))

const removedOnFailure = <A, E, R>(acquire: Effect.Effect<A, E, R>, remove: (a: A) => Effect.Effect<void, unknown>) =>
  Effect.acquireRelease(acquire, (a, exit) =>
    Exit.isFailure(exit) ? remove(a).pipe(quietly("could not clean up after a failed sandbox setup")) : Effect.void,
  )

const MAY_HAVE_ARRIVED: ReadonlySet<string> = new Set(["Timeout", "EnvironmentOffline"])

const created = (host: AnyHost) => (id: string) => ({ host, id })

const uploadDevPackage = (host: AnyHost, id: string, path: string) =>
  Effect.tryPromise({
    try: () => readFile(path),
    catch: () => new SandboxMachineError({ message: `Could not read HINACODE_BOAT_PACKAGE at ${path}.` }),
  }).pipe(Effect.flatMap((bytes) => host.writeFile(id, DEV_PACKAGE_PATH, bytes)))

export type SetupError =
  | KeeperError
  | SandboxError
  | SandboxNotConfiguredError
  | SandboxMachineError
  | BoatGitHubNotConnectedError
  | BoatGitHubWithheldError
  | BoatNoEnvError
  | GitHubLoginMissingError
  | BoatRepositoryUnreadableError
  | GitHubLoginUnreadableError
  | InstaboxRepositoryUnreadableError
  | InvalidPairingUrl
  | EnvironmentUnreachable
  | EnvironmentUnauthorized
  | PersistenceError

export class Sandboxes extends Context.Service<
  Sandboxes,
  {
    readonly list: Effect.Effect<ReadonlyArray<SandboxAccount>, PersistenceError>
    readonly options: (provider: SandboxProvider) => Effect.Effect<SandboxCreateOptions, SandboxError>
    readonly act: (sandbox: SandboxRef, action: SandboxAction) => Effect.Effect<void, SetupError>
    readonly reconnect: (environmentId: string) => Effect.Effect<void, KeeperError>
    readonly connect: (input: SandboxMachineConnect) => Effect.Effect<Environment, SetupError>
    readonly forThread: (input: SandboxThread) => Effect.Effect<Thread, SetupError>
    readonly draftThread: (
      input: CloudDraftStart,
    ) => Effect.Effect<Omit<PlacedDraft, "workspace">, SetupError | NotFoundError>
    readonly startThread: (input: CloudThreadStart) => Effect.Effect<CloudThread, SetupError | NotFoundError>
    readonly saveSnapshot: (input: SandboxSnapshotSave) => Effect.Effect<void, SandboxError | SandboxNotConfiguredError>
    readonly sshAuthorizer: (
      environmentId: string,
    ) => Effect.Effect<((publicKey: string) => Effect.Effect<SandboxSsh, SandboxError>) | null, KeeperError>
  }
>()("hinacode/Sandboxes") {}

const make = (env: Readonly<Record<string, string | undefined>>) =>
  Effect.gen(function* () {
    const devPackage = env["HINACODE_BOAT_PACKAGE"] || undefined
    const home = env["HOME"] || homedir()
    const hosts: SandboxHosts = yield* sandboxHosts
    const environments = yield* Environments
    const relayAccount = yield* RelayAccount
    const projects = yield* Projects
    const settings = yield* Settings
    const github = yield* GitHub
    const records = yield* SandboxRecords
    const keeper = yield* SandboxKeeper

    const accountOf = (provider: SandboxProvider, known: ReadonlyArray<SandboxRecord>) =>
      hostOf(hosts, provider).pipe(
        Effect.flatMap((host) => host.list),
        Effect.map((sandboxes): SandboxAccount => ({
          provider,
          status: "ready",
          sandboxes: sandboxes.map(({ link: _link, ...sandbox }: ListedSandbox) => {
            const record = known.find(
              (candidate) => candidate.provider === provider && candidate.sandboxId === sandbox.id,
            )
            return { ...sandbox, environmentId: record?.environmentId ?? null, kept: record?.kept ?? null }
          }),
        })),
        Effect.catchTags({
          SandboxNotConfiguredError: () => Effect.succeed<SandboxAccount>({ provider, status: "notConfigured" }),
          SandboxError: (error) =>
            Effect.succeed<SandboxAccount>({ provider, status: "failed", message: error.message }),
        }),
      )

    const list = Effect.flatMap(records.all, (known) =>
      Effect.forEach(PROVIDERS, (provider) => accountOf(provider, known), { concurrency: "unbounded" }),
    )

    const options = (provider: SandboxProvider) =>
      Effect.flatMap(hostOf(hosts, provider), (host) => host.options).pipe(
        Effect.catchTag("SandboxNotConfiguredError", () =>
          Effect.succeed<SandboxCreateOptions>({ provider, configured: false }),
        ),
      )

    const createIn = (create: SandboxCreate, use: SandboxUse, link: string | null) => {
      switch (create.provider) {
        case "boat":
          return Effect.flatMap(hosts.boat, (host) => Effect.map(host.create(create, use, link), created(host)))
        case "instabox":
          return Effect.flatMap(hosts.instabox, (host) => Effect.map(host.create(create, use, link), created(host)))
      }
    }

    const copySkills = (host: AnyHost, id: string) =>
      Effect.gen(function* () {
        const entries = yield* skillEntries(home)
        if (entries.length > 0) yield* host.extractInHome(id, encodeTar(entries))
      }).pipe(quietly("could not copy the desktop's skills into a sandbox"))

    const requireSnapshot = (create: SandboxCreate) =>
      Effect.gen(function* () {
        if (create.provider !== "boat") return
        const name = create.from.trim()
        if (name === "" || name.startsWith(BOAT_SHARE_CODE_PREFIX)) return
        const found = yield* Effect.flatMap(hosts.boat, (host) => host.options)
        if (found.provider !== "boat" || !found.configured || found.snapshots.includes(name)) return
        return yield* new SandboxMachineError({ message: missingSnapshotMessage(name, found.snapshots, "Sandboxes") })
      })

    const machineSandbox = (create: SandboxCreate) =>
      Effect.andThen(
        requireSnapshot(create),
        removedOnFailure(createIn(create, "machine", null), ({ host, id }) => host.remove(id)).pipe(
          Effect.tap(({ host, id }) => copySkills(host, id)),
        ),
      )

    const startingRecord = (provider: SandboxProvider, projectId: string | null) =>
      Effect.acquireRelease(
        keeper.withRoom(
          records.add({ provider, use: "thread", projectId, phase: "starting", sandboxId: null, environmentId: null }),
        ),
        ({ id }, exit) =>
          Effect.gen(function* () {
            const record = Exit.isFailure(exit)
              ? (yield* records.all).find((candidate) => candidate.id === id)
              : undefined
            if (record !== undefined) yield* keeper.discard(record)
          }).pipe(
            quietly("could not clean up after a failed sandbox setup"),
            Effect.ensuring(Effect.sync(() => records.inHand.delete(id))),
          ),
      )

    const threadSandbox = (create: SandboxCreate, record: SandboxRecord) =>
      Effect.gen(function* () {
        const { host, id } = yield* createIn(create, "thread", record.id).pipe(
          Effect.tap((made) => records.patch(record.id, { sandboxId: made.id })),
          Effect.uninterruptible,
        )
        yield* copySkills(host, id)
        return { host, id }
      })

    const relayConfig = relayAccount.status.pipe(
      Effect.map((status): MachineRelay =>
        status.state === "signedIn"
          ? {
              mode: "relay",
              ...(status.serviceUrl !== DEFAULT_RELAY_SERVICE_URL && { serviceUrl: status.serviceUrl }),
            }
          : { mode: "off" },
      ),
    )

    const install = (host: AnyHost, id: string, use: SandboxUse, relay: MachineRelay, machineName: string) =>
      Effect.gen(function* () {
        if (devPackage !== undefined) yield* uploadDevPackage(host, id, devPackage)
        const result = yield* host.exec(
          id,
          machineScript({
            devPackage: devPackage !== undefined,
            ownState: use !== "machine",
            serveHost: host.serveHost,
            relay,
            machineName,
          }),
          MACHINE_SCRIPT_TIMEOUT_SECONDS,
        )
        const pairing = parsePairingUrl(result.stdout)
        if (result.exitCode === 0 && pairing !== null) return pairing
        const output = withoutSecrets(result.stderr).trim().slice(-OUTPUT_TAIL_CHARS)
        return yield* new SandboxMachineError({
          message: `HinaCode did not start on the sandbox (exit ${result.exitCode}).${output === "" ? "" : `\n${output}`}`,
        })
      })

    const pair = (host: AnyHost, id: string, use: SandboxUse, relay: MachineRelay) =>
      Effect.gen(function* () {
        const name = yield* host.nameOf(id)
        const { port, key, secret } = yield* install(host, id, use, relay, name)
        const published = URL.parse(yield* host.publish(id, port))?.hostname
        if (published === undefined)
          return yield* new SandboxMachineError({ message: "The sandbox answered an unexpected public URL." })
        return yield* environments.add({
          name,
          pairingUrl: pairingUrl({ hosts: [published], port: 443, relay: published, key, secret }),
        })
      })

    const pairMachine = (host: AnyHost, id: string, relay: MachineRelay) =>
      pair(host, id, "machine", relay).pipe(
        Effect.tap((environment) =>
          records.add({
            provider: host.provider,
            use: "machine",
            projectId: null,
            phase: "ready",
            sandboxId: id,
            environmentId: environment.id,
          }),
        ),
      )

    const remoteRelay = (environmentId: string) =>
      environments
        .forward(environmentId, { method: "remote.status", payload: undefined })
        .pipe(
          Effect.map((envelope) =>
            "error" in envelope ? undefined : Option.getOrUndefined(decodeRemoteRelay(envelope.result))?.relay,
          ),
        )

    const linkRelay = (environmentId: string) =>
      Effect.gen(function* () {
        let approvedCode: string | null = null
        let deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(LINK_DISCOVER_DEADLINE)
        for (;;) {
          const relay = yield* remoteRelay(environmentId)
          if (relay !== undefined) {
            if (relay.state === "connected" || relay.state === "connecting" || relay.state === "paused") return
            if (relay.state === "linking" && relay.userCode !== approvedCode) {
              if (!(yield* relayAccount.approveOwnLink(relay.userCode))) return
              approvedCode = relay.userCode
              deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(LINK_FINISH_DEADLINE)
            }
          }
          if ((yield* Clock.currentTimeMillis) >= deadline)
            return yield* Effect.logWarning("a sandbox did not finish linking to the relay in time", environmentId)
          yield* Effect.sleep(LINK_POLL_INTERVAL)
        }
      }).pipe(quietly("could not link a sandbox to the relay"))

    const linkedToRelay = (relay: MachineRelay, environment: Environment) =>
      relay.mode === "relay" ? Effect.as(linkRelay(environment.id), environment) : Effect.succeed(environment)

    const linkedTo = (sandbox: SandboxRef) =>
      Effect.map(records.all, (known) =>
        known.find((record) => record.provider === sandbox.provider && record.sandboxId === sandbox.id),
      )

    const connect = (input: SandboxMachineConnect) =>
      Effect.gen(function* () {
        const relay = yield* relayConfig
        if ("create" in input) {
          const { host, id } = yield* machineSandbox(input.create)
          return yield* linkedToRelay(relay, yield* pairMachine(host, id, relay))
        }
        const host = yield* hostOf(hosts, input.sandbox.provider)
        yield* host.wake(input.sandbox.id)
        return yield* linkedToRelay(relay, yield* pairMachine(host, input.sandbox.id, relay))
      }).pipe(Effect.scoped)

    const act = (sandbox: SandboxRef, action: SandboxAction) =>
      Effect.gen(function* () {
        const host = yield* hostOf(hosts, sandbox.provider)
        const record = yield* linkedTo(sandbox)
        const environmentId = record?.environmentId ?? null
        const isThread = record?.use === "thread" && environmentId !== null
        switch (action) {
          case "start":
            if (isThread) return yield* keeper.wake(environmentId)
            yield* host.wake(sandbox.id)
            if (environmentId !== null) yield* environments.reconnect(environmentId)
            return
          case "stop":
            return yield* isThread ? keeper.stop(environmentId) : host.stop(sandbox.id)
          case "delete":
            yield* host.remove(sandbox.id)
            if (environmentId !== null) yield* environments.remove(environmentId)
            if (record !== undefined) yield* records.drop(record.id)
            return
        }
      })

    const reconnect = (environmentId: string) =>
      Effect.flatMap(records.ofEnvironment(environmentId), (record) =>
        record?.use === "thread" && record.phase === "ready"
          ? keeper.wake(environmentId)
          : environments.reconnect(environmentId),
      )

    const forwarded = <A>(environmentId: string, call: ForwardedCall, decode: (u: unknown) => Option.Option<A>) =>
      Effect.gen(function* () {
        const envelope = yield* environments.forward(environmentId, call)
        if ("error" in envelope) return yield* new SandboxMachineError({ message: envelope.error.message })
        const result = Option.getOrUndefined(decode(envelope.result))
        if (result === undefined)
          return yield* new SandboxMachineError({
            message: `The sandbox machine answered an unexpected ${call.method} result.`,
          })
        return result
      })

    const templateWork = (host: AnyHost, id: string) =>
      host.exec(id, workCheckScript([]), WORK_CHECK_TIMEOUT_SECONDS).pipe(
        Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? workCheckLines(stdout) : null)),
        Effect.catch((error) =>
          Effect.as(Effect.logWarning("could not check a new sandbox's repositories", error.message), null),
        ),
      )

    const switchTo = (host: AnyHost, id: string, folder: string, branch: string) =>
      Effect.gen(function* () {
        const { exitCode, stderr } = yield* host.exec(id, branchScript(folder, branch), BRANCH_TIMEOUT_SECONDS)
        if (exitCode !== 0)
          return yield* new SandboxMachineError({
            message: `The sandbox could not check out "${branch}" as it is on GitHub.\n${stderr.trim().slice(-OUTPUT_TAIL_CHARS)}`,
          })
      })

    const gitHubPlan = (create: SandboxCreate, repository: GitHubRepository) =>
      Effect.gen(function* () {
        const named = { repository: `${repository.owner}/${repository.name}` }
        if (create.provider !== "boat")
          return { login: null, refusal: new InstaboxRepositoryUnreadableError(named), needsScript: false }
        const { githubAccess } = yield* hosts.boat
        const access = yield* (githubAccess?.(create) ?? Effect.succeed("passed" as const)).pipe(
          Effect.catch((error) =>
            Effect.as(Effect.logWarning("could not check boat's GitHub access", error.message), "passed" as const),
          ),
        )
        if (access === "passed")
          return { login: null, refusal: new BoatRepositoryUnreadableError(named), needsScript: false }
        const isAllowed = access === "notConnected" && (yield* settings.get).sandboxes.sendGitHubLogin
        const login = isAllowed ? yield* Effect.provideService(machineGitHubLogin, GitHub, github) : null
        const hasScript = create.setupScript.trim() !== ""
        if (login !== null) return { login, refusal: new GitHubLoginUnreadableError(named), needsScript: hasScript }
        const refusal = create.noEnv
          ? new BoatNoEnvError(named)
          : access === "withheld"
            ? new BoatGitHubWithheldError(named)
            : isAllowed
              ? new GitHubLoginMissingError()
              : new BoatGitHubNotConnectedError(named)
        const isPrivate = yield* github.isPrivate(repository)
        if (isPrivate && !hasScript && create.from.trim() === "") return yield* refusal
        return { login, refusal, needsScript: isPrivate && hasScript }
      })

    const onThreadMachine = <A, E>(
      input: SandboxThread,
      projectId: string | null,
      begin: (machine: Environment, projectId: string) => Effect.Effect<A, E>,
      branch: string | null = null,
    ) =>
      Effect.gen(function* () {
        const [owner = "", name = ""] = input.repository.split("/")
        const repository = Option.getOrUndefined(decodeRepository({ owner, name }))
        if (repository === undefined)
          return yield* new SandboxMachineError({
            message: "A sandbox thread needs a project with a GitHub repository.",
          })
        const relay = yield* relayConfig
        yield* requireSnapshot(input.create)
        const { login, refusal, needsScript } = yield* gitHubPlan(input.create, repository)
        const record = yield* startingRecord(input.create.provider, projectId)
        const { host, id } = yield* threadSandbox(input.create, record)
        if (needsScript && host.waitForSetupScript !== null) yield* host.waitForSetupScript(id)
        const environment = yield* pair(host, id, "thread", relay)
        yield* records.patch(record.id, { environmentId: environment.id })
        const hasOwnLogin = login !== null && needsScript && (yield* hasOwnGitHubLogin(host, id))
        const isSent =
          login !== null &&
          !hasOwnLogin &&
          (yield* Effect.provideService(sendGitHubLogin(host, id, login), Settings, settings))
        if (isSent) yield* records.patch(record.id, { githubLoginSent: true })
        const linked = yield* Effect.forkScoped(relay.mode === "relay" ? linkRelay(environment.id) : Effect.void)
        const project = yield* Effect.gen(function* () {
          const cloned = yield* forwarded(
            environment.id,
            {
              method: "projects.clone",
              payload: {
                cloneId: randomUUID(),
                repository,
                rootPath: `~/${repository.name}`,
                name: input.projectName,
                setupScript: input.setupScript,
              },
            },
            decodeProject,
          )
          // FIXME: a snapshot can already hold the repository, and `projects.clone` then leaves it as old as the snapshot
          yield* forwarded(environment.id, { method: "projects.fetch", payload: { id: cloned.id } }, Option.some)
          return cloned
        }).pipe(
          Effect.mapError((error) => {
            if (!UNREADABLE_REPOSITORY.test(error.message)) return error
            if (login === null || isSent) return refusal
            return hasOwnLogin
              ? new BoatRepositoryUnreadableError({ repository: input.repository })
              : new BoatGitHubNotConnectedError({ repository: input.repository })
          }),
        )
        if (branch !== null) yield* switchTo(host, id, repository.name, branch)
        const baseline = yield* templateWork(host, id)
        yield* Fiber.join(linked)
        const begun = yield* begin(environment, project.id)
        yield* records.patch(record.id, { phase: "ready", baseline })
        return begun
      }).pipe(Effect.scoped)

    const forThread = (input: SandboxThread) =>
      onThreadMachine(input, null, (machine, projectId) =>
        forwarded(machine.id, { method: "threads.draft", payload: { projectId } }, decodeThread),
      )

    const fromTemplate = (projectId: string) =>
      Effect.gen(function* () {
        const project = yield* projects.get(projectId)
        const repository = (yield* projects.listWithRepositories).find(({ id }) => id === projectId)?.repository
        if (repository === undefined) return yield* new SandboxMachineError({ message: NO_GITHUB_ORIGIN })
        const { sandboxes } = yield* settings.get
        return {
          use: "thread" as const,
          repository,
          projectName: project.name,
          setupScript: project.setupScript,
          create: createFrom(sandboxes),
        }
      })

    const BRIEF_MAX_CHARS = 16_000
    const capBriefText = (value: string) =>
      value.length <= BRIEF_MAX_CHARS ? value : `${value.slice(0, BRIEF_MAX_CHARS)}\n[truncated]`

    const readBriefFor = (ownerProjectId: string | null | undefined): Effect.Effect<ProjectBrief | null> =>
      ownerProjectId === undefined || ownerProjectId === null
        ? Effect.succeed(null)
        : projects.get(ownerProjectId).pipe(
            Effect.flatMap((owner) =>
              owner.kind !== "bot"
                ? Effect.succeed(null)
                : Effect.all({
                    name: Effect.succeed(owner.name),
                    instructions: Effect.tryPromise(() =>
                      readFile(join(owner.rootPath, INSTRUCTIONS_FILE), "utf8"),
                    ).pipe(
                      Effect.map(capBriefText),
                      Effect.orElseSucceed(() => null),
                    ),
                    memory: Effect.tryPromise(() => readFile(join(owner.rootPath, MEMORY_FILE), "utf8")).pipe(
                      Effect.map(capBriefText),
                      Effect.orElseSucceed(() => null),
                    ),
                  }),
            ),
            Effect.orElseSucceed(() => null),
          )

    const draftThread = ({ projectId, branch, ownerProjectId, options: thread, files, secrets }: CloudDraftStart) =>
      Effect.flatMap(fromTemplate(projectId), (input) =>
        onThreadMachine(
          input,
          projectId,
          (machine, remoteProject) =>
            Effect.gen(function* () {
              const projectBrief = yield* readBriefFor(ownerProjectId)
              const draft = yield* forwarded(
                machine.id,
                {
                  method: "threads.draft",
                  payload: {
                    projectId: remoteProject,
                    ...(ownerProjectId !== undefined && ownerProjectId !== null ? { ownerProjectId } : {}),
                    ...(projectBrief !== null ? { projectBrief } : {}),
                  },
                },
                decodeThread,
              )
              const updated = yield* forwarded(
                machine.id,
                { method: "threads.update", payload: { id: draft.id, ...thread } },
                decodeThread,
              )
              yield* Effect.forEach(
                secrets,
                ({ name, value }) =>
                  forwarded(
                    machine.id,
                    { method: "secrets.attach", payload: { threadId: draft.id, name, value } },
                    Option.some,
                  ),
                { discard: true },
              )
              const attachments = yield* Effect.forEach(files, ({ attachment, dataUrl }) =>
                Effect.map(
                  forwarded(
                    machine.id,
                    {
                      method: "attachments.stage",
                      payload: { threadId: draft.id, source: { dataUrl, name: attachment.name } },
                    },
                    decodeAttachment,
                  ),
                  (staged) => ({ ...attachment, ...staged }),
                ),
              )
              return { thread: updated, attachments }
            }),
          branch,
        ),
      )

    const startThread = ({ projectId, options: thread, prompt, fromProject }: CloudThreadStart) =>
      Effect.gen(function* () {
        const { created, machine } = yield* onThreadMachine(
          yield* fromTemplate(projectId),
          projectId,
          (machine, remoteProject) =>
            Effect.map(
              forwarded(
                machine.id,
                { method: "threads.create", payload: { ...thread, projectId: remoteProject } },
                decodeThread,
              ),
              (created) => ({ created, machine }),
            ),
        )
        const sent = yield* environments.forward(machine.id, {
          method: "threads.steer",
          payload: { threadId: created.id, text: prompt, by: thread.createdBy ?? "app:", fromProject },
        })
        if (!("error" in sent)) return { thread: created, machine }
        if (MAY_HAVE_ARRIVED.has(sent.error.tag))
          return yield* new SandboxMachineError({
            threadId: created.id,
            message: `Thread ${created.id} is on the sandbox ${machine.name}, but the prompt may not have reached it: ${sent.error.message} Read the thread before you start another.`,
          })
        yield* Effect.gen(function* () {
          const record = yield* records.ofEnvironment(machine.id)
          if (record === undefined) return
          yield* records.patch(record.id, { phase: "deleting" })
          yield* keeper.discard({ ...record, phase: "deleting" })
        }).pipe(quietly("could not remove a sandbox whose thread did not start"))
        return yield* new SandboxMachineError({ message: sent.error.message })
      })

    const saveSnapshot = ({ sandbox, name }: SandboxSnapshotSave) =>
      Effect.flatMap(hostOf(hosts, sandbox.provider), (host) =>
        host.saveSnapshot === null
          ? Effect.fail(
              new SandboxError({ message: `HinaCode cannot save ${PROVIDER_NAMES[host.provider]} snapshots yet.` }),
            )
          : host.saveSnapshot(sandbox.id, name),
      )

    const sshAuthorizer = (environmentId: string) =>
      Effect.gen(function* () {
        const record = yield* records.ofEnvironment(environmentId)
        if (record === undefined || record.sandboxId === null) return null
        const { sandboxId, provider } = record
        const { authorizeSsh } = yield* hostOf(hosts, provider)
        return authorizeSsh === null ? null : (publicKey: string) => authorizeSsh(sandboxId, publicKey)
      })

    return Sandboxes.of({
      list,
      options,
      act,
      reconnect,
      connect,
      forThread,
      draftThread,
      startThread,
      saveSnapshot,
      sshAuthorizer,
    })
  })

export const layer = (env: Readonly<Record<string, string | undefined>>) => Layer.effect(Sandboxes, make(env))
