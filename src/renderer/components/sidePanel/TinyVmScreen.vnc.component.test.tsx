import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import type { VmControl } from "../../../shared/domain.ts"
import "../../index.css"
import { TinyVmView } from "./TinyVmView.tsx"
import { thread } from "./vmDropTesting.ts"

const u16 = (value: number) => [(value >> 8) & 255, value & 255]
const u32 = (value: number) => [(value >>> 24) & 255, (value >> 16) & 255, (value >> 8) & 255, value & 255]
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0))

const serverVersion = new Uint8Array(ascii("RFB 003.008\n"))
const securityTypesNoneOnly = new Uint8Array([1, 1])
const securityOk = new Uint8Array(u32(0))
const trueColor32 = [32, 24, 0, 1, ...u16(255), ...u16(255), ...u16(255), 16, 8, 0, 0, 0, 0]
const serverInit = new Uint8Array([...u16(1280), ...u16(800), ...trueColor32, ...u32(3), ...ascii("sbx")])
const serverCutText = (text: string) => new Uint8Array([3, 0, 0, 0, ...u32(text.length), ...ascii(text)])

const vmWith = (control: VmControl) => {
  const base = { status: "running", provider: "sbx", sandboxId: "sbx-1", template: "desktop", profile: "off" } as const
  return control === "user" ? { ...base, control, agentWaiting: false } : { ...base, control }
}

type Listener = Parameters<HinacodeBridge["onEvent"]>[0]

const streams: Array<string> = []
const listeners = new Set<Listener>()
const replies: Array<Uint8Array> = []
const copied: Array<string> = []
const sent: Array<number> = []

const push = (event: Parameters<Listener>[0]) => {
  for (const listener of listeners) listener(event)
}

const served: Array<Uint8Array> = []
let awaitingRead: ((data: Uint8Array) => void) | undefined

const serve = (data: Uint8Array) => {
  const read = awaitingRead
  awaitingRead = undefined
  if (read === undefined) served.push(data)
  else read(data)
}

const deliver = async (data: Uint8Array) => {
  serve(data)
  await expect.poll(() => awaitingRead !== undefined && served.length === 0).toBe(true)
}

const nextServed = () =>
  new Promise<Uint8Array>((resolve) => {
    const queued = served.shift()
    if (queued === undefined) awaitingRead = resolve
    else resolve(queued)
  })

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "vm.get") return { result: vmWith("agent") }
    if (method === "vm.screen.open") streams.push(Reflect.get(Object(payload), "streamId"))
    if (method === "vm.screen.send") {
      sent.push(...[...atob(Reflect.get(Object(payload), "data"))].map((char) => char.charCodeAt(0)))
      const reply = replies.shift()
      if (reply !== undefined) queueMicrotask(() => serve(reply))
    }
    if (method === "vm.screen.read") {
      return { result: { status: "open", data: btoa(String.fromCharCode(...(await nextServed()))) } }
    }
    if (method === "vm.screen.open" || method === "vm.screen.send" || method === "vm.screen.close") {
      return { result: undefined }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })
Object.defineProperty(navigator, "clipboard", {
  value: {
    writeText: async (text: string) => {
      copied.push(text)
    },
  },
})

type ClientMessage =
  | { readonly type: "key"; readonly keysym: number; readonly down: boolean }
  | { readonly type: "cutText"; readonly text: string }
  | { readonly type: "other" }

const readU16 = (at: number) => (sent[at]! << 8) | sent[at + 1]!
const readU32 = (at: number) => ((sent[at]! << 24) | (sent[at + 1]! << 16) | (sent[at + 2]! << 8) | sent[at + 3]!) >>> 0
const HANDSHAKE_BYTES = 14

const clientMessages = () => {
  const messages: Array<ClientMessage> = []
  let at = HANDSHAKE_BYTES
  while (at < sent.length) {
    const type = sent[at]
    if (type === 4) {
      messages.push({ type: "key", down: sent[at + 1] === 1, keysym: readU32(at + 4) })
      at += 8
    } else if (type === 6) {
      const length = readU32(at + 4)
      messages.push({ type: "cutText", text: String.fromCharCode(...sent.slice(at + 8, at + 8 + length)) })
      at += 8 + length
    } else {
      messages.push({ type: "other" })
      at += type === 0 ? 20 : type === 2 ? 4 + 4 * readU16(at + 2) : type === 3 ? 10 : type === 5 ? 6 : Infinity
    }
  }
  return messages.filter((message) => message.type !== "other")
}

const tap = (keysym: number) => [
  { type: "key", keysym, down: true },
  { type: "key", keysym, down: false },
]

beforeEach(() => {
  streams.splice(0)
  sent.splice(0)
  served.splice(0)
  awaitingRead = undefined
  replies.splice(0, replies.length, securityTypesNoneOnly, securityOk, serverInit)
})

const takeControl = async () => {
  await render(<TinyVmView thread={thread} />)
  await expect.poll(() => streams.length).toBe(1)
  await deliver(serverVersion)
  await expect.element(page.getByText("Connecting to the screen…")).not.toBeInTheDocument()
  push({ type: "vm.updated", threadId: thread.id, vm: vmWith("user") })
  await expect.element(page.getByText("You have control")).toBeVisible()
  const canvas = page.getByRole("region", { name: "Tiny VM screen" }).element().querySelector("canvas")!
  canvas.focus()
  return canvas
}

test("text copied in the VM reaches this machine's clipboard only while the user has control and focus", async () => {
  await render(<TinyVmView thread={thread} />)
  await expect.poll(() => streams.length).toBe(1)
  await deliver(serverVersion)
  await expect.element(page.getByText("Connecting to the screen…")).not.toBeInTheDocument()
  await expect.element(page.getByText("Agent has control")).toBeVisible()

  await deliver(serverCutText("written while the agent drives"))
  expect(copied).toEqual([])

  push({ type: "vm.updated", threadId: thread.id, vm: vmWith("user") })
  await expect.element(page.getByText("You have control")).toBeVisible()
  const canvas = page.getByRole("region", { name: "Tiny VM screen" }).element().querySelector("canvas")
  canvas?.blur()
  await deliver(serverCutText("written while the user works elsewhere"))
  expect(copied).toEqual([])

  canvas?.focus()
  await deliver(serverCutText("copied in the vm"))
  await expect.poll(() => copied).toEqual(["copied in the vm"])
})

test("text composed with this machine's input method is typed into the VM once committed", async () => {
  const canvas = await takeControl()
  const context = canvas.editContext!

  const composingKey = new KeyboardEvent("keydown", {
    key: "Process",
    code: "KeyN",
    isComposing: true,
    bubbles: true,
    cancelable: true,
  })
  canvas.dispatchEvent(composingKey)
  expect(composingKey.defaultPrevented).toBe(false)

  context.dispatchEvent(new Event("compositionstart"))
  context.updateText(0, 0, "にほん")
  context.dispatchEvent(new Event("textupdate"))
  await expect.element(page.getByText("にほん")).toBeVisible()
  expect(clientMessages()).toEqual([])

  context.updateText(0, 3, "日本")
  context.dispatchEvent(new Event("compositionend"))
  await expect.element(page.getByText("にほん")).not.toBeInTheDocument()
  await expect.poll(clientMessages).toEqual([...tap(0x010065e5), ...tap(0x0100672c)])
  expect(context.text).toBe("")
})

test("pasting sends this machine's clipboard text into the VM, then the paste keys", async () => {
  const canvas = await takeControl()

  const pasteKey = new KeyboardEvent("keydown", {
    key: "v",
    code: "KeyV",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  })
  canvas.dispatchEvent(pasteKey)
  expect(pasteKey.defaultPrevented).toBe(false)

  const clipboardData = new DataTransfer()
  clipboardData.setData("text/plain", "from this machine")
  canvas.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }))
  await expect
    .poll(clientMessages)
    .toEqual([
      { type: "cutText", text: "from this machine" },
      { type: "key", keysym: 0xffe3, down: true },
      ...tap(0x76),
    ])

  canvas.blur()
  clipboardData.setData("text/plain", "while the VM is not focused")
  canvas.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }))
  canvas.focus()
  clipboardData.setData("text/plain", "focused again")
  canvas.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true }))
  await expect
    .poll(clientMessages)
    .toEqual([
      { type: "cutText", text: "from this machine" },
      { type: "key", keysym: 0xffe3, down: true },
      ...tap(0x76),
      { type: "cutText", text: "focused again" },
      { type: "key", keysym: 0xffe3, down: true },
      ...tap(0x76),
      { type: "key", keysym: 0xffe3, down: false },
    ])
})

test("control handed over while the user types elsewhere leaves their focus alone", async () => {
  await render(
    <>
      <input aria-label="Message" />
      <TinyVmView thread={thread} />
    </>,
  )
  await expect.poll(() => streams.length).toBe(1)
  await deliver(serverVersion)
  await expect.element(page.getByText("Connecting to the screen…")).not.toBeInTheDocument()
  const message = page.getByRole("textbox", { name: "Message" }).element()
  ;(message as HTMLInputElement).focus()

  push({ type: "vm.updated", threadId: thread.id, vm: vmWith("user") })
  await expect.element(page.getByText("You have control")).toBeVisible()
  expect(document.activeElement).toBe(message)
})
