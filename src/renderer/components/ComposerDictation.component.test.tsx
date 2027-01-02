import { RegistryProvider } from "@effect/atom-react"
import { Schema } from "effect"
import { Suspense } from "react"
import { beforeEach, expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, defaultSettings, type Thread } from "../../shared/domain.ts"
import "../index.css"
import { cancelDictation, useDictation } from "../stores/dictation.ts"
import { Composer } from "./Composer.tsx"

const listeners = new Set<Parameters<HinacodeBridge["onEvent"]>[0]>()
let dictation = true
let transcript = Promise.withResolvers<{ text: string }>()
let microphone: MediaStream

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "settings.get")
      return { result: { ...defaultSettings, experimental: { ...defaultSettings.experimental, dictation } } }
    if (method === "dictation.prepare") return { result: { downloaded: false } }
    if (method === "dictation.transcribe") return { result: await transcript.promise }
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

const thread: Thread = {
  id: "t-1",
  projectId: "p-1",
  worktreeId: null,
  title: "Port the parser",
  provider: "claude",
  model: "claude-sonnet-5-5",
  effort: null,
  fastMode: false,
  accessMode: "full",
  accountId: null,
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  status: "idle",
  usageLimit: null,
  sortIndex: 0,
  pinnedAt: null,
  settledAt: null,
  turnEndedAt: null,
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
}

const startRecording = async () => {
  await render(
    <RegistryProvider>
      <Suspense>
        <Composer thread={thread} />
      </Suspense>
    </RegistryProvider>,
  )
  await page.getByRole("button", { name: "Dictate" }).click()
  await expect.poll(() => useDictation.getState().current?.phase).toBe("recording")
}

const turnOffInAnotherWindow = () => {
  dictation = false
  for (const listener of listeners) listener({ type: "settings.changed" })
}

beforeEach(() => {
  cancelDictation()
  dictation = true
  transcript = Promise.withResolvers()
  microphone = new AudioContext().createMediaStreamDestination().stream
  vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue(microphone)
})

test("turning dictation off in another window ends the recording and removes the button", async () => {
  await startRecording()
  turnOffInAnotherWindow()

  await expect.poll(() => useDictation.getState().current).toBe(null)
  expect(microphone.getTracks().map((track) => track.readyState)).toStrictEqual(["ended"])
  await expect.element(page.getByRole("button", { name: "Dictate" })).not.toBeInTheDocument()
})

test("turning dictation off keeps the text of a recording that already ended", async () => {
  await startRecording()
  await page.getByRole("button", { name: "Stop and insert the text" }).click()
  turnOffInAnotherWindow()
  await expect.element(page.getByRole("button", { name: "Dictate" })).not.toBeInTheDocument()

  transcript.resolve({ text: "Fix the login bug" })
  await expect.element(page.getByRole("combobox")).toHaveTextContent("Fix the login bug")
})
