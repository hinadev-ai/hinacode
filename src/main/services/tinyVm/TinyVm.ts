import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import type { Socket } from "node:net"
import { join } from "node:path"
import {
  Cause,
  Context,
  Deferred,
  type Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import type { PushEvent } from "../../../shared/contract.ts"
import {
  BoatVmSize,
  defaultSettings,
  type ThreadVm,
  type VmAudio,
  type VmAudioChunk,
  type VmAudioEncoding,
  type VmControl,
  type VmHostStatus,
  type VmProfile,
  type VmProvider,
  type VmScreenChunk,
} from "../../../shared/domain.ts"
import {
  Boat,
  type BoatClient,
  BoatError,
  BoatSnapshotExpiredError,
  isBoatReady,
  missingSnapshotMessage,
} from "../boat/Boat.ts"
import { Events, PushBroadcast } from "../Events.ts"
import { Projects } from "../Projects.ts"
import { Settings } from "../Settings.ts"
import { Threads } from "../Threads.ts"
import {
  type BoatAudioEndpoint,
  openBoatAudio,
  openSbxAudio,
  prepareBoatAudio,
  VM_AUDIO_CHANNELS,
  VM_AUDIO_RATE,
  type VmAudioLink,
} from "./audio.ts"
import { encodeAction, handshake, type VmAction, VmInputError, writeSteps } from "./rfb.ts"
import {
  type ExecInput,
  type ExecResult,
  type LoginSource,
  readLogin,
  SandboxGoneError,
  type SbxClient,
  SbxError,
  sbxClient,
} from "./sbx.ts"
import { decodeTar, encodeTar, readTree, type WrittenTree, writeTree } from "./tar.ts"
import { ignoredKeyError, xdotoolScript } from "./xdotool.ts"

type SandboxClientError = SandboxGoneError | SbxError | BoatError | BoatSnapshotExpiredError

interface SandboxClient {
  readonly url: string
  readonly status: Effect.Effect<{ readonly sandboxes: number; readonly maxSandboxes: number }, SandboxClientError>
  readonly create: (
    template: string,
    env?: Readonly<Record<string, string>>,
  ) => Effect.Effect<{ readonly id: string }, SandboxClientError>
  readonly templates: Effect.Effect<
    ReadonlyArray<{ readonly name: string; readonly cpus: number; readonly memoryMiB: number }>,
    SandboxClientError
  >
  readonly get: (id: string) => Effect.Effect<{ readonly id: string }, SandboxClientError>
  readonly remove: (id: string) => Effect.Effect<void, SandboxClientError>
  readonly exec: (id: string, input: ExecInput) => Effect.Effect<ExecResult, SandboxClientError>
  readonly putFiles: (id: string, guestPath: string, tar: Uint8Array) => Effect.Effect<void, SandboxClientError>
  readonly getFiles: (id: string, guestPath: string, maxBytes?: number) => Effect.Effect<Uint8Array, SandboxClientError>
}

export class VmError extends Schema.TaggedError<VmError>()("VmError", { message: Schema.String }) {}

export interface VmStartChoice {
  readonly template?: string | undefined
  readonly snapshot?: string | null | undefined
}

interface VmMachine {
  readonly template: string
  readonly snapshot: string | null
}

interface VmExec {
  readonly command: string
  readonly timeoutSeconds: number
  readonly background: boolean
}

export class TinyVm extends Context.Service<
  TinyVm,
  {
    readonly enabled: () => boolean
    readonly get: (threadId: string) => Effect.Effect<ThreadVm>
    readonly start: (threadId: string, choice?: VmStartChoice) => Effect.Effect<ThreadVm>
    readonly stop: (threadId: string) => Effect.Effect<void>
    readonly setControl: (threadId: string, control: VmControl) => Effect.Effect<ThreadVm>
    readonly host: Effect.Effect<VmHostStatus>
    readonly desktopUrl: (threadId: string) => Effect.Effect<string, VmError>
    readonly screenshot: (threadId: string) => Effect.Effect<Uint8Array, VmError>
    readonly act: (threadId: string, actions: ReadonlyArray<VmAction>) => Effect.Effect<"done" | "handedBack", VmError>
    readonly handOver: (threadId: string, request: string) => Effect.Effect<void, VmError>
    readonly exec: (threadId: string, input: VmExec) => Effect.Effect<ExecResult, VmError>
    readonly dropFiles: (
      threadId: string,
      hostPaths: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<string>, VmError>
    readonly takeDropped: (threadId: string) => Effect.Effect<ReadonlyArray<string>>
    readonly pullFiles: (threadId: string, guestPath: string) => Effect.Effect<WrittenTree, VmError>
    readonly saveProfile: (threadId: string) => Effect.Effect<void, VmError>
    readonly openScreen: (threadId: string, streamId: string) => Effect.Effect<void, VmError>
    readonly readScreen: (streamId: string, offset: number) => Effect.Effect<VmScreenChunk, VmError>
    readonly sendScreen: (streamId: string, data: Uint8Array) => Effect.Effect<void>
    readonly closeScreen: (streamId: string) => Effect.Effect<void>
    readonly audio: (threadId: string, after: number, encoding?: VmAudioEncoding) => Effect.Effect<VmAudio, VmError>
  }
>()("hinacode/TinyVm") {}

const VNC_PORT = 5900
const STOPPED_BY_USER = "The user stopped the VM. Call the tool again to start a fresh one."
const PROFILE_GUEST_ARCHIVE = "hinacode-chromium-profile.tgz"
const PROFILE_STORE = "chromium-profile.tgz"
const PROFILE_META = "chromium-profile.json"
const PROFILE_SCRIPT_TIMEOUT_SECONDS = 120
const PROFILE_SAVE_ON_STOP: Duration.Input = "60 seconds"
const PROFILE_SAVE_ON_QUIT: Duration.Input = "2 seconds"
const QUIT_TIMEOUT: Duration.Input = "3 seconds"
const SETUP_SCRIPT_TIMEOUT_SECONDS = 600
const COPY_ONLY_CLIPBOARD_SCRIPT = "vncconfig -display :0 -set SendPrimary=0"
const SETUP_OUTPUT_TAIL = 2000
const PROFILE_EXCLUDES = [
  "chromium/*/Cache",
  "chromium/*/Code Cache",
  "chromium/*/GPUCache",
  "chromium/ShaderCache",
  "chromium/GrShaderCache",
  "chromium/component_crx_cache",
  "chromium/Singleton*",
  "chromium/Crash Reports",
  "chromium/BrowserMetrics*",
]
  .map((pattern) => `--exclude='${pattern}'`)
  .join(" ")

const PROFILE_ABSENT_EXIT = 42

const profileSaveScript = (quiesce: boolean) =>
  [
    `[ -d ~/.config/chromium ] || exit ${PROFILE_ABSENT_EXIT}`,
    ...(quiesce ? ["pkill -TERM chromium 2>/dev/null; sleep 1"] : []),
    "sync",
    `tar -czf /tmp/${PROFILE_GUEST_ARCHIVE} -C ~/.config ${PROFILE_EXCLUDES} chromium`,
  ].join("\n")

const PROFILE_RESTORE_SCRIPT = [
  "set -e",
  "was_cdp=0; curl -fsS http://127.0.0.1:9222/json/version >/dev/null 2>&1 && was_cdp=1",
  "pkill -TERM chromium 2>/dev/null || true",
  "for _ in $(seq 20); do pgrep chromium >/dev/null || break; sleep 0.25; done",
  "pkill -KILL chromium 2>/dev/null || true",
  "rm -rf ~/.config/chromium",
  "mkdir -p ~/.config",
  `tar -xzf /tmp/${PROFILE_GUEST_ARCHIVE} -C ~/.config`,
  `rm -f ~/.config/chromium/Singleton* /tmp/${PROFILE_GUEST_ARCHIVE}`,
  'if [ "$was_cdp" = 1 ] && command -v sbx-browser >/dev/null; then sbx-browser >/dev/null 2>&1 || true; fi',
].join("\n")

const DROP_DIR = "Downloads"
export const MAX_TRANSFER_BYTES = 200 * 1024 * 1024
const PULLED_DIR = "pulled"
export const SCREENSHOT_SCRIPT = "import -window root png:-"
const SCREENSHOT_TIMEOUT_SECONDS = 30
const BOAT_SANDBOXES_FILE = "boat-sandboxes.json"
const BOAT_PREPARE_SCRIPT = [
  "command -v xdotool >/dev/null && command -v import >/dev/null && exit 0",
  "sudo apt-get update -qq && sudo apt-get install -y -qq xdotool imagemagick wmctrl xclip",
].join("\n")
const BOAT_PREPARE_TIMEOUT_SECONDS = 600
const BoatSandboxMap = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))
const isBoatSize = Schema.is(BoatVmSize)
const SCREEN_BATCH_MS = 16
const SCREEN_READ_MAX = 1024 * 1024
const SCREEN_UNREAD_MAX = 2 * 1024 * 1024
const SCREEN_READ_WAIT = "1 second"
export const SCREEN_LEASE = "10 seconds"
export const HAND_BACK_GRACE = "2 seconds"
const AUDIO_WAIT_MS = 1000
const AUDIO_RING_BYTES = 2 * VM_AUDIO_RATE * VM_AUDIO_CHANNELS * 2
const AUDIO_RING_MAX_CHUNKS = 100
export const AUDIO_LEASE: Duration.Input = "10 seconds"

interface AudioSession {
  readonly key: string
  readonly owner: string
  readonly sandboxId: string
  readonly ring: Array<{ readonly sequence: number; readonly data: string; readonly bytes: number }>
  readonly waiters: Set<() => void>
  ringBytes: number
  trimmedThrough: number
  closed: boolean
  endReason: string | undefined
  readers: number
  lease: Fiber.Fiber<void> | undefined
  connectFiber: Fiber.Fiber<void> | undefined
  readonly link: Deferred.Deferred<VmAudioLink, VmError>
  opened: VmAudioLink | undefined
}

const audioKey = (owner: string, encoding: VmAudioEncoding) => `${owner}:${encoding}`

const NONE: ThreadVm = { status: "none" }

interface Screen {
  readonly threadId: string
  readonly socket: Socket
  unread: Array<Uint8Array>
  readFrom: number
  unreadSize: number
  ended: boolean
  readers: number
  wake: (() => void) | undefined
  batch: ReturnType<typeof setTimeout> | undefined
  lease: Fiber.Fiber<void> | undefined
}

const SCREEN_CLOSED: VmScreenChunk = { status: "closed" }

const takeUnread = (screen: Screen) => {
  const parts: Array<Uint8Array> = []
  let size = 0
  for (const chunk of screen.unread) {
    const room = SCREEN_READ_MAX - size
    if (room <= 0) break
    const part = chunk.length > room ? chunk.subarray(0, room) : chunk
    parts.push(part)
    size += part.length
  }
  return Buffer.concat(parts, size)
}

const acknowledge = (screen: Screen, offset: number) => {
  let drop = offset - screen.readFrom
  if (drop < 0 || drop > screen.unreadSize) return false
  screen.readFrom = offset
  screen.unreadSize -= drop
  while (drop > 0) {
    const first = screen.unread[0]!
    if (first.length <= drop) {
      screen.unread.shift()
      drop -= first.length
    } else {
      screen.unread[0] = first.subarray(drop)
      drop = 0
    }
  }
  if (screen.socket.isPaused() && screen.unreadSize < SCREEN_UNREAD_MAX / 2) screen.socket.resume()
  return true
}

const toVmError = (error: { readonly message: string }) => new VmError({ message: error.message })

const BOT_OWNER_PREFIX = "bot-"

const botOwnerOf = (projectId: string) => `${BOT_OWNER_PREFIX}${projectId}`

const botProjectIdOf = (owner: string) =>
  owner.startsWith(BOT_OWNER_PREFIX) ? owner.slice(BOT_OWNER_PREFIX.length) : null

const releasedEventOf = (event: typeof PushEvent.Encoded) => {
  if (event.type === "thread.removed") return { kind: "removed" as const, threadId: event.id }
  if (event.type === "thread.updated" && event.thread.status === "archived") {
    return { kind: "archived" as const, threadId: event.thread.id, projectId: event.thread.projectId }
  }
  return undefined
}

const endGracefully = (socket: Socket) =>
  Effect.callback<void>((resume) => {
    socket.once("close", () => resume(Effect.void))
    socket.end()
  }).pipe(Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.void }))

const writeStoredProfile = (dataDir: string, bytes: Uint8Array, template: string): Effect.Effect<void, VmError> =>
  Effect.tryPromise({
    try: async () => {
      await mkdir(dataDir, { recursive: true })
      const temp = join(dataDir, `${PROFILE_STORE}.${process.pid}.tmp`)
      await writeFile(temp, bytes, { mode: 0o600 })
      await rename(temp, join(dataDir, PROFILE_STORE))
      await writeFile(join(dataDir, PROFILE_META), JSON.stringify({ savedAt: new Date().toISOString(), template }), {
        mode: 0o600,
      })
    },
    catch: (cause) => cause,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new VmError({
          message: `Could not store the browser profile on this machine: ${cause instanceof Error ? cause.message : String(cause)}`,
        }),
    ),
  )

const make = (source: LoginSource, dataDir: string, desktopRedirect = true, audioLease: Duration.Input = AUDIO_LEASE) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const events = yield* Events
    const broadcast = yield* PushBroadcast
    const settings = yield* Settings
    const boatService = yield* Effect.serviceOption(Boat)
    const threadsService = yield* Effect.serviceOption(Threads)
    const projectsService = yield* Effect.serviceOption(Projects)

    const vms = new Map<string, ThreadVm>()
    const creations = new Map<string, Deferred.Deferred<ThreadVm>>()
    const waiting = new Map<string, number>()
    const dropped = new Map<string, Array<string>>()
    const handBacks = new Map<string, Deferred.Deferred<void>>()
    const screens = new Map<string, Screen>()
    const openingScreens = new Set<string>()
    const audios = new Map<string, AudioSession>()
    const boatAudioEndpoints = new Map<string, Deferred.Deferred<BoatAudioEndpoint, VmError>>()
    let audioSequence = 0
    const experimental = yield* settings.get.pipe(
      Effect.map((value) => value.experimental),
      Effect.orElseSucceed(() => defaultSettings.experimental),
    )
    let enabled = experimental.tinyVm
    let provider: VmProvider = experimental.tinyVmProvider
    let boatSize: BoatVmSize = experimental.tinyVmBoatSize
    let boatSnapshot = experimental.tinyVmBoatSnapshot
    let configuredTemplate = experimental.tinyVmTemplate.trim() || "default"
    let configuredEnv = experimental.tinyVmEnv
    let setupScript = experimental.tinyVmSetupScript
    let profileEnabled = experimental.tinyVmProfile
    let profileOwner: string | undefined
    const profileSaves = yield* Semaphore.make(1)
    const boatMapLock = yield* Semaphore.make(1)

    const current = (owner: string) => vms.get(owner) ?? NONE

    const runFork = Effect.runForkWith(yield* Effect.context<never>())

    const isBotProject = (projectId: string): Effect.Effect<boolean> =>
      Option.match(projectsService, {
        onNone: () => Effect.succeed(false),
        onSome: (projects) =>
          projects.get(projectId).pipe(
            Effect.map((project) => project.kind === "bot"),
            Effect.catch(() => Effect.succeed(false)),
          ),
      })

    const ownerOf = (threadId: string): Effect.Effect<string> => {
      if (Option.isNone(threadsService) || Option.isNone(projectsService)) return Effect.succeed(threadId)
      const threads = threadsService.value
      const projects = projectsService.value
      return threads.get(threadId).pipe(
        Effect.flatMap((thread) =>
          projects
            .get(thread.projectId)
            .pipe(Effect.map((project) => (project.kind === "bot" ? botOwnerOf(project.id) : threadId))),
        ),
        Effect.catch(() => Effect.succeed(threadId)),
      )
    }

    const activeThreadsOfBot = (projectId: string): Effect.Effect<ReadonlyArray<string>> =>
      Option.match(threadsService, {
        onNone: () => Effect.succeed([]),
        onSome: (threads) =>
          threads.list.pipe(
            Effect.map((all) =>
              all.filter((thread) => thread.projectId === projectId && thread.status !== "archived").map((t) => t.id),
            ),
            Effect.catch(() => Effect.succeed([])),
          ),
      })

    const setVm = (owner: string, vm: ThreadVm) =>
      Effect.gen(function* () {
        if (vm.status === "none") vms.delete(owner)
        else vms.set(owner, vm)
        if (!(vm.status === "running" && vm.control === "user")) {
          const handBack = handBacks.get(owner)
          handBacks.delete(owner)
          if (handBack) Deferred.doneUnsafe(handBack, Exit.void)
        }
        const botProjectId = botProjectIdOf(owner)
        if (botProjectId === null) {
          yield* events.publish({ type: "vm.updated", threadId: owner, vm })
          return
        }
        const activeThreads = yield* activeThreadsOfBot(botProjectId)
        yield* Effect.forEach(activeThreads, (threadId) => events.publish({ type: "vm.updated", threadId, vm }), {
          discard: true,
        })
      })

    const sbxClientEffect = readLogin(source).pipe(Effect.map(sbxClient), Effect.mapError(toVmError))
    const boatClientEffect: Effect.Effect<BoatClient, VmError> = Option.match(boatService, {
      onNone: () => Effect.fail(new VmError({ message: "Boat is not available in this build." })),
      onSome: (boat) => boat.client.pipe(Effect.mapError(toVmError)),
    })
    const hostSandbox = Option.match(boatService, { onNone: () => undefined, onSome: (boat) => boat.hostSandbox })
    const stopsWithVm = (sandboxId: string) => sandboxId !== hostSandbox
    const clientFor = (vmProvider: VmProvider): Effect.Effect<SandboxClient, VmError> =>
      vmProvider === "boat" ? boatClientEffect : sbxClientEffect

    const releaseProfileOwner = (threadId: string) => {
      if (profileOwner === threadId) profileOwner = undefined
    }

    const readStoredProfile: Effect.Effect<Uint8Array | undefined> = Effect.tryPromise({
      try: () => readFile(join(dataDir, PROFILE_STORE)),
      catch: (cause) => cause,
    }).pipe(
      Effect.map((bytes) => bytes as Uint8Array),
      Effect.catch((cause) =>
        (cause as NodeJS.ErrnoException).code === "ENOENT"
          ? Effect.succeed(undefined)
          : Effect.as(Effect.logWarning("tiny vm: cannot read the stored browser profile", String(cause)), undefined),
      ),
    )

    const restoreProfile = (sbx: SandboxClient, sandboxId: string): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const stored = yield* readStoredProfile
        if (stored === undefined) return true
        const wrapped = encodeTar([
          {
            type: "file",
            path: PROFILE_GUEST_ARCHIVE,
            data: stored,
            mode: 0o600,
            mtime: Math.floor(Date.now() / 1000),
          },
        ])
        yield* sbx.putFiles(sandboxId, "/tmp", wrapped)
        const result = yield* sbx.exec(sandboxId, {
          script: PROFILE_RESTORE_SCRIPT,
          timeoutSeconds: PROFILE_SCRIPT_TIMEOUT_SECONDS,
        })
        if (result.exitCode !== 0)
          return yield* new VmError({
            message: `restoring the browser profile failed: ${Buffer.from(result.stderr).toString().trim()}`,
          })
        return true
      }).pipe(
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning("tiny vm: browser profile restore failed, starting with a fresh profile", error.message),
            false,
          ),
        ),
      )

    const prepareProfile = (threadId: string, sbx: SandboxClient, sandboxId: string): Effect.Effect<VmProfile> =>
      Effect.suspend(() => {
        if (!profileEnabled) return Effect.succeed<VmProfile>("off")
        const role: VmProfile =
          profileOwner === undefined
            ? ((profileOwner = threadId), "owner")
            : profileOwner === threadId
              ? "owner"
              : "copy"
        return Effect.map(restoreProfile(sbx, sandboxId), (restored) => {
          if (restored) return role
          if (role === "owner") releaseProfileOwner(threadId)
          return "off" as VmProfile
        })
      })

    const saveFromSandbox = (sbx: SandboxClient, sandboxId: string, template: string, quiesce: boolean) =>
      profileSaves.withPermit(
        Effect.gen(function* () {
          const built = yield* sbx.exec(sandboxId, {
            script: profileSaveScript(quiesce),
            timeoutSeconds: PROFILE_SCRIPT_TIMEOUT_SECONDS,
          })
          if (built.exitCode === PROFILE_ABSENT_EXIT) return
          if (built.exitCode !== 0)
            return yield* new VmError({
              message: `Saving the browser profile failed in the VM: ${Buffer.from(built.stderr).toString().trim()}`,
            })
          const wrapped = yield* sbx.getFiles(sandboxId, `/tmp/${PROFILE_GUEST_ARCHIVE}`)
          const entries = yield* Effect.try({
            try: () => decodeTar(wrapped),
            catch: (cause) => new VmError({ message: cause instanceof Error ? cause.message : String(cause) }),
          })
          const entry = entries.find((candidate) => candidate.type === "file")
          if (entry === undefined || entry.type !== "file")
            return yield* new VmError({ message: "The VM did not return a browser profile archive" })
          yield* writeStoredProfile(dataDir, entry.data, template)
        }),
      )

    const closeScreensOf = (threadId: string) =>
      screens.forEach((screen) => screen.threadId === threadId && screen.socket.destroy())

    const closeAudio = (session: AudioSession, endReason?: string) => {
      if (session.closed) return
      session.closed = true
      if (endReason !== undefined) session.endReason = endReason
      if (audios.get(session.key) === session) audios.delete(session.key)
      if (session.lease !== undefined) {
        runFork(Fiber.interrupt(session.lease))
        session.lease = undefined
      }
      if (session.connectFiber !== undefined) {
        const fiber = session.connectFiber
        session.connectFiber = undefined
        runFork(Fiber.interrupt(fiber))
      }
      Deferred.doneUnsafe(
        session.link,
        Exit.fail(new VmError({ message: endReason ?? "The VM audio stream was closed." })),
      )
      session.opened?.close()
      const waiters = [...session.waiters]
      session.waiters.clear()
      waiters.forEach((wake) => wake())
    }

    const hasOtherRunningSandbox = (sandboxId: string, excludingOwner?: string) => {
      for (const [owner, vm] of vms) {
        if (owner !== excludingOwner && vm.status === "running" && vm.sandboxId === sandboxId) return true
      }
      return false
    }

    const hasActiveAudioForSandbox = (sandboxId: string, excludingSession?: AudioSession) => {
      for (const session of audios.values()) {
        if (session !== excludingSession && !session.closed && session.sandboxId === sandboxId) return true
      }
      return false
    }

    const releaseBoatAudioEndpoint = (sandboxId: string, excludingOwner?: string) => {
      if (!hasOtherRunningSandbox(sandboxId, excludingOwner) && !hasActiveAudioForSandbox(sandboxId)) {
        boatAudioEndpoints.delete(sandboxId)
      }
    }

    const closeAudioOf = (owner: string) => {
      for (const session of audios.values()) {
        if (session.owner === owner) closeAudio(session)
      }
    }

    const forget = (threadId: string, sandboxId: string) =>
      Effect.uninterruptible(
        Effect.suspend(() => {
          const vm = current(threadId)
          if (vm.status !== "running" || vm.sandboxId !== sandboxId) return Effect.void
          closeScreensOf(threadId)
          closeAudioOf(threadId)
          boatAudioEndpoints.delete(sandboxId)
          dropped.delete(threadId)
          releaseProfileOwner(threadId)
          return setVm(threadId, NONE)
        }),
      )

    const guardGone = <A, E extends { readonly _tag: string; readonly message: string }>(
      threadId: string,
      sandboxId: string,
      effect: Effect.Effect<A, E>,
    ): Effect.Effect<A, VmError> =>
      effect.pipe(
        Effect.catchIf(
          (error) => error._tag === "SandboxGoneError",
          (error) => Effect.andThen(forget(threadId, sandboxId), Effect.fail(error)),
        ),
        Effect.mapError(toVmError),
      )

    const saveRunningProfile = (threadId: string, vm: Extract<ThreadVm, { status: "running" }>) =>
      Effect.flatMap(sbxClientEffect, (sbx) =>
        guardGone(threadId, vm.sandboxId, saveFromSandbox(sbx, vm.sandboxId, vm.template, false)),
      )

    const saveProfile = (threadId: string) =>
      Effect.gen(function* () {
        const vm = current(threadId)
        if (vm.status !== "running") return yield* new VmError({ message: "The VM is not running" })
        if (vm.profile === "copy")
          return yield* new VmError({ message: "Another thread's VM saves the browser profile. This VM holds a copy." })
        if (vm.profile === "off")
          return yield* new VmError({ message: "The persistent browser profile is off for this VM" })
        yield* saveRunningProfile(threadId, vm)
      })

    const settle = (threadId: string, done: Deferred.Deferred<ThreadVm>, vm: ThreadVm) =>
      Effect.gen(function* () {
        const live = creations.get(threadId) === done
        if (live) {
          creations.delete(threadId)
          yield* setVm(threadId, vm)
        }
        yield* Deferred.succeed(done, live ? vm : NONE)
        return live
      })

    const runSetupScript = (sbx: SandboxClient, sandboxId: string) =>
      Effect.gen(function* () {
        if (setupScript.trim() === "") return
        const result = yield* sbx
          .exec(sandboxId, { script: setupScript, timeoutSeconds: SETUP_SCRIPT_TIMEOUT_SECONDS })
          .pipe(Effect.mapError(toVmError))
        if (result.exitCode === 0) return
        const output = Buffer.concat([result.stdout, result.stderr]).toString().trim().slice(-SETUP_OUTPUT_TAIL)
        return yield* new VmError({
          message: `The setup script exited with code ${result.exitCode}.${output ? `\n${output}` : ""}`,
        })
      })

    const readBoatMap: Effect.Effect<Record<string, string>> = Effect.tryPromise({
      try: () => readFile(join(dataDir, BOAT_SANDBOXES_FILE), "utf8"),
      catch: (cause) => cause,
    }).pipe(
      Effect.flatMap((contents) => Schema.decodeUnknownEffect(BoatSandboxMap)(contents)),
      Effect.map((map) => ({ ...map })),
      Effect.catch(() => Effect.succeed<Record<string, string>>({})),
    )

    const writeBoatMap = (map: Record<string, string>) =>
      Effect.tryPromise({
        try: async () => {
          await mkdir(dataDir, { recursive: true })
          const target = join(dataDir, BOAT_SANDBOXES_FILE)
          const temporary = `${target}.${randomUUID()}.tmp`
          await writeFile(temporary, JSON.stringify(map), { mode: 0o600 })
          await rename(temporary, target)
        },
        catch: (cause) => cause,
      }).pipe(Effect.catch((cause) => Effect.logWarning("tiny vm: cannot store the boat sandbox map", String(cause))))

    const updateBoatMap = (threadId: string, sandboxId: string | undefined) =>
      boatMapLock.withPermits(1)(
        Effect.flatMap(readBoatMap, (map) => {
          if (sandboxId === undefined) delete map[threadId]
          else map[threadId] = sandboxId
          return writeBoatMap(map)
        }),
      )

    const runBoatPrepare = (boat: BoatClient, sandboxId: string) =>
      Effect.gen(function* () {
        const result = yield* boat
          .exec(sandboxId, { script: BOAT_PREPARE_SCRIPT, timeoutSeconds: BOAT_PREPARE_TIMEOUT_SECONDS })
          .pipe(Effect.mapError(toVmError))
        if (result.exitCode === 0) return
        const output = Buffer.concat([result.stdout, result.stderr]).toString().trim().slice(-SETUP_OUTPUT_TAIL)
        return yield* new VmError({
          message: `Preparing the boat VM failed with exit code ${result.exitCode}.${output ? `\n${output}` : ""}`,
        })
      })

    const requireSnapshot = (boat: BoatClient, name: string) =>
      Effect.gen(function* () {
        const ready = yield* boat.readySnapshots().pipe(Effect.mapError(toVmError))
        if (!ready.includes(name))
          return yield* new VmError({ message: missingSnapshotMessage(name, ready, "Experimental") })
      })

    const boatStart = (boat: BoatClient, threadId: string, { template, snapshot }: VmMachine) =>
      Effect.gen(function* () {
        if (hostSandbox !== undefined) return { id: hostSandbox, fresh: false }
        const map = yield* readBoatMap
        const existing = map[threadId]
        if (existing !== undefined) {
          const adopted = yield* boat.getSandbox(existing).pipe(
            Effect.flatMap((sandbox) => {
              if (isBoatReady(sandbox.state)) return Effect.succeed({ id: existing, fresh: false })
              if (sandbox.state === "archived" || sandbox.state === "archiving")
                return Effect.as(boat.resume(existing), { id: existing, fresh: false })
              if (sandbox.state === "error" || sandbox.state === "cancelled") return Effect.succeed(undefined)
              return Effect.as(boat.waitReady(existing), { id: existing, fresh: false })
            }),
            Effect.catchTag("SandboxGoneError", () => Effect.succeed(undefined)),
            Effect.catchTag("BoatSnapshotExpiredError", () => Effect.succeed(undefined)),
            Effect.mapError(toVmError),
          )
          if (adopted !== undefined) return adopted
        }
        if (snapshot !== null) yield* requireSnapshot(boat, snapshot)
        const created = yield* boat
          .createSandbox({
            type: template,
            ...(snapshot !== null && { from: snapshot }),
            env: configuredEnv,
            name: `hinacode-vm-${threadId}`.slice(0, 120),
            labels: { "hinacode-kind": "tiny-vm" },
          })
          .pipe(Effect.mapError(toVmError))
        yield* updateBoatMap(threadId, created.id)
        return { id: created.id, fresh: true }
      })

    const prepareBoatSandbox = (threadId: string, machine: VmMachine) =>
      Effect.gen(function* () {
        const boat = yield* boatClientEffect
        const started = yield* boatStart(boat, threadId, machine)
        if (started.fresh) {
          yield* runBoatPrepare(boat, started.id).pipe(
            Effect.andThen(runSetupScript(boat, started.id)),
            Effect.tapError(() =>
              Effect.andThen(Effect.ignore(boat.remove(started.id)), updateBoatMap(threadId, undefined)),
            ),
          )
        }
        return {
          sandboxId: started.id,
          profile: "off" as VmProfile,
          dispose: stopsWithVm(started.id) ? Effect.ignore(boat.stop(started.id)) : Effect.void,
        }
      })

    const prepareSbxSandbox = (threadId: string, template: string) =>
      Effect.gen(function* () {
        const sbx = yield* sbxClientEffect
        const sandbox = yield* sbx.create(template, configuredEnv).pipe(Effect.mapError(toVmError))
        yield* sbx.exec(sandbox.id, { script: COPY_ONLY_CLIPBOARD_SCRIPT, timeoutSeconds: 10 }).pipe(
          Effect.flatMap((result) =>
            result.exitCode === 0 ? Effect.void : Effect.fail(`exit code ${result.exitCode}`),
          ),
          Effect.catch((cause) =>
            Effect.logWarning("tiny vm: selected text may still reach the host clipboard", String(cause)),
          ),
        )
        yield* runSetupScript(sbx, sandbox.id).pipe(Effect.tapError(() => Effect.ignore(sbx.remove(sandbox.id))))
        const profile = yield* prepareProfile(threadId, sbx, sandbox.id)
        return { sandboxId: sandbox.id, profile, dispose: Effect.ignore(sbx.remove(sandbox.id)) }
      })

    const create = (threadId: string, done: Deferred.Deferred<ThreadVm>, machine: VmMachine) =>
      Effect.suspend(() => {
        if (!enabled)
          return settle(threadId, done, {
            status: "failed",
            message: "Tiny VM is off. Turn it on in Settings > Experimental.",
          })
        const startingProvider = provider
        const prepared =
          startingProvider === "boat"
            ? prepareBoatSandbox(threadId, machine)
            : prepareSbxSandbox(threadId, machine.template)
        return prepared.pipe(
          Effect.matchEffect({
            onFailure: (error) => settle(threadId, done, { status: "failed", message: error.message }),
            onSuccess: ({ sandboxId, profile, dispose }) =>
              Effect.gen(function* () {
                const live = yield* settle(threadId, done, {
                  status: "running",
                  provider: startingProvider,
                  sandboxId,
                  template: machine.template,
                  profile,
                  control: "agent",
                })
                if (!live) {
                  releaseProfileOwner(threadId)
                  yield* dispose
                }
              }),
          }),
        )
      })

    const start = (threadId: string, choice: VmStartChoice = {}) =>
      Effect.suspend((): Effect.Effect<ThreadVm> => {
        const vm = current(threadId)
        if (vm.status === "running") return Effect.succeed(vm)
        const pending = creations.get(threadId)
        if (pending) return Deferred.await(pending)
        const picked = choice.template?.trim()
        const template = provider === "boat" ? (isBoatSize(picked) ? picked : boatSize) : picked || configuredTemplate
        const snapshot = choice.snapshot === undefined ? boatSnapshot : choice.snapshot
        const done = Deferred.makeUnsafe<ThreadVm>()
        creations.set(threadId, done)
        return setVm(threadId, { status: "starting" }).pipe(
          Effect.andThen(Effect.forkIn(create(threadId, done, { template, snapshot }), scope)),
          Effect.andThen(Deferred.await(done)),
        )
      })

    const ensureRunning = (threadId: string) =>
      Effect.flatMap(start(threadId), (vm): Effect.Effect<Extract<ThreadVm, { status: "running" }>, VmError> => {
        if (vm.status === "running") return Effect.succeed(vm)
        if (vm.status === "failed") return Effect.fail(new VmError({ message: vm.message }))
        return Effect.fail(new VmError({ message: "The VM was stopped before it started." }))
      })

    const withSandbox = <A, E extends { readonly _tag: string; readonly message: string }>(
      threadId: string,
      use: (sbx: SandboxClient, sandboxId: string) => Effect.Effect<A, E>,
    ): Effect.Effect<A, VmError> =>
      Effect.gen(function* () {
        const { sandboxId, provider: vmProvider } = yield* ensureRunning(threadId)
        const sbx = yield* clientFor(vmProvider)
        return yield* use(sbx, sandboxId).pipe(
          Effect.catchIf(
            (error) => error._tag === "SandboxGoneError",
            (error) => Effect.andThen(forget(threadId, sandboxId), Effect.fail(error)),
          ),
          Effect.mapError(toVmError),
        )
      })

    const stopWith = (threadId: string, profileSaveBudget: Duration.Input) =>
      Effect.gen(function* () {
        const vm = current(threadId)
        creations.delete(threadId)
        dropped.delete(threadId)
        closeScreensOf(threadId)
        closeAudioOf(threadId)
        if (vm.status === "none") return
        if (vm.status === "running" && vm.provider === "sbx" && vm.profile === "owner" && profileEnabled) {
          yield* sbxClientEffect.pipe(
            Effect.flatMap((sbx) => saveFromSandbox(sbx, vm.sandboxId, vm.template, true)),
            Effect.timeoutOrElse({
              duration: profileSaveBudget,
              orElse: () => Effect.logWarning("tiny vm: profile save ran out of time, stopping the VM without it"),
            }),
            Effect.catch((error) => Effect.logWarning("tiny vm: profile save on stop failed", error.message)),
          )
        }
        if (vm.status === "running" && vm.provider === "boat" && stopsWithVm(vm.sandboxId)) {
          const stopped = yield* boatClientEffect.pipe(
            Effect.flatMap((boat) => boat.stop(vm.sandboxId)),
            Effect.as(true),
            Effect.catchTag("SandboxGoneError", () => Effect.succeed(true)),
            Effect.catch((error) =>
              Effect.andThen(Effect.logWarning("tiny vm: boat stop failed", error.message), Effect.succeed(false)),
            ),
          )
          if (!stopped) return
        }
        releaseProfileOwner(threadId)
        yield* setVm(threadId, NONE)
        if (vm.status !== "running") return
        if (vm.provider === "boat") {
          releaseBoatAudioEndpoint(vm.sandboxId)
          return
        }
        yield* sbxClientEffect.pipe(
          Effect.flatMap((sbx) => sbx.remove(vm.sandboxId)),
          Effect.catch((error) =>
            error._tag === "SandboxGoneError"
              ? Effect.void
              : Effect.logWarning("tiny vm: delete failed", error.message),
          ),
        )
      })

    const stop = (threadId: string) => stopWith(threadId, PROFILE_SAVE_ON_STOP)

    const stopAll = (profileSaveBudget: Duration.Input) =>
      Effect.suspend(() =>
        Effect.forEach(
          new Set([...vms.keys(), ...creations.keys()]),
          (threadId) => stopWith(threadId, profileSaveBudget),
          { concurrency: "unbounded", discard: true },
        ),
      )

    const refreshWaiting = (threadId: string) =>
      Effect.suspend(() => {
        const vm = current(threadId)
        const agentWaiting = (waiting.get(threadId) ?? 0) > 0
        if (vm.status !== "running" || vm.control !== "user" || vm.agentWaiting === agentWaiting) return Effect.void
        return setVm(threadId, { ...vm, agentWaiting })
      })

    const waitForHandBack = (threadId: string) =>
      Effect.suspend(() => {
        let handBack = handBacks.get(threadId)
        if (handBack === undefined) handBacks.set(threadId, (handBack = Deferred.makeUnsafe<void>()))
        waiting.set(threadId, (waiting.get(threadId) ?? 0) + 1)
        return refreshWaiting(threadId).pipe(
          Effect.andThen(Deferred.await(handBack)),
          Effect.ensuring(
            Effect.suspend(() => {
              const count = (waiting.get(threadId) ?? 1) - 1
              if (count === 0) waiting.delete(threadId)
              else waiting.set(threadId, count)
              return refreshWaiting(threadId)
            }),
          ),
        )
      })

    const setControl = (threadId: string, control: VmControl, request?: string) =>
      Effect.suspend((): Effect.Effect<ThreadVm> => {
        const vm = current(threadId)
        if (vm.status !== "running") return Effect.succeed(vm)
        const keptRequest = request ?? (vm.control === "user" ? vm.request : undefined)
        const next: ThreadVm =
          control === "user"
            ? {
                status: "running",
                provider: vm.provider,
                sandboxId: vm.sandboxId,
                template: vm.template,
                profile: vm.profile,
                control: "user",
                agentWaiting: (waiting.get(threadId) ?? 0) > 0,
                ...(keptRequest === undefined ? {} : { request: keptRequest }),
              }
            : {
                status: "running",
                provider: vm.provider,
                sandboxId: vm.sandboxId,
                template: vm.template,
                profile: vm.profile,
                control: "agent",
              }
        return Effect.as(setVm(threadId, next), next)
      })

    const performSbx = (sbx: SbxClient, sandboxId: string, actions: ReadonlyArray<VmAction>) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { socket, head } = yield* Effect.acquireRelease(sbx.tunnel(sandboxId, VNC_PORT), (tunnel) =>
            Effect.sync(() => tunnel.socket.destroy()),
          )
          const screen = yield* handshake(socket, head)
          const steps = yield* Effect.try({
            try: () => actions.flatMap((action) => encodeAction(action, screen)),
            catch: (cause) => (cause instanceof VmInputError ? cause : new VmError({ message: String(cause) })),
          })
          yield* writeSteps(socket, steps)
          yield* endGracefully(socket)
        }),
      )

    const performBoat = (boat: BoatClient, sandboxId: string, actions: ReadonlyArray<VmAction>) =>
      Effect.gen(function* () {
        const script = yield* Effect.try({
          try: () => xdotoolScript(actions),
          catch: (cause) => (cause instanceof VmInputError ? cause : new VmError({ message: String(cause) })),
        })
        if (script === "") return
        const result = yield* boat.exec(sandboxId, { script, timeoutSeconds: 120 })
        const stderr = Buffer.from(result.stderr).toString().trim()
        if (result.exitCode !== 0)
          return yield* new VmError({
            message: `Driving the boat desktop failed with exit code ${result.exitCode}: ${stderr}`,
          })
        const ignored = ignoredKeyError(actions, stderr)
        if (ignored !== undefined) return yield* ignored
      })

    const perform = (threadId: string, actions: ReadonlyArray<VmAction>) =>
      Effect.gen(function* () {
        const vm = yield* ensureRunning(threadId)
        if (vm.provider === "boat") {
          const boat = yield* boatClientEffect
          return yield* guardGone(threadId, vm.sandboxId, performBoat(boat, vm.sandboxId, actions))
        }
        const sbx = yield* sbxClientEffect
        return yield* guardGone(threadId, vm.sandboxId, performSbx(sbx, vm.sandboxId, actions))
      })

    const act = (threadId: string, actions: ReadonlyArray<VmAction>) =>
      Effect.gen(function* () {
        const vm = yield* ensureRunning(threadId)
        if (vm.control === "agent") {
          yield* perform(threadId, actions)
          return "done" as const
        }
        yield* waitForHandBack(threadId)
        if (current(threadId).status !== "running") {
          return yield* new VmError({ message: STOPPED_BY_USER })
        }
        return "handedBack" as const
      })

    const handOver = (threadId: string, request: string) =>
      Effect.gen(function* () {
        yield* ensureRunning(threadId)
        yield* setControl(threadId, "user", request)
        yield* Effect.suspend(() => {
          const vm = current(threadId)
          return vm.status === "running" && vm.control === "user" ? waitForHandBack(threadId) : Effect.void
        })
        if (current(threadId).status !== "running") {
          return yield* new VmError({ message: STOPPED_BY_USER })
        }
      })

    const screenshot = (threadId: string) =>
      withSandbox(threadId, (sbx, sandboxId) =>
        sbx.exec(sandboxId, { script: SCREENSHOT_SCRIPT, timeoutSeconds: SCREENSHOT_TIMEOUT_SECONDS }),
      ).pipe(
        Effect.flatMap((result) =>
          result.exitCode === 0 && result.stdout.length > 0
            ? Effect.succeed(result.stdout)
            : Effect.fail(
                new VmError({
                  message: `The screenshot failed with exit code ${result.exitCode}: ${Buffer.from(result.stderr).toString().trim()}`,
                }),
              ),
        ),
      )

    const exec = (threadId: string, input: VmExec) =>
      withSandbox(threadId, (sbx, sandboxId) =>
        sbx.exec(sandboxId, { script: input.command, timeoutSeconds: input.timeoutSeconds, detach: input.background }),
      )

    const dropFiles = (threadId: string, hostPaths: ReadonlyArray<string>) =>
      withSandbox(threadId, (sbx, sandboxId) =>
        Effect.gen(function* () {
          if (hostPaths.length === 0) return [] as ReadonlyArray<string>
          const archives: Array<{ readonly base: string; readonly tar: Uint8Array }> = []
          let usedBytes = 0
          for (const hostPath of hostPaths) {
            const entries = yield* readTree(hostPath, MAX_TRANSFER_BYTES, usedBytes).pipe(Effect.mapError(toVmError))
            usedBytes += entries.reduce((sum, entry) => sum + (entry.type === "file" ? entry.data.length : 0), 0)
            const tar = yield* Effect.try({
              try: () => encodeTar(entries),
              catch: (cause) => new VmError({ message: cause instanceof Error ? cause.message : String(cause) }),
            })
            archives.push({ base: entries[0]?.path ?? hostPath, tar })
          }
          const made = yield* sbx.exec(sandboxId, { script: `mkdir -p ~/${DROP_DIR}`, timeoutSeconds: 30 })
          if (made.exitCode !== 0)
            return yield* new VmError({
              message: `Could not create ~/${DROP_DIR} in the VM: ${Buffer.from(made.stderr).toString().trim()}`,
            })
          const guestPaths: Array<string> = []
          for (const archive of archives) {
            yield* sbx.putFiles(sandboxId, DROP_DIR, archive.tar)
            guestPaths.push(`~/${DROP_DIR}/${archive.base}`)
          }
          dropped.set(threadId, [...(dropped.get(threadId) ?? []), ...guestPaths])
          return guestPaths as ReadonlyArray<string>
        }),
      )

    const takeDropped = (threadId: string) =>
      Effect.sync(() => {
        const paths = dropped.get(threadId) ?? []
        dropped.delete(threadId)
        return paths as ReadonlyArray<string>
      })

    const pullFiles = (threadId: string, guestPath: string) =>
      withSandbox(threadId, (sbx, sandboxId) =>
        Effect.gen(function* () {
          const tar = yield* sbx.getFiles(sandboxId, guestPath.replace(/^~(\/|$)/, ""), MAX_TRANSFER_BYTES).pipe(
            // FIXME: sbxd answers 404 for both a missing path and a destroyed sandbox
            Effect.catchTag("SandboxGoneError", () =>
              Effect.andThen(sbx.get(sandboxId), new VmError({ message: `Nothing exists at ${guestPath} in the VM.` })),
            ),
            Effect.mapError((error) =>
              error._tag === "SbxError" || error._tag === "BoatError"
                ? new VmError({ message: `Cannot copy ${guestPath}: ${error.message}` })
                : error,
            ),
          )
          const entries = yield* Effect.try({
            try: () => decodeTar(tar),
            catch: (cause) => new VmError({ message: cause instanceof Error ? cause.message : String(cause) }),
          })
          return yield* writeTree(join(dataDir, PULLED_DIR, threadId, randomUUID()), entries)
        }),
      )

    const fetchDesktopUrl = (threadId: string) =>
      Effect.gen(function* () {
        const vm = yield* ensureRunning(threadId)
        if (vm.provider !== "boat") return yield* new VmError({ message: "Only a boat VM has a desktop stream url." })
        const boat = yield* boatClientEffect
        return yield* guardGone(threadId, vm.sandboxId, boat.desktopUrl(vm.sandboxId))
      })

    const desktopNonces = new Map<string, { readonly threadId: string; readonly expiresAt: number }>()
    let desktopServer: Server | undefined
    let desktopStarting: Promise<number> | undefined

    const startDesktopServer = (): Promise<number> => {
      desktopStarting ??= new Promise<number>((resolve, reject) => {
        const server = createServer((request, response) => {
          const nonce = /^\/desktop\/([0-9a-f-]{36})$/.exec(request.url ?? "")?.[1]
          const entry = nonce === undefined ? undefined : desktopNonces.get(nonce)
          if (nonce !== undefined) desktopNonces.delete(nonce)
          if (entry === undefined || entry.expiresAt < Date.now()) {
            response.writeHead(404)
            response.end()
            return
          }
          Effect.runPromise(fetchDesktopUrl(entry.threadId)).then(
            (url) => {
              response.writeHead(302, { location: url })
              response.end()
            },
            () => {
              response.writeHead(502)
              response.end()
            },
          )
        })
        server.once("error", reject)
        server.listen(0, "127.0.0.1", () => {
          const address = server.address()
          if (address === null || typeof address === "string") {
            reject(new Error("desktop redirect server has no port"))
            return
          }
          desktopServer = server
          resolve(address.port)
        })
      })
      return desktopStarting
    }

    const desktopUrl = (threadId: string) =>
      Effect.gen(function* () {
        const vm = yield* ensureRunning(threadId)
        if (vm.provider !== "boat") return yield* new VmError({ message: "Only a boat VM has a desktop stream url." })
        if (!desktopRedirect) return yield* fetchDesktopUrl(threadId)
        const port = yield* Effect.tryPromise({
          try: () => startDesktopServer(),
          catch: (cause) => new VmError({ message: `Cannot open the desktop stream: ${String(cause)}` }),
        })
        const now = Date.now()
        for (const [nonce, entry] of desktopNonces) if (entry.expiresAt < now) desktopNonces.delete(nonce)
        const nonce = randomUUID()
        desktopNonces.set(nonce, { threadId, expiresAt: now + 60_000 })
        return `http://127.0.0.1:${port}/desktop/${nonce}`
      })

    const sbxHost: Effect.Effect<VmHostStatus> = readLogin(source).pipe(
      Effect.map(sbxClient),
      Effect.flatMap((sbx) =>
        sbx.status.pipe(
          Effect.flatMap((status) =>
            sbx.templates.pipe(
              Effect.orElseSucceed(() => []),
              Effect.map((templates): VmHostStatus => ({
                status: "connected",
                provider: "sbx",
                url: sbx.url,
                ...status,
                templates,
                snapshots: null,
              })),
            ),
          ),
          Effect.catch((error) =>
            Effect.succeed<VmHostStatus>({
              status: "unreachable",
              provider: "sbx",
              url: sbx.url,
              message: error.message,
            }),
          ),
        ),
      ),
      Effect.catchTags({
        SbxNotConfiguredError: () => Effect.succeed<VmHostStatus>({ status: "notConfigured", provider: "sbx" }),
        SbxError: (error) =>
          Effect.succeed<VmHostStatus>({
            status: "unreachable",
            provider: "sbx",
            url: source.configPath,
            message: error.message,
          }),
      }),
    )

    const boatSnapshots = (client: BoatClient): Effect.Effect<ReadonlyArray<string> | null> =>
      hostSandbox === undefined
        ? client
            .readySnapshots()
            .pipe(
              Effect.catch((error) =>
                Effect.as(Effect.logWarning("tiny vm: cannot list boat snapshots", error.message), null),
              ),
            )
        : Effect.succeed(null)

    const boatHost: Effect.Effect<VmHostStatus> = Option.match(boatService, {
      onNone: () => Effect.succeed<VmHostStatus>({ status: "notConfigured", provider: "boat" }),
      onSome: (boat) =>
        boat.client.pipe(
          Effect.flatMap((client) =>
            client.status.pipe(
              Effect.flatMap((status) =>
                Effect.all([client.templates, boatSnapshots(client)], { concurrency: "unbounded" }).pipe(
                  Effect.map(([templates, snapshots]): VmHostStatus => ({
                    status: "connected",
                    provider: "boat",
                    url: client.url,
                    ...status,
                    templates,
                    snapshots,
                  })),
                ),
              ),
              Effect.catch((error) =>
                Effect.succeed<VmHostStatus>({
                  status: "unreachable",
                  provider: "boat",
                  url: client.url,
                  message: error.message,
                }),
              ),
            ),
          ),
          Effect.catchTag("BoatNotConfiguredError", () =>
            Effect.succeed<VmHostStatus>({ status: "notConfigured", provider: "boat" }),
          ),
          Effect.catch((error) =>
            Effect.succeed<VmHostStatus>({
              status: "unreachable",
              provider: "boat",
              url: "boat.dev",
              message: error.message,
            }),
          ),
        ),
    })

    const host: Effect.Effect<VmHostStatus> = Effect.suspend(() => (provider === "boat" ? boatHost : sbxHost))

    const wakeReader = (screen: Screen) => {
      clearTimeout(screen.batch)
      screen.batch = undefined
      const wake = screen.wake
      screen.wake = undefined
      wake?.()
    }

    const received = (screen: Screen, data: Uint8Array) => {
      if (data.length === 0) return
      screen.unread.push(data)
      screen.unreadSize += data.length
      if (screen.unreadSize >= SCREEN_UNREAD_MAX) screen.socket.pause()
      if (screen.unreadSize >= SCREEN_READ_MAX) wakeReader(screen)
      else if (screen.wake !== undefined) screen.batch ??= setTimeout(() => wakeReader(screen), SCREEN_BATCH_MS)
    }

    const unwatchedByUser = (threadId: string) => {
      const vm = current(threadId)
      const watched = [...screens.values()].some((other) => other.threadId === threadId && !other.ended)
      return !watched && vm.status === "running" && vm.control === "user" && vm.request === undefined
    }

    const finishScreen = (streamId: string) => {
      const screen = screens.get(streamId)
      if (screen === undefined) return
      screens.delete(streamId)
      screen.socket.destroy()
      wakeReader(screen)
      if (screen.lease !== undefined) runFork(Fiber.interrupt(screen.lease))
      if (!unwatchedByUser(screen.threadId)) return
      runFork(
        Effect.sleep(HAND_BACK_GRACE).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              unwatchedByUser(screen.threadId) ? setControl(screen.threadId, "agent") : Effect.void,
            ),
          ),
        ),
      )
    }

    const renewLease = (streamId: string, screen: Screen) => {
      if (screen.lease !== undefined) runFork(Fiber.interrupt(screen.lease))
      screen.lease = runFork(
        Effect.sleep(SCREEN_LEASE).pipe(
          Effect.andThen(
            Effect.sync(() => {
              screen.lease = undefined
              finishScreen(streamId)
            }),
          ),
        ),
      )
    }

    const openScreen = (threadId: string, streamId: string) =>
      Effect.gen(function* () {
        if (screens.has(streamId) || openingScreens.has(streamId)) {
          return yield* new VmError({ message: `Screen stream ${streamId} is already open.` })
        }
        const vm = current(threadId)
        if (vm.status !== "running") return yield* new VmError({ message: "The VM is not running." })
        if (vm.provider === "boat")
          return yield* new VmError({ message: "A boat VM shows its desktop stream instead of VNC." })
        openingScreens.add(streamId)
        const sbx = yield* sbxClientEffect
        const { socket, head } = yield* sbx.tunnel(vm.sandboxId, VNC_PORT, { passive: true }).pipe(
          Effect.catchTag("SandboxGoneError", (error) =>
            Effect.andThen(forget(threadId, vm.sandboxId), Effect.fail(error)),
          ),
          Effect.mapError(toVmError),
        )
        const screen: Screen = {
          threadId,
          socket,
          unread: [],
          readFrom: 0,
          unreadSize: 0,
          ended: false,
          readers: 0,
          wake: undefined,
          batch: undefined,
          lease: undefined,
        }
        screens.set(streamId, screen)
        renewLease(streamId, screen)
        received(screen, head)
        socket.on("data", (data: Buffer) => received(screen, data))
        socket.once("close", () => {
          screen.ended = true
          wakeReader(screen)
        })
      }).pipe(Effect.ensuring(Effect.sync(() => openingScreens.delete(streamId))))

    const waitForBytes = (screen: Screen) =>
      screen.unreadSize > 0 || screen.ended
        ? Effect.void
        : Effect.callback<void>((resume) => {
            wakeReader(screen)
            const wake = () => resume(Effect.void)
            screen.wake = wake
            return Effect.sync(() => {
              if (screen.wake === wake) screen.wake = undefined
            })
          }).pipe(Effect.timeoutOption(SCREEN_READ_WAIT), Effect.asVoid)

    const readScreen = (streamId: string, offset: number): Effect.Effect<VmScreenChunk, VmError> =>
      Effect.suspend(() => {
        const screen = screens.get(streamId)
        if (screen === undefined) return Effect.succeed(SCREEN_CLOSED)
        if (!acknowledge(screen, offset)) {
          return Effect.fail(new VmError({ message: `Screen stream ${streamId} has no bytes at ${offset}.` }))
        }
        return Effect.acquireUseRelease(
          Effect.sync(() => {
            screen.readers++
            if (screen.lease !== undefined) runFork(Fiber.interrupt(screen.lease))
            screen.lease = undefined
          }),
          () =>
            Effect.map(waitForBytes(screen), (): VmScreenChunk => {
              if (screens.get(streamId) !== screen) return SCREEN_CLOSED
              if (screen.unreadSize > 0) return { status: "open", data: takeUnread(screen) }
              if (!screen.ended) return { status: "open", data: new Uint8Array() }
              finishScreen(streamId)
              return SCREEN_CLOSED
            }),
          () =>
            Effect.sync(() => {
              screen.readers--
              if (screen.readers === 0 && screens.get(streamId) === screen) renewLease(streamId, screen)
            }),
        )
      })

    const sendScreen = (streamId: string, data: Uint8Array) =>
      Effect.sync(() => {
        const socket = screens.get(streamId)?.socket
        if (socket?.writable) socket.write(data)
      })

    const closeScreen = (streamId: string) => Effect.sync(() => finishScreen(streamId))

    const renewAudioLease = (session: AudioSession) => {
      if (session.lease !== undefined) runFork(Fiber.interrupt(session.lease))
      session.lease = runFork(
        Effect.sleep(audioLease).pipe(
          Effect.andThen(
            Effect.sync(() => {
              session.lease = undefined
              closeAudio(session)
            }),
          ),
        ),
      )
    }

    const getBoatAudioEndpoint = (owner: string, sandboxId: string): Effect.Effect<BoatAudioEndpoint, VmError> =>
      Effect.suspend(() => {
        const existing = boatAudioEndpoints.get(sandboxId)
        if (existing !== undefined) return Deferred.await(existing)
        const pending = Deferred.makeUnsafe<BoatAudioEndpoint, VmError>()
        boatAudioEndpoints.set(sandboxId, pending)
        runFork(
          Effect.forkIn(
            boatClientEffect.pipe(
              Effect.flatMap((boat) => guardGone(owner, sandboxId, prepareBoatAudio(boat, sandboxId))),
              Effect.matchCauseEffect({
                onFailure: (cause) =>
                  Effect.sync(() => {
                    if (boatAudioEndpoints.get(sandboxId) === pending) boatAudioEndpoints.delete(sandboxId)
                    const failure = Cause.findErrorOption(cause)
                    const error = Option.isSome(failure)
                      ? failure.value
                      : new VmError({ message: "Starting VM audio was interrupted." })
                    Deferred.doneUnsafe(pending, Exit.fail(error))
                  }),
                onSuccess: (endpoint) =>
                  Effect.sync(() => {
                    Deferred.doneUnsafe(pending, Exit.succeed(endpoint))
                  }),
              }),
            ),
            scope,
          ),
        )
        return Deferred.await(pending)
      })

    const openAudioSession = (
      owner: string,
      vm: Extract<ThreadVm, { status: "running" }>,
      encoding: VmAudioEncoding,
    ) => {
      const key = audioKey(owner, encoding)
      const existing = audios.get(key)
      if (existing !== undefined && !existing.closed && existing.sandboxId === vm.sandboxId) return existing
      if (existing !== undefined) closeAudio(existing)
      const session: AudioSession = {
        key,
        owner,
        sandboxId: vm.sandboxId,
        ring: [],
        waiters: new Set(),
        ringBytes: 0,
        trimmedThrough: audioSequence,
        closed: false,
        endReason: undefined,
        readers: 0,
        lease: undefined,
        connectFiber: undefined,
        link: Deferred.makeUnsafe<VmAudioLink, VmError>(),
        opened: undefined,
      }
      audios.set(key, session)
      const onFrame = (payload: Buffer) => {
        if (session.closed || payload.length === 0) return
        session.ring.push({ sequence: ++audioSequence, data: payload.toString("base64"), bytes: payload.length })
        session.ringBytes += payload.length
        while (
          (session.ringBytes > AUDIO_RING_BYTES || session.ring.length > AUDIO_RING_MAX_CHUNKS) &&
          session.ring.length > 1
        ) {
          const droppedChunk = session.ring.shift()!
          session.ringBytes -= droppedChunk.bytes
          session.trimmedThrough = droppedChunk.sequence
        }
        const waiters = [...session.waiters]
        session.waiters.clear()
        waiters.forEach((wake) => wake())
      }
      const connect =
        vm.provider === "boat"
          ? getBoatAudioEndpoint(owner, vm.sandboxId).pipe(
              Effect.flatMap((endpoint) =>
                openBoatAudio(endpoint, encoding, onFrame).pipe(
                  Effect.tapError((error) =>
                    Effect.sync(() => {
                      if (error.authRejected || !hasActiveAudioForSandbox(vm.sandboxId, session)) {
                        boatAudioEndpoints.delete(vm.sandboxId)
                      }
                    }),
                  ),
                  Effect.mapError(toVmError),
                ),
              ),
            )
          : sbxClientEffect.pipe(
              Effect.flatMap((sbx) =>
                guardGone(owner, vm.sandboxId, openSbxAudio(sbx, vm.sandboxId, encoding, onFrame)),
              ),
            )
      const fiber = runFork(
        connect.pipe(
          Effect.matchCauseEffect({
            onFailure: (cause) =>
              Effect.sync(() => {
                session.connectFiber = undefined
                const failure = Cause.findErrorOption(cause)
                const error = Option.isSome(failure)
                  ? failure.value
                  : new VmError({ message: "The VM audio stream was interrupted." })
                Deferred.doneUnsafe(session.link, Exit.fail(error))
                closeAudio(session, error.message)
              }),
            onSuccess: (opened) =>
              Effect.sync(() => {
                session.connectFiber = undefined
                if (session.closed) {
                  opened.close()
                  Deferred.doneUnsafe(
                    session.link,
                    Exit.fail(new VmError({ message: "The VM audio stream was closed." })),
                  )
                  return
                }
                session.opened = opened
                if (session.readers === 0) renewAudioLease(session)
                void opened.ended.then((reason) => closeAudio(session, reason))
                Deferred.doneUnsafe(session.link, Exit.succeed(opened))
              }),
          }),
        ),
      )
      session.connectFiber = fiber
      return session
    }

    const audioChunksAfter = (session: AudioSession, after: number): ReadonlyArray<VmAudioChunk> => {
      const newer = session.ring.filter((chunk) => chunk.sequence > after)
      const fellBehind = after < session.trimmedThrough
      return (fellBehind ? newer.slice(-1) : newer).map(({ sequence, data }) => ({ sequence, data }))
    }

    const waitAudioChunks = (
      session: AudioSession,
      after: number,
    ): Effect.Effect<ReadonlyArray<VmAudioChunk>, VmError> =>
      Effect.suspend(() => {
        const deliver = (): Effect.Effect<ReadonlyArray<VmAudioChunk>, VmError> => {
          const chunks = audioChunksAfter(session, after)
          if (chunks.length > 0) return Effect.succeed(chunks)
          if (session.closed && session.endReason !== undefined) {
            return Effect.fail(new VmError({ message: session.endReason }))
          }
          return Effect.succeed(chunks)
        }
        if ((session.ring.at(-1)?.sequence ?? 0) > after || session.closed) return deliver()
        return Effect.callback<void>((resume) => {
          const timer = setTimeout(() => {
            session.waiters.delete(wake)
            resume(Effect.void)
          }, AUDIO_WAIT_MS)
          const wake = () => {
            clearTimeout(timer)
            resume(Effect.void)
          }
          session.waiters.add(wake)
          return Effect.sync(() => {
            clearTimeout(timer)
            session.waiters.delete(wake)
          })
        }).pipe(Effect.flatMap(deliver))
      })

    const audio = (owner: string, after: number, encoding: VmAudioEncoding = "opus"): Effect.Effect<VmAudio, VmError> =>
      Effect.suspend(() => {
        const vm = current(owner)
        if (vm.status !== "running") return Effect.fail(new VmError({ message: "The VM is not running." }))
        const key = audioKey(owner, encoding)
        const existing = audios.get(key)
        const fresh = existing === undefined || existing.closed || existing.sandboxId !== vm.sandboxId
        const session = openAudioSession(owner, vm, encoding)
        return Effect.acquireUseRelease(
          Effect.sync(() => {
            session.readers++
            if (session.lease !== undefined) {
              runFork(Fiber.interrupt(session.lease))
              session.lease = undefined
            }
          }),
          () =>
            Effect.gen(function* () {
              const opened = yield* Deferred.await(session.link)
              const since =
                after === -1
                  ? fresh
                    ? session.trimmedThrough
                    : audioSequence
                  : after > audioSequence
                    ? audioSequence
                    : after
              const chunks = yield* waitAudioChunks(session, since)
              return {
                encoding: opened.encoding,
                rate: opened.rate,
                channels: opened.channels,
                frameMs: opened.frameMs,
                chunks,
              }
            }),
          () =>
            Effect.sync(() => {
              session.readers--
              if (session.readers === 0 && !session.closed && session.opened !== undefined) renewAudioLease(session)
            }),
        )
      })

    const release = (threadId: string) =>
      Effect.tryPromise(() => rm(join(dataDir, PULLED_DIR, threadId), { recursive: true, force: true })).pipe(
        Effect.catch((error) => Effect.logWarning("tiny vm: cannot delete pulled files", String(error))),
        Effect.andThen(stop(threadId)),
      )

    const releaseDeletedBots = Option.match(projectsService, {
      onNone: () => Effect.void,
      onSome: (projects) =>
        Effect.gen(function* () {
          const existing = new Set((yield* projects.list.pipe(Effect.catch(() => Effect.succeed([])))).map((p) => p.id))
          const owners = [...new Set([...vms.keys(), ...creations.keys()])].filter((owner) => {
            const botId = botProjectIdOf(owner)
            return botId !== null && !existing.has(botId)
          })
          yield* Effect.forEach(owners, release, { concurrency: "unbounded", discard: true })
        }),
    })

    yield* broadcast.subscribe((event) => {
      if (event.type === "projects.changed") {
        runFork(releaseDeletedBots)
        return
      }
      const released = releasedEventOf(event)
      if (released === undefined) return
      if (released.kind === "archived") {
        runFork(
          isBotProject(released.projectId).pipe(
            Effect.flatMap((isBot) => (isBot ? Effect.void : release(released.threadId))),
          ),
        )
        return
      }
      runFork(release(released.threadId))
    })

    yield* (yield* settings.changes).pipe(
      Stream.runForEach((value) =>
        Effect.suspend(() => {
          const was = enabled
          const wasProvider = provider
          enabled = value.experimental.tinyVm
          provider = value.experimental.tinyVmProvider
          boatSize = value.experimental.tinyVmBoatSize
          boatSnapshot = value.experimental.tinyVmBoatSnapshot
          configuredTemplate = value.experimental.tinyVmTemplate.trim() || "default"
          configuredEnv = value.experimental.tinyVmEnv
          setupScript = value.experimental.tinyVmSetupScript
          profileEnabled = value.experimental.tinyVmProfile
          return (was && !enabled) || wasProvider !== provider ? stopAll(PROFILE_SAVE_ON_STOP) : Effect.void
        }),
      ),
      Effect.forkIn(scope),
    )

    // FIXME: sbx's idle timeout can destroy a VM without asking
    yield* Effect.forever(
      Effect.sleep("10 minutes").pipe(
        Effect.andThen(
          Effect.suspend(() => {
            if (profileOwner === undefined || !profileEnabled) return Effect.void
            const vm = current(profileOwner)
            if (vm.status !== "running" || vm.profile !== "owner") return Effect.void
            return saveRunningProfile(profileOwner, vm).pipe(
              Effect.catch((error) => Effect.logWarning("tiny vm: profile autosave failed", error.message)),
            )
          }),
        ),
      ),
    ).pipe(Effect.forkIn(scope))

    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        screens.forEach((screen) => screen.socket.destroy())
        audios.forEach((session) => closeAudio(session))
        desktopServer?.close()
        yield* stopAll(PROFILE_SAVE_ON_QUIT)
      }).pipe(Effect.ignore, Effect.timeoutOrElse({ duration: QUIT_TIMEOUT, orElse: () => Effect.void })),
    )

    return TinyVm.of({
      enabled: () => enabled,
      get: (threadId) => Effect.map(ownerOf(threadId), current),
      start: (threadId, choice) => Effect.flatMap(ownerOf(threadId), (owner) => start(owner, choice)),
      stop: (threadId) => Effect.flatMap(ownerOf(threadId), stop),
      setControl: (threadId, control) => Effect.flatMap(ownerOf(threadId), (owner) => setControl(owner, control)),
      handOver: (threadId, request) => Effect.flatMap(ownerOf(threadId), (owner) => handOver(owner, request)),
      host,
      desktopUrl: (threadId) => Effect.flatMap(ownerOf(threadId), desktopUrl),
      screenshot: (threadId) => Effect.flatMap(ownerOf(threadId), screenshot),
      act: (threadId, actions) => Effect.flatMap(ownerOf(threadId), (owner) => act(owner, actions)),
      exec: (threadId, input) => Effect.flatMap(ownerOf(threadId), (owner) => exec(owner, input)),
      dropFiles: (threadId, hostPaths) => Effect.flatMap(ownerOf(threadId), (owner) => dropFiles(owner, hostPaths)),
      takeDropped: (threadId) => Effect.flatMap(ownerOf(threadId), takeDropped),
      pullFiles: (threadId, guestPath) => Effect.flatMap(ownerOf(threadId), (owner) => pullFiles(owner, guestPath)),
      saveProfile: (threadId) => Effect.flatMap(ownerOf(threadId), saveProfile),
      openScreen: (threadId, streamId) => Effect.flatMap(ownerOf(threadId), (owner) => openScreen(owner, streamId)),
      readScreen,
      sendScreen,
      closeScreen,
      audio: (threadId, after, encoding) => Effect.flatMap(ownerOf(threadId), (owner) => audio(owner, after, encoding)),
    })
  })

export const layer = (
  source: LoginSource,
  dataDir: string,
  options?: { readonly desktopRedirect?: boolean; readonly audioLease?: Duration.Input },
) => Layer.effect(TinyVm, make(source, dataDir, options?.desktopRedirect ?? true, options?.audioLease ?? AUDIO_LEASE))
