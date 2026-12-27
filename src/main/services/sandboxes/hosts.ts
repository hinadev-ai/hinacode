import { randomUUID } from "node:crypto"
import { Effect, Option, Schema } from "effect"
import {
  type Sandbox,
  type SandboxCreate,
  type SandboxCreateOptions,
  SandboxProvider,
  type SandboxState,
  SandboxUse,
} from "../../../shared/domain.ts"
import { Boat, BOAT_SIZES, type BoatClient, isBoatReady } from "../boat/Boat.ts"
import { Instabox, type InstaboxClient, isInstaboxReady } from "../instabox/Instabox.ts"

export class SandboxError extends Schema.TaggedError<SandboxError>()("SandboxError", { message: Schema.String }) {}

export class SandboxNotConfiguredError extends Schema.TaggedError<SandboxNotConfiguredError>()(
  "SandboxNotConfiguredError",
  { provider: SandboxProvider },
) {
  override get message(): string {
    return `No ${PROVIDER_NAMES[this.provider]} API key. Add one in Settings > Sandboxes.`
  }
}

export const PROVIDER_NAMES: Record<SandboxProvider, string> = { boat: "boat.dev", instabox: "InstaBox" }

export const USE_LABEL = "hinacode"
export const LINK_LABEL = "hinacode-link"

const ONE_SHOT_DELETE_AFTER_SECONDS = 86_400
const SETUP_SCRIPT_TIMEOUT_SECONDS = 600
const EXTRACT_TIMEOUT_SECONDS = 120

export type ListedSandbox = Omit<Sandbox, "environmentId" | "kept"> & { readonly link: string | null }

export interface SandboxExec {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

export interface SandboxSsh {
  readonly user: string
  readonly host: string
  readonly port: number
  readonly hostKey: string
}

export type GitHubAccess = "passed" | "notConnected" | "withheld"

export interface SandboxHost<Create> {
  readonly provider: SandboxProvider
  readonly list: Effect.Effect<ReadonlyArray<ListedSandbox>, SandboxError>
  readonly options: Effect.Effect<SandboxCreateOptions, SandboxError>
  readonly githubAccess: ((create: Create) => Effect.Effect<GitHubAccess, SandboxError>) | null
  readonly waitForSetupScript: ((id: string) => Effect.Effect<void, SandboxError>) | null
  readonly create: (create: Create, use: SandboxUse, link: string | null) => Effect.Effect<string, SandboxError>
  readonly wake: (id: string) => Effect.Effect<void, SandboxError>
  readonly stop: (id: string) => Effect.Effect<void, SandboxError>
  readonly remove: (id: string) => Effect.Effect<void, SandboxError>
  readonly exec: (id: string, script: string, timeoutSeconds: number) => Effect.Effect<SandboxExec, SandboxError>
  readonly writeFile: (id: string, path: string, bytes: Uint8Array) => Effect.Effect<void, SandboxError>
  readonly extractInHome: (id: string, tar: Uint8Array) => Effect.Effect<void, SandboxError>
  readonly saveSnapshot: ((id: string, name: string) => Effect.Effect<void, SandboxError>) | null
  readonly authorizeSsh: ((id: string, publicKey: string) => Effect.Effect<SandboxSsh, SandboxError>) | null
  readonly publish: (id: string, port: number) => Effect.Effect<string, SandboxError>
  readonly nameOf: (id: string) => Effect.Effect<string, SandboxError>
  readonly serveHost: string | null
}

export type BoatHost = SandboxHost<Extract<SandboxCreate, { provider: "boat" }>>
export type InstaboxHost = SandboxHost<Extract<SandboxCreate, { provider: "instabox" }>>

const asSandboxError = <A, R>(effect: Effect.Effect<A, { readonly message: string }, R>) =>
  Effect.mapError(effect, (error) => new SandboxError({ message: error.message }))

const decodeUse = Schema.decodeUnknownOption(SandboxUse)
const useOf = (labels: Readonly<Record<string, string>> | null | undefined) =>
  Option.getOrNull(decodeUse(labels?.[USE_LABEL]))

const labelsOf = (use: SandboxUse, link: string | null) => ({
  [USE_LABEL]: use,
  ...(link !== null && { [LINK_LABEL]: link }),
})

const text = new TextDecoder()

const STOPPED_BOAT_STATES = ["archived", "archiving", "stopped"]

const boatState = (state: string): SandboxState => {
  if (isBoatReady(state)) return "running"
  if (state === "stopped" || state === "archived") return "stopped"
  if (state === "archiving" || state === "stopping") return "stopping"
  if (state === "error" || state === "failed") return "failed"
  return "starting"
}

const noLogins = (snapshot: string) =>
  new SandboxError({
    message: `The new sandbox holds no logins from your boat account, so an agent on it could not sign in. ${
      snapshot === ""
        ? "Add them at boat.dev."
        : `The snapshot "${snapshot}" was saved without them. Save it again from a sandbox that has them, or pick another in Settings > Sandboxes.`
    }`,
  })

export const boatHost = (client: BoatClient): BoatHost => ({
  provider: "boat",
  list: asSandboxError(client.listAll()).pipe(
    Effect.map((sandboxes) =>
      sandboxes
        .filter((sandbox) => sandbox.state !== "cancelled")
        .map((sandbox) => {
          const size = BOAT_SIZES.find((candidate) => candidate.name === sandbox.type)
          return {
            provider: "boat" as const,
            id: sandbox.id,
            name: sandbox.name || sandbox.id,
            state: boatState(sandbox.state),
            cpus: size?.cpus ?? null,
            memoryMiB: size?.memoryMiB ?? null,
            use: useOf(sandbox.labels),
            link: sandbox.labels?.[LINK_LABEL] ?? null,
          }
        }),
    ),
  ),
  options: asSandboxError(
    Effect.all([client.environments(), client.readySnapshots()], { concurrency: "unbounded" }),
  ).pipe(
    Effect.map(([environments, snapshots]) => ({
      provider: "boat" as const,
      configured: true as const,
      environments: environments.map(({ name, isDefault }) => ({ name, isDefault: isDefault ?? false })),
      snapshots,
    })),
  ),
  githubAccess: ({ noEnv, environment }) =>
    noEnv
      ? Effect.succeed("withheld")
      : asSandboxError(
          Effect.all([client.environments(), client.hasGitHubAccess()], { concurrency: "unbounded" }),
        ).pipe(
          Effect.map(([environments, isConnected]) => {
            const chosen = environments.find(({ name, isDefault }) =>
              environment === "" ? isDefault === true : name === environment,
            )
            if (chosen?.bringsGitHubToken === true) return "passed"
            if (chosen?.safeForThirdParties === true || chosen?.passGithub === false) return "withheld"
            return isConnected ? "passed" : "notConnected"
          }),
        ),
  waitForSetupScript: (id) =>
    asSandboxError(client.waitForSetupScript(id)).pipe(
      Effect.flatMap((status) =>
        status === "done" ? Effect.void : Effect.logWarning("a sandbox's setup script did not finish", { id, status }),
      ),
    ),
  create: (create, use, link) =>
    asSandboxError(
      client.createSandbox({
        type: create.type,
        labels: labelsOf(use, link),
        ttlSeconds: create.autoStopHours === null ? null : create.autoStopHours * 3600,
        noEnv: create.noEnv,
        snapshots: create.snapshots,
        monitoring: create.monitoring,
        ...(create.name.trim() !== "" && { name: create.name.trim() }),
        ...(create.from.trim() !== "" && { from: create.from.trim() }),
        ...(create.environment !== "" && { environment: create.environment }),
        ...(create.setupScript.trim() !== "" && { setupScript: create.setupScript }),
      }),
    ).pipe(
      Effect.map(({ id }) => id),
      Effect.tap((id) =>
        use === "machine" || create.noEnv
          ? Effect.void
          : asSandboxError(client.getSandbox(id)).pipe(
              Effect.flatMap(({ holdsCreatorLogins }) =>
                holdsCreatorLogins === false ? Effect.fail(noLogins(create.from.trim())) : Effect.void,
              ),
              Effect.onError(() => Effect.ignore(client.remove(id))),
            ),
      ),
    ),
  wake: (id) =>
    asSandboxError(
      Effect.flatMap(client.getSandbox(id), (sandbox) => {
        if (isBoatReady(sandbox.state)) return Effect.void
        if (STOPPED_BOAT_STATES.includes(sandbox.state)) return Effect.asVoid(client.resume(id, {}))
        return Effect.asVoid(client.waitReady(id))
      }),
    ),
  stop: (id) => asSandboxError(client.stop(id)),
  remove: (id) => asSandboxError(client.remove(id)),
  exec: (id, script, timeoutSeconds) =>
    asSandboxError(client.exec(id, { script, timeoutSeconds })).pipe(
      Effect.map((result) => ({
        exitCode: result.exitCode,
        stdout: text.decode(result.stdout),
        stderr: text.decode(result.stderr),
      })),
    ),
  writeFile: (id, path, bytes) => asSandboxError(client.writeFileBytes(id, path, bytes)),
  extractInHome: (id, tar) => asSandboxError(client.putFiles(id, "~", tar)),
  saveSnapshot: (id, name) => asSandboxError(client.saveSnapshot(id, name)),
  authorizeSsh: (id, publicKey) =>
    Effect.gen(function* () {
      const { state } = yield* client.getSandbox(id)
      if (!isBoatReady(state))
        return yield* new SandboxError({ message: `The sandbox is ${boatState(state)}. Start it, then try again.` })
      return yield* client.authorizeSsh(id, publicKey)
    }).pipe(
      Effect.mapError(
        ({ _tag, message }) =>
          new SandboxError({
            message: _tag === "SandboxGoneError" ? "The sandbox no longer exists on boat.dev." : message,
          }),
      ),
    ),
  publish: (id, port) => asSandboxError(client.hostPort(id, port, { public: true, localhost: true })),
  nameOf: (id) => asSandboxError(client.getSandbox(id)).pipe(Effect.map((sandbox) => sandbox.name || id)),
  serveHost: "127.0.0.1",
})

const INSTABOX_STATES: Partial<Record<string, SandboxState>> = {
  creating: "starting",
  starting: "starting",
  resuming: "starting",
  running: "running",
  suspending: "stopping",
  stopping: "stopping",
  deleting: "stopping",
  suspended: "paused",
  stopped: "stopped",
  error: "failed",
}

const instaboxName = (name: string) => {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
  return slug === "" ? undefined : slug
}

export const instaboxHost = (client: InstaboxClient): InstaboxHost => {
  const exec = (id: string, script: string, timeoutSeconds: number) =>
    asSandboxError(client.exec(id, script, timeoutSeconds))

  const remove = (id: string) => asSandboxError(client.remove(id))

  const runSetupScript = (id: string, script: string) =>
    Effect.flatMap(exec(id, script, SETUP_SCRIPT_TIMEOUT_SECONDS), (result) =>
      result.exitCode === 0
        ? Effect.void
        : Effect.fail(
            new SandboxError({
              message: `The setup script failed (exit ${result.exitCode}).\n${result.stderr.trim().slice(-600)}`,
            }),
          ),
    )

  return {
    provider: "instabox",
    list: asSandboxError(client.list).pipe(
      Effect.map((machines) =>
        machines.map((machine) => ({
          provider: "instabox" as const,
          id: machine.id,
          name: machine.name,
          state: isInstaboxReady(machine) ? "running" : (INSTABOX_STATES[machine.state] ?? "starting"),
          cpus: machine.spec?.vcpus ?? null,
          memoryMiB: machine.spec?.memMiB ?? null,
          use: useOf(machine.metadata),
          link: machine.metadata?.[LINK_LABEL] ?? null,
        })),
      ),
    ),
    options: asSandboxError(Effect.all([client.templates, client.snapshots], { concurrency: "unbounded" })).pipe(
      Effect.map(([templates, snapshots]) => ({
        provider: "instabox" as const,
        configured: true as const,
        templates,
        snapshots,
      })),
    ),
    githubAccess: null,
    waitForSetupScript: null,
    create: (create, use, link) =>
      Effect.gen(function* () {
        const name = instaboxName(create.name)
        const { id } = yield* asSandboxError(
          client.create({
            ...(name !== undefined && { name }),
            ...("template" in create.from
              ? { templateId: create.from.template }
              : { snapshotId: create.from.snapshot }),
            metadata: labelsOf(use, link),
            secrets: create.secrets,
            ...(use === "oneShot" && { deleteAfterSeconds: ONE_SHOT_DELETE_AFTER_SECONDS }),
          }),
        )
        if (create.setupScript.trim() !== "")
          yield* runSetupScript(id, create.setupScript).pipe(Effect.tapError(() => Effect.ignore(remove(id))))
        return id
      }),
    wake: (id) =>
      asSandboxError(
        Effect.flatMap(client.get(id), (machine) => {
          if (isInstaboxReady(machine)) return Effect.void
          if (machine.state === "stopped" || machine.state === "suspended") return client.start(id)
          return client.waitReady(id)
        }),
      ),
    stop: (id) =>
      asSandboxError(
        Effect.flatMap(client.get(id), (machine) => (machine.state === "running" ? client.stop(id) : Effect.void)),
      ),
    remove,
    exec,
    writeFile: (id, path, bytes) => asSandboxError(client.writeFile(id, path, bytes)),
    extractInHome: (id, tar) =>
      Effect.gen(function* () {
        const path = `/tmp/.hinacode-${randomUUID()}.tar`
        yield* asSandboxError(client.writeFile(id, path, tar))
        const result = yield* exec(id, `tar -xf ${path} -C ~; rc=$?; rm -f ${path}; exit $rc`, EXTRACT_TIMEOUT_SECONDS)
        if (result.exitCode !== 0)
          return yield* new SandboxError({
            message: `tar exited ${result.exitCode}: ${result.stderr.trim().slice(-600)}`,
          })
      }),
    saveSnapshot: null,
    authorizeSsh: null,
    publish: (id, port) => asSandboxError(client.publish(id, port)),
    nameOf: (id) => asSandboxError(client.get(id)).pipe(Effect.map((machine) => machine.name)),
    serveHost: null,
  }
}

export interface SandboxHosts {
  readonly boat: Effect.Effect<BoatHost, SandboxNotConfiguredError | SandboxError>
  readonly instabox: Effect.Effect<InstaboxHost, SandboxNotConfiguredError | SandboxError>
}

const notConfigured = (provider: SandboxProvider) => Effect.fail(new SandboxNotConfiguredError({ provider }))

export const sandboxHosts = Effect.gen(function* () {
  const boat = yield* Effect.serviceOption(Boat)
  const instabox = yield* Effect.serviceOption(Instabox)

  return {
    boat: Option.match(boat, {
      onNone: () => notConfigured("boat"),
      onSome: (service) =>
        service.client.pipe(
          Effect.catchTag("BoatNotConfiguredError", () => notConfigured("boat")),
          Effect.mapError((error) =>
            error._tag === "SandboxNotConfiguredError" ? error : new SandboxError({ message: error.message }),
          ),
          Effect.map(boatHost),
        ),
    }),
    instabox: Option.match(instabox, {
      onNone: () => notConfigured("instabox"),
      onSome: (service) =>
        service.client.pipe(
          Effect.catchTag("InstaboxNotConfiguredError", () => notConfigured("instabox")),
          Effect.mapError((error) =>
            error._tag === "SandboxNotConfiguredError" ? error : new SandboxError({ message: error.message }),
          ),
          Effect.map(instaboxHost),
        ),
    }),
  } satisfies SandboxHosts
})

export type AnyHost = SandboxHost<never>

export const hostOf = (
  hosts: SandboxHosts,
  provider: SandboxProvider,
): Effect.Effect<AnyHost, SandboxNotConfiguredError | SandboxError> => hosts[provider]
