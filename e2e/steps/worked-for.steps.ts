import { expect, type Page } from "@playwright/test"
import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import type { Message, MessagePart } from "../../src/shared/domain.ts"
import type { HinacodeApp } from "../support/app.ts"
import { Given, Then, When } from "../support/fixtures.ts"
import { rpc } from "../support/rpc.ts"

const responses = new WeakMap<HinacodeApp, Message>()
const finishedAnswer = "The finished answer stays visible."
const progress = "Checking the repository."
const responseArticle = (page: Page) => page.locator("article[aria-busy]")
const workRow = (page: Page) => responseArticle(page).locator('[data-slot="worked-for"]')
const activityRow = (page: Page) => responseArticle(page).locator('[data-slot="activity-group"]').first()

Given(
  "the thread {string} has a {word} response that took {int} seconds",
  async ({ app, threadIds }, title: string, state: string, seconds: number) => {
    if (state !== "finished" && state !== "running" && state !== "text-only") {
      throw new Error(`Unknown response state ${state}`)
    }
    const threadId = threadIds.get(title)
    if (!threadId) throw new Error(`Thread ${title} was not seeded`)
    const createdAt = "2026-10-12T00:00:00.000Z"
    const completedAt = new Date(Date.parse(createdAt) + seconds * 1000).toISOString()
    const command: Extract<MessagePart, { type: "tool_call" }> = {
      type: "tool_call",
      callId: "timed-command",
      name: "Bash",
      input: { command: "pwd" },
      output: state === "running" ? undefined : "/tmp/worked",
      status: state === "running" ? "running" : "done",
      startedAt: createdAt,
    }
    const work: ReadonlyArray<MessagePart> = [
      { type: "text", text: progress },
      { type: "reasoning", text: "Inspect the working directory first." },
      command,
    ]
    const parts: ReadonlyArray<MessagePart> =
      state === "text-only"
        ? [{ type: "text", text: finishedAnswer }]
        : state === "running"
          ? work
          : [...work, { type: "text", text: finishedAnswer }]
    const response: Message = {
      id: randomUUID(),
      threadId,
      role: "assistant",
      parts,
      createdAt,
      completedAt: state === "running" ? null : completedAt,
      usage: null,
      forkPoint: null,
    }
    responses.set(app, response)
    await seedResponse(app, response)
  },
)

async function seedResponse(app: HinacodeApp, response: Message) {
  const db = new DatabaseSync(app.dbPath)
  try {
    db.prepare(
      "INSERT INTO message(id, thread_id, role, parts, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(
      response.id,
      response.threadId,
      response.role,
      JSON.stringify(response.parts),
      response.createdAt,
      response.completedAt,
    )
    if (response.completedAt === null)
      db.prepare("UPDATE thread SET status = 'running' WHERE id = ?").run(response.threadId)
  } finally {
    db.close()
  }
  await app.reload()
}

Then("the worked-for row shows {string} with its activity hidden", async ({ app }, duration: string) => {
  const toggle = responseArticle(app.page).getByRole("button", { name: `Worked for ${duration}`, exact: true })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(responseArticle(app.page).getByText(progress, { exact: true })).toHaveCount(0)
  await expect(responseArticle(app.page).getByRole("button", { name: /pwd/ })).toHaveCount(0)
})

When("I toggle the worked-for row with {string}", async ({ app }, key: string) => {
  await workRow(app.page).focus()
  await app.page.keyboard.press(key)
})

Then("the finished answer stays visible", async ({ app }) => {
  await expect(responseArticle(app.page).getByText(finishedAnswer, { exact: true })).toBeVisible()
})

Then("the response has no worked-for row", async ({ app }) => {
  await expect(workRow(app.page)).toHaveCount(0)
})

Then("the running activity group shows {string} with its details hidden", async ({ app }, label: string) => {
  const toggle = activityRow(app.page)
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(toggle).toContainText(label)
  await expect(responseArticle(app.page).getByRole("button", { name: /pwd/ })).toHaveCount(0)
})

Then("the activity group shows {string} with its details hidden", async ({ app }, label: string) => {
  const toggle = responseArticle(app.page).getByRole("button", { name: label, exact: true })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(responseArticle(app.page).getByRole("button", { name: /pwd/ })).toHaveCount(0)
})

When("I toggle the activity group with {string}", async ({ app }, key: string) => {
  await activityRow(app.page).focus()
  await app.page.keyboard.press(key)
})

Then("the progress reply stays visible", async ({ app }) => {
  await expect(responseArticle(app.page).getByText(progress, { exact: true })).toBeVisible()
})

Then("the progress reply and finished answer stay visible", async ({ app }) => {
  await expect(responseArticle(app.page).getByText(progress, { exact: true })).toBeVisible()
  await expect(responseArticle(app.page).getByText(finishedAnswer, { exact: true })).toBeVisible()
})

Then("the timed command row is visible", async ({ app }) => {
  await expect(responseArticle(app.page).getByRole("button", { name: /pwd/ })).toBeVisible()
})

When("I inspect the timed command", async ({ app }) => {
  await responseArticle(app.page).getByRole("button", { name: /pwd/ }).click()
})

Then("the timed command output is visible", async ({ app }) => {
  await expect(responseArticle(app.page).getByText("/tmp/worked", { exact: true })).toBeVisible()
})

When("the timed response completes", async ({ app }) => {
  const response = responses.get(app)
  if (!response) throw new Error("No timed response was seeded")
  const finishedParts: ReadonlyArray<MessagePart> = [
    ...response.parts.map((part) =>
      part.type === "tool_call" ? { ...part, status: "done" as const, output: "/tmp/worked" } : part,
    ),
    { type: "text", text: finishedAnswer },
  ]
  const completed: Message = { ...response, parts: finishedParts, completedAt: "2026-10-12T00:08:05.000Z" }
  const { seq } = await rpc(app.page, "threads.transcript", { threadId: response.threadId })
  await app.pushEvents([{ type: "message.updated", message: completed, seq: seq + 1 }])
})
