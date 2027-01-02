import { expect } from "@playwright/test"
import { Given, Then, When } from "../support/fixtures.ts"
import type { HinacodeApp } from "../support/app.ts"
import { rpc } from "../support/rpc.ts"

const limitMessage = "You've hit your limit"
const originalPrompt = "Check my usage limit"
const callout = (app: HinacodeApp, message = limitMessage) => app.page.getByRole("status").filter({ hasText: message })

const copy = {
  navigation: "Projects, folders and threads",
  limited: "Limited",
  message: "Message",
  send: "Send",
  stop: "Stop",
  resume: "Resume at reset",
  cancelResume: "Cancel automatic resume",
}

const onlyThread = async (app: HinacodeApp) => {
  const threads = await rpc(app.page, "threads.list", undefined)
  expect(threads).toHaveLength(1)
  const thread = threads[0]
  if (!thread) throw new Error("Usage-limit thread is missing")
  return thread
}

const openThread = async (app: HinacodeApp) => {
  const thread = await onlyThread(app)
  await app.page
    .getByRole("navigation", { name: copy.navigation })
    .getByRole("link")
    .filter({ hasText: thread.title })
    .click()
}

const createThread = async (app: HinacodeApp, repo: string) => {
  await rpc(app.page, "clientSettings.set", {
    locale: "en",
    appearance: { theme: "default", fontSize: 16, uiFont: null, monoFont: null, contrast: 0 },
  })
  const project = await rpc(app.page, "projects.create", { name: "Usage limits", rootPath: repo, setupScript: null })
  const thread = await rpc(app.page, "threads.create", { projectId: project.id })
  await rpc(app.page, "threads.update", {
    id: thread.id,
    provider: "claude",
    model: "claude-sonnet-5-5",
    title: "Usage limit",
  })
  await app.reload()
  await openThread(app)
}

Given("an isolated usage-limit thread", async ({ usageLimitApp: app, repo }) => {
  await createThread(app, repo)
})

const sendMessage = async (app: HinacodeApp, message: string) => {
  await app.page.getByLabel(copy.message, { exact: true }).fill(message)
  await app.page.getByRole("button", { name: copy.send, exact: true }).click()
}

When("I send a message to the usage-limit thread", async ({ usageLimitApp: app }) => {
  await sendMessage(app, originalPrompt)
})

Then("the usage-limit thread is visibly limited and ready to send again", async ({ usageLimitApp: app }) => {
  const thread = await onlyThread(app)
  await expect(
    app.page.getByRole("navigation", { name: copy.navigation }).getByRole("link").filter({ hasText: thread.title }),
  ).toContainText(copy.limited)
  await expect(callout(app).getByText(/^You've hit your limit · resets /)).toBeVisible()
  await expect(callout(app).getByRole("button", { name: copy.resume, exact: true })).toBeVisible()
  await expect(app.page.getByRole("button", { name: copy.stop, exact: true })).toBeHidden()
  await app.page.getByLabel(copy.message, { exact: true }).fill("Retry the task")
  await expect(app.page.getByRole("button", { name: copy.send, exact: true })).toBeEnabled()
})

Then("the usage-limit thread remains limited after turn cleanup", async ({ usageLimitApp: app }) => {
  const thread = await onlyThread(app)
  await expect
    .poll(async () => {
      const transcript = await rpc(app.page, "threads.transcript", { threadId: thread.id })
      return transcript.messages.at(-1)?.completedAt
    })
    .toEqual(expect.any(String))
  await expect.poll(async () => (await onlyThread(app)).status).toBe("limited")
  expect((await onlyThread(app)).providerSessionId).not.toBeNull()
  await app.reload()
  await expect.poll(async () => (await onlyThread(app)).status).toBe("limited")
  await openThread(app)
  await expect(callout(app).getByText(/^You've hit your limit · resets /)).toBeVisible()
  expect((await onlyThread(app)).usageLimit).toMatchObject({
    kind: "usage",
    message: expect.stringMatching(/^You've hit your limit · resets /),
    reset: { at: expect.any(String), autoResume: false },
  })
})

When("I restart the usage-limit app", async ({ usageLimitApp: app }) => {
  await app.restart()
  expect((await onlyThread(app)).status).toBe("limited")
  await openThread(app)
})

When("I retry the usage-limit thread", async ({ usageLimitApp: app }) => {
  await sendMessage(app, "Retry the task")
})

const expectCompleted = async (app: HinacodeApp) => {
  await expect(app.page.getByText("The retry completed successfully.", { exact: true })).toBeVisible()
  await expect.poll(async () => (await onlyThread(app)).status).toBe("idle")
  const thread = await onlyThread(app)
  await expect(
    app.page.getByRole("navigation", { name: copy.navigation }).getByRole("link").filter({ hasText: thread.title }),
  ).not.toContainText(copy.limited)
  await expect(app.page.getByRole("button", { name: copy.stop, exact: true })).toBeHidden()
  await expect(callout(app)).toBeHidden()
  expect((await onlyThread(app)).usageLimit).toBeNull()
}

Then("the usage-limit thread completes successfully and becomes idle", async ({ usageLimitApp: app }) => {
  await expectCompleted(app)
})

const scheduleResume = async (app: HinacodeApp) => {
  await callout(app).getByRole("button", { name: copy.resume, exact: true }).click()
  await expect(callout(app).getByRole("button", { name: copy.cancelResume, exact: true })).toBeVisible()
  await expect
    .poll(async () => (await onlyThread(app)).usageLimit)
    .toMatchObject({
      kind: "usage",
      reset: { autoResume: true },
    })
}

Given("an isolated usage-limit thread with a near reset", async ({ automaticResumeApp: app, repo }) => {
  await createThread(app, repo)
})

When("I send a message to the near-reset thread", async ({ automaticResumeApp: app }) => {
  await sendMessage(app, originalPrompt)
})

When("I schedule the near-reset thread to resume at reset", async ({ automaticResumeApp: app }) => {
  await scheduleResume(app)
})

When("I restart the near-reset app with its schedule intact", async ({ automaticResumeApp: app }) => {
  const thread = await onlyThread(app)
  expect(thread.usageLimit).toMatchObject({ kind: "usage", reset: { autoResume: true } })
  const { messages } = await rpc(app.page, "threads.transcript", { threadId: thread.id })
  expect(messages.filter((message) => message.role === "user")).toHaveLength(1)
  await app.restart()
  await openThread(app)
})

Then("the near-reset thread automatically completes with the original prompt", async ({ automaticResumeApp: app }) => {
  await expectCompleted(app)
  const thread = await onlyThread(app)
  await expect
    .poll(async () => {
      const { messages } = await rpc(app.page, "threads.transcript", { threadId: thread.id })
      return messages
        .filter((message) => message.role === "user")
        .map((message) => message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"))
    })
    .toEqual([originalPrompt, originalPrompt])
})

When("I schedule the usage-limit thread to resume at reset", async ({ usageLimitApp: app }) => {
  await scheduleResume(app)
})

When("I cancel automatic resume for the usage-limit thread", async ({ usageLimitApp: app }) => {
  await callout(app).getByRole("button", { name: copy.cancelResume, exact: true }).click()
  await expect(callout(app).getByRole("button", { name: copy.resume, exact: true })).toBeVisible()
  await expect
    .poll(async () => (await onlyThread(app)).usageLimit)
    .toMatchObject({
      kind: "usage",
      reset: { autoResume: false },
    })
})

Then("the usage-limit thread has no automatic resume scheduled", async ({ usageLimitApp: app }) => {
  expect((await onlyThread(app)).usageLimit).toMatchObject({ kind: "usage", reset: { autoResume: false } })
  await expect(callout(app).getByRole("button", { name: copy.resume, exact: true })).toBeVisible()
  await expect(callout(app).getByRole("button", { name: copy.cancelResume, exact: true })).toBeHidden()
  const thread = await onlyThread(app)
  const { messages } = await rpc(app.page, "threads.transcript", { threadId: thread.id })
  expect(messages.filter((message) => message.role === "user")).toHaveLength(1)
})
