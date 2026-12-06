import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { access, readdir, readFile, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { homedir, tmpdir, userInfo } from "node:os"
import { basename, join } from "node:path"
import { promisify } from "node:util"
import * as grpc from "@grpc/grpc-js"
import * as protoLoader from "@grpc/proto-loader"
import type { Device, DeviceCommand, DeviceId, PlatformSupport, PrepareStep } from "../../../shared/device.ts"
import {
  androidVersionOf,
  BUTTON_KEYCODES,
  CREATE_UNSUPPORTED,
  KEYCODES,
  KEYCODE_ENTER,
  KEYCODE_PASTE,
  MODIFIER_KEYCODES,
  panelPoint,
  parseDiscoveryFile,
  parseIni,
  parseUiHierarchy,
  PIXELS_PER_SCROLL_UNIT,
  quoteForRemoteShell,
  type RunningEmulator,
  type SkinRotation,
} from "./androidParsers.ts"
import { DeviceError, type DeviceLink, type DevicePlatformDriver, lastLines } from "./platform.ts"
import { cannotSetUp, check, runSetup } from "./setup.ts"

const HINACODE_AVD_DEVICE = "pixel_8"
const HINACODE_AVD_NAME = "Hinacode_Pixel_8"

const hostAbi = () => (process.arch === "arm64" ? "arm64-v8a" : "x86_64")

const apiLevelOf = (platform: string) => /^android-(\d+(?:\.\d+)?)$/.exec(platform)?.[1] ?? null

const compareApiLevels = (a: string, b: string) => {
  const left = a.split(".").map(Number)
  const right = b.split(".").map(Number)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

const entriesOf = (path: string) => readdir(path).catch((): ReadonlyArray<string> => [])

const javaEnv = async (): Promise<NodeJS.ProcessEnv> => {
  if (process.env["JAVA_HOME"]) return process.env
  const bundled = [
    "/Applications/Android Studio.app/Contents/jbr/Contents/Home",
    join(homedir(), "android-studio", "jbr"),
  ]
  for (const home of bundled) if (await exists(join(home, "bin", "java"))) return { ...process.env, JAVA_HOME: home }
  return process.env
}

interface ImageFormat {
  readonly format: "PNG"
  readonly width: number
  readonly height: number
}

interface Image {
  readonly format: {
    readonly width: number
    readonly height: number
    readonly rotation: { rotation: SkinRotation } | null
  }
  readonly image: Buffer
}

interface DisplayConfigurations {
  readonly displays: ReadonlyArray<{ display: number; width: number; height: number; dpi: number }>
}

type Unary<Request, Response> = (
  request: Request,
  metadata: grpc.Metadata,
  options: grpc.CallOptions,
  callback: (error: grpc.ServiceError | null, response: Response) => void,
) => grpc.ClientUnaryCall

interface EmulatorController extends grpc.Client {
  readonly getDisplayConfigurations: Unary<object, DisplayConfigurations>
  readonly streamScreenshot: (request: ImageFormat, metadata: grpc.Metadata) => grpc.ClientReadableStream<Image>
  readonly sendTouch: Unary<
    { touches: ReadonlyArray<{ x: number; y: number; identifier: number; pressure: number }> },
    object
  >
  readonly getPhysicalModel: Unary<{ target: "ROTATION" }, { value: { data: ReadonlyArray<number> } | null }>
  readonly setPhysicalModel: Unary<{ target: "ROTATION"; value: { data: ReadonlyArray<number> } }, object>
  readonly setClipboard: Unary<{ text: string }, object>
  readonly getClipboard: Unary<object, { text: string }>
  readonly streamAudio: (request: AudioFormat, metadata: grpc.Metadata) => grpc.ClientReadableStream<AudioPacket>
}

interface AudioFormat {
  readonly samplingRate: number
  readonly channels: "Stereo"
  readonly format: "AUD_FMT_S16"
}

interface AudioPacket {
  readonly audio: Buffer
}

type EmulatorControllerClass = new (
  address: string,
  credentials: grpc.ChannelCredentials,
  options: grpc.ChannelOptions,
) => EmulatorController

const BOOT_TIMEOUT_MS = 4 * 60 * 1000
const FRAME_SHORT_SIDE = 540
const MAX_STREAM_RESTARTS = 3
const FIRST_GRPC_PORT = 8600
const STOP_TIMEOUT_MS = 15_000
const CALL_TIMEOUT_MS = 10_000
const NO_GRPC = "This emulator was started without its gRPC endpoint. Close it and attach it again from HinaCode."
const AUDIO_RATE = 48_000
const AUDIO_CHANNELS = 2
const NO_AUDIO = "This emulator was started without sound. Shut it down and boot it again from HinaCode."

const execFileAsync = promisify(execFile)
const run = async (file: string, args: ReadonlyArray<string>, timeout = 30_000) =>
  (await execFileAsync(file, args, { timeout, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024, encoding: "utf8" }))
    .stdout

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

const sdkRootOf = (override: string | undefined) =>
  override ||
  process.env["ANDROID_HOME"] ||
  process.env["ANDROID_SDK_ROOT"] ||
  (process.platform === "darwin" ? join(homedir(), "Library", "Android", "sdk") : join(homedir(), "Android", "Sdk"))

const discoveryDirs = () => {
  if (process.platform === "darwin") return [join(homedir(), "Library", "Caches", "TemporaryItems", "avd", "running")]
  const xdg = process.env["XDG_RUNTIME_DIR"]
  const fallback = join(tmpdir(), `android-${userInfo().username}`, "avd", "running")
  return xdg ? [join(xdg, "avd", "running"), fallback] : [fallback]
}

const avdHome = () =>
  process.env["ANDROID_AVD_HOME"] || join(process.env["ANDROID_USER_HOME"] || join(homedir(), ".android"), "avd")

const AVD_NAME = /^[\w.-]{1,100}$/
const PACKAGE_NAME = /^[A-Za-z][\w]*(\.[A-Za-z_][\w]*)+$/

const avdNameOf = (id: DeviceId) => {
  const name = id.slice("android:".length)
  if (!id.startsWith("android:") || !AVD_NAME.test(name)) throw new DeviceError("This is not an Android device.")
  return name
}

const freePort = async (from: number): Promise<number> => {
  for (let port = from; port < from + 100; port++) {
    const server = createServer()
    const free = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false))
      server.listen(port, () => resolve(true))
    })
    if (free) {
      await new Promise((resolve) => server.close(resolve))
      return port
    }
  }
  throw new DeviceError("No free port for the emulator's gRPC endpoint.")
}

const loadController = (() => {
  const loaded = new Map<string, Promise<EmulatorControllerClass>>()
  return (sdk: string) => {
    const lib = join(sdk, "emulator", "lib")
    const existing = loaded.get(lib)
    if (existing) return existing
    const controller = protoLoader
      .load(join(lib, "emulator_controller.proto"), {
        includeDirs: [lib],
        keepCase: true,
        enums: String,
        longs: Number,
        defaults: true,
      })
      .then((definition) => {
        const root = grpc.loadPackageDefinition(definition) as unknown as {
          android: { emulation: { control: { EmulatorController: EmulatorControllerClass } } }
        }
        return root.android.emulation.control.EmulatorController
      })
    loaded.set(lib, controller)
    controller.catch(() => loaded.delete(lib))
    return controller
  }
})()

const running = async (): Promise<ReadonlyMap<string, RunningEmulator>> => {
  const found = new Map<string, RunningEmulator>()
  for (const dir of discoveryDirs()) {
    const files = await readdir(dir).catch(() => [])
    for (const file of files) {
      const text = await readFile(join(dir, file), "utf8").catch(() => "")
      const emulator = parseDiscoveryFile(file, text)
      if (emulator && isAlive(emulator.pid)) found.set(emulator.avdName, emulator)
    }
  }
  return found
}

const memoryOf = (pid: number) =>
  run("ps", ["-o", "rss=", "-p", String(pid)]).then(
    (output) => Number(output.trim()) * 1024 || null,
    () => null,
  )

const avdDir = async (name: string) => {
  const pointer = parseIni(await readFile(join(avdHome(), `${name}.ini`), "utf8").catch(() => ""))
  return pointer.get("path") ?? join(avdHome(), `${name}.avd`)
}

const avdConfig = async (name: string) =>
  parseIni(await readFile(join(await avdDir(name), "config.ini"), "utf8").catch(() => ""))

const runningEmulator = async (id: DeviceId) => {
  const emulator = (await running()).get(avdNameOf(id))
  if (!emulator) throw new DeviceError("This emulator is not running.")
  return emulator
}

const avdNames = async () =>
  (await entriesOf(avdHome())).filter((file) => file.endsWith(".ini") && AVD_NAME.test(file.slice(0, -4)))

const refuseCreate = () => Promise.reject(new DeviceError(CREATE_UNSUPPORTED))

export const makeAndroidDriver = (options: { sdkRoot?: string } = {}): DevicePlatformDriver => {
  const sdk = sdkRootOf(options.sdkRoot)
  let nextGrpcPort = FIRST_GRPC_PORT
  const emulatorBinary = join(sdk, "emulator", "emulator")
  const adbBinary = join(sdk, "platform-tools", "adb")

  const adb = (emulator: RunningEmulator, args: ReadonlyArray<string>, timeout?: number) =>
    run(adbBinary, ["-s", `emulator-${emulator.serialPort}`, ...args], timeout)
  const shell = (emulator: RunningEmulator, ...args: ReadonlyArray<string>) => adb(emulator, ["shell", ...args])

  const bootCompleted = (emulator: RunningEmulator) =>
    shell(emulator, "getprop", "sys.boot_completed").then(
      (output) => output.trim() === "1",
      () => false,
    )

  const openController = async (emulator: RunningEmulator) => {
    if (emulator.grpcPort === null) throw new DeviceError(NO_GRPC)
    const Controller = await loadController(sdk)
    const client = new Controller(`127.0.0.1:${emulator.grpcPort}`, grpc.credentials.createInsecure(), {
      "grpc.max_receive_message_length": 64 * 1024 * 1024,
    })
    const metadata = new grpc.Metadata()
    if (emulator.grpcToken) metadata.set("authorization", `Bearer ${emulator.grpcToken}`)
    const unary = <Request, Response>(method: Unary<Request, Response>, request: Request) =>
      new Promise<Response>((resolve, reject) =>
        method.call(client, request, metadata, { deadline: Date.now() + CALL_TIMEOUT_MS }, (error, response) =>
          error ? reject(error) : resolve(response),
        ),
      )
    return { client, metadata, unary }
  }

  type Controller = Awaited<ReturnType<typeof openController>>

  const withController = async <A>(emulator: RunningEmulator, use: (controller: Controller) => Promise<A>) => {
    const controller = await openController(emulator)
    try {
      return await use(controller)
    } finally {
      controller.client.close()
    }
  }

  const mainDisplay = async ({ client, unary }: Controller) => {
    const { displays } = await unary(client.getDisplayConfigurations, {})
    const display = displays.find((candidate) => candidate.display === 0) ?? displays[0]
    if (!display) throw new DeviceError("The emulator reports no display.")
    return { width: display.width, height: display.height, scale: display.dpi / 160 }
  }

  const startEmulator = async (name: string) => {
    // FIXME: the emulator binds its gRPC port late, so concurrent boots start past the last port handed out
    const grpcPort = await freePort(nextGrpcPort)
    nextGrpcPort = grpcPort + 1 < FIRST_GRPC_PORT + 100 ? grpcPort + 1 : FIRST_GRPC_PORT
    const gpu = process.platform === "darwin" ? "host" : "swiftshader_indirect"
    const child = spawn(
      emulatorBinary,
      [
        "-avd",
        name,
        "-no-window",
        "-audio",
        "none",
        "-no-boot-anim",
        "-grpc",
        String(grpcPort),
        "-grpc-use-token",
        "-gpu",
        gpu,
      ],
      { detached: true, stdio: "ignore" },
    )
    const exit = { code: null as number | null }
    child.once("exit", (code, signal) => (exit.code = code ?? (signal ? 1 : 0)))
    await once(child, "spawn")
    child.unref()
    return exit
  }

  const support = async (): Promise<PlatformSupport> =>
    (await exists(emulatorBinary)) && (await exists(adbBinary))
      ? { kind: "ready" }
      : { kind: "missing", tool: "androidSdk" }

  const list = async (): Promise<ReadonlyArray<Device>> => {
    const [output, live] = await Promise.all([run(emulatorBinary, ["-list-avds"]), running()])
    const names = output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => AVD_NAME.test(line))
    return Promise.all(
      names.map(async (name): Promise<Device> => {
        const emulator = live.get(name)
        const [config, booted] = await Promise.all([avdConfig(name), emulator ? bootCompleted(emulator) : false])
        return {
          id: `android:${name}`,
          platform: "android",
          holders: [],
          name: config.get("avd.ini.displayname") || name.replaceAll("_", " "),
          osVersion: androidVersionOf(config.get("image.sysdir.1")),
          state: booted ? "booted" : emulator ? "booting" : "shutdown",
          slim: null,
          memoryBytes: emulator && booted ? await memoryOf(emulator.pid) : null,
          ownerThreadId: null,
        }
      }),
    )
  }

  const booting = new Map<string, Promise<void>>()
  const boot: DevicePlatformDriver["boot"] = (id, onStep) => {
    const name = avdNameOf(id)
    const running = booting.get(name)
    if (running) {
      onStep("booting")
      return running
    }
    const run = bootOnce(name, onStep).finally(() => booting.delete(name))
    booting.set(name, run)
    return run
  }

  const bootOnce = async (name: string, onStep: (step: PrepareStep) => void) => {
    const existing = (await running()).get(name)
    if (existing && (await bootCompleted(existing))) return
    onStep("booting")
    const exit = existing ? null : await startEmulator(name)
    const deadline = Date.now() + BOOT_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (exit?.code != null) throw new DeviceError(`The emulator exited with code ${exit.code} while booting.`)
      const emulator = (await running()).get(name)
      if (emulator && (await bootCompleted(emulator))) return
      await sleep(1000)
    }
    throw new DeviceError("The emulator did not finish booting within 4 minutes.")
  }

  const connect: DevicePlatformDriver["connect"] = async (id, onFrame) => {
    const emulator = await runningEmulator(id)
    const controller = await openController(emulator)
    const { client, metadata, unary } = controller
    const display = await mainDisplay(controller).catch((error: unknown) => {
      client.close()
      throw error
    })
    const panel = { width: display.width, height: display.height }
    const box = Math.round(
      (FRAME_SHORT_SIDE * Math.max(panel.width, panel.height)) / Math.min(panel.width, panel.height),
    )
    let rotation: SkinRotation = "PORTRAIT"
    let closed = false
    let stream: grpc.ClientReadableStream<Image> | null = null

    const ended = new Promise<string>((resolve) => {
      let failures = 0
      const start = () => {
        if (closed) return
        // FIXME: the emulator fits its aspect into the box, so a square one keeps the short side in either orientation
        const current = client.streamScreenshot({ format: "PNG", width: box, height: box }, metadata)
        stream = current
        let done = false
        const restart = (error?: grpc.ServiceError) => {
          if (closed || done) return
          done = true
          if (!isAlive(emulator.pid)) return resolve("The emulator shut down.")
          if (++failures > MAX_STREAM_RESTARTS)
            return resolve(`The emulator stopped sending its screen${error ? `: ${error.details}` : "."}`)
          setTimeout(start, 500)
        }
        current.on("data", (image: Image) => {
          const { width, height } = image.format
          if (width === 0 || image.image.length === 0) return
          failures = 0
          rotation = image.format.rotation?.rotation ?? "PORTRAIT"
          onFrame({
            mime: "image/png",
            data: image.image,
            width,
            height,
            orientation: width > height ? "landscape" : "portrait",
          })
        })
        current.on("error", restart)
        current.on("end", () => restart())
      }
      start()
    })

    const displayPoint = (x: number, y: number) => {
      const landscape = rotation === "LANDSCAPE" || rotation === "REVERSE_LANDSCAPE"
      const width = landscape ? panel.height : panel.width
      const height = landscape ? panel.width : panel.height
      return { x: Math.round(x * width), y: Math.round(y * height) }
    }

    // FIXME: the emulator's gRPC keyboard needs `hw.keyboard=yes`, which `avdmanager` does not set
    const heldModifiers = new Set<number>()
    let pressedKeys: Array<number> = []
    const flushKeys = async () => {
      if (pressedKeys.length === 0) return
      const keys = pressedKeys
      pressedKeys = []
      await shell(emulator, "input", "keyevent", ...keys.map(String))
    }

    let pendingScroll: { x: number; y: number; deltaX: number; deltaY: number } | null = null
    let scrollRun: Promise<void> | null = null
    const flushScroll = async () => {
      try {
        while (pendingScroll) {
          const { x, y, deltaX, deltaY } = pendingScroll
          pendingScroll = null
          const point = displayPoint(x, y)
          const axes = [
            `VSCROLL,${(-deltaY / PIXELS_PER_SCROLL_UNIT).toFixed(2)}`,
            `HSCROLL,${(deltaX / PIXELS_PER_SCROLL_UNIT).toFixed(2)}`,
          ]
          await shell(
            emulator,
            "input",
            "mouse",
            "scroll",
            String(point.x),
            String(point.y),
            ...axes.flatMap((axis) => ["--axis", axis]),
          ).catch(() => undefined)
        }
      } finally {
        scrollRun = null
      }
    }

    const typeText = async (text: string) => {
      // FIXME: `adb shell input text` reads `%s` as a space and drops non-ASCII, so such text is pasted
      if (/^[\x20-\x24\x26-\x7e\n]*$/.test(text)) {
        const lines = text.split("\n")
        for (const [index, line] of lines.entries()) {
          if (index > 0) await shell(emulator, "input", "keyevent", String(KEYCODE_ENTER))
          // FIXME: `adb shell input text` splits on spaces, so they are sent as `%s`
          if (line) await shell(emulator, "input", "text", quoteForRemoteShell(line.replaceAll(" ", "%s")))
        }
        return
      }
      await unary(client.setClipboard, { text })
      await shell(emulator, "input", "keyevent", String(KEYCODE_PASTE))
    }

    const apply = async (command: DeviceCommand) => {
      if (command.kind === "key") {
        const modifier = MODIFIER_KEYCODES.get(command.code)
        if (modifier !== undefined) {
          if (command.phase === "down") heldModifiers.add(modifier)
          else heldModifiers.delete(modifier)
          return
        }
        const keycode = KEYCODES.get(command.code)
        if (keycode === undefined || command.phase === "up") return
        if (heldModifiers.size === 0) return void pressedKeys.push(keycode)
        await flushKeys()
        await shell(emulator, "input", "keycombination", ...[...heldModifiers].map(String), String(keycode))
        return
      }
      await flushKeys()
      if (command.kind !== "scroll" && scrollRun) await scrollRun
      switch (command.kind) {
        case "touch":
          await unary(client.sendTouch, {
            touches: [
              { ...panelPoint(rotation, command, panel), identifier: 0, pressure: command.phase === "up" ? 0 : 1 },
            ],
          })
          return
        case "scroll":
          pendingScroll = {
            x: command.x,
            y: command.y,
            deltaX: (pendingScroll?.deltaX ?? 0) + command.deltaX,
            deltaY: (pendingScroll?.deltaY ?? 0) + command.deltaY,
          }
          scrollRun ??= flushScroll()
          return
        case "text":
          await typeText(command.text)
          return
        case "button":
          await shell(emulator, "input", "keyevent", String(BUTTON_KEYCODES[command.button]))
          return
        case "rotate": {
          const { value } = await unary(client.getPhysicalModel, { target: "ROTATION" })
          const landscape = Math.abs(value?.data[2] ?? 0) > 45
          await unary(client.setPhysicalModel, { target: "ROTATION", value: { data: [0, 0, landscape ? 0 : 90] } })
          return
        }
        case "appearance":
          await shell(emulator, "cmd", "uimode", "night", command.mode === "dark" ? "yes" : "no")
          return
        case "openUrl": {
          const output = await adb(emulator, [
            "shell",
            "am",
            "start",
            "-a",
            "android.intent.action.VIEW",
            "-d",
            quoteForRemoteShell(command.url),
          ])
          if (output.includes("Error:")) throw new DeviceError(output.trim())
          return
        }
        case "posture":
          throw new DeviceError("Postures are only for foldable iOS simulators.")
        case "softwareKeyboard": {
          if (command.shown) throw new DeviceError("Showing the on-screen keyboard is not supported on Android.")
          const ime = await shell(emulator, "dumpsys", "input_method")
          if (/\bmInputShown=true\b/.test(ime)) {
            await shell(emulator, "input", "keyevent", String(BUTTON_KEYCODES.back))
          }
          return
        }
      }
    }

    let queue = Promise.resolve()
    const link: DeviceLink = {
      screen: { width: panel.width / display.scale, height: panel.height / display.scale, scale: display.scale },
      send: (commands) => {
        const next = queue.then(async () => {
          for (const command of commands) {
            if (closed) throw new DeviceError("The emulator screen was closed.")
            await apply(command)
          }
          if (!closed) await flushKeys()
        })
        queue = next.catch(() => undefined)
        return next
      },
      ended,
      close: async () => {
        closed = true
        stream?.cancel()
        client.close()
      },
    }
    return link
  }

  const describe: DevicePlatformDriver["describe"] = async (id) => {
    const emulator = await runningEmulator(id)
    const [{ scale }, dump] = await Promise.all([
      withController(emulator, mainDisplay),
      adb(emulator, ["exec-out", "uiautomator", "dump", "/dev/tty"]),
    ])
    const xml = /<\?xml[\s\S]*<\/hierarchy>/.exec(dump)?.[0]
    if (!xml) throw new DeviceError(dump.trim() || "uiautomator returned no hierarchy.")
    return parseUiHierarchy(xml, scale)
  }

  const launch: DevicePlatformDriver["launch"] = async (id, app) => {
    if (!PACKAGE_NAME.test(app)) throw new DeviceError(`"${app}" is not an Android package name.`)
    const emulator = await runningEmulator(id)
    // FIXME: `monkey -c LAUNCHER` aborts on images without hardware keys
    const resolved = await adb(emulator, [
      "shell",
      "cmd",
      "package",
      "resolve-activity",
      "--brief",
      "-c",
      "android.intent.category.LAUNCHER",
      app,
    ])
    const component = resolved.trim().split(/\r?\n/).at(-1) ?? ""
    if (!/^[\w.$]+\/[\w.$]+$/.test(component))
      throw new DeviceError(`${app} is not installed or has no launcher activity.`)
    await shell(emulator, "am", "start", "-n", quoteForRemoteShell(component))
  }

  const shutdown: DevicePlatformDriver["shutdown"] = async (id) => {
    const name = avdNameOf(id)
    const emulator = (await running()).get(name)
    if (!emulator) return
    await adb(emulator, ["emu", "kill"], 10_000).catch(() => undefined)
    const deadline = Date.now() + STOP_TIMEOUT_MS
    while ((await running()).has(name) && Date.now() < deadline) await sleep(500)
    if ((await running()).has(name)) process.kill(emulator.pid, "SIGKILL")
  }

  const remove: DevicePlatformDriver["remove"] = async (id) => {
    const name = avdNameOf(id)
    await shutdown(id)
    const dir = await avdDir(name)
    if (basename(dir) !== `${name}.avd`) throw new DeviceError(`The AVD ${name} points at ${dir}, so HinaCode left it.`)
    await rm(dir, { recursive: true, force: true })
    await rm(join(avdHome(), `${name}.ini`), { force: true })
  }

  const installedImages = async () => {
    const root = join(sdk, "system-images")
    const images: Array<{ readonly key: string; readonly apiLevel: string; readonly abi: string }> = []
    for (const platform of await entriesOf(root)) {
      const apiLevel = apiLevelOf(platform)
      if (apiLevel === null) continue
      for (const tag of await entriesOf(join(root, platform))) {
        for (const abi of await entriesOf(join(root, platform, tag))) {
          images.push({ key: `system-images;${platform};${tag};${abi}`, apiLevel, abi })
        }
      }
    }
    return images.toSorted((a, b) => compareApiLevels(b.apiLevel, a.apiLevel))
  }

  const checks: DevicePlatformDriver["checks"] = async () => {
    const [sdkReady, images, avds] = await Promise.all([support(), installedImages(), avdNames()])
    return [
      check("androidSdk", "android", "manual", sdkReady.kind === "ready"),
      check("androidImage", "android", "install", images.length > 0),
      check("avd", "android", "install", avds.length > 0),
    ]
  }

  const cmdlineTool = async (name: "sdkmanager" | "avdmanager") => {
    const path = join(sdk, "cmdline-tools", "latest", "bin", name)
    if (!(await exists(path))) {
      throw new DeviceError(
        `${name} is missing. Install the Android SDK Command-line Tools from Android Studio's SDK Manager on this machine.`,
      )
    }
    return path
  }

  const installNewestImage = async () => {
    const [sdkmanager, env] = await Promise.all([cmdlineTool("sdkmanager"), javaEnv()])
    const listing = await runSetup(sdkmanager, ["--list"], { env })
    const pattern = new RegExp(`^\\s*(system-images;android-(\\d+(?:\\.\\d+)?);google_apis;${hostAbi()})\\s*\\|`, "gm")
    const available = [...listing.matchAll(pattern)]
      .map((match) => ({ key: match[1]!, apiLevel: match[2]! }))
      .toSorted((a, b) => compareApiLevels(b.apiLevel, a.apiLevel))
    const platforms = (await entriesOf(join(sdk, "platforms"))).flatMap((each) => apiLevelOf(each) ?? [])
    const newestPlatform = platforms.toSorted((a, b) => compareApiLevels(b, a))[0]
    const image =
      available.find((each) => newestPlatform !== undefined && compareApiLevels(each.apiLevel, newestPlatform) === 0) ??
      available[0]
    if (!image) throw new DeviceError("sdkmanager lists no Google APIs system image for this machine.")
    await runSetup(sdkmanager, ["--install", image.key], { env, input: "y\n".repeat(20) })
  }

  const createAvd = async () => {
    const [avdmanager, images, env] = await Promise.all([cmdlineTool("avdmanager"), installedImages(), javaEnv()])
    const image = images.find((each) => each.abi === hostAbi()) ?? images[0]
    if (!image) throw new DeviceError("Install an Android system image first.")
    await runSetup(avdmanager, ["create", "avd", "-n", HINACODE_AVD_NAME, "-k", image.key, "-d", HINACODE_AVD_DEVICE], {
      env,
      input: "no\n",
    })
  }

  const setup: DevicePlatformDriver["setup"] = (requirement) => {
    switch (requirement) {
      case "androidImage":
        return installNewestImage()
      case "avd":
        return createAvd()
      default:
        return cannotSetUp(requirement)
    }
  }

  const packageOf = async (apk: string) => {
    const versions = (await entriesOf(join(sdk, "build-tools"))).filter((each) => /^\d+(\.\d+)*$/.test(each))
    const newest = versions.toSorted((a, b) => compareApiLevels(b, a))[0]
    if (newest === undefined) return null
    const name = await run(join(sdk, "build-tools", newest, "aapt2"), ["dump", "packagename", apk]).catch(() => "")
    return PACKAGE_NAME.test(name.trim()) ? name.trim() : null
  }

  const install: DevicePlatformDriver["install"] = async (id, path) => {
    const emulator = await runningEmulator(id)
    await adb(emulator, ["install", "-r", path], 300_000)
    return packageOf(path)
  }

  const logs: DevicePlatformDriver["logs"] = async (id, app, sinceSeconds) => {
    const emulator = await runningEmulator(id)
    const since = ["-t", `${Math.floor(Date.now() / 1000) - sinceSeconds}.000`]
    if (app === null) return lastLines(await adb(emulator, ["logcat", "-d", ...since]))
    if (!PACKAGE_NAME.test(app)) throw new DeviceError(`"${app}" is not an Android package name.`)
    const pid = (await shell(emulator, "pidof", app).catch(() => "")).trim().split(/\s+/)[0]
    if (!pid) throw new DeviceError(`${app} is not running. Launch it with device_launch, or leave out app.`)
    return lastLines(await adb(emulator, ["logcat", "-d", ...since, `--pid=${pid}`]))
  }

  const clipboard: DevicePlatformDriver["clipboard"] = async (id, text) =>
    withController(await runningEmulator(id), async ({ client, unary }) => {
      if (text === null) return (await unary(client.getClipboard, {})).text
      await unary(client.setClipboard, { text })
      return null
    })

  const audio: DevicePlatformDriver["audio"] = async (id, onPcm) => {
    const emulator = await runningEmulator(id)
    const command = await run("ps", ["-o", "command=", "-p", String(emulator.pid)]).catch(() => "")
    if (/\s-no-?audio(\s|$)/.test(command)) throw new DeviceError(NO_AUDIO)
    const { client, metadata } = await openController(emulator)
    const stream = client.streamAudio({ samplingRate: AUDIO_RATE, channels: "Stereo", format: "AUD_FMT_S16" }, metadata)
    stream.on("data", (packet: AudioPacket) => onPcm(packet.audio))
    const ended = new Promise<string>((resolve) => {
      stream.on("error", (error: grpc.ServiceError) => resolve(error.details || "The emulator's sound stopped."))
      stream.on("end", () => resolve("The emulator's sound stopped."))
    })
    void ended.then(() => client.close())
    return {
      rate: AUDIO_RATE,
      channels: AUDIO_CHANNELS,
      ended,
      close: async () => {
        stream.cancel()
        await ended
      },
    }
  }

  return {
    support,
    list,
    models: async () => [],
    boot,
    create: refuseCreate,
    shutdown,
    remove,
    connect,
    describe,
    launch,
    checks,
    setup,
    install,
    logs,
    clipboard,
    audio,
  }
}
