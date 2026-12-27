import { randomUUID } from "node:crypto"
import { cpSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, type Page } from "@playwright/test"
import { projectRoot } from "../support/app.ts"
import { Given, Then, When } from "../support/fixtures.ts"
import { rpc } from "../support/rpc.ts"

const player = (page: Page, name: string) => page.getByRole("group", { name, exact: true })
const mediaOf = (page: Page, name: string) => page.locator(`[data-media][aria-label="${name}"] :is(video, audio)`)

When("I raise the {string} slider by {int} in the reply", async ({ app }, name: string, steps: number) => {
  const slider = app.page.getByRole("region", { name: "Interactive reply" }).getByRole("slider", { name })
  await expect(slider).toBeVisible()
  const before = Number(await slider.inputValue())
  await slider.focus()
  for (let step = 0; step < steps; step++) await app.page.keyboard.press("ArrowRight")
  await expect(slider).toHaveValue(String(before + steps))
})

Then("the reply shows {string}", async ({ app }, text: string) => {
  await expect(app.page.getByRole("region", { name: "Interactive reply" }).getByText(text)).toBeVisible()
})

Given("interactive replies are on", async ({ app }) => {
  await rpc(app.page, "settings.set", { experimental: { messageUi: true } })
  await app.reload()
})

Then("the reply shows the code {string} and nothing interactive", async ({ app }, code: string) => {
  await expect(app.page.getByText("Done.", { exact: true })).toBeVisible()
  await expect(app.page.locator("pre").getByText(code)).toBeVisible()
  await expect(app.page.getByRole("region", { name: "Interactive reply" })).toHaveCount(0)
})

Given("my repository has the example takes", ({ app, repo }) => {
  cpSync(join(projectRoot, "packages/message-ui/examples/media"), join(repo, "media"), { recursive: true })
  const outside = join(app.userData, "outside.mp4")
  writeFileSync(outside, "secret")
  symlinkSync(outside, join(repo, "media/outside.mp4"))
})

When("I play {string} and seek to {int} seconds", async ({ app }, name: string, seconds: number) => {
  const media = mediaOf(app.page, name)
  await expect(media).toHaveJSProperty("paused", true)
  await player(app.page, name).getByRole("button", { name: "Play", exact: true }).last().click()
  await expect.poll(() => media.evaluate((element: HTMLMediaElement) => element.currentTime)).toBeGreaterThan(0)
  await media.evaluate((element: HTMLMediaElement, to) => {
    element.pause()
    element.currentTime = to
  }, seconds)
  await expect
    .poll(() => media.evaluate((element: HTMLMediaElement) => (element.seeking ? 0 : element.currentTime)))
    .toBeGreaterThanOrEqual(seconds)
  await media.evaluate((element: HTMLMediaElement) => element.play())
})

When("I show the next slide", async ({ app }) => {
  await app.page.getByRole("region", { name: "Interactive reply" }).getByRole("button", { name: "Next" }).click()
})

Then("{string} is paused", async ({ app }, name: string) => {
  await expect(mediaOf(app.page, name)).toHaveJSProperty("paused", true)
})

Then("{string} is still past {int} seconds", async ({ app }, name: string, seconds: number) => {
  await expect(app.page.getByText("Which one do you want?")).toBeVisible()
  expect(
    await mediaOf(app.page, name).evaluate((element: HTMLMediaElement) => element.currentTime),
  ).toBeGreaterThanOrEqual(seconds)
})

When("I press {string} in the reply", async ({ app }, name: string) => {
  await app.page.getByRole("region", { name: "Interactive reply" }).getByRole("button", { name }).click()
})

Then("nothing covers the button that sends the reply", async ({ app }) => {
  const send = app.page.getByRole("region", { name: "Interactive reply" }).getByRole("button", { name: "Send" })
  await expect
    .poll(() =>
      send.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }),
    )
    .toBe(true)
})

Given(
  "{string} already holds the example reply {string} in a window {int} pixels tall",
  async ({ app, seed, threadIds }, title: string, example: string, height: number) => {
    const text = readFileSync(join(projectRoot, `packages/message-ui/examples/${example}.md`), "utf8")
    const at = "2026-12-01T09:00:00.000Z"
    const message = {
      threadId: threadIds.get(title) ?? "",
      createdAt: at,
      completedAt: at,
      usage: null,
      forkPoint: null,
    }
    seed.message({ ...message, id: randomUUID(), role: "user", parts: [{ type: "text", text: "Show me the takes" }] })
    seed.message({ ...message, id: randomUUID(), role: "assistant", parts: [{ type: "text", text }] })
    await app.setWindow({ width: 1280, height, zoom: 1 })
    await app.page.setViewportSize({ width: 1280, height })
    await app.reload()
  },
)
