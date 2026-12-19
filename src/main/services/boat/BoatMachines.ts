import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { Clock, Context, Duration, Effect, Exit, Layer, Option, Schema } from "effect"
import { SqlClient } from "effect/sql"
import type { PushEvent, RpcMethod } from "../../../shared/contract.ts"
import {
  type BoatMachineConnect,
  type BoatMachineCreate,
  type BoatMachineOptions,
  type BoatSnapshotSave,
  type BoatThreadMachine,
  type Environment,
  Project,
  RelayStatus,
  Thread,
} from "../../../shared/domain.ts"
import { GitHubRepository } from "../../../shared/github.ts"
import { pairingUrl, parsePairingUrl } from "../../../shared/remote.ts"
import { DEFAULT_RELAY_SERVICE_URL } from "../../remote/relay.ts"
import {
  type EnvironmentUnauthorized,
  type ForwardedCall,
  type EnvironmentUnreachable,
  Environments,
  type InvalidPairingUrl,
} from "../Environments.ts"
import { RelayAccount } from "../RelayAccount.ts"
import type { PersistenceError } from "../errors.ts"
import type { SandboxGoneError } from "../tinyVm/sbx.ts"
import { encodeTar } from "../tinyVm/tar.ts"
import {
  Boat,
  type BoatClient,
  type BoatError,
  type BoatNotConfiguredError,
  type BoatSnapshotExpiredError,
  isBoatReady,
} from "./Boat.ts"
import { DEV_PACKAGE_PATH, type MachineRelay, machineScript } from "./machineScript.ts"
import { skillEntries } from "./skills.ts"

export class BoatMachineError extends Schema.TaggedError<BoatMachineError>()("BoatMachineError", {
  message: Schema.String,
}) {}

const MACHINE_SCRIPT_TIMEOUT_SECONDS = 300
const OUTPUT_TAIL_CHARS = 600
const LINK_POLL_INTERVAL = Duration.millis(500)
const LINK_DISCOVER_DEADLINE = Duration.seconds(15)
const LINK_FINISH_DEADLINE = Duration.seconds(20)
const THREAD_SANDBOXES_KEY = "boat.threadSandboxes"

const STOPPED_STATES = ["archived", "archiving", "stopped"]

export const THREAD_LABEL = "thread"

const text = new TextDecoder()

const ThreadEnd = Schema.Struct({
  status: Schema.String,
  settledAt: Schema.optional(Schema.NullOr(Schema.String)),
})
type ThreadEnd = typeof ThreadEnd.Type

const RemoteRelayStatus = Schema.Struct({ relay: RelayStatus })
const StoredThreadSandboxes = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))

const decodeThreadEnds = Schema.decodeUnknownOption(Schema.Array(ThreadEnd))
const decodeRemoteRelay = Schema.decodeUnknownOption(RemoteRelayStatus)
const decodeProject = Schema.decodeUnknownOption(Project)
const decodeThread = Schema.decodeUnknownOption(Thread)
const decodeRepository = Schema.decodeUnknownOption(GitHubRepository)

const createOptions = (create: BoatMachineCreate, kind: string) => ({
  type: create.type,
  labels: { hinacode: kind },
  ttlSeconds: create.autoStopHours === null ? null : create.autoStopHours * 3600,
  noEnv: create.noEnv,
  snapshots: create.snapshots,
  monitoring: create.monitoring,
  ...(create.name.trim() !== "" && { name: create.name.trim() }),
  ...(create.from.trim() !== "" && { from: create.from.trim() }),
  ...(create.environment !== "" && { environment: create.environment }),
  ...(create.setupScript.trim() !== "" && { setupScript: create.setupScript }),
})

const wake = (client: BoatClient, id: string) =>
  Effect.flatMap(client.getSandbox(id), (sandbox) => {
    if (isBoatReady(sandbox.state)) return Effect.succeed({ id })
    if (STOPPED_STATES.includes(sandbox.state)) return client.resume(id, {})
    return client.waitReady(id)
  })

const uploadDevPackage = (client: BoatClient, id: string, path: string) =>
  Effect.tryPromise({
    try: () => readFile(path),
    catch: () => new BoatMachineError({ message: `Could not read HINACODE_BOAT_PACKAGE at ${path}.` }),
  }).pipe(Effect.flatMap((bytes) => client.writeFileBytes(id, DEV_PACKAGE_PATH, bytes)))

const withoutSecrets = (output: string) => output.replace(/(token|secret)=[^&\s]+/g, "$1=REDACTED")

const install = (
  client: BoatClient,
  id: string,
  options: {
    readonly devPackage: string | undefined
    readonly relay: MachineRelay
    readonly machineName: string
  },
) =>
  Effect.gen(function* () {
    if (options.devPackage !== undefined) yield* uploadDevPackage(client, id, options.devPackage)
    const result = yield* client.exec(id, {
      script: machineScript({
        devPackage: options.devPackage !== undefined,
        relay: options.relay,
        machineName: options.machineName,
      }),
      timeoutSeconds: MACHINE_SCRIPT_TIMEOUT_SECONDS,
    })
    const pairing = parsePairingUrl(text.decode(result.stdout))
    if (result.exitCode === 0 && pairing !== null) return pairing
    const output = withoutSecrets(text.decode(result.stderr)).trim().slice(-OUTPUT_TAIL_CHARS)
    return yield* new BoatMachineError({
      message: `HinaCode did not start on the boat sandbox (exit ${result.exitCode}).${output === "" ? "" : `\n${output}`}`,
    })
  })

const quietly =
  <E>(what: string) =>
  (effect: Effect.Effect<void, E>) =>
    effect.pipe(Effect.catchCause((cause) => Effect.logWarning(what, cause)))

const removedOnFailure = <A, E, R>(acquire: Effect.Effect<A, E, R>, remove: (a: A) => Effect.Effect<void, unknown>) =>
  Effect.acquireRelease(acquire, (a, exit) =>
    Exit.isFailure(exit)
      ? remove(a).pipe(quietly("could not clean up after a failed boat machine setup"))
      : Effect.void,
  )

const createdSandbox = (client: BoatClient, create: BoatMachineCreate, kind: string) =>
  removedOnFailure(client.createSandbox(createOptions(create, kind)), ({ id }) => client.remove(id))

export const everyThreadSettled = (threads: ReadonlyArray<ThreadEnd>) =>
  threads.every(
    (thread) => thread.status === "draft" || thread.status === "archived" || (thread.settledAt ?? null) !== null,
  )

const endsThread = (event: PushEvent) =>
  event.type === "thread.updated" && (event.thread.settledAt !== null || event.thread.status === "archived")

const ENDING_METHODS: ReadonlySet<RpcMethod> = new Set<RpcMethod>(["threads.settle", "threads.archive"])

type ConnectError =
  | BoatError
  | BoatNotConfiguredError
  | BoatSnapshotExpiredError
  | SandboxGoneError
  | BoatMachineError
  | InvalidPairingUrl
  | EnvironmentUnreachable
  | EnvironmentUnauthorized
  | PersistenceError

export class BoatMachines extends Context.Service<
  BoatMachines,
  {
    readonly options: Effect.Effect<
      BoatMachineOptions,
      BoatError | BoatNotConfiguredError | BoatSnapshotExpiredError | SandboxGoneError
    >
    readonly connect: (input: BoatMachineConnect) => Effect.Effect<Environment, ConnectError>
    readonly forThread: (input: BoatThreadMachine) => Effect.Effect<Thread, ConnectError>
    readonly saveSnapshot: (
      input: BoatSnapshotSave,
    ) => Effect.Effect<void, BoatError | BoatNotConfiguredError | BoatSnapshotExpiredError | SandboxGoneError>
  }
>()("hinacode/BoatMachines") {}

const make = (env: Readonly<Record<string, string | undefined>>) =>
  Effect.gen(function* () {
    const devPackage = env["HINACODE_BOAT_PACKAGE"] || undefined
    const sql = yield* SqlClient.SqlClient
    const home = env["HOME"] || homedir()
    const boat = yield* Boat
    const configured = Effect.match(boat.client, { onFailure: () => false, onSuccess: () => true })
    const environments = yield* Environments
    const relayAccount = yield* RelayAccount
    const threadSandboxes = yield* sql<{
      value: string
    }>`SELECT value FROM setting WHERE key = ${THREAD_SANDBOXES_KEY}`.pipe(
      Effect.map((rows) => {
        const raw = rows[0]?.value
        const parsed =
          raw === undefined ? undefined : Option.getOrUndefined(Schema.decodeUnknownOption(StoredThreadSandboxes)(raw))
        return new Map<string, string>(parsed === undefined ? [] : Object.entries(parsed))
      }),
      Effect.catchCause((cause) =>
        Effect.as(Effect.logWarning("could not load boat thread sandboxes", cause), new Map<string, string>()),
      ),
    )
    const waking = new Set<string>()

    const rememberThreadSandbox = (environmentId: string, sandboxId: string) =>
      Effect.gen(function* () {
        threadSandboxes.set(environmentId, sandboxId)
        const json = yield* Schema.encodeEffect(StoredThreadSandboxes)(Object.fromEntries(threadSandboxes))
        yield* sql`
          INSERT INTO setting (key, value) VALUES (${THREAD_SANDBOXES_KEY}, ${json})
          ON CONFLICT (key) DO UPDATE SET value = excluded.value
        `
      }).pipe(quietly("could not save boat thread sandboxes"))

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

    const options = Effect.gen(function* () {
      if (!(yield* configured)) return { configured: false } as const
      const client = yield* boat.client
      const [sandboxes, boatEnvironments, snapshots] = yield* Effect.all(
        [client.listAll(), client.environments(), client.savedSnapshots()],
        { concurrency: "unbounded" },
      )
      return {
        configured: true,
        sandboxes: sandboxes
          .filter((sandbox) => sandbox.state !== "cancelled")
          .map(({ id, name, state, type }) => ({ id, name, state, type })),
        environments: boatEnvironments.map(({ name, isDefault }) => ({ name, isDefault: isDefault ?? false })),
        snapshots: snapshots.filter((snapshot) => snapshot.status === "ready").map((snapshot) => snapshot.name),
      } as const
    })

    const copySkills = (client: BoatClient, id: string) =>
      Effect.gen(function* () {
        const entries = yield* skillEntries(home)
        if (entries.length > 0) yield* client.putFiles(id, "~", encodeTar(entries))
      }).pipe(quietly("could not copy the desktop's skills into a boat sandbox"))

    const newSandbox = (client: BoatClient, create: BoatMachineCreate, kind: string) =>
      createdSandbox(client, create, kind).pipe(Effect.tap(({ id }) => copySkills(client, id)))

    const pair = (client: BoatClient, id: string, relay: MachineRelay) =>
      Effect.gen(function* () {
        const sandbox = yield* client.getSandbox(id)
        const { port, key, secret } = yield* install(client, id, {
          devPackage,
          relay,
          machineName: sandbox.name,
        })
        const hosted = yield* client.hostPort(id, port, { public: true, localhost: true })
        const host = URL.parse(hosted)?.hostname
        if (host === undefined)
          return yield* new BoatMachineError({ message: "boat answered an unexpected public URL for the machine." })
        return yield* environments.add({
          name: sandbox.name,
          pairingUrl: pairingUrl({ hosts: [host], port: 443, relay: host, key, secret }),
        })
      })

    const pairedOnce = (client: BoatClient, id: string, relay: MachineRelay) =>
      removedOnFailure(pair(client, id, relay), (environment) => environments.remove(environment.id))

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
            if (relay.state === "connected" || relay.state === "connecting" || relay.state === "paused") return true
            if (relay.state === "linking" && relay.userCode !== approvedCode) {
              const approved = yield* relayAccount.approveOwnLink(relay.userCode)
              if (!approved) return false
              approvedCode = relay.userCode
              deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(LINK_FINISH_DEADLINE)
            }
          }
          if ((yield* Clock.currentTimeMillis) >= deadline) {
            yield* Effect.logWarning("boat sandbox did not finish linking to the relay in time", environmentId)
            return false
          }
          yield* Effect.sleep(LINK_POLL_INTERVAL)
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.as(Effect.logWarning("could not link the boat sandbox to the relay", cause), false),
        ),
      )

    const forwarded = <A>(environmentId: string, call: ForwardedCall, decode: (u: unknown) => Option.Option<A>) =>
      Effect.gen(function* () {
        const envelope = yield* environments.forward(environmentId, call)
        if ("error" in envelope) return yield* new BoatMachineError({ message: envelope.error.message })
        const result = Option.getOrUndefined(decode(envelope.result))
        if (result === undefined)
          return yield* new BoatMachineError({
            message: `The boat machine answered an unexpected ${call.method} result.`,
          })
        return result
      })

    const connect = (input: BoatMachineConnect) =>
      Effect.gen(function* () {
        const client = yield* boat.client
        const relay = yield* relayConfig
        const { id } =
          "create" in input.sandbox
            ? yield* newSandbox(client, input.sandbox.create, "machine")
            : yield* wake(client, input.sandbox.id)
        const environment = yield* pair(client, id, relay)
        if (relay.mode === "relay") yield* linkRelay(environment.id)
        return environment
      }).pipe(Effect.scoped)

    const forThread = (input: BoatThreadMachine) =>
      Effect.gen(function* () {
        const [owner = "", name = ""] = input.repository.split("/")
        const repository = Option.getOrUndefined(decodeRepository({ owner, name }))
        if (repository === undefined)
          return yield* new BoatMachineError({ message: "A boat sandbox needs a project with a GitHub repository." })
        const client = yield* boat.client
        const relay = yield* relayConfig
        const { id } = yield* newSandbox(client, input.create, THREAD_LABEL)
        const environment = yield* pairedOnce(client, id, relay)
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
        const draft = yield* forwarded(
          environment.id,
          { method: "threads.draft", payload: { projectId: project.id } },
          decodeThread,
        )
        yield* rememberThreadSandbox(environment.id, id)
        if (relay.mode === "relay") yield* linkRelay(environment.id)
        return draft
      }).pipe(Effect.scoped)

    const threadSandbox = (client: BoatClient, environmentId: string) =>
      Effect.gen(function* () {
        const known = threadSandboxes.get(environmentId)
        if (known !== undefined) return known
        const { clouds } = yield* environments.list
        const host = clouds.find((cloud) => cloud.id === environmentId)?.host
        if (host === undefined) return undefined
        const sandboxes = yield* client.listAll()
        const found = sandboxes.find(
          (sandbox) =>
            sandbox.labels["hinacode"] === THREAD_LABEL &&
            sandbox.subdomain !== "" &&
            host.startsWith(`${sandbox.subdomain}-`),
        )
        if (found !== undefined) yield* rememberThreadSandbox(environmentId, found.id)
        return found?.id
      })

    const stopWhenSettled = (environmentId: string) =>
      Effect.gen(function* () {
        if (!(yield* configured)) return
        const client = yield* boat.client
        const id = yield* threadSandbox(client, environmentId)
        if (id === undefined) return
        const envelope = yield* environments.forward(environmentId, { method: "threads.list", payload: undefined })
        const threads = "error" in envelope ? undefined : Option.getOrUndefined(decodeThreadEnds(envelope.result))
        if (threads === undefined)
          return yield* Effect.logWarning("could not read the threads of a boat thread machine", environmentId)
        if (!everyThreadSettled(threads)) return
        yield* client.stop(id)
        yield* Effect.logInfo("stopped the boat sandbox of a settled thread", id)
      })

    const wakeThreadMachine = (environmentId: string) =>
      Effect.gen(function* () {
        if (waking.has(environmentId) || !(yield* configured)) return
        const client = yield* boat.client
        const id = yield* threadSandbox(client, environmentId)
        if (id === undefined) return
        waking.add(environmentId)
        yield* wake(client, id).pipe(
          Effect.andThen(environments.reconnect(environmentId)),
          Effect.ensuring(Effect.sync(() => waking.delete(environmentId))),
        )
      })

    const stopQuietly = (environmentId: string) =>
      stopWhenSettled(environmentId).pipe(quietly("could not stop a settled thread's boat sandbox"))

    yield* environments.hook({
      pushed: (environmentId, event) => (endsThread(event) ? stopQuietly(environmentId) : Effect.void),
      answered: (environmentId, method) => (ENDING_METHODS.has(method) ? stopQuietly(environmentId) : Effect.void),
      offlineMutation: (environmentId) =>
        wakeThreadMachine(environmentId).pipe(quietly("could not resume a thread's boat sandbox")),
    })

    const saveSnapshot = ({ sandboxId, name }: BoatSnapshotSave) =>
      Effect.flatMap(boat.client, (client) => client.saveSnapshot(sandboxId, name))

    return BoatMachines.of({ options, connect, forThread, saveSnapshot })
  })

export const layer = (env: Readonly<Record<string, string | undefined>>) => Layer.effect(BoatMachines, make(env))
