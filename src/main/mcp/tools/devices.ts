import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtemp, open, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join } from "node:path"
import { promisify } from "node:util"
import { Effect, Schema } from "effect"
import { type McpSchema, Toolkit } from "effect/ai"
import {
  type AgentAction,
  DeviceApp,
  DeviceButton,
  type DeviceCommand,
  type DeviceElement,
  DeviceKey,
  DeviceLocale,
  type DevicePlatform,
  devicePlatformOf,
  DeviceUrl,
  INSTALL_CHUNK_BYTES,
  type InstallKind,
} from "../../../shared/device.ts"
import { RemoteAccess } from "../../remote/access.ts"
import { Attachments } from "../../services/Attachments.ts"
import { type AgentSteps, Devices } from "../../services/devices/Devices.ts"
import { callHub, deviceHub } from "../../services/devices/hub.ts"
import { Environments } from "../../services/Environments.ts"
import { Settings } from "../../services/Settings.ts"
import * as McpTool from "./tool.ts"

const Point = (what: string) =>
  Schema.Number.annotate({ description: `${what}, in screen points, the unit device_describe_ui reports frames in.` })

const STARTS =
  "Acts on one of the thread's devices; pass `device` when it has more than one. With none attached, creates a slim iOS simulator for the thread."
const WAITS = "While the user has control it waits for them to hand it back and then returns the screen without acting."
const SHOWS = "Returns what `show` asks for, a screenshot by default."
const HANDED_BACK =
  "The user had control and has handed it back. The screen may have changed, so this action was not performed. Look at the screenshot before you continue."
const Target = Schema.optionalKey(
  Schema.String.check(Schema.isMaxLength(200)).annotate({
    description:
      "The device's name or id, as an earlier device tool result shows it. Leave it out while the thread has at most one device.",
  }),
)
const Show = Schema.optionalKey(
  Schema.Literals(["screenshot", "ui", "none"]).annotate({
    description: "What to return after acting: screenshot (default), ui for the device_describe_ui lines, or none.",
  }),
)
type Show = "screenshot" | "ui" | "none"
const SWIPE_STEPS = 12
const LONG_PRESS_MS = 400
const KEY_GAP_MS = 100
const SETTLE_MS = 1000
const execFileAsync = promisify(execFile)

export const DeviceTools = Toolkit.make(
  McpTool.make("device_screenshot", {
    description: `Take a screenshot of the thread's iOS simulator or Android emulator. ${STARTS}`,
    parameters: Schema.Struct({
      device: Target,
      save: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "Also save the image on this machine and return Markdown that embeds it, to show the user.",
        }),
      ),
    }),
  }),
  McpTool.make("device_tap", {
    description: `Tap an element by its label or identifier from device_describe_ui, or a point. ${STARTS} ${WAITS} ${SHOWS}`,
    parameters: Schema.Struct({
      device: Target,
      element: Schema.optionalKey(
        Schema.String.check(Schema.isMaxLength(500)).annotate({
          description: "A label or identifier. Or pass x and y.",
        }),
      ),
      x: Schema.optionalKey(Point("Horizontal position")),
      y: Schema.optionalKey(Point("Vertical position")),
      durationMs: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000 })).annotate({
          description:
            "How long to hold the touch before lifting, 0-10000. 400 or more makes a long press. Defaults to 0.",
        }),
      ),
      show: Show,
    }),
  }),
  McpTool.make("device_swipe", {
    description: `Swipe with one finger from one point to another, for example to scroll or go back from the left edge. ${STARTS} ${WAITS} ${SHOWS}`,
    parameters: Schema.Struct({
      device: Target,
      x: Point("Start position"),
      y: Point("Start position"),
      toX: Point("End position"),
      toY: Point("End position"),
      durationMs: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 50, maximum: 5000 })).annotate({
          description: "50-5000. Defaults to 300.",
        }),
      ),
      show: Show,
    }),
  }),
  McpTool.make("device_type", {
    description: `Type text into the focused field. Tap the field first. ${STARTS} ${WAITS} ${SHOWS}`,
    parameters: Schema.Struct({
      device: Target,
      text: Schema.String.check(Schema.isMaxLength(10_000)).annotate({ description: "At most 10,000 characters." }),
      show: Show,
    }),
  }),
  McpTool.make("device_key", {
    description: `Press a key that has no character, such as return, delete or an arrow, independent of the keyboard layout. selectAll selects all text in the focused field. Use device_type for text. ${STARTS} ${WAITS} ${SHOWS}`,
    parameters: Schema.Struct({
      device: Target,
      key: DeviceKey,
      repeat: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })).annotate({
          description: "How many times to press it, 1-50. Defaults to 1.",
        }),
      ),
      show: Show,
    }),
  }),
  McpTool.make("device_keyboard", {
    description: `Hide or show the on-screen keyboard. Hiding it keeps the focused field focused, and typing still works. Showing it is iOS only. ${STARTS} ${WAITS} ${SHOWS}`,
    parameters: Schema.Struct({
      device: Target,
      shown: Schema.Boolean.annotate({ description: "false hides the on-screen keyboard, true brings it back." }),
      show: Show,
    }),
  }),
  McpTool.make("device_clipboard", {
    description: `Read the device clipboard's text, or set it by passing text. Setting it does not paste; use the app's own Paste menu, for example from a long press with device_tap durationMs. ${STARTS}`,
    parameters: Schema.Struct({
      device: Target,
      text: Schema.optionalKey(
        Schema.String.check(Schema.isMaxLength(10_000)).annotate({
          description: "At most 10,000 characters. Leave it out to read the clipboard.",
        }),
      ),
    }),
  }),
  McpTool.make("device_button", {
    description: `Press a hardware button. back and recents exist on Android only. ${STARTS} ${WAITS} ${SHOWS}`,
    parameters: Schema.Struct({ device: Target, button: DeviceButton, show: Show }),
  }),
  McpTool.make("device_launch", {
    description: `Launch an installed app by its iOS bundle id or Android package name. ${STARTS} ${SHOWS}`,
    parameters: Schema.Struct({ device: Target, app: DeviceApp, show: Show }),
  }),
  McpTool.make("device_open_url", {
    description: `Open a URL on the device, such as a deep link like myapp://settings or an Expo dev server URL. ${STARTS} ${SHOWS}`,
    parameters: Schema.Struct({
      device: Target,
      url: DeviceUrl.annotate({ description: "A URL with a scheme, such as myapp://settings or https://example.com." }),
      show: Show,
    }),
  }),
  McpTool.make("device_create", {
    description:
      "Create a new slim iOS simulator for this thread and attach it, with a language and region of your choice, a US keyboard layout, and auto-capitalization, autocorrect and predictions off, so typing gives the same result on any Mac. The simulator that other device tools create when the thread has none gets the same setup in en-US. Returns a screenshot.",
    parameters: Schema.Struct({
      locale: Schema.optionalKey(
        DeviceLocale.annotate({ description: "A language and region such as ja-JP or zh-Hant-TW. Defaults to en-US." }),
      ),
    }),
  }),
  McpTool.make("device_describe_ui", {
    description: `List the accessibility elements on screen, one per line with role, label, identifier, value and frame in points. Cheaper than a screenshot for finding what to tap. ${STARTS}`,
    parameters: Schema.Struct({ device: Target }),
  }),
  McpTool.make("device_install", {
    description: `Install an iOS .app build or an Android .apk on the device and return its bundle id or package name. When the devices run on another of the user's machines, the build can be on either machine, so a thread there can build it and pass you its path. ${STARTS}`,
    parameters: Schema.Struct({
      device: Target,
      path: Schema.String.check(Schema.isMaxLength(4096)).annotate({
        description:
          "Absolute path to a simulator .app directory or an .apk file, on this machine or on the machine that runs the devices. This machine's file wins when both have the path.",
      }),
    }),
  }),
  McpTool.make("device_logs", {
    description: `Read the device's recent log lines, at most 200, for crashes and console output. ${STARTS}`,
    parameters: Schema.Struct({
      device: Target,
      app: Schema.optionalKey(DeviceApp.annotate({ description: "Only this bundle id or package name's lines." })),
      sinceSeconds: Schema.optionalKey(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3600 })).annotate({ description: "Defaults to 60." }),
      ),
    }),
  }),
)

const describeLine = ({ role, label, identifier, value, frame }: DeviceElement) =>
  [
    role,
    label && JSON.stringify(label),
    identifier && `id=${JSON.stringify(identifier)}`,
    value && `value=${JSON.stringify(value)}`,
    `(${Math.round(frame.x)}, ${Math.round(frame.y)}, ${Math.round(frame.width)}×${Math.round(frame.height)})`,
  ]
    .filter(Boolean)
    .join(" ")

const describeLines = (elements: ReadonlyArray<DeviceElement>) =>
  elements.length === 0 ? "No accessibility elements on screen." : elements.map(describeLine).join("\n")

const targetOf = (device: string | undefined) => (device === undefined ? {} : { device })

const toolError = (message: string) => ({ message })
const fromPromise = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => toolError(cause instanceof Error ? cause.message : String(cause)) })

const localInstallKind = (path: string) =>
  fromPromise(async (): Promise<InstallKind | "missing"> => {
    if (!isAbsolute(path)) throw new Error("Pass an absolute path.")
    const info = await stat(path).catch(() => null)
    if (info === null) return "missing"
    if (info.isFile() && path.endsWith(".apk")) return "apk"
    if (info.isDirectory() && path.replace(/\/+$/, "").endsWith(".app")) return "app"
    throw new Error(`${path} is not a .app directory or an .apk file.`)
  })

const packedForUpload = (kind: InstallKind, path: string) =>
  Effect.acquireRelease(
    fromPromise(async () => {
      if (kind === "apk") return { file: path, dir: null }
      const dir = await mkdtemp(join(tmpdir(), "hinacode-install-"))
      const file = join(dir, "app.tar")
      const app = path.replace(/\/+$/, "")
      await execFileAsync("tar", ["-cf", file, "-C", dirname(app), basename(app)], {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
        timeout: 5 * 60_000,
      })
      return { file, dir }
    }),
    ({ dir }) => Effect.promise(() => (dir === null ? Promise.resolve() : rm(dir, { recursive: true, force: true }))),
  )

const uploadToHub = (hub: string, threadId: string, device: string | undefined, kind: InstallKind, path: string) =>
  Effect.gen(function* () {
    const { file } = yield* packedForUpload(kind, path)
    const handle = yield* Effect.acquireRelease(
      fromPromise(() => open(file)),
      (opened) => Effect.promise(() => opened.close()),
    )
    const bytes = (yield* fromPromise(() => handle.stat())).size
    const { uploadId } = yield* callHub(hub, "device.install.begin", { threadId, ...targetOf(device), kind, bytes })
    const hash = createHash("sha256")
    const buffer = Buffer.alloc(INSTALL_CHUNK_BYTES)
    for (let index = 0; ; index++) {
      const { bytesRead } = yield* fromPromise(() => handle.read(buffer, 0, buffer.length, null))
      if (bytesRead === 0) break
      const chunk = buffer.subarray(0, bytesRead)
      hash.update(chunk)
      yield* callHub(hub, "device.install.chunk", { threadId, uploadId, index, data: chunk.toString("base64") })
    }
    return yield* callHub(hub, "device.install.end", { threadId, uploadId, sha256: hash.digest("hex") })
  }).pipe(Effect.scoped)

const installFromHubPath = (hub: string, threadId: string, device: string | undefined, path: string) =>
  callHub(hub, "device.install.path", { threadId, ...targetOf(device), path }).pipe(
    Effect.map((installed) => ({ ...installed, fromHub: true })),
    Effect.mapError(({ message }) =>
      toolError(`${path} is not on this machine, and the machine that runs the devices says: ${message}`),
    ),
  )

const KEY_CODES: Record<Exclude<DeviceKey, "selectAll">, string> = {
  return: "Enter",
  delete: "Backspace",
  forwardDelete: "Delete",
  tab: "Tab",
  escape: "Escape",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
}

const keyCommand = (phase: "down" | "up", code: string): DeviceCommand => ({ kind: "key", phase, code })

const keySteps = (key: Exclude<DeviceKey, "selectAll">, repeat: number): AgentSteps => {
  const code = KEY_CODES[key]
  return {
    steps: Array.from({ length: repeat }, () => [keyCommand("down", code), keyCommand("up", code)]),
    gapMs: KEY_GAP_MS,
  }
}

const selectAllSteps = (platform: DevicePlatform): AgentSteps => {
  const modifier = platform === "ios" ? "MetaLeft" : "ControlLeft"
  return {
    steps: [
      [keyCommand("down", modifier)],
      [keyCommand("down", "KeyA")],
      [keyCommand("up", "KeyA")],
      [keyCommand("up", modifier)],
    ],
    gapMs: KEY_GAP_MS,
    release: [keyCommand("up", "KeyA"), keyCommand("up", modifier)],
  }
}

const normalized = (text: string) => text.trim().toLowerCase()

const elementMatches = (elements: ReadonlyArray<DeviceElement>, wanted: string) => {
  const loose = normalized(wanted)
  if (loose === "") return []
  const exact = elements.filter(({ label, identifier }) => label === wanted || identifier === wanted)
  if (exact.length > 0) return exact
  const same = elements.filter(
    ({ label, identifier }) => normalized(label) === loose || normalized(identifier) === loose,
  )
  if (same.length > 0) return same
  return elements.filter(({ label }) => normalized(label).includes(loose))
}

const elementCenter = (elements: ReadonlyArray<DeviceElement>, wanted: string) => {
  const [smallest] = elementMatches(elements, wanted).toSorted(
    (a, b) => a.frame.width * a.frame.height - b.frame.width * b.frame.height,
  )
  if (!smallest) return null
  return { x: smallest.frame.x + smallest.frame.width / 2, y: smallest.frame.y + smallest.frame.height / 2 }
}

const MISSING_ELEMENT_HINT =
  "Web content in Safari and in web views is not in the accessibility tree, so tap it by x and y from a screenshot."

const missingElement = (elements: ReadonlyArray<DeviceElement>, wanted: string) => {
  const labels = [...new Set(elements.map(({ label }) => label).filter((label) => label !== ""))].slice(0, 10)
  const known =
    labels.length > 0 ? ` Labels on screen include ${labels.map((label) => JSON.stringify(label)).join(", ")}.` : ""
  return `No element on screen has the label or identifier ${JSON.stringify(wanted)}.${known} ${MISSING_ELEMENT_HINT}`
}

export const deviceToolsLayer = DeviceTools.toLayer(
  Effect.gen(function* () {
    const devices = yield* Devices
    const attachments = yield* Attachments
    const hubServices = yield* Effect.context<Settings | RemoteAccess | Environments>()

    const local = <A, E>(
      onHub: (hub: string) => Effect.Effect<A, E | { readonly message: string }, RemoteAccess | Environments>,
      here: () => Effect.Effect<A, E | { readonly message: string }>,
    ) =>
      Effect.flatMap(deviceHub, (hub) => (hub === undefined ? here() : onHub(hub))).pipe(
        Effect.provideContext(hubServices),
      )

    const agentDevices = {
      act: (threadId: string, device: string | undefined, action: AgentAction, input: AgentSteps) =>
        local(
          (hub) => callHub(hub, "device.act", { threadId, ...targetOf(device), action, input }),
          () => devices.act(threadId, device, action, input),
        ),
      look: (threadId: string, device: string | undefined) =>
        local(
          (hub) => callHub(hub, "device.look", { threadId, ...targetOf(device) }),
          () =>
            Effect.map(devices.screenshot(threadId, device), ({ frame, state, screen }) => ({
              frame,
              device: state.device,
              screen,
            })),
        ),
      describe: (threadId: string, device: string | undefined) =>
        local(
          (hub) => callHub(hub, "device.describe", { threadId, ...targetOf(device) }),
          () => devices.describe(threadId, device),
        ),
      launch: (threadId: string, device: string | undefined, app: string) =>
        local(
          (hub) => callHub(hub, "device.launch", { threadId, ...targetOf(device), app }),
          () => devices.launch(threadId, device, app),
        ),
      logs: (threadId: string, device: string | undefined, app: string | undefined, sinceSeconds: number) => {
        const input = { threadId, ...targetOf(device), ...(app === undefined ? {} : { app }), sinceSeconds }
        return local(
          (hub) => callHub(hub, "device.logs", input),
          () => devices.logs(input),
        )
      },
      create: (threadId: string, locale: string) =>
        local(
          (hub) => callHub(hub, "device.create", { threadId, locale }),
          () => devices.create(threadId, undefined, undefined, locale),
        ),
      clipboard: (threadId: string, device: string | undefined, text: string | undefined) => {
        const input = { threadId, ...targetOf(device), ...(text === undefined ? {} : { text }) }
        return local(
          (hub) => callHub(hub, "device.clipboard", input),
          () => devices.clipboard(input),
        )
      },
      install: (threadId: string, device: string | undefined, path: string) =>
        Effect.flatMap(localInstallKind(path), (kind) =>
          local(
            (hub) =>
              kind === "missing"
                ? installFromHubPath(hub, threadId, device, path)
                : Effect.map(uploadToHub(hub, threadId, device, kind, path), (installed) => ({
                    ...installed,
                    fromHub: false,
                  })),
            () =>
              kind === "missing"
                ? Effect.fail(toolError(`${path} does not exist on this machine.`))
                : Effect.map(devices.install({ threadId, ...targetOf(device), path }), (installed) => ({
                    ...installed,
                    fromHub: false,
                  })),
          ),
        ),
    }

    const screen = (threadId: string, device: string | undefined, caption: string, save = false) =>
      Effect.gen(function* () {
        const look = yield* agentDevices.look(threadId, device)
        const { frame } = look
        const data = Buffer.from(frame.data, "base64")
        const size = `${Math.round(look.screen.width)}×${Math.round(look.screen.height)} points`
        const pointsPerPixel = look.screen.width / frame.width
        const about = `${caption} ${look.device.name} (${look.device.id}), ${look.device.osVersion}, screen ${size}${frame.orientation === "landscape" ? " (landscape)" : ""}. The image is ${frame.width}×${frame.height} px: multiply a position read off it by ${pointsPerPixel.toFixed(3)} to get points for device_tap and device_swipe.`
        const blocks: Array<McpSchema.ContentBlock> = [{ type: "text", text: about }]
        if (save) {
          const { path } = yield* attachments.stage(threadId, {
            dataUrl: `data:${frame.mime};base64,${frame.data}`,
            name: `device-screenshot.${frame.mime === "image/png" ? "png" : "jpg"}`,
          })
          blocks.push({ type: "text", text: `Saved to ${path}. Embed it with: ![Device screenshot](<${path}>)` })
        }
        blocks.push({ type: "image", data, mimeType: frame.mime })
        return blocks
      })

    const shown = (threadId: string, device: string | undefined, show: Show, done: string) => {
      if (show === "screenshot") return screen(threadId, device, `${done} on`)
      if (show === "none") return Effect.succeed(`${done}.`)
      return Effect.map(agentDevices.describe(threadId, device), (elements) => `${done}.\n${describeLines(elements)}`)
    }

    const handedBack = (threadId: string, device: string | undefined, show: Show) =>
      show === "screenshot"
        ? screen(threadId, device, HANDED_BACK)
        : Effect.succeed(HANDED_BACK.replace(" Look at the screenshot before you continue.", ""))

    const at = (threadId: string, device: string | undefined, x: number, y: number) =>
      Effect.map(agentDevices.look(threadId, device), (look) => ({
        x: Math.min(1, Math.max(0, x / look.screen.width)),
        y: Math.min(1, Math.max(0, y / look.screen.height)),
        deviceId: look.device.id,
      }))

    const actAndShow = (
      threadId: string,
      device: string | undefined,
      action: AgentAction,
      input: AgentSteps,
      show: Show,
      done: string,
    ) =>
      Effect.gen(function* () {
        if ((yield* agentDevices.act(threadId, device, action, input)) === "handedBack") {
          return yield* handedBack(threadId, device, show)
        }
        yield* Effect.sleep(SETTLE_MS)
        return yield* shown(threadId, device, show, done)
      })

    const tapPoint = (threadId: string, device: string | undefined, element?: string, x?: number, y?: number) =>
      Effect.gen(function* () {
        if (element !== undefined && x === undefined && y === undefined) {
          const elements = yield* agentDevices.describe(threadId, device)
          const center = elementCenter(elements, element)
          if (center) return { ...center, what: JSON.stringify(element) }
          return yield* Effect.fail(toolError(missingElement(elements, element)))
        }
        if (element === undefined && x !== undefined && y !== undefined) return { x, y, what: `${x}, ${y}` }
        return yield* Effect.fail(toolError("Pass either element, or both x and y."))
      })

    return DeviceTools.of({
      device_screenshot: ({ device, save = false }) =>
        McpTool.CallingThread.use((threadId) => screen(threadId, device, "Screenshot of", save)),
      device_tap: ({ device, element, x, y, durationMs = 0, show = "screenshot" }) =>
        McpTool.CallingThread.use((threadId) =>
          Effect.gen(function* () {
            const target = yield* tapPoint(threadId, device, element, x, y)
            const { deviceId, ...point } = yield* at(threadId, device, target.x, target.y)
            const down: DeviceCommand = { kind: "touch", phase: "down", ...point }
            const up: DeviceCommand = { kind: "touch", phase: "up", ...point }
            return yield* actAndShow(
              threadId,
              deviceId,
              { kind: "tap", ...point },
              durationMs === 0 ? { steps: [[down, up]] } : { steps: [[down], [up]], gapMs: durationMs, release: [up] },
              show,
              `${durationMs >= LONG_PRESS_MS ? "Long pressed" : "Tapped"} ${target.what}`,
            )
          }),
        ),
      device_swipe: ({ device, x, y, toX, toY, durationMs = 300, show = "screenshot" }) =>
        McpTool.CallingThread.use((threadId) =>
          Effect.gen(function* () {
            const { deviceId, ...from } = yield* at(threadId, device, x, y)
            const end = yield* at(threadId, deviceId, toX, toY)
            const to = { x: end.x, y: end.y }
            const along = (t: number) => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t })
            const moves = Array.from({ length: SWIPE_STEPS }, (_, index): ReadonlyArray<DeviceCommand> => [
              { kind: "touch", phase: "move", ...along((index + 1) / SWIPE_STEPS) },
            ])
            return yield* actAndShow(
              threadId,
              deviceId,
              { kind: "swipe", ...from, toX: to.x, toY: to.y, durationMs },
              {
                steps: [[{ kind: "touch", phase: "down", ...from }], ...moves, [{ kind: "touch", phase: "up", ...to }]],
                gapMs: durationMs / (SWIPE_STEPS + 1),
                release: [{ kind: "touch", phase: "up", ...to }],
              },
              show,
              `Swiped from ${x}, ${y} to ${toX}, ${toY}`,
            )
          }),
        ),
      device_type: ({ device, text, show = "screenshot" }) =>
        McpTool.CallingThread.use((threadId) =>
          actAndShow(
            threadId,
            device,
            { kind: "type", characters: [...text].length },
            { steps: [[{ kind: "text", text }]] },
            show,
            `Typed ${[...text].length} characters`,
          ),
        ),
      device_key: ({ device, key, repeat = 1, show = "screenshot" }) =>
        McpTool.CallingThread.use((threadId) =>
          Effect.gen(function* () {
            if (key === "selectAll") {
              const target = (yield* agentDevices.look(threadId, device)).device.id
              return yield* actAndShow(
                threadId,
                target,
                { kind: "key", key, repeat: 1 },
                selectAllSteps(devicePlatformOf(target)),
                show,
                "Pressed selectAll",
              )
            }
            return yield* actAndShow(
              threadId,
              device,
              { kind: "key", key, repeat },
              keySteps(key, repeat),
              show,
              `Pressed ${key}${repeat > 1 ? ` ${repeat} times` : ""}`,
            )
          }),
        ),
      device_keyboard: ({ device, shown: visible, show = "screenshot" }) =>
        McpTool.CallingThread.use((threadId) =>
          actAndShow(
            threadId,
            device,
            { kind: "keyboard", shown: visible },
            { steps: [[{ kind: "softwareKeyboard", shown: visible }]] },
            show,
            visible ? "Showed the on-screen keyboard" : "Hid the on-screen keyboard",
          ),
        ),
      device_clipboard: ({ device, text }) =>
        McpTool.CallingThread.use((threadId) =>
          Effect.map(agentDevices.clipboard(threadId, device, text), (clipboard) => {
            if (text !== undefined) return `Set the clipboard on ${clipboard.device} to ${[...text].length} characters.`
            return clipboard.text === null || clipboard.text === ""
              ? `The clipboard on ${clipboard.device} has no text.`
              : `Clipboard text on ${clipboard.device}:\n${clipboard.text}`
          }),
        ),
      device_button: ({ device, button, show = "screenshot" }) =>
        McpTool.CallingThread.use((threadId) =>
          actAndShow(
            threadId,
            device,
            { kind: "button", button },
            { steps: [[{ kind: "button", button }]] },
            show,
            `Pressed ${button}`,
          ),
        ),
      device_launch: ({ device, app, show = "screenshot" }) =>
        McpTool.CallingThread.use((threadId) =>
          Effect.gen(function* () {
            if ((yield* agentDevices.launch(threadId, device, app)) === "handedBack") {
              return yield* handedBack(threadId, device, show)
            }
            yield* Effect.sleep(SETTLE_MS * 2)
            return yield* shown(threadId, device, show, `Launched ${app}`)
          }),
        ),
      device_open_url: ({ device, url, show = "screenshot" }) =>
        McpTool.CallingThread.use((threadId) =>
          actAndShow(
            threadId,
            device,
            { kind: "openUrl", url },
            { steps: [[{ kind: "openUrl", url }]] },
            show,
            `Opened ${url}`,
          ),
        ),
      device_create: ({ locale = "en-US" }) =>
        McpTool.CallingThread.use((threadId) =>
          Effect.gen(function* () {
            const created = yield* agentDevices.create(threadId, locale)
            if (created.phase === "failed") return yield* Effect.fail(toolError(created.message))
            if (created.phase !== "ready") return yield* Effect.fail(toolError("The simulator is not ready yet."))
            return yield* screen(threadId, created.device.id, `Created in ${locale}:`)
          }),
        ),
      device_describe_ui: ({ device }) =>
        McpTool.CallingThread.use((threadId) => Effect.map(agentDevices.describe(threadId, device), describeLines)),
      device_install: ({ device, path }) =>
        McpTool.CallingThread.use((threadId) =>
          Effect.map(agentDevices.install(threadId, device, path), (installed) => {
            const from = installed.fromHub ? " from the machine that runs it" : ""
            return installed.app === null
              ? `Installed it on ${installed.device}${from}.`
              : `Installed ${installed.app} on ${installed.device}${from}. Launch it with device_launch.`
          }),
        ),
      device_logs: ({ device, app, sinceSeconds = 60 }) =>
        McpTool.CallingThread.use((threadId) =>
          Effect.map(agentDevices.logs(threadId, device, app, sinceSeconds), (logs) =>
            logs.text.trim() === ""
              ? `No log lines on ${logs.device} in the last ${sinceSeconds} s.`
              : `Last ${sinceSeconds} s of logs on ${logs.device}, at most 200 lines:\n${logs.text}`,
          ),
        ),
    })
  }),
)
