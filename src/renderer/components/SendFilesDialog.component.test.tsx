import { Toaster } from "sonner"
import { beforeEach, expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge, PushEvent } from "../../shared/contract.ts"
import type { Environments } from "../../shared/domain.ts"
import type { FileTransfer } from "../../shared/fileTransfer.ts"
import "../index.css"
import { useClouds } from "../lib/environments.ts"
import { useFileTransfers } from "../stores/fileTransfers.ts"
import { useFileTransferNotices } from "./FileTransferNotices.tsx"
import { SendFilesDialog } from "./SendFilesDialog.tsx"

const studio: Environments["clouds"][number] = {
  id: "machine-1",
  name: "studio",
  host: "studio.example",
  port: 7420,
  relay: null,
  source: "pairing",
  createdAt: "2026-11-01T00:00:00.000Z",
  status: "connected",
  lastSeenAt: null,
}

const sending: FileTransfer = {
  id: "transfer-1",
  machine: { id: "machine-1", name: "studio", self: false },
  files: [
    { name: "plan.pdf", size: 1000, sent: 500, path: null },
    { name: "notes.txt", size: null, sent: 0, path: null },
  ],
  state: { status: "sending" },
}

const calls: Array<{ readonly method: string; readonly payload: unknown }> = []
const listeners = new Set<(event: PushEvent) => void>()

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "environments.list") {
      return { result: { clouds: [studio, { ...studio, id: "machine-2", name: "attic", status: "offline" }] } } as never
    }
    if (method === "fileTransfers.list") return { result: [sending] } as never
    calls.push({ method, payload })
    return { result: method === "fileTransfers.start" ? sending : undefined } as never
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

const push = (transfer: FileTransfer) => {
  for (const listener of listeners) listener({ type: "fileTransfer.changed", transfer })
}

function App({ all = false }: { all?: boolean }) {
  useFileTransferNotices({ all })
  const machines = useClouds().length
  return (
    <>
      <p>{machines} machines</p>
      <SendFilesDialog />
      <Toaster />
    </>
  )
}

const files = [{ path: "/home/demo/plan.pdf" }, { path: "/home/demo/notes.txt" }]

beforeEach(() => {
  calls.length = 0
  useFileTransfers.setState({ draft: null, shown: {} })
})

test("the only connected machine is chosen, an offline one cannot be, and Enter drops no file", async () => {
  await render(<App />)
  await expect.element(page.getByText("2 machines")).toBeVisible()
  useFileTransfers.getState().compose({ sources: files, from: null })

  const machine = page.getByRole("radio", { name: "studio Connected" })
  await expect.element(machine).toBeChecked()
  await expect.element(machine).toHaveFocus()
  await expect.element(page.getByRole("radio", { name: "attic Offline" })).toBeDisabled()
  await userEvent.keyboard("{Enter}")
  expect(useFileTransfers.getState().draft?.sources).toHaveLength(2)
  expect(calls).toStrictEqual([])
})

test("a sent file shows progress, then where it landed", async () => {
  await render(<App />)
  useFileTransfers.getState().compose({ sources: files, from: null })
  await page.getByRole("button", { name: "Send", exact: true }).click()

  expect(calls).toStrictEqual([{ method: "fileTransfers.start", payload: { sources: files, machine: "machine-1" } }])
  await expect.element(page.getByText("1 of 2")).toBeVisible()
  await page.getByRole("button", { name: "Cancel" }).click()
  expect(calls.at(-1)).toStrictEqual({ method: "fileTransfers.cancel", payload: { id: "transfer-1" } })

  push({
    ...sending,
    files: sending.files.map((file) => ({ ...file, path: `/home/studio/Downloads/HinaCode/${file.name}` })),
    state: { status: "done" },
  })
  await expect.element(page.getByText("Sent to studio")).toBeVisible()
  await expect.element(page.getByTitle("/home/studio/Downloads/HinaCode/plan.pdf")).toBeVisible()
  await expect.element(page.getByRole("button", { name: "Show in folder" })).not.toBeInTheDocument()
})

test("a failure says why and offers a retry, however long the reason", async () => {
  await render(<App />)
  useFileTransfers.setState({ shown: { [sending.id]: sending } })
  const message = `The connection was lost. ${"x".repeat(600)}`
  push({ ...sending, state: { status: "failed", message } })

  const alert = page.getByRole("alert")
  await expect.element(alert).toHaveTextContent(message)
  const { scrollWidth, clientWidth } = alert.element()
  expect(scrollWidth).toBe(clientWidth)
  await page.getByRole("button", { name: "Retry" }).click()
  expect(calls).toStrictEqual([{ method: "fileTransfers.retry", payload: { id: "transfer-1" } }])
})

test("only the main window shows a transfer another window started, until it is dismissed anywhere", async () => {
  const other: FileTransfer = { ...sending, id: "transfer-2", machine: { ...sending.machine, name: "barn" } }
  const threadWindow = await render(<App />)
  push(other)
  expect(useFileTransfers.getState().shown).toStrictEqual({})
  await threadWindow.unmount()

  await render(<App all />)
  push(other)
  await expect.element(page.getByText("Sending to barn")).toBeVisible()
  for (const listener of listeners) listener({ type: "fileTransfer.dismissed", id: other.id })
  await expect.element(page.getByText("Sending to barn")).not.toBeInTheDocument()
})
