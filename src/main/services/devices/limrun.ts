import Limrun, { Ios } from "@limrun/api"
import type { IosInstance, IosInstanceCreateParams } from "@limrun/api/resources/ios-instances"
import type { Device, DeviceCommand, DeviceId, DeviceStreamTicket, SimulatorModel } from "../../../shared/device.ts"
import { hidUsage } from "./hidUsage.ts"
import { flattenAxe } from "./ios.ts"
import {
  type DeviceLink,
  type DevicePlatformDriver,
  DeviceError,
  type Frame,
  lastLines,
  LOG_LINES,
} from "./platform.ts"

export interface LimrunDriver extends DevicePlatformDriver {
  readonly stream: (id: DeviceId) => Promise<DeviceStreamTicket>
}

type InstanceClient = Awaited<ReturnType<typeof Ios.createInstanceClient>>
type Action = Parameters<InstanceClient["performActions"]>[0][number]
type Model = NonNullable<IosInstanceCreateParams.Spec["model"]>

const PREFIX = "limrun:"
const READY_TIMEOUT_MS = 5 * 60_000
const READY_POLL_MS = 2000
const TICKET_TTL_MS = 60_000

const MODELS: ReadonlyArray<{ readonly model: Model; readonly name: string; readonly osVersion: string }> = [
  { model: "iphone", name: "iPhone", osVersion: "26" },
  { model: "iphone", name: "iPhone", osVersion: "27" },
  { model: "iphone-se", name: "iPhone SE", osVersion: "27" },
  { model: "iphone-16-pro-max", name: "iPhone 16 Pro Max", osVersion: "27" },
  { model: "ipad", name: "iPad", osVersion: "27" },
  { model: "ipad-pro-13", name: "iPad Pro 13", osVersion: "27" },
]

const modelId = (model: Model) => `${PREFIX}${model}`
const runtimeId = (osVersion: string) => `${PREFIX}ios-${osVersion}`

export const isLimrunModel = (deviceType: string) => deviceType.startsWith(PREFIX)

const instanceIdOf = (id: DeviceId) => id.slice(PREFIX.length)
const deviceIdOf = (instance: IosInstance): DeviceId => `${PREFIX}${instance.metadata.id}`

const deviceOf = (instance: IosInstance): Device => ({
  id: deviceIdOf(instance),
  platform: "ios",
  name: instance.metadata.displayName ?? instance.metadata.id,
  osVersion: "",
  state: instance.status.state === "ready" ? "booted" : "booting",
  slim: null,
  memoryBytes: null,
  ownerThreadId: null,
  holders: [],
})

const buttons = { home: "home", lock: "lock", volumeUp: "volumeUp", volumeDown: "volumeDown" } as const

export const makeLimrunDriver = (apiKey: () => Promise<string | null>): LimrunDriver => {
  let api: { readonly key: string; readonly client: Limrun } | null = null
  const clients = new Map<string, Promise<InstanceClient>>()
  const tickets = new Map<string, { readonly ticket: DeviceStreamTicket; readonly expires: number }>()

  const limrun = async () => {
    const key = await apiKey()
    if (!key) throw new DeviceError("Add a Limrun API key in Settings > Integrations to use Limrun simulators.")
    if (api?.key !== key) api = { key, client: new Limrun({ apiKey: key }) }
    return api.client
  }

  const instanceOf = async (id: DeviceId) => (await limrun()).iosInstances.get(instanceIdOf(id))

  const endedMessage = (status: IosInstance.Status) =>
    `This Limrun simulator has ended${status.errorMessage ? `: ${status.errorMessage}` : "."}`

  const waitReady = async (id: DeviceId) => {
    const deadline = Date.now() + READY_TIMEOUT_MS
    for (;;) {
      const { status } = await instanceOf(id)
      if (status.state === "ready") return
      if (status.state === "terminating" || status.state === "terminated") {
        throw new DeviceError(endedMessage(status))
      }
      if (Date.now() > deadline) throw new DeviceError("The Limrun simulator did not become ready in 5 minutes.")
      await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS))
    }
  }

  const clientOf = (id: DeviceId) => {
    const instanceId = instanceIdOf(id)
    const existing = clients.get(instanceId)
    if (existing) return existing
    const created = instanceOf(id).then(async ({ status }) => {
      if (status.state !== "ready" || !status.apiUrl || !status.token) {
        throw new DeviceError("The Limrun simulator is not ready.")
      }
      const client = await Ios.createInstanceClient({
        apiUrl: status.apiUrl,
        token: status.token,
        logLevel: "none",
      }).catch(async (cause: unknown) => {
        await waitReady(id)
        throw cause
      })
      client.onConnectionStateChange((state) => {
        if (state === "disconnected" && clients.get(instanceId) === created) clients.delete(instanceId)
      })
      return client
    })
    clients.set(instanceId, created)
    created.catch(() => clients.delete(instanceId))
    return created
  }

  const forget = async (id: DeviceId) => {
    const instanceId = instanceIdOf(id)
    const client = clients.get(instanceId)
    clients.delete(instanceId)
    tickets.delete(instanceId)
    await client?.then((each) => each.disconnect()).catch(() => undefined)
  }

  const terminate = async (id: DeviceId) => {
    await forget(id)
    await (await limrun()).iosInstances.delete(instanceIdOf(id))
  }

  const simctl = async (id: DeviceId, args: Array<string>, stdin?: string) => {
    const result = await (await clientOf(id)).simctl(args, stdin === undefined ? {} : { stdin }).wait()
    if (result.code !== 0) throw new DeviceError(result.stderr.trim() || `simctl ${args[0]} failed.`)
    return result.stdout
  }

  const connect = async (id: DeviceId, onFrame: (frame: Frame) => void): Promise<DeviceLink> => {
    const client = await clientOf(id)
    const { screenWidth, screenHeight } = await client.getDeviceInfo()
    let landscape = false
    let closed = false
    const shown = () =>
      landscape ? { width: screenHeight, height: screenWidth } : { width: screenWidth, height: screenHeight }

    let fetching = false
    let again = false
    const fetchFrame = async (): Promise<void> => {
      if (fetching) {
        again = true
        return
      }
      fetching = true
      again = false
      try {
        const shot = await client.screenshot({ format: "jpeg", size: "scaled" })
        if (closed) return
        onFrame({
          mime: "image/jpeg",
          data: Buffer.from(shot.base64, "base64"),
          width: shot.width,
          height: shot.height,
          orientation: shot.width > shot.height ? "landscape" : "portrait",
        })
      } finally {
        fetching = false
      }
      if (again) await fetchFrame()
    }
    const requestFrame = () => void fetchFrame().catch(() => undefined)

    const at = (x: number, y: number) => ({ x: x * shown().width, y: y * shown().height })
    const toAction = (command: DeviceCommand): ReadonlyArray<Action> => {
      switch (command.kind) {
        case "touch": {
          const type = ({ down: "touchDown", move: "touchMove", up: "touchUp" } as const)[command.phase]
          return [{ type, ...at(command.x, command.y) }]
        }
        case "scroll": {
          const vertical = Math.abs(command.deltaY) >= Math.abs(command.deltaX)
          const delta = vertical ? command.deltaY : command.deltaX
          const direction = vertical ? (delta > 0 ? "down" : "up") : delta > 0 ? "right" : "left"
          const { x, y } = at(command.x, command.y)
          return [{ type: "scroll", direction, pixels: Math.abs(delta), coordinate: [x, y] }]
        }
        case "key": {
          const keyCode = hidUsage(command.code)
          if (keyCode === undefined) return []
          return [{ type: command.phase === "down" ? "keyDown" : "keyUp", keyCode }]
        }
        case "text":
          return [{ type: "typeText", text: command.text }]
        case "button": {
          if (command.button === "back" || command.button === "recents") return []
          const button = buttons[command.button]
          return [
            { type: "buttonDown", button },
            { type: "buttonUp", button },
          ]
        }
        case "rotate":
          landscape = !landscape
          return [{ type: "setOrientation", orientation: landscape ? "LandscapeLeft" : "Portrait" }]
        case "openUrl":
          return [{ type: "openUrl", url: command.url }]
        case "softwareKeyboard":
          return [{ type: "toggleKeyboard" }]
        case "posture":
        case "appearance":
          return []
      }
    }

    const send = async (commands: ReadonlyArray<DeviceCommand>) => {
      const actions = commands.flatMap(toAction)
      if (actions.length > 0) await client.performActions(actions)
      for (const command of commands) {
        if (command.kind === "appearance") await simctl(id, ["ui", "booted", "appearance", command.mode])
      }
    }

    const ended = new Promise<string>((resolve) => {
      const stop = client.onConnectionStateChange((state) => {
        if (state !== "disconnected") return
        stop()
        const closed = "The connection to the Limrun simulator closed."
        instanceOf(id).then(
          ({ status }) => resolve(status.state === "ready" ? closed : endedMessage(status)),
          () => resolve(closed),
        )
      })
    })
    requestFrame()

    return {
      screen: { width: screenWidth, height: screenHeight, scale: 1 },
      send,
      requestFrame,
      ended,
      close: async () => {
        closed = true
      },
    }
  }

  const configured = async () => (await apiKey()) !== null

  return {
    stream: async (id) => {
      const instanceId = instanceIdOf(id)
      const cached = tickets.get(instanceId)
      if (cached && cached.expires > Date.now()) return cached.ticket
      const { status } = await instanceOf(id)
      const token = status.streamToken ?? status.token
      if (status.state !== "ready" || !status.endpointWebSocketUrl || !token) {
        throw new DeviceError("The Limrun simulator is not ready to stream.")
      }
      const ticket = { url: status.endpointWebSocketUrl, token }
      tickets.set(instanceId, { ticket, expires: Date.now() + TICKET_TTL_MS })
      return ticket
    },

    support: async () => ((await configured()) ? { kind: "ready" } : { kind: "unsupported", reason: "notMac" }),

    checks: () => Promise.resolve([]),
    setup: () => Promise.reject(new DeviceError("Limrun simulators need no setup on this machine.")),

    list: async () => {
      if (!(await configured())) return []
      const devices: Array<Device> = []
      for await (const instance of (await limrun()).iosInstances.list({ state: "creating,assigned,ready" })) {
        devices.push(deviceOf(instance))
      }
      return devices
    },

    models: async (): Promise<ReadonlyArray<SimulatorModel>> =>
      (await configured())
        ? MODELS.map(({ model, name, osVersion }) => ({
            deviceType: modelId(model),
            runtime: runtimeId(osVersion),
            name: `${name} (Limrun)`,
            family: "Limrun",
            osVersion,
          }))
        : [],

    boot: (id) => waitReady(id),

    create: async (name, model, _locale, onStep, onCreated) => {
      const chosen = MODELS.find(
        (each) => model && modelId(each.model) === model.deviceType && runtimeId(each.osVersion) === model.runtime,
      )
      if (!chosen) throw new DeviceError("Pick a Limrun model to create a Limrun simulator.")
      const instance = await (
        await limrun()
      ).iosInstances.create({
        metadata: { displayName: name, labels: { "created-by": "hinacode" } },
        spec: { model: chosen.model, clues: [{ kind: "OSVersion", osVersion: chosen.osVersion }] },
      })
      const id = deviceIdOf(instance)
      await onCreated(id)
      onStep("booting")
      await waitReady(id)
      return id
    },

    shutdown: terminate,
    remove: terminate,

    connect,

    describe: async (id) => flattenAxe(await (await clientOf(id)).elementTree()),

    launch: async (id, app) => {
      await (await clientOf(id)).launchApp(app)
    },

    install: async (id, path) => {
      const result = await (await clientOf(id)).syncApp(path, { install: true, launchMode: "None" })
      return result.installedBundleId ?? null
    },

    logs: async (id, app, sinceSeconds) => {
      if (app !== null) return lastLines(await (await clientOf(id)).appLogTail(app, LOG_LINES))
      return lastLines(
        await simctl(id, ["spawn", "booted", "log", "show", "--last", `${sinceSeconds}s`, "--style", "compact"]),
      )
    },

    clipboard: async (id, text) => {
      if (text === null) return simctl(id, ["pbpaste", "booted"])
      await simctl(id, ["pbcopy", "booted"], text)
      return null
    },

    audio: () => Promise.reject(new DeviceError("Sound from Limrun simulators is not supported yet.")),
  }
}
