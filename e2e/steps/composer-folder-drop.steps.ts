import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect } from "@playwright/test"
import { Given, Then, When } from "../support/fixtures.ts"
import type { HinacodeApp } from "../support/app.ts"
import { composerText } from "../support/ui.ts"

const message = (app: HinacodeApp) => app.page.getByRole("combobox", { name: "Message", exact: true })
const dropped = (app: HinacodeApp) => join(app.userData, "dropped")
const folderPath = (app: HinacodeApp) => join(dropped(app), "my app's 資料")

Given(
  "a folder {string} and a file {string} on this computer",
  async ({ todoApp: app }, folder: string, file: string) => {
    mkdirSync(join(dropped(app), folder), { recursive: true })
    writeFileSync(join(dropped(app), folder, "inside.txt"), "inside")
    writeFileSync(join(dropped(app), file), "notes")
  },
)

When("I drop the folder and the file on the message", async ({ todoApp: app }) => {
  const box = await message(app).boundingBox()
  if (box === null) throw new Error("the message field is not on screen")
  const cdp = await app.page.context().newCDPSession(app.page)
  const at = {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
    data: { items: [], files: [folderPath(app), join(dropped(app), "notes.txt")], dragOperationsMask: 1 },
  }
  await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", ...at })
  await cdp.send("Input.dispatchDragEvent", { type: "dragOver", ...at })
  await expect(app.page.getByText("Drop files to attach, or folders to add their paths")).toBeVisible()
  await cdp.send("Input.dispatchDragEvent", { type: "drop", ...at })
  await cdp.detach()
})

Then("the message holds the folder's path", async ({ todoApp: app }) => {
  await expect.poll(() => composerText(message(app))).toContain(`\`${folderPath(app)}\``)
})

Then("only the file {string} is attached", async ({ todoApp: app }, file: string) => {
  const attachments = app.page.getByRole("list", { name: "Attachments to send" }).getByRole("listitem")
  await expect(attachments).toHaveCount(1)
  await expect(attachments.getByRole("button", { name: `Remove ${file}` })).toBeVisible()
})

Then("my message shows the folder's path", async ({ todoApp: app }) => {
  await expect(app.page.getByRole("article", { name: "You", exact: true })).toContainText(folderPath(app))
})
