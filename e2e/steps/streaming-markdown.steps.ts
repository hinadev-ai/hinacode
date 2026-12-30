import { expect, type Page } from "@playwright/test"
import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { Schema } from "effect"
import type { AgentEvent } from "../../src/shared/agent.ts"
import type { TranscriptPush } from "../../src/shared/contract.ts"
import { type Message, Thread } from "../../src/shared/domain.ts"
import type { HinacodeApp } from "../support/app.ts"
import { Then, When } from "../support/fixtures.ts"
import { composerText } from "../support/ui.ts"
import { rpc } from "../support/rpc.ts"

interface Stream {
  readonly thread: Thread
  readonly message: Message
  seq: number
  text: string
  readingPosition?: number
}

const streams = new WeakMap<HinacodeApp, Stream>()
const streamOf = (app: HinacodeApp) => {
  const stream = streams.get(app)
  if (!stream) throw new Error("no active acceptance stream")
  return stream
}
const article = (page: Page) => page.locator("article[aria-busy]")
const renderedHtml = (page: Page) =>
  article(page).evaluate((node) => {
    const clone = node.cloneNode(true)
    if (!(clone instanceof HTMLElement)) throw new Error("assistant article is not HTML")
    for (const row of clone.querySelectorAll('[data-slot="worked-for"]')) row.remove()
    const generatedIds = new Map<string, string>()
    for (const element of clone.querySelectorAll("[id]")) {
      if (/^(base-ui-|_r_\w+_$|:r\w+:$)/.test(element.id)) {
        generatedIds.set(element.id, `generated-${generatedIds.size}`)
      }
    }
    for (const element of clone.querySelectorAll("*")) {
      for (const attribute of ["id", "aria-controls", "aria-describedby", "aria-labelledby"]) {
        const value = element.getAttribute(attribute)
        if (value !== null) {
          element.setAttribute(
            attribute,
            value
              .split(" ")
              .map((id) => generatedIds.get(id) ?? id)
              .join(" "),
          )
        }
      }
    }
    return clone.innerHTML
  })
const eventPush = (stream: Stream, event: AgentEvent): TranscriptPush => ({
  type: "thread.event",
  threadId: stream.thread.id,
  seq: ++stream.seq,
  event,
})

const startStream = async (app: HinacodeApp, title: string, question?: string) => {
  await expect(app.page.getByRole("heading", { name: /^What do you want to (do in|ask on) / })).toBeVisible()
  const listed = (await rpc(app.page, "threads.list", undefined)).find((item) => item.title === title)
  if (!listed) throw new Error(`no seeded thread named ${title}`)
  const thread = Schema.decodeUnknownSync(Thread)(listed)
  const { seq } = await rpc(app.page, "threads.transcript", { threadId: thread.id })
  const message: Message = {
    id: randomUUID(),
    threadId: thread.id,
    role: "assistant",
    parts: [],
    // oxlint-disable-next-line hinacode/no-wall-clock-in-test -- the app times "Worked for" from this against its own clock.
    createdAt: new Date().toISOString(),
    completedAt: null,
    usage: null,
    forkPoint: null,
  }
  const stream: Stream = { thread, message, seq, text: "" }
  streams.set(app, stream)
  const asked: Message = {
    ...message,
    id: randomUUID(),
    role: "user",
    parts: [{ type: "text", text: question ?? "" }],
    completedAt: message.createdAt,
  }
  await app.pushEvents([
    { type: "thread.updated", thread: { ...thread, status: "running" } },
    ...(question === undefined ? [] : [{ type: "message.created" as const, seq: ++stream.seq, message: asked }]),
    { type: "message.created", seq: ++stream.seq, message },
  ])
  await expect(article(app.page).last()).toHaveAttribute("aria-busy", "true")
}

When("the agent starts streaming in {string}", ({ app, names }, title: string) => startStream(app, names.of(title)))

When("I ask {string} in {string} and the agent starts streaming", ({ app, names }, question: string, title: string) =>
  startStream(app, names.of(title), question),
)

When("the agent appends Markdown", async ({ app }, text: string) => {
  const stream = streamOf(app)
  stream.text += text
  await app.pushEvents([eventPush(stream, { type: "text_delta", text })])
})

When("the agent links the image {string} saved outside the project", async ({ app, $testInfo }, name: string) => {
  const path = $testInfo.outputPath("card.svg")
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#2f6f4f"/><text x="160" y="98" fill="#fff" font-family="sans-serif" font-size="24" text-anchor="middle">${name}</text></svg>`,
  )
  const stream = streamOf(app)
  const text = `Here is the card:\n\n![${name}](${encodeURI(path)})\n`
  stream.text += text
  await app.pushEvents([eventPush(stream, { type: "text_delta", text })])
})

Then("the reply shows the image {string}", async ({ app }, name: string) => {
  const image = article(app.page).getByRole("img", { name, exact: true })
  await image.scrollIntoViewIfNeeded()
  await expect(image).toHaveJSProperty("complete", true)
  await expect(image).toHaveJSProperty("naturalWidth", 320)
})

When("the agent writes {int} lines", async ({ app }, count: number) => {
  const stream = streamOf(app)
  const text = "Another line of the reply.\n\n".repeat(count)
  stream.text += text
  await app.pushEvents([eventPush(stream, { type: "text_delta", text })])
})

Then("the reply can be sent while the agent keeps writing", async ({ app }) => {
  const stream = streamOf(app)
  const send = app.page.getByRole("region", { name: "Interactive reply" }).getByRole("button", { name: "Send" })
  await expect(send).toBeVisible()
  await expect(async () => {
    const text = "Another line of the reply.\n\n"
    stream.text += text
    await app.pushEvents([eventPush(stream, { type: "text_delta", text })])
    await expect(send).toBeEnabled({ timeout: 50 })
  }).toPass({ timeout: 8_000, intervals: [50] })
})

Then("the unresolved reference {string} is shown as text", async ({ app }, text: string) => {
  await expect(article(app.page)).toContainText(text)
  await expect(article(app.page).getByRole("link", { name: "Forward", exact: true })).toHaveCount(0)
})

Then("there is no Markdown table yet", async ({ app }) => {
  await expect(article(app.page).getByRole("table")).toHaveCount(0)
})

When("the agent finishes its reply", async ({ app }) => {
  const stream = streamOf(app)
  await app.pushEvents([eventPush(stream, { type: "turn_completed" })])
  await expect(article(app.page)).toHaveAttribute("aria-busy", "false")
})

Then("the Markdown link {string} points to {string}", async ({ app }, label: string, href: string) => {
  await expect(article(app.page).getByRole("link", { name: label, exact: true })).toHaveAttribute("href", href)
})

Then("the code block contains {string}", async ({ app }, text: string) => {
  await expect(article(app.page).locator("pre code")).toHaveText(text)
})

Then("the Markdown table has a row {string} with value {string}", async ({ app }, name: string, value: string) => {
  const table = article(app.page).getByRole("table")
  await expect(table.getByRole("columnheader")).toHaveText(["Name", "Value"])
  await expect(
    table
      .getByRole("row")
      .filter({ has: app.page.getByRole("cell", { name, exact: true }) })
      .getByRole("cell"),
  ).toHaveText([name, value])
})

Then("the completed Markdown exactly matches its full snapshot", async ({ app }) => {
  const stream = streamOf(app)
  const rendered = article(app.page)
  await expect(rendered).toHaveAttribute("aria-busy", "false")
  await expect(rendered.locator("figure:has(figcaption span:not(:empty)) pre > code:not(:has(span))")).toHaveCount(0)
  await expect(rendered.locator("[data-fresh]")).toHaveCount(0)
  const html = await renderedHtml(app.page)
  const snapshot: Message = {
    ...stream.message,
    // oxlint-disable-next-line hinacode/no-wall-clock-in-test -- the app times "Worked for" from this against its own clock.
    completedAt: new Date().toISOString(),
    parts: [{ type: "text", text: stream.text }],
  }
  await app.pushEvents([
    {
      type: "message.updated",
      seq: ++stream.seq,
      message: { ...snapshot, parts: [{ type: "text", text: "Replacement" }] },
    },
  ])
  await expect(rendered.locator(":scope > div > p")).toHaveText(["Replacement"])
  await app.pushEvents([{ type: "message.updated", seq: ++stream.seq, message: snapshot }])
  await expect.poll(() => renderedHtml(app.page)).toBe(html)
})

const scrollContainer = (page: Page) =>
  page
    .locator('div[style*="overflow: auto"]')
    .filter({ has: article(page) })
    .first()

When("I type, scroll and resize while the agent streams many Markdown blocks", async ({ app }) => {
  const stream = streamOf(app)
  const initial = Array.from({ length: 80 }, (_, index) => `Paragraph ${index}: inspect **this** output.\n\n`).join("")
  await app.pushEvents([
    eventPush(stream, { type: "text_delta", text: initial }),
    eventPush(stream, { type: "reasoning_delta", text: "Continue the reply." }),
  ])
  await expect(article(app.page)).toContainText("Paragraph 79:")
  const viewport = scrollContainer(app.page)
  await expect.poll(() => viewport.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(500)
  await expect
    .poll(() => viewport.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop))
    .toBeLessThan(5)
  const chunks = Array.from({ length: 300 }, (_, index) => `Live ${index}: **still working**.\n\n`)
  const production = app.pushEvents(
    chunks.map((text) => eventPush(stream, { type: "text_delta", text })),
    10,
  )
  try {
    await expect(article(app.page)).toContainText("Live 0:")
    const composer = app.page.getByLabel("Message", { exact: true })
    await composer.pressSequentially("Keep this draft")
    await composer.pressSequentially(" while output arrives")
    await expect.poll(() => composerText(composer)).toBe("Keep this draft while output arrives")
    await expect
      .poll(() => viewport.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop))
      .toBeLessThan(5)
    const box = await viewport.boundingBox()
    if (!box) throw new Error("transcript viewport has no bounds")
    await app.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await expect(async () => {
      await app.page.mouse.wheel(0, -100_000)
      await expect.poll(() => viewport.evaluate((node) => node.scrollTop), { timeout: 1000 }).toBeLessThan(10)
    }).toPass()
    stream.readingPosition = await viewport.evaluate((node) => node.scrollTop)
    await app.page.setViewportSize({ width: 1280, height: 760 })
    await production
    await expect(article(app.page)).toContainText("Live 299:")
  } finally {
    await production
  }
})

Then("my draft and reading position survive the continuing stream", async ({ app }) => {
  const stream = streamOf(app)
  if (stream.readingPosition === undefined) throw new Error("reading position was not recorded")
  await expect
    .poll(() => composerText(app.page.getByLabel("Message", { exact: true })))
    .toBe("Keep this draft while output arrives")
  await expect.poll(() => scrollContainer(app.page).evaluate((node) => node.scrollTop)).toBe(stream.readingPosition)
  await expect(article(app.page)).toHaveAttribute("aria-busy", "true")
  await app.pushEvents([eventPush(stream, { type: "turn_completed" })])
  await expect(article(app.page)).toHaveAttribute("aria-busy", "false")
  await expect(article(app.page)).toContainText("Live 299:")
  await expect.poll(() => scrollContainer(app.page).evaluate((node) => node.scrollTop)).toBe(stream.readingPosition)
})
