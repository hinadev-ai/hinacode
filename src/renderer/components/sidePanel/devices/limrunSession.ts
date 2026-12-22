import { createDeviceStream, type DeviceStream } from "@limrun/ui/core"
import type { DeviceCommand, DeviceId, DeviceStreamTicket } from "../../../../shared/device.ts"
import { errorMessage } from "../../../lib/errorMessage.ts"
import { callPromise } from "../../../lib/rpc.ts"
import type { DeviceCallbacks, ScreenSession } from "./deviceSession.ts"

const HEARTBEAT_MS = 5000
const STALL_MS = 5000
const SCROLL_STEPS = 4

export class LimrunSession implements ScreenSession {
  private readonly threadId: string
  private readonly deviceId: DeviceId
  private readonly callbacks: DeviceCallbacks
  private stream: DeviceStream | null = null
  private token = ""
  private canvas: HTMLCanvasElement | null = null
  private size = { width: 0, height: 0 }
  private visible = true
  private disposed = false
  private connectedAt = performance.now()
  private connected = false
  private stalled = false
  private readonly heartbeat: number
  private readonly watchdog: number

  constructor(threadId: string, deviceId: DeviceId, callbacks: DeviceCallbacks) {
    this.threadId = threadId
    this.deviceId = deviceId
    this.callbacks = callbacks
    this.heartbeat = window.setInterval(() => void this.renew(), HEARTBEAT_MS)
    this.watchdog = window.setInterval(() => this.checkStall(), 1000)
    void this.renew()
  }

  setCanvas(canvas: HTMLCanvasElement | null) {
    this.canvas = canvas
  }

  setVisible(visible: boolean) {
    if (this.visible === visible) return
    this.visible = visible
    this.connectedAt = performance.now()
    if (visible) this.stream?.start()
    else this.stream?.stop()
  }

  command(command: DeviceCommand) {
    const stream = this.stream
    if (this.disposed || !stream) return
    const { width, height } = this.size
    switch (command.kind) {
      case "touch": {
        if (command.phase === "down") this.takeControl()
        const phase = ({ down: "begin", move: "move", up: "end" } as const)[command.phase]
        stream.sendTouch(phase, command.x * width, command.y * height, width, height)
        return
      }
      case "scroll": {
        this.takeControl()
        const x = command.x * width
        const y = command.y * height
        stream.sendTouch("begin", x, y, width, height)
        for (let step = 1; step <= SCROLL_STEPS; step++) {
          const progress = step / SCROLL_STEPS
          stream.sendTouch("move", x - command.deltaX * progress, y - command.deltaY * progress, width, height)
        }
        stream.sendTouch("end", x - command.deltaX, y - command.deltaY, width, height)
        return
      }
      case "key":
        this.takeControl()
        stream.sendKeyEvent({ type: command.phase === "down" ? "keydown" : "keyup", code: command.code })
        return
      case "text":
        this.takeControl()
        stream.sendText(command.text)
        return
      case "rotate":
        stream.rotate()
        return
      case "openUrl":
        stream.openUrl(command.url)
        return
      case "button":
        if (command.button === "home") return stream.pressButton("home")
        if (command.button === "lock") return stream.pressButton("power")
        return this.viaMain(command)
      case "posture":
      case "appearance":
      case "softwareKeyboard":
        return this.viaMain(command)
    }
  }

  dispose() {
    this.disposed = true
    window.clearInterval(this.heartbeat)
    window.clearInterval(this.watchdog)
    this.stream?.dispose()
    this.stream = null
  }

  private async renew() {
    let ticket: DeviceStreamTicket
    try {
      ticket = await callPromise("device.stream", { threadId: this.threadId, deviceId: this.deviceId })
    } catch (cause) {
      if (!this.disposed) this.callbacks.onFrameError(errorMessage(cause))
      return
    }
    if (this.disposed) return
    this.callbacks.onFrameError(null)
    if (this.stream) {
      if (ticket.token !== this.token) this.stream.updateOptions({ token: ticket.token })
      this.token = ticket.token
      return
    }
    this.token = ticket.token
    this.stream = createDeviceStream({
      url: ticket.url,
      token: ticket.token,
      platform: "ios",
      autoReconnect: true,
      onConnectionStateChange: (state) => {
        this.connected = state === "connected"
        this.connectedAt = performance.now()
        this.checkStall()
      },
    })
    this.stream.attachFrameSink({ present: (source, width, height) => this.paint(source, width, height) })
    if (this.visible) this.stream.start()
  }

  private paint(source: CanvasImageSource, width: number, height: number) {
    const canvas = this.canvas
    if (!canvas) return
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    canvas.getContext("2d")?.drawImage(source, 0, 0, width, height)
    if (this.size.width === width && this.size.height === height) return
    this.size = { width, height }
    this.callbacks.onShape({ width, height, orientation: width > height ? "landscape" : "portrait" })
  }

  private takeControl() {
    void callPromise("device.control", { threadId: this.threadId, deviceId: this.deviceId, control: "user" }).catch(
      (cause: unknown) => this.callbacks.onCommandError(errorMessage(cause)),
    )
  }

  private viaMain(command: DeviceCommand) {
    void callPromise("device.command", { threadId: this.threadId, deviceId: this.deviceId, commands: [command] }).catch(
      (cause: unknown) => this.callbacks.onCommandError(errorMessage(cause)),
    )
  }

  private checkStall() {
    const stalled = this.visible && !this.connected && performance.now() - this.connectedAt > STALL_MS
    if (stalled === this.stalled) return
    this.stalled = stalled
    this.callbacks.onStalled(stalled)
  }
}
