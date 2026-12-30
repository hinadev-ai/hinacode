import { Suspense } from "react"
import { beforeEach, expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { sharedFileResult, tooLargeToShare } from "../../shared/agent.ts"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { Message, MessagePart } from "../../shared/domain.ts"
import "../index.css"

const calls: Array<{ readonly method: string; readonly payload: unknown }> = []
let kind: "desktop" | "web" = "desktop"
let stored: { readonly name: string; readonly bytes: number } | null = null
let download = () => Promise.resolve<unknown>({ result: { path: "/home/dev/Downloads/report.zip" } })
let messageNumber = 0

const bridge = {
  rpc: (method: string, payload: unknown) => {
    calls.push({ method, payload })
    if (method === "sharedFiles.find" || method === "sharedFiles.open") return Promise.resolve({ result: stored })
    if (method === "sharedFiles.readChunk") {
      const { offset } = payload as { offset: number }
      return Promise.resolve({ result: { data: btoa("zipped".slice(offset, offset + 4)), size: 6 } })
    }
    if (method === "shell.downloadShared") return download()
    return new Promise(() => undefined)
  },
  onEvent: () => () => undefined,
  pathForFile: () => "",
  liquidGlass: false,
  get runtime() {
    return { kind }
  },
} as unknown as HinacodeBridge
Object.defineProperty(window, "hinacode", { value: bridge })

const { MessageList } = await import("./MessageList.tsx")
const { Toaster } = await import("./ui/sonner.tsx")

beforeEach(() => {
  calls.length = 0
  kind = "desktop"
  stored = { name: "report.zip", bytes: 6 }
  download = () => Promise.resolve({ result: { path: "/home/dev/Downloads/report.zip" } })
})

const shared = (callId: string, fileName: string, name?: string): MessagePart => ({
  type: "tool_call",
  callId,
  name: "mcp__hinacode__share_file",
  input: { path: `/work/${fileName}`, ...(name !== undefined && { name }) },
  output: `${sharedFileResult({ name: fileName, bytes: 4_404_019, path: `/data/attachments/t-1/${fileName}` })}\nShown.`,
  status: "done",
})

const show = (parts: ReadonlyArray<MessagePart>, width = 700) => {
  const message: Message = {
    id: `m-${++messageNumber}`,
    threadId: "t-1",
    role: "assistant",
    parts,
    createdAt: "2026-12-01T00:00:00.000Z",
    completedAt: "2026-12-01T00:00:01.000Z",
    usage: null,
    forkPoint: null,
  }
  return render(
    <Suspense>
      <div style={{ height: 500, width, display: "flex", flexDirection: "column" }}>
        <MessageList messages={[message]} providerLabel="Claude" />
      </div>
      <Toaster />
    </Suspense>,
  )
}

test("cards follow the text of the reply, one per file", async () => {
  await show([
    shared("c-1", "report.zip", "Quarterly report"),
    shared("c-2", "notes.pdf"),
    { type: "text", text: "Both files are ready." },
  ])
  const first = page.getByRole("button", { name: "Download Quarterly report" })
  await expect.element(first).toHaveTextContent("Quarterly reportZIP · 4.2 MB")
  await expect
    .element(page.getByRole("button", { name: "Download notes.pdf" }))
    .toHaveTextContent("notes.pdfPDF · 4.2 MB")
  const text = page.getByText("Both files are ready.")
  expect(text.element().compareDocumentPosition(first.element())).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  const copy = page.getByRole("button", { name: "Copy message" })
  expect(first.element().compareDocumentPosition(copy.element())).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
})

test("the keyboard downloads once and says where the file went", async () => {
  const saved = Promise.withResolvers<unknown>()
  download = () => saved.promise
  await show([shared("c-1", "report.zip"), { type: "text", text: "Ready." }])
  const card = page.getByRole("button", { name: "Download report.zip" })
  await expect.element(card).toBeVisible()
  ;(card.element() as HTMLElement).focus()
  await userEvent.keyboard("{Enter}")
  await expect.element(card).toHaveTextContent("report.zipDownloading…")
  await userEvent.keyboard("{Enter}")
  saved.resolve({ result: { path: "/home/dev/Downloads/report (1).zip" } })
  await expect.element(page.getByText("Downloaded report (1).zip")).toBeVisible()
  await expect.element(page.getByRole("button", { name: "Show in folder" })).toBeVisible()
  expect(calls.filter(({ method }) => method === "shell.downloadShared")).toHaveLength(1)
})

test("a file that is gone offers no download", async () => {
  stored = null
  await show([shared("c-1", "gone.zip"), { type: "text", text: "Ready." }])
  await expect.element(page.getByText("No longer available")).toBeVisible()
  expect(page.getByRole("button", { name: /^Download/ }).elements()).toHaveLength(0)
})

test("a failed download says why, and the card notices the file is gone", async () => {
  download = () => {
    stored = null
    return Promise.resolve({ error: { tag: "SharedFileGoneError", message: "gone" } })
  }
  await show([shared("c-1", "failing.zip"), { type: "text", text: "Ready." }])
  await userEvent.click(page.getByRole("button", { name: "Download failing.zip" }))
  await expect.element(page.getByText("The shared file is no longer available.")).toBeVisible()
  await expect.element(page.getByText("No longer available", { exact: true })).toBeVisible()
})

test("the browser fetches the file in pieces and saves it under a clean name", async () => {
  kind = "web"
  stored = { name: "../\u202Ereport.zip", bytes: 6 }
  const saved: Array<{ readonly name: string; readonly blob: Promise<Blob> }> = []
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, blob: fetch(this.href).then((response) => response.blob()) })
  })
  await show([shared("c-1", "report.zip"), { type: "text", text: "Ready." }])
  await userEvent.click(page.getByRole("button", { name: "Download report.zip" }))
  await vi.waitFor(() => expect(saved).toHaveLength(1))
  click.mockRestore()
  expect(saved[0]!.name).toBe("report.zip")
  const blob = await saved[0]!.blob
  expect(blob.type).toBe("application/octet-stream")
  expect(await blob.text()).toBe("zipped")
})

test("a long name stays inside a narrow column", async () => {
  const name = `${"quarterly_export_".repeat(12)}.zip`
  await show([shared("c-1", name), { type: "text", text: "Ready." }], 280)
  const card = page.getByRole("button", { name: `Download ${name}` })
  await expect.element(card).toBeVisible()
  await expect.element(page.getByTitle(name)).toBeVisible()
  expect(card.element().scrollWidth).toBeLessThanOrEqual(card.element().clientWidth)
  expect(card.element().getBoundingClientRect().width).toBeLessThanOrEqual(280)
})

test("a truncated display name keeps the full name and the file name in reach", async () => {
  const name = "Quarterly export for the imaginary nimbus project, final version"
  await show([shared("c-1", "report.zip", name), { type: "text", text: "Ready." }], 280)
  const card = page.getByRole("button", { name: `Download ${name}` })
  await expect.element(card).toBeVisible()
  expect(card.element().querySelector("[title]")?.getAttribute("title")).toBe(`${name}\nreport.zip`)
})

test("a file over the limit says what the limit is and offers no download", async () => {
  await show([
    {
      type: "tool_call",
      callId: "c-1",
      name: "mcp__hinacode__share_file",
      input: { path: "/work/export.zip" },
      output: `${tooLargeToShare("/work/export.zip", "200 MB")} Nothing was shared.`,
      status: "error",
    },
    { type: "text", text: "Ready." },
  ])
  await expect.element(page.getByText("Too large to share. The limit is 200 MB.")).toBeVisible()
  await expect.element(page.getByTitle("export.zip")).toBeVisible()
  expect(page.getByRole("button", { name: /^Download/ }).elements()).toHaveLength(0)
})

test("a call that failed or gave no file stays an ordinary tool row", async () => {
  const refused: MessagePart = {
    type: "tool_call",
    callId: "c-1",
    name: "hinacode/share_file",
    input: { path: "/work/big.zip" },
    output: "still running",
    status: "done",
  }
  await show([
    refused,
    { ...refused, callId: "c-2", status: "error" },
    { ...refused, callId: "c-3", status: "error", input: { path: { toString: null } } },
    { type: "text", text: "Ready." },
  ])
  await expect.element(page.getByText("Ready.")).toBeVisible()
  expect(document.querySelector("[data-slot=shared-file]")).toBe(null)
})
