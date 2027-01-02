import { Schema } from "effect"
import { expect, onTestFinished, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { Artifact, ArtifactRecord } from "../../../shared/artifact.ts"
import { injectDataClient } from "../../../shared/artifactData.ts"
import { type HinacodeBridge, type PushEvent, RpcMethods } from "../../../shared/contract.ts"
import { defaultClientSettings, type Environments, type Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { useArtifacts } from "../../stores/artifacts.ts"
import { useDrafts } from "../../stores/drafts.ts"
import { ArtifactsHeader, ArtifactsView } from "./ArtifactsView.tsx"

const artifact = (id: string, title: string, version: number, updatedAt: string, environmentId?: string): Artifact => ({
  id,
  title,
  entry: "index.html",
  version,
  files: [{ path: "index.html", type: "text/html; charset=utf-8", size: 10 }],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt,
  ...(environmentId !== undefined && { environmentId }),
})

let artifacts: ReadonlyArray<Artifact> = [
  artifact("older", "Benchmark chart", 1, "2026-11-01T01:00:00.000Z"),
  artifact("newer", "Release notes", 2, "2026-11-01T02:00:00.000Z", "cloud-1"),
]
const listeners = new Set<(event: typeof PushEvent.Encoded) => void>()

const environments: Environments = {
  clouds: [
    {
      id: "cloud-1",
      name: "build box",
      host: "10.0.0.2",
      port: 7420,
      relay: null,
      source: "pairing",
      createdAt: "2026-11-01T00:00:00.000Z",
      status: "connected",
      lastSeenAt: null,
    },
  ],
}

const deleted: Array<{ payload: unknown; environment: string | undefined }> = []
const dataCalls: Array<{ method: string; payload: unknown; environment: string | undefined }> = []
let storedRecords: ReadonlyArray<ArtifactRecord> = []

const vote = (choice: string): ArtifactRecord => ({
  collection: "votes",
  key: "developer",
  version: 1,
  value: { choice },
  updatedAt: "2026-12-04T00:00:00.000Z",
})
const createdWhiteboards: Array<unknown> = []

const emptyWhiteboard: Artifact = {
  id: "board",
  kind: "whiteboard",
  title: "Untitled whiteboard",
  entry: "scene.excalidraw",
  version: 1,
  revision: 1,
  files: [{ path: "scene.excalidraw", type: "application/json; charset=utf-8", size: 60 }],
  createdAt: "2026-11-08T00:00:00.000Z",
  updatedAt: "2026-11-08T00:00:00.000Z",
  threadId: "t-1",
}

const previewImage =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

const fileContents: Record<string, string> = {
  "newer:index.html": "<!doctype html><html><body><h1>Release Notes</h1></body></html>",
  "multi:index.html": "<!doctype html><html><body><div id='app'></div></body></html>",
  "multi:app.js": "export const answer = 42\n",
}

const textDataUrl = (text: string, type: string) => `data:${type};base64,${btoa(text)}`

const calls: Array<string> = []
const previewed: Array<string> = []

const bridge: HinacodeBridge = {
  rpc: async (method, payload, environment) => {
    calls.push(method)
    if (method === "artifacts.list") return { result: artifacts }
    if (method === "artifacts.file") {
      const { id, path } = payload as { id: string; path: string }
      const content = fileContents[`${id}:${path}`]
      if (content !== undefined) {
        return {
          result: { dataUrl: textDataUrl(content, path.endsWith(".js") ? "text/javascript" : "text/html") },
        }
      }
      return { error: { tag: "NotFoundError", message: path } }
    }
    if (method === "artifacts.preview") {
      const { id } = payload as { id: string }
      previewed.push(id)
      if (id === "newer") return { result: { kind: "page", dataUrl: previewImage, summary: "Release highlights." } }
      if (id === "doc-1")
        return {
          result: {
            kind: "document",
            outline: {
              title: "Release Plan",
              lede: "Ship the new artifact workspace.",
              blocks: [{ kind: "heading", level: 1, text: "Release Plan" }],
            },
          },
        }
      return { result: { kind: "page", dataUrl: null, summary: null } }
    }
    if (method === "artifacts.delete") {
      deleted.push({ payload, environment })
      return { result: undefined }
    }
    if (method === "artifacts.createWhiteboard") {
      createdWhiteboards.push(payload)
      artifacts = [emptyWhiteboard, ...artifacts]
      return { result: emptyWhiteboard }
    }
    if (method === "artifacts.readWhiteboard") return { result: { version: 1, revision: 1, scene: { elements: [] } } }
    if (method === "artifacts.feedback") return { result: { comments: [] } }
    if (method === "artifacts.readData") {
      dataCalls.push({ method, payload, environment })
      if ((payload as { collection?: string }).collection === "broken") {
        return { error: { tag: "SqlError", message: "disk failure at /home/someone/.hinacode" } }
      }
      return { result: storedRecords }
    }
    if (method === "artifacts.writeData") {
      dataCalls.push({ method, payload, environment })
      const { key, value } = payload as { key: string; value: { choice: string } }
      if (key === "broken") return { error: { tag: "SqlError", message: "disk failure at /home/someone/.hinacode" } }
      if (key === "full") return { error: { tag: "ArtifactDataError", message: "It holds at most 1048576 bytes." } }
      return { result: { type: "written", record: vote(value.choice) } }
    }
    if (method === "environments.list") return { result: environments }
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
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

const thread = { id: "t-1" } as Thread

const frameOf = (title: string) => page.getByTitle(title).last()

test("lists artifacts newest first, opens one in a sandboxed frame, follows new versions and goes back", async () => {
  await render(
    <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
      <ArtifactsHeader thread={thread} />
      <ArtifactsView thread={thread} />
    </div>,
  )

  const rows = page.getByRole("listitem")
  await expect.element(rows.first()).toMatchTextContent(/^Release notes.+ on build box$/)
  await expect.element(rows.nth(1)).toMatchTextContent(/^Benchmark chart/)

  await page.getByRole("button", { name: /Release notes/ }).click()
  const frame = frameOf("Release notes")
  await expect
    .element(frame)
    .toHaveAttribute("src", expect.stringMatching(/^hinacode-artifact:\/\/newer\/index\.html\?v=2&/))
  await expect.element(frame).toHaveAttribute("sandbox", "allow-scripts")

  artifacts = [{ ...artifacts[1]!, version: 3, updatedAt: "2026-11-01T03:00:00.000Z" }, artifacts[0]!]
  for (const listener of listeners) listener({ type: "artifact.updated", artifact: artifacts[0]! })
  await expect
    .element(frame)
    .toHaveAttribute("src", expect.stringMatching(/^hinacode-artifact:\/\/newer\/index\.html\?v=3&/))

  await page.getByRole("button", { name: "Back to artifacts" }).click()
  await expect.element(page.getByRole("heading", { name: "Artifacts" })).toBeInTheDocument()
  await expect.element(rows.first()).toMatchTextContent(/^Release notes/)
})

test("passes the app theme to the frame and follows a theme switch", async () => {
  await render(<ArtifactsView thread={thread} />)
  await page.getByRole("button", { name: /Release notes/ }).click()
  const frame = frameOf("Release notes")
  const theme = () => JSON.parse(new URL(frame.element().getAttribute("src")!).searchParams.get("theme")!)

  await expect.poll(() => theme().scheme).toBe("light")
  expect(theme().tokens["--background"]).toBe("oklch(1 0 0)")

  document.documentElement.classList.add("dark")
  onTestFinished(() => document.documentElement.classList.remove("dark"))
  await expect.poll(() => theme().scheme).toBe("dark")
  expect(theme().tokens["--background"]).toBe("oklch(0.145 0 0)")
})

test("deletes an artifact from its context menu on the machine that holds it", async () => {
  useArtifacts.getState().select(thread.id, null)
  await render(<ArtifactsView thread={thread} />)
  await page.getByRole("button", { name: /Release notes/ }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Delete" }).click()

  await expect.poll(() => deleted).toEqual([{ payload: { id: "newer" }, environment: "cloud-1" }])
})

test("keeps a bounded list of the open frame's problems and ignores other frames", async () => {
  useArtifacts.getState().select(thread.id, "newer")
  const stranger = document.createElement("iframe")
  document.body.append(stranger)
  onTestFinished(() => stranger.remove())
  await render(<ArtifactsView thread={thread} />)
  const frame = frameOf("Release notes").element() as HTMLIFrameElement
  const report = (source: Window | null, message: string) =>
    window.dispatchEvent(new MessageEvent("message", { source, data: { type: "hinacode-artifact-problem", message } }))

  report(stranger.contentWindow, "from another frame")
  for (let index = 0; index < 500; index++) report(frame.contentWindow, `frame ${index}`)
  report(frame.contentWindow, "frame 0")

  const problems = page.getByRole("region", { name: /problems on this page/ })
  await expect.element(problems).toHaveAccessibleName("20 problems on this page")
  expect(problems.getByRole("listitem").elements()).toHaveLength(20)
  await expect.element(problems.getByText("frame 0", { exact: true })).toBeInTheDocument()
  expect(problems.getByText("from another frame").elements()).toHaveLength(0)

  await problems.getByRole("button", { name: "Ask agent to fix" }).click()
  const prompt = useDrafts.getState().byThreadId[thread.id]?.text ?? ""
  expect(prompt.match(/^- frame \d+$/gm)).toHaveLength(20)
  expect(prompt).not.toContain("from another frame")
})

test("creates an empty whiteboard from the New menu and opens it", async () => {
  useArtifacts.getState().select(thread.id, null)
  await render(<ArtifactsView thread={thread} />)

  await page.getByRole("button", { name: "New" }).click()
  await page.getByRole("menuitem", { name: "Whiteboard" }).click()

  await expect.poll(() => useArtifacts.getState().selected[thread.id]).toBe("board")
  expect(createdWhiteboards).toEqual([{ threadId: thread.id, title: "Untitled whiteboard" }])
})

const openFrameWithPage = async (script: string) => {
  useArtifacts.getState().select(thread.id, "newer")
  await render(<ArtifactsView thread={thread} />)
  await expect.element(frameOf("Release notes")).toHaveAttribute("src", expect.stringMatching(/theme=/))
  const frame = frameOf("Release notes").element() as HTMLIFrameElement
  const fromPage: Array<{ test: string; [field: string]: unknown }> = []
  const listener = (event: MessageEvent) => {
    if (event.source === frame.contentWindow && typeof event.data?.test === "string") fromPage.push(event.data)
  }
  window.addEventListener("message", listener)
  onTestFinished(() => window.removeEventListener("message", listener))
  frame.srcdoc = injectDataClient(`<!doctype html><script type="module">${script}</script>`)
  return { frame, fromPage }
}

test("saves the page's data on the artifact it rendered and ignores other frames", async () => {
  dataCalls.length = 0
  const stranger = document.createElement("iframe")
  document.body.append(stranger)
  onTestFinished(() => stranger.remove())

  const { frame, fromPage } = await openFrameWithPage(`
    addEventListener("message", async (event) => {
      if (event.data?.test !== "vote") return
      const saved = await window.hinacode.data.set("votes", "developer", { choice: "b" })
      parent.postMessage({ test: "saved", saved }, "*")
    })
    parent.postMessage({ test: "ready" }, "*")
  `)
  await expect.poll(() => fromPage.map((message) => message.test)).toContain("ready")

  window.dispatchEvent(
    new MessageEvent("message", {
      source: stranger.contentWindow,
      data: { type: "hinacode-artifact-data", request: 1, op: "set", collection: "votes", key: "stranger", value: {} },
    }),
  )
  frame.contentWindow?.postMessage({ test: "vote" }, "*")

  await expect
    .poll(() => fromPage.find((message) => message.test === "saved"))
    .toEqual({
      test: "saved",
      saved: vote("b"),
    })
  expect(dataCalls).toEqual([
    {
      method: "artifacts.writeData",
      payload: { id: "newer", collection: "votes", key: "developer", value: { choice: "b" } },
      environment: "cloud-1",
    },
  ])
})

test("rejects a call the host refuses instead of leaving it pending", async () => {
  dataCalls.length = 0
  const { fromPage } = await openFrameWithPage(`
    const outcome = (call) => call.then(() => "saved", (error) => error.message)
    parent.postMessage({
      test: "outcomes",
      emptyKey: await outcome(window.hinacode.data.set("votes", "", { choice: "b" })),
      full: await outcome(window.hinacode.data.set("votes", "full", { choice: "b" })),
      broken: await outcome(window.hinacode.data.set("votes", "broken", { choice: "b" })),
    }, "*")
  `)

  await expect
    .poll(() => fromPage.find((message) => message.test === "outcomes"))
    .toEqual({
      test: "outcomes",
      emptyKey: expect.stringMatching(/1 to 128 characters/),
      full: "It holds at most 1048576 bytes.",
      broken: "Artifact data is unavailable.",
    })
  expect(dataCalls.map((call) => (call.payload as { key: string }).key)).toEqual(["full", "broken"])
})

test("answers a request it cannot decode with a fixed refusal", async () => {
  dataCalls.length = 0
  const { fromPage } = await openFrameWithPage(`
    addEventListener("message", (event) => {
      if (event.data?.reply === 9001) parent.postMessage({ test: "reply", reply: event.data }, "*")
    })
    parent.postMessage(
      { type: "hinacode-artifact-data", request: 9001, op: "set", collection: "votes", key: "", value: {}, id: "older" },
      "*",
    )
  `)

  await expect
    .poll(() => fromPage.find((message) => message.test === "reply")?.reply)
    .toEqual({
      type: "hinacode-artifact-data",
      reply: 9001,
      ok: false,
      error: expect.stringMatching(/refused the request/),
    })
  expect(dataCalls).toEqual([])
})

test("does not read again after a write that no event followed", async () => {
  dataCalls.length = 0
  storedRecords = []
  const { frame, fromPage } = await openFrameWithPage(`
    addEventListener("message", (event) => {
      if (event.data?.test === "barrier") parent.postMessage({ test: "barrier" }, "*")
    })
    window.hinacode.data.subscribe("votes", async () => {
      await window.hinacode.data.set("votes", "developer", { choice: "b" })
      parent.postMessage({ test: "saved" }, "*")
    })
  `)
  await expect.poll(() => fromPage.map((message) => message.test)).toContain("saved")
  frame.contentWindow?.postMessage({ test: "barrier" }, "*")
  await expect.poll(() => fromPage.map((message) => message.test)).toContain("barrier")

  expect(dataCalls.map((call) => call.method)).toEqual(["artifacts.readData", "artifacts.writeData"])
})

test("logs a subscription that cannot be read", async () => {
  const { fromPage } = await openFrameWithPage(`
    console.error = (...parts) => parent.postMessage({ test: "logged", text: parts.join(" ") }, "*")
    window.hinacode.data.subscribe("broken", () => parent.postMessage({ test: "records" }, "*"))
  `)

  await expect
    .poll(() => fromPage.find((message) => message.test === "logged")?.text)
    .toBe('hinacode.data could not read "broken": Artifact data is unavailable.')
  expect(fromPage.map((message) => message.test)).not.toContain("records")
})

test("reads a subscribed collection again when this artifact's data changes", async () => {
  storedRecords = []
  const { frame, fromPage } = await openFrameWithPage(`
    addEventListener("message", (event) => {
      if (event.data?.test === "barrier") parent.postMessage({ test: "barrier" }, "*")
      if (event.data?.changed === true) parent.postMessage({ test: "changed" }, "*")
    })
    window.hinacode.data.subscribe("votes", (records) => parent.postMessage({ test: "records", records }, "*"))
  `)
  const delivered = () => fromPage.filter((message) => message.test === "records").map((message) => message.records)
  await expect.poll(delivered).toEqual([[]])

  for (const listener of listeners) listener({ type: "artifact.data", id: "older" })
  frame.contentWindow?.postMessage({ test: "barrier" }, "*")
  await expect.poll(() => fromPage.map((message) => message.test)).toContain("barrier")
  expect(fromPage.map((message) => message.test)).not.toContain("changed")

  storedRecords = [vote("c")]
  for (const listener of listeners) listener({ type: "artifact.data", id: "newer" })
  await expect.poll(delivered).toEqual([[], [vote("c")]])
})

test("renders preview thumbnails, filters by kind and searches artifacts", async () => {
  const previous = artifacts
  onTestFinished(() => {
    artifacts = previous
  })
  artifacts = [
    artifact("newer", "Release notes", 2, "2026-11-01T02:00:00.000Z", "cloud-1"),
    {
      id: "doc-1",
      kind: "document",
      title: "Release Plan",
      entry: "document.md",
      version: 1,
      revision: 1,
      files: [{ path: "document.md", type: "text/markdown; charset=utf-8", size: 80 }],
      createdAt: "2026-11-01T01:30:00.000Z",
      updatedAt: "2026-11-01T01:30:00.000Z",
      threadId: "t-1",
    },
    artifact("older", "Benchmark chart", 1, "2026-11-01T01:00:00.000Z"),
    artifact("fourth", "Latency audit", 1, "2026-11-01T00:30:00.000Z"),
  ]
  for (const listener of listeners) listener({ type: "artifact.updated", artifact: artifacts[0]! })
  useArtifacts.getState().select(thread.id, null)
  await render(<ArtifactsView thread={thread} />)

  await expect.element(page.getByText("Release highlights.")).toBeVisible()
  await expect.element(page.getByText("Ship the new artifact workspace.")).toBeVisible()

  await page.getByRole("button", { name: "Documents", exact: true }).click()
  await expect.element(page.getByRole("listitem")).toMatchTextContent(/^Release Plan/)
  expect(page.getByRole("listitem").elements()).toHaveLength(1)

  await page.getByRole("button", { name: "All", exact: true }).click()
  await page.getByRole("searchbox", { name: "Filter artifacts…" }).fill("latency")
  await expect.element(page.getByRole("listitem")).toMatchTextContent(/^Latency audit/)
  expect(page.getByRole("listitem").elements()).toHaveLength(1)
})

test("switches between Preview and Code views, browses files and opens comments on a page artifact", async () => {
  const previous = artifacts
  onTestFinished(() => {
    artifacts = previous
  })
  const multi: Artifact = {
    id: "multi",
    kind: "page",
    title: "Multi File App",
    entry: "index.html",
    version: 1,
    files: [
      { path: "index.html", type: "text/html; charset=utf-8", size: 61 },
      { path: "app.js", type: "text/javascript; charset=utf-8", size: 25 },
    ],
    createdAt: "2026-11-01T04:00:00.000Z",
    updatedAt: "2026-11-01T04:00:00.000Z",
    threadId: "t-1",
  }
  artifacts = [multi, ...previous]
  for (const listener of listeners) listener({ type: "artifact.updated", artifact: multi })
  useArtifacts.getState().select(thread.id, "multi")

  await render(
    <div style={{ height: 500, width: 800, display: "flex", flexDirection: "column" }}>
      <ArtifactsHeader thread={thread} />
      <ArtifactsView thread={thread} />
    </div>,
  )

  await expect.element(frameOf("Multi File App")).toBeVisible()
  await page.getByRole("tab", { name: "Code" }).click()
  await expect.element(page.getByText(/<div id='app'>/)).toBeVisible()

  await page.getByRole("button", { name: "app.js" }).click()
  await expect.element(page.getByText(/export const answer = 42/)).toBeVisible()

  await page.getByRole("tab", { name: "Preview" }).click()
  await expect.element(frameOf("Multi File App")).toBeVisible()

  await page.getByRole("button", { name: "Comments" }).click()
  await expect.element(page.getByRole("button", { name: "Comments" })).toHaveAttribute("aria-pressed", "true")
})

const SLOW_RUNNER = { timeout: 10_000 }

const nextFrames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

const cards = () => [...document.querySelectorAll('[role="listitem"]')]
const cardOf = (title: string) => cards().find((card) => card.querySelector("[title]")?.getAttribute("title") === title)
const viewport = () => document.querySelector("[data-slot=scroll-area-viewport]")!

const publish = (changed: Artifact) => {
  for (const listener of listeners) listener({ type: "artifact.updated", artifact: changed })
}

const listThousand = async (width: number) => {
  const listed = artifacts
  onTestFinished(() => {
    artifacts = listed
    publish(listed[0]!)
  })
  const newest = Date.parse("2026-11-02T00:00:00.000Z")
  artifacts = Array.from({ length: 1000 }, (_, index) =>
    artifact(`many-${index}`, `Report ${index}`, 1, new Date(newest - index * 60_000).toISOString()),
  )
  calls.length = 0
  useArtifacts.getState().select(thread.id, null)
  publish(artifacts[0]!)
  await render(
    <div style={{ height: 900, width, display: "flex", flexDirection: "column" }}>
      <div className="flex h-10 shrink-0">
        <ArtifactsHeader thread={thread} />
      </div>
      <ArtifactsView thread={thread} />
    </div>,
  )
  await expect.poll(() => cardOf("Report 0")?.getAttribute("aria-setsize"), SLOW_RUNNER).toBe("1000")
}

const settled = async (read: () => unknown) => {
  let last: string | undefined
  let same = 0
  for (let reading = 0; same < 6; reading++) {
    if (reading === 150) throw new Error(`still changing after ${reading} readings: ${last}`)
    await nextFrames()
    const now = JSON.stringify(read())
    same = now === last ? same + 1 : 0
    last = now
  }
}

const scrolledTo = async (top: number) => {
  viewport().scrollTop = top
  await expect.poll(() => cardOf("Report 0"), SLOW_RUNNER).toBeUndefined()
  await settled(() => [viewport().scrollTop, cards().map((card) => card.getBoundingClientRect().top)])
  const box = viewport().getBoundingClientRect()
  return cards()
    .toSorted((a, b) => Number(a.getAttribute("aria-posinset")) - Number(b.getAttribute("aria-posinset")))
    .find((card) => {
      const { top: start, bottom } = card.getBoundingClientRect()
      return start >= box.top && bottom <= box.bottom
    })!
}

test("mounts and previews only the cards near the screen, and none again on the way back", async () => {
  await listThousand(360)
  expect(cards().length).toBeLessThan(30)
  expect(calls.filter((method) => method === "artifacts.preview").length).toBeLessThan(30)

  const opened = await scrolledTo(20_000)
  const reach = cards().map((card) => card.getBoundingClientRect())
  const box = viewport().getBoundingClientRect()
  expect(Math.min(...reach.map(({ bottom }) => bottom))).toBeLessThanOrEqual(box.top)
  expect(Math.max(...reach.map(({ top }) => top))).toBeGreaterThanOrEqual(box.bottom)
  const before = { scrollTop: viewport().scrollTop, top: opened.getBoundingClientRect().top }
  opened.querySelector("button")!.click()
  await expect.element(page.getByRole("button", { name: "Back to artifacts" })).toBeVisible()
  await expect.element(page.getByRole("searchbox")).not.toBeInTheDocument()

  const mounted = new Set(cards())
  calls.length = 0
  await page.getByRole("button", { name: "Back to artifacts" }).click()
  await expect.element(page.getByRole("searchbox")).toBeVisible()
  expect(cards().filter((card) => !mounted.has(card))).toEqual([])
  expect({ scrollTop: viewport().scrollTop, top: opened.getBoundingClientRect().top }).toEqual(before)
  expect(calls).toEqual([])
})

for (const width of [360, 900]) {
  test(`keeps the focused card in place when an artifact is published, ${width} px wide`, async () => {
    await listThousand(width)
    const card = await scrolledTo(20_000)
    const button = card.querySelector("button")!
    button.focus({ preventScroll: true })
    const { top } = card.getBoundingClientRect()

    const added = artifact("added", "Just published", 1, "2026-11-03T00:00:00.000Z")
    artifacts = [added, ...artifacts]
    publish(added)
    await expect.poll(() => card.getAttribute("aria-setsize"), SLOW_RUNNER).toBe("1001")
    await settled(() => card.getBoundingClientRect().top)

    expect(document.activeElement).toBe(button)
    expect(Math.abs(card.getBoundingClientRect().top - top)).toBeLessThan(100)
  })
}

test("shows an artifact published while the list is at the top", async () => {
  await listThousand(360)
  const added = artifact("added", "Just published", 1, "2026-11-03T00:00:00.000Z")
  artifacts = [added, ...artifacts]
  publish(added)
  await expect.poll(() => cardOf("Just published"), SLOW_RUNNER).toBeDefined()
  await settled(() => viewport().scrollTop)
  expect(viewport().scrollTop).toBe(0)
})

const save = async (id: string, revision: number, version = 1) => {
  const listed = calls.filter((method) => method === "artifacts.list").length
  const saved = {
    ...artifacts.find((candidate) => candidate.id === id)!,
    version,
    revision,
    updatedAt: `2026-11-03T00:00:0${revision}.000Z`,
  }
  artifacts = [saved, ...artifacts.filter((candidate) => candidate.id !== id)]
  publish(saved)
  await expect.poll(() => calls.filter((method) => method === "artifacts.list").length, SLOW_RUNNER).toBe(listed + 1)
  await nextFrames()
}

for (const width of [360, 900]) {
  test(`stays scrolled and previews an edited artifact once after it closes, ${width} px wide`, async () => {
    await listThousand(width)
    const edited = await scrolledTo(20_000)
    const id = `many-${Number(edited.getAttribute("aria-posinset")) - 1}`
    edited.querySelector("button")!.click()
    await expect.element(page.getByRole("button", { name: "Back to artifacts" })).toBeVisible()
    const { scrollTop } = viewport()
    calls.length = 0
    previewed.length = 0
    for (const revision of [1, 2, 3]) await save(id, revision)
    await page.getByRole("button", { name: "Back to artifacts" }).click()
    await settled(() => viewport().scrollTop)
    expect(Math.abs(viewport().scrollTop - scrollTop)).toBeLessThan(500)

    viewport().scrollTop = 0
    await expect.poll(() => cardOf(`Report ${id.slice(5)}`), SLOW_RUNNER).toBeDefined()
    await settled(() => calls.length)
    expect(previewed.filter((shown) => shown === id)).toHaveLength(1)
  })

  test(`stays scrolled when an agent updates a card on screen, ${width} px wide`, async () => {
    await listThousand(width)
    const updated = await scrolledTo(20_000)
    const { scrollTop } = viewport()
    await save(`many-${Number(updated.getAttribute("aria-posinset")) - 1}`, 1)
    await settled(() => viewport().scrollTop)
    expect(Math.abs(viewport().scrollTop - scrollTop)).toBeLessThan(500)
  })
}

for (const { change, index, saves, whileOpen, total } of [
  { change: "three saves", index: 0, saves: [[1], [2], [3]], whileOpen: 0, total: 1 },
  {
    change: "a new version and a save",
    index: 1,
    saves: [
      [1, 2],
      [2, 2],
    ],
    whileOpen: 1,
    total: 2,
  },
] as const)
  test(`does not preview an open artifact on every save: ${change}`, async () => {
    await listThousand(360)
    await settled(() => previewed.length)
    const requests = () => previewed.filter((shown) => shown === `many-${index}`).length
    cardOf(`Report ${index}`)!.querySelector("button")!.click()
    await expect.element(page.getByRole("button", { name: "Back to artifacts" })).toBeVisible()
    previewed.length = 0
    for (const [revision, version] of saves) await save(`many-${index}`, revision, version)
    await settled(() => previewed.length)
    expect(requests()).toBe(whileOpen)
    await page.getByRole("button", { name: "Back to artifacts" }).click()
    await settled(() => previewed.length)
    expect(requests()).toBe(total)
  })

test("Tab brings a card back that was scrolled away with its neighbors", async () => {
  await listThousand(360)
  const card = await scrolledTo(20_000)
  card.querySelector("button")!.focus({ preventScroll: true })
  const position = Number(card.getAttribute("aria-posinset"))
  const next = () => document.querySelector(`[aria-posinset="${position + 1}"]`)
  for (let step = 0; step < 40 && next() !== null; step++) {
    viewport().scrollTop -= 50
    await nextFrames()
  }
  expect(next()).toBeNull()
  expect(card.isConnected).toBe(true)
  await userEvent.keyboard("{Tab}")
  await expect
    .poll(() => document.activeElement?.closest("[role=listitem]") === next() && next() !== null, SLOW_RUNNER)
    .toBe(true)
})

test("Tab and Shift+Tab visit every card in order", async () => {
  await listThousand(360)
  cardOf("Report 0")!.querySelector("button")!.focus()
  const focused = () => document.activeElement?.closest("[role=listitem]")?.getAttribute("aria-posinset")
  const visited: Array<string | null | undefined> = []
  for (const key of ["{Tab}", "{Shift>}{Tab}{/Shift}"])
    for (let press = 0; press < 15; press++) {
      await userEvent.keyboard(key)
      await nextFrames()
      visited.push(focused())
    }
  const there = Array.from({ length: 15 }, (_, index) => String(index + 2))
  expect(visited).toEqual([...there, ...there.toReversed().slice(1), "1"])
})
