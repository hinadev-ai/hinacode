import axe from "axe-core"
import { Suspense, use } from "react"
import { beforeEach, expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import mixed from "../../../../packages/message-ui/examples/mixed.md?raw"
import takes from "../../../../packages/message-ui/examples/takes.md?raw"
import voices from "../../../../packages/message-ui/examples/voices.md?raw"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { defaultSettings } from "../../../shared/domain.ts"
import { MessageUiScope } from "../../lib/messageUi.ts"
import "../../index.css"
import { Markdown } from "../Markdown.tsx"
import { MediaPlayer } from "./MediaPlayer.tsx"

const files = vi.hoisted(() => ({ urls: {} as Record<string, string> }))
Object.assign(
  files.urls,
  import.meta.glob<string>("../../../../packages/message-ui/examples/media/*", {
    query: "?url",
    import: "default",
    eager: true,
  }),
)
const PLAYABLE_HERE: Readonly<Record<string, string>> = {
  "take-1.mp4": "take-2.webm",
  "take-3.mp4": "take-2.webm",
  "voice-bright.m4a": "voice-calm.ogg",
}
const urlOf = (source: string) => {
  const name = source.split("/").at(-1) ?? ""
  return files.urls[`../../../../packages/message-ui/examples/media/${PLAYABLE_HERE[name] ?? name}`]
}
vi.mock("../../lib/resourceUrl.ts", async (original) => ({
  ...(await original<object>()),
  resourceUrl: (url: string) => urlOf(decodeURIComponent(url)) ?? url,
}))

const setting = vi.hoisted(() => ({ on: true }))
vi.mock("../../lib/settings.ts", async (original) => ({
  ...(await original<object>()),
  useSettings: () => ({ ...defaultSettings, experimental: { ...defaultSettings.experimental, messageUi: setting.on } }),
}))

const asked: Array<unknown> = []
const sent: Array<unknown> = []
let present = true
let readable = true
let kind: "web" | "desktop" = "desktop"
const bridge = {
  rpc: async (method: string, payload: { readonly source: string }) => {
    if (method === "media.check") {
      asked.push(payload)
      return { result: { status: present && urlOf(payload.source) !== undefined ? "ready" : "missing", readable } }
    }
    if (method === "media.read")
      return { result: { dataUrl: `data:text/vtt;base64,${btoa("WEBVTT\n\n00:00.000 --> 00:08.000\nHello\n")}` } }
    if (method === "threads.steer") {
      sent.push(payload)
      return { result: undefined }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  get runtime() {
    return { kind }
  },
} as unknown as HinacodeBridge
Object.defineProperty(window, "hinacode", { value: bridge })

let part = 0
beforeEach(() => {
  part++
  asked.length = 0
  sent.length = 0
  present = true
  readable = true
  setting.on = true
  kind = "desktop"
  document.documentElement.classList.remove("dark")
})

const reply = (text: string, { streaming = false, width = 640 } = {}) => (
  <main style={{ width }} className="bg-background p-4 text-foreground">
    <MessageUiScope value={{ part: `media-${part}:0`, threadId: `thread-${part}` }}>
      <Markdown text={text} streaming={streaming} />
    </MessageUiScope>
  </main>
)
const ui = () => page.getByRole("region", { name: "Interactive reply" })
const mediaIn = (name: string) =>
  page.getByRole("group", { name, exact: true }).element().querySelector<HTMLMediaElement>("video, audio")!
const loaded = (name: string) => vi.waitFor(() => expect(mediaIn(name).readyState).toBeGreaterThan(0))
const nothingPlays = () =>
  [...document.querySelectorAll<HTMLMediaElement>("video, audio")].every(({ paused }) => paused)

test.each(
  Object.entries({ takes, voices, mixed }).flatMap(([name, text]) => [
    { name, text, width: 640, dark: false },
    { name, text, width: 320, dark: true },
  ]),
)("$name fits $width px with dark $dark, passes axe and never plays by itself", async ({ text, width, dark }) => {
  document.documentElement.classList.toggle("dark", dark)
  await render(reply(text, { width }))
  await expect.element(ui()).toBeVisible()
  await vi.waitFor(() => expect(ui().element().querySelector("video, audio, img")).not.toBeNull())
  await vi.waitFor(() =>
    expect(
      ui()
        .element()
        .getAnimations({ subtree: true })
        .filter(({ playState }) => playState === "running"),
    ).toEqual([]),
  )
  const element = ui().element()
  expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth)
  const root = document.documentElement
  expect(root.scrollWidth).toBeLessThanOrEqual(Math.max(root.clientWidth, width))
  const { violations } = await axe.run(element)
  expect(violations.map(({ id, nodes }) => [id, nodes.map((node) => node.html)])).toEqual([])
  expect(nothingPlays()).toBe(true)
  for (const media of element.querySelectorAll("video, audio")) expect(media.getAttribute("preload")).toBe("metadata")
})

test("the button follows the slide and proposes the chosen take", async () => {
  await render(reply(takes))
  await userEvent.click(page.getByRole("button", { name: "Next" }))
  await expect.element(page.getByText("2 of 3", { exact: true })).toBeVisible()
  await userEvent.click(page.getByRole("button", { name: "Use Take 2" }))
  const text = "Use Take 2 (media/take-2.webm) for the sunrise shot."
  await expect.element(page.getByText(text)).toBeVisible()
  expect(sent).toEqual([])
  await userEvent.click(page.getByRole("button", { name: "Send", exact: true }))
  await vi.waitFor(() => expect(sent).toEqual([{ threadId: `thread-${part}`, text }]))
})

test("a swipe settles on a slide, and the keyboard moves from the scroller", async () => {
  await render(reply(takes))
  await expect.element(page.getByRole("button", { name: "Use Take 1" })).toBeVisible()
  const slides = page.getByRole("region", { name: "Slides" })
  slides.element().scrollTo({ left: slides.element().clientWidth * 2, behavior: "instant" })
  await expect.element(page.getByRole("button", { name: "Use Take 3" })).toBeVisible()
  ;(slides.element() as HTMLElement).focus()
  await userEvent.keyboard("{Home}")
  await expect.element(page.getByRole("button", { name: "Use Take 1" })).toBeVisible()
  await vi.waitFor(() => expect(slides.element().scrollLeft).toBe(0))
  expect(slides.element().querySelectorAll("fieldset[inert]")).toHaveLength(2)
})

test("arrow keys seek inside a player and leave the slide alone", async () => {
  await render(reply(takes))
  await vi.waitFor(() => expect(page.getByRole("group", { name: "Take 1", exact: true }).elements()).toHaveLength(1))
  await loaded("Take 1")
  const player = page.getByRole("group", { name: "Take 1", exact: true })
  ;(player.getByRole("button", { name: "Play" }).element() as HTMLElement).focus()
  await userEvent.keyboard("{ArrowRight}{ArrowRight}")
  await vi.waitFor(() => expect(mediaIn("Take 1").currentTime).toBeCloseTo(1.6, 1))
  await userEvent.keyboard("{ArrowLeft}")
  await vi.waitFor(() => expect(mediaIn("Take 1").currentTime).toBeCloseTo(0.8, 1))
  await expect.element(page.getByText("1 of 3", { exact: true })).toBeVisible()
  await expect.element(player.getByText("0:00 / 0:08")).toBeVisible()
})

test("a clip whose length arrives before the player is on screen still shows it", async () => {
  const ready = Promise.withResolvers<void>()
  function AfterReady() {
    use(ready.promise)
    return <MediaPlayer kind="video" src={urlOf("take-2.webm") ?? ""} label="Early" onUnplayable={() => {}} />
  }
  await render(
    <Suspense fallback="Waiting">
      <AfterReady />
    </Suspense>,
  )
  ready.resolve()
  await expect.element(page.getByText("0:00 / 0:08")).toBeVisible()
  expect(page.getByText("Loading…").elements()).toHaveLength(0)
})

test("starting one sample pauses the other", async () => {
  await render(reply(voices))
  await vi.waitFor(() =>
    expect(page.getByRole("group", { name: "Calm", exact: true }).elements().length).toBeGreaterThan(0),
  )
  await loaded("Warm")
  await userEvent.click(
    page.getByRole("group", { name: "Warm", exact: true }).getByRole("button", { name: "Play" }).last(),
  )
  await vi.waitFor(() => expect(mediaIn("Warm").paused).toBe(false))
  await userEvent.click(
    page.getByRole("group", { name: "Low", exact: true }).getByRole("button", { name: "Play" }).last(),
  )
  await vi.waitFor(() => expect(mediaIn("Low").paused).toBe(false))
  expect(mediaIn("Warm").paused).toBe(true)
})

test("a take pauses when its slide leaves", async () => {
  await render(reply(takes))
  await vi.waitFor(() => expect(page.getByRole("group", { name: "Take 1", exact: true }).elements()).toHaveLength(1))
  await loaded("Take 1")
  await userEvent.click(page.getByRole("group", { name: "Take 1", exact: true }).getByRole("button", { name: "Play" }))
  await vi.waitFor(() => expect(mediaIn("Take 1").paused).toBe(false))
  await userEvent.click(page.getByRole("button", { name: "Next" }))
  await vi.waitFor(() => expect(mediaIn("Take 1").paused).toBe(true))
})

test("mute, volume and captions follow their controls", async () => {
  await render(reply(takes))
  await vi.waitFor(() => expect(page.getByRole("group", { name: "Take 1", exact: true }).elements()).toHaveLength(1))
  const player = page.getByRole("group", { name: "Take 1", exact: true })
  await loaded("Take 1")
  await userEvent.click(player.getByRole("button", { name: "Mute" }))
  await expect.element(player.getByRole("button", { name: "Unmute" })).toBeVisible()
  expect(mediaIn("Take 1").muted).toBe(true)
  await userEvent.click(player.getByRole("button", { name: "Captions" }))
  await expect.element(player.getByRole("button", { name: "Captions" })).toHaveAttribute("aria-pressed", "true")
  await vi.waitFor(() => expect(mediaIn("Take 1").textTracks[0]?.cues).toHaveLength(1))
  mediaIn("Take 1").currentTime = 1
  await vi.waitFor(() => expect(mediaIn("Take 1").textTracks[0]?.activeCues).toHaveLength(1))
})

test("slides that arrive later keep the slide, the playback position and the height", async () => {
  const slide = (n: number) => `  <video label="Take ${n}" src="media/take-2.webm" />\n`
  const head = '```ui\n<carousel label="Takes">\n'
  const view = await render(reply(head + slide(1) + slide(2), { streaming: true }))
  await userEvent.click(page.getByRole("button", { name: "Next" }))
  await loaded("Take 2")
  const element = mediaIn("Take 2")
  element.currentTime = 3
  const height = page.getByRole("region", { name: "Slides" }).element().clientHeight
  await view.rerender(reply(head + slide(1) + slide(2) + slide(3), { streaming: true }))
  await expect.element(page.getByText("2 of 3", { exact: true })).toBeVisible()
  await view.rerender(reply(`${head + slide(1) + slide(2) + slide(3)}</carousel>\n\`\`\``, { streaming: true }))
  await view.rerender(reply(`${head + slide(1) + slide(2) + slide(3)}</carousel>\n\`\`\`\n\nPick one.`))
  await expect.element(page.getByText("Pick one.")).toBeVisible()
  expect(mediaIn("Take 2")).toBe(element)
  expect(element.currentTime).toBeCloseTo(3, 1)
  await expect.element(page.getByText("2 of 3", { exact: true })).toBeVisible()
  expect(page.getByRole("region", { name: "Slides" }).element().clientHeight).toBe(height)
})

test("a missing file says so and loads after a retry", async () => {
  present = false
  await render(reply('```ui\n<video label="Take" src="media/take-2.webm" />\n```'))
  await expect.element(page.getByText("This file is missing.")).toBeVisible()
  present = true
  await userEvent.click(page.getByRole("button", { name: "Retry" }))
  await loaded("Take")
})

test("a file this app cannot decode says so", async () => {
  await render(reply('```ui\n<video label="Take" src="media/take-1.vtt" />\n```'))
  await expect.element(page.getByText("cannot be opened", { exact: false })).toBeVisible()
})

test("media from the web shows its host and loads only after a click", async () => {
  await render(reply('```ui\n<video label="Clip" src="https://cdn.example.com/a.mp4" />\n```'))
  await expect.element(page.getByText("From cdn.example.com.", { exact: false })).toBeVisible()
  expect(ui().element().querySelector("video")).toBeNull()
  expect(asked).toEqual([])
  const sources: Array<string> = []
  const observer = new MutationObserver(() => {
    const video = document.querySelector("video")
    if (video !== null) sources.push(video.src)
  })
  observer.observe(document.body, { childList: true, subtree: true })
  await userEvent.click(page.getByRole("button", { name: "Load" }))
  await vi.waitFor(() =>
    expect(sources).toContain("hinacode-remote-media://media/https%3A%2F%2Fcdn.example.com%2Fa.mp4"),
  )
  observer.disconnect()
})

test("a long host is shown to its end in a narrow column before anything loads", async () => {
  const host = `www.github.com.${["a", "b", "c"].map((letter) => letter.repeat(63)).join(".")}.evil.example`
  const media = ["image alt", "video label", "audio label", 'image ratio="portrait" alt']
    .map((tag, index) => `<${tag}="Clip ${index}" src="https://${host}/a" />`)
    .join("\n")
  await render(reply(`\`\`\`ui\n<box columns={4}>\n${media}\n</box>\n\`\`\``, { width: 720 }))
  const hosts = page.getByText(`From ${host}.`, { exact: false })
  await expect.poll(() => hosts.elements().length).toBe(4)
  for (const element of hosts.elements()) {
    const notice = element.closest("fieldset")!
    const frame = notice.getBoundingClientRect()
    expect(frame.width).toBeLessThan(160)
    expect(element.scrollHeight).toBeLessThanOrEqual(element.clientHeight)
    expect(element.clientWidth).toBeGreaterThan(frame.width / 2)
    for (const part of notice.querySelectorAll("svg, p, button")) {
      const box = part.getBoundingClientRect()
      expect(box.top).toBeGreaterThanOrEqual(frame.top)
      expect(box.bottom).toBeLessThanOrEqual(frame.bottom)
      expect(box.left).toBeGreaterThanOrEqual(frame.left)
      expect(box.right).toBeLessThanOrEqual(frame.right)
    }
  }
})

test("the web app keeps media from the web blocked", async () => {
  kind = "web"
  await render(reply('```ui\n<image alt="Still" src="https://cdn.example.com/a.png" />\n```'))
  await expect.element(page.getByText("opens only in the desktop app", { exact: false })).toBeVisible()
  expect(page.getByRole("button").elements()).toHaveLength(0)
})

test("a file too big to send says so in the browser and plays on the desktop", async () => {
  readable = false
  await render(reply(voices))
  await vi.waitFor(() => expect(ui().element().querySelector("audio")).not.toBeNull())
  kind = "web"
  part++
  await render(reply(voices))
  await expect.element(page.getByText("over 6 MB", { exact: false }).first()).toBeVisible()
})

test("web media asks for the setting on this computer instead of offering a Load that fails", async () => {
  setting.on = false
  await render(reply('```ui\n<image alt="Still" src="https://cdn.example.com/a.png" />\n```'))
  await expect.element(page.getByText("turn on interactive replies", { exact: false })).toBeVisible()
  expect(page.getByRole("button").elements()).toHaveLength(0)
})
