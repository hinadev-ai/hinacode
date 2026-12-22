import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { Clock, Context, Duration, Effect, Exit, Fiber, Layer, Option, Schema } from "effect"
import { SqlClient, SqlSchema } from "effect/sql"
import type { PushEvent, RpcMethod, RpcRequest } from "../../../shared/contract.ts"
import {
  BOAT_SHARE_CODE_PREFIX,
  type Environment,
  Project,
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
import { skillEntries } from "../boat/skills.ts"
import { encodeTar } from "../tinyVm/tar.ts"
import { type NotFoundError, type PersistenceError, persistence } from "../errors.ts"
import { Projects } from "../Projects.ts"
import { RelayAccount } from "../RelayAccount.ts"
import { Settings } from "../Settings.ts"
import {
  type AnyHost,
  hostOf,
  type ListedSandbox,
  PROVIDER_NAMES,
  SandboxError,
  type SandboxHosts,
  sandboxHosts,
  type SandboxNotConfiguredError,
} from "./hosts.ts"
import { DEV_PACKAGE_PATH, type MachineRelay, machineScript } from "./machineScript.ts"

export class SandboxMachineError extends Schema.TaggedError<SandboxMachineError>()("SandboxMachineError", {
  message: Schema.String,
}) {}

const PROVIDERS: ReadonlyArray<SandboxProvider> = ["boat", "instabox"]
const MACHINE_SCRIPT_TIMEOUT_SECONDS = 300
const OUTPUT_TAIL_CHARS = 600
const LINK_POLL_INTERVAL = Duration.millis(500)
const LINK_DISCOVER_DEADLINE = Duration.seconds(15)
const LINK_FINISH_DEADLINE = Duration.seconds(20)

const SandboxLink = Schema.Struct({
  environmentId: Schema.String,
  provider: SandboxProvider,
  sandboxId: Schema.String,
  use: SandboxUse,
})
type SandboxLink = typeof SandboxLink.Type

const ThreadEnd = Schema.Struct({
  status: Schema.String,
  settledAt: Schema.optional(Schema.NullOr(Schema.String)),
})
type ThreadEnd = typeof ThreadEnd.Type

export interface CloudThreadStart {
  readonly projectId: string
  readonly options: Omit<RpcRequest<"threads.create">, "projectId">
  readonly prompt: string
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

const missingSnapshot = (name: string, ready: ReadonlyArray<string>) =>
  new SandboxMachineError({
    message: `boat.dev has no ready snapshot named "${name}", so no sandbox was started. ${ready.length === 0 ? "The account has no ready snapshots." : `Ready snapshots: ${ready.join(", ")}.`} Pick another in Settings > Sandboxes.`,
  })

const decodeThreadEnds = Schema.decodeUnknownOption(Schema.Array(ThreadEnd))
const decodeRemoteRelay = Schema.decodeUnknownOption(Schema.Struct({ relay: RelayStatus }))
const decodeProject = Schema.decodeUnknownOption(Project)
const decodeThread = Schema.decodeUnknownOption(Thread)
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

export const everyThreadSettled = (threads: ReadonlyArray<ThreadEnd>) =>
  threads.every(
    (thread) => thread.status === "draft" || thread.status === "archived" || (thread.settledAt ?? null) !== null,
  )

const endsThread = (event: PushEvent) =>
  event.type === "thread.updated" && (event.thread.settledAt !== null || event.thread.status === "archived")

const MAY_HAVE_ARRIVED: ReadonlySet<string> = new Set(["Timeout", "EnvironmentOffline"])

const ENDING_METHODS: ReadonlySet<RpcMethod> = new Set<RpcMethod>(["threads.settle", "threads.archive"])

const created = (host: AnyHost) => (id: string) => ({ host, id })

const uploadDevPackage = (host: AnyHost, id: string, path: string) =>
  Effect.tryPromise({
    try: () => readFile(path),
    catch: () => new SandboxMachineError({ message: `Could not read HINACODE_BOAT_PACKAGE at ${path}.` }),
  }).pipe(Effect.flatMap((bytes) => host.writeFile(id, DEV_PACKAGE_PATH, bytes)))

type SetupError =
  | SandboxError
  | SandboxNotConfiguredError
  | SandboxMachineError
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
    readonly connect: (input: SandboxMachineConnect) => Effect.Effect<Environment, SetupError>
    readonly forThread: (input: SandboxThread) => Effect.Effect<Thread, SetupError>
    readonly startThread: (input: CloudThreadStart) => Effect.Effect<CloudThread, SetupError | NotFoundError>
    readonly saveSnapshot: (input: SandboxSnapshotSave) => Effect.Effect<void, SandboxError | SandboxNotConfiguredError>
  }
>()("hinacode/Sandboxes") {}

const make = (env: Readonly<Record<string, string | undefined>>) =>
  Effect.gen(function* () {
    const devPackage = env["HINACODE_BOAT_PACKAGE"] || undefined
    const home = env["HOME"] || homedir()
    const sql = yield* SqlClient.SqlClient
    const hosts: SandboxHosts = yield* sandboxHosts
    const environments = yield* Environments
    const relayAccount = yield* RelayAccount
    const projects = yield* Projects
    const settings = yield* Settings
    const waking = new Set<string>()

    const findLinks = SqlSchema.findAll({
      Request: Schema.Void,
      Result: SandboxLink,
      execute: () => sql`SELECT environment_id, provider, sandbox_id, use FROM sandbox_machine`,
    })
    const findLink = SqlSchema.findOneOption({
      Request: Schema.String,
      Result: SandboxLink,
      execute: (environmentId) =>
        sql`SELECT environment_id, provider, sandbox_id, use FROM sandbox_machine WHERE environment_id = ${environmentId}`,
    })
    const links = findLinks(undefined).pipe(Effect.mapError(persistence("sandboxes.links")))
    const linkOf = (environmentId: string) =>
      findLink(environmentId).pipe(Effect.map(Option.getOrUndefined), Effect.mapError(persistence("sandboxes.links")))
    const saveLink = (link: SandboxLink) =>
      sql`INSERT OR REPLACE INTO sandbox_machine ${sql.insert(link)}`.pipe(
        Effect.asVoid,
        Effect.mapError(persistence("sandboxes.link")),
      )

    const accountOf = (provider: SandboxProvider, known: ReadonlyArray<SandboxLink>) =>
      hostOf(hosts, provider).pipe(
        Effect.flatMap((host) => host.list),
        Effect.map((sandboxes): SandboxAccount => ({
          provider,
          status: "ready",
          sandboxes: sandboxes.map((sandbox: ListedSandbox) => ({
            ...sandbox,
            environmentId:
              known.find((link) => link.provider === provider && link.sandboxId === sandbox.id)?.environmentId ?? null,
          })),
        })),
        Effect.catchTags({
          SandboxNotConfiguredError: () => Effect.succeed<SandboxAccount>({ provider, status: "notConfigured" }),
          SandboxError: (error) =>
            Effect.succeed<SandboxAccount>({ provider, status: "failed", message: error.message }),
        }),
      )

    const list = Effect.flatMap(links, (known) =>
      Effect.forEach(PROVIDERS, (provider) => accountOf(provider, known), { concurrency: "unbounded" }),
    )

    const options = (provider: SandboxProvider) =>
      Effect.flatMap(hostOf(hosts, provider), (host) => host.options).pipe(
        Effect.catchTag("SandboxNotConfiguredError", () =>
          Effect.succeed<SandboxCreateOptions>({ provider, configured: false }),
        ),
      )

    const createIn = (create: SandboxCreate, use: SandboxUse) => {
      switch (create.provider) {
        case "boat":
          return Effect.flatMap(hosts.boat, (host) => Effect.map(host.create(create, use), created(host)))
        case "instabox":
          return Effect.flatMap(hosts.instabox, (host) => Effect.map(host.create(create, use), created(host)))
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
        return yield* missingSnapshot(name, found.snapshots)
      })

    const createdSandbox = (create: SandboxCreate, use: SandboxUse) =>
      Effect.andThen(
        requireSnapshot(create),
        removedOnFailure(createIn(create, use), ({ host, id }) => host.remove(id)).pipe(
          Effect.tap(({ host, id }) => copySkills(host, id)),
        ),
      )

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
        const environment = yield* environments.add({
          name,
          pairingUrl: pairingUrl({ hosts: [published], port: 443, relay: published, key, secret }),
        })
        yield* saveLink({ environmentId: environment.id, provider: host.provider, sandboxId: id, use })
        return environment
      })

    const pairedOnce = (host: AnyHost, id: string, use: SandboxUse, relay: MachineRelay) =>
      removedOnFailure(pair(host, id, use, relay), (environment) => environments.remove(environment.id))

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
      Effect.map(links, (known) =>
        known.find((link) => link.provider === sandbox.provider && link.sandboxId === sandbox.id),
      )

    const connect = (input: SandboxMachineConnect) =>
      Effect.gen(function* () {
        const relay = yield* relayConfig
        if ("create" in input) {
          const { host, id } = yield* createdSandbox(input.create, "machine")
          return yield* linkedToRelay(relay, yield* pair(host, id, "machine", relay))
        }
        const host = yield* hostOf(hosts, input.sandbox.provider)
        yield* host.wake(input.sandbox.id)
        return yield* linkedToRelay(relay, yield* pair(host, input.sandbox.id, "machine", relay))
      }).pipe(Effect.scoped)

    const act = (sandbox: SandboxRef, action: SandboxAction) =>
      Effect.gen(function* () {
        const host = yield* hostOf(hosts, sandbox.provider)
        const link = yield* linkedTo(sandbox)
        switch (action) {
          case "start":
            yield* host.wake(sandbox.id)
            if (link !== undefined) yield* environments.reconnect(link.environmentId)
            return
          case "stop":
            return yield* host.stop(sandbox.id)
          case "delete":
            yield* host.remove(sandbox.id)
            if (link !== undefined) yield* environments.remove(link.environmentId)
            return
        }
      })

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

    const onThreadMachine = <A, E>(
      input: SandboxThread,
      begin: (machine: Environment, projectId: string) => Effect.Effect<A, E>,
    ) =>
      Effect.gen(function* () {
        const [owner = "", name = ""] = input.repository.split("/")
        const repository = Option.getOrUndefined(decodeRepository({ owner, name }))
        if (repository === undefined)
          return yield* new SandboxMachineError({
            message: "A sandbox thread needs a project with a GitHub repository.",
          })
        const relay = yield* relayConfig
        const { host, id } = yield* createdSandbox(input.create, input.use)
        const environment = yield* pairedOnce(host, id, input.use, relay)
        const linked = yield* Effect.forkScoped(relay.mode === "relay" ? linkRelay(environment.id) : Effect.void)
        const project = yield* forwarded(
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
        yield* forwarded(environment.id, { method: "projects.fetch", payload: { id: project.id } }, Option.some)
        yield* Fiber.join(linked)
        return yield* begin(environment, project.id)
      }).pipe(Effect.scoped)

    const forThread = (input: SandboxThread) =>
      onThreadMachine(input, (machine, projectId) =>
        forwarded(machine.id, { method: "threads.draft", payload: { projectId } }, decodeThread),
      )

    const startThread = ({ projectId, options: thread, prompt }: CloudThreadStart) =>
      Effect.gen(function* () {
        const project = yield* projects.get(projectId)
        const repository = (yield* projects.listWithRepositories).find(({ id }) => id === projectId)?.repository
        if (repository === undefined) return yield* new SandboxMachineError({ message: NO_GITHUB_ORIGIN })
        const { sandboxes } = yield* settings.get
        const { created, machine } = yield* onThreadMachine(
          {
            use: "thread",
            repository,
            projectName: project.name,
            setupScript: project.setupScript,
            create: createFrom(sandboxes),
          },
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
          payload: { threadId: created.id, text: prompt },
        })
        if (!("error" in sent)) return { thread: created, machine }
        if (MAY_HAVE_ARRIVED.has(sent.error.tag))
          return yield* new SandboxMachineError({
            message: `Thread ${created.id} is on the sandbox ${machine.name}, but the prompt may not have reached it: ${sent.error.message} Read the thread before you start another.`,
          })
        const link = yield* linkOf(machine.id)
        if (link !== undefined)
          yield* act({ provider: link.provider, id: link.sandboxId }, "delete").pipe(
            quietly("could not remove a sandbox whose thread did not start"),
          )
        return yield* new SandboxMachineError({ message: sent.error.message })
      })

    const threadSandbox = (environmentId: string) =>
      Effect.gen(function* () {
        const link = yield* linkOf(environmentId)
        if (link === undefined || link.use === "machine") return undefined
        const host = yield* hostOf(hosts, link.provider)
        return { host, link }
      })

    const stopWhenSettled = (environmentId: string) =>
      Effect.gen(function* () {
        const found = yield* threadSandbox(environmentId)
        if (found === undefined || found.link.use !== "thread") return
        const envelope = yield* environments.forward(environmentId, { method: "threads.list", payload: undefined })
        const threads = "error" in envelope ? undefined : Option.getOrUndefined(decodeThreadEnds(envelope.result))
        if (threads === undefined)
          return yield* Effect.logWarning("could not read the threads of a sandbox thread machine", environmentId)
        if (!everyThreadSettled(threads)) return
        yield* found.host.stop(found.link.sandboxId)
        yield* Effect.logInfo("stopped the sandbox of a settled thread", found.link.sandboxId)
      })

    const wakeThreadMachine = (environmentId: string) =>
      Effect.gen(function* () {
        if (waking.has(environmentId)) return
        const found = yield* threadSandbox(environmentId)
        if (found === undefined) return
        waking.add(environmentId)
        yield* found.host
          .wake(found.link.sandboxId)
          .pipe(
            Effect.andThen(environments.reconnect(environmentId)),
            Effect.ensuring(Effect.sync(() => waking.delete(environmentId))),
          )
      })

    const stopQuietly = (environmentId: string) =>
      stopWhenSettled(environmentId).pipe(quietly("could not stop a settled thread's sandbox"))

    yield* environments.hook({
      pushed: (environmentId, event) => (endsThread(event) ? stopQuietly(environmentId) : Effect.void),
      answered: (environmentId, method) => (ENDING_METHODS.has(method) ? stopQuietly(environmentId) : Effect.void),
      offlineMutation: (environmentId) =>
        wakeThreadMachine(environmentId).pipe(quietly("could not resume a thread's sandbox")),
    })

    const saveSnapshot = ({ sandbox, name }: SandboxSnapshotSave) =>
      Effect.flatMap(hostOf(hosts, sandbox.provider), (host) =>
        host.saveSnapshot === null
          ? Effect.fail(
              new SandboxError({ message: `HinaCode cannot save ${PROVIDER_NAMES[host.provider]} snapshots yet.` }),
            )
          : host.saveSnapshot(sandbox.id, name),
      )

    return Sandboxes.of({ list, options, act, connect, forThread, startThread, saveSnapshot })
  })

export const layer = (env: Readonly<Record<string, string | undefined>>) => Layer.effect(Sandboxes, make(env))
