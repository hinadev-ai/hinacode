import type { Page } from "@playwright/test"
import { randomBytes, randomUUID } from "node:crypto"
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  addProject,
  composer,
  endClerkSession,
  openFile,
  openMachineResources,
  openProject,
  openSignedIn,
  sendMessage,
  sidebar,
  signIn,
  startThread,
  stubClerk,
} from "./support/app.ts"
import { approveDevice, repoRoot } from "./support/stack.ts"
import { expect, test, type WebStack } from "./support/fixtures.ts"

const browserCredential = (page: Page) =>
  page.evaluate(
    () => (JSON.parse(localStorage.getItem("hinacode.relayAccount") ?? "{}") as { credential: string }).credential,
  )

const ONE_PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="

test("signing in with Clerk on the gate loads the app with the relay's machines", async ({ page, web }) => {
  await page.goto(web.appUrl)
  await signIn(page, web)
  const resources = await openMachineResources(page)
  await expect(resources.getByText(web.machine.name, { exact: true })).toBeVisible()
  expect(web.relay.deviceName(await browserCredential(page))).toBe("HinaCode in a browser")
})

test("logging out ends this browser's sign-in on the relay and with Clerk", async ({ page, web }) => {
  await openSignedIn(page, web)
  const credential = await browserCredential(page)
  await page.getByRole("button", { name: "Account Web E2E", exact: true }).click()
  await expect(page.getByRole("menu").getByText("Web E2E", { exact: true })).toBeVisible()
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign out", exact: true }).click()
  await expect(page.getByRole("button", { name: "Continue with GitHub", exact: true })).toBeVisible()
  expect(web.relay.deviceName(credential)).toBeUndefined()
})

test("a browser the relay signed out signs in again while its Clerk session lasts", async ({ page, web }) => {
  await openSignedIn(page, web)
  const credential = await browserCredential(page)
  web.relay.signOutEveryDevice()
  await page.reload()
  await expect(sidebar(page)).toBeVisible()
  const renewed = await browserCredential(page)
  expect(renewed).not.toBe(credential)
  expect(web.relay.deviceName(renewed)).toBe("HinaCode in a browser")
})

test("a browser signed out of the relay and Clerk goes back to sign in", async ({ page, web }) => {
  await openSignedIn(page, web)
  web.relay.signOutEveryDevice()
  await endClerkSession(page)
  await page.reload()
  await expect(page.getByRole("alert")).toHaveText("This browser was signed out. Sign in again.")
  await page.reload()
  await expect(page.getByRole("button", { name: "Continue with GitHub", exact: true })).toBeVisible()
  await expect(page.getByRole("alert")).toHaveCount(0)
})

test("a new tab signs in again on the relay this browser's account lives on", async ({ page, web }) => {
  await openSignedIn(page, web)
  web.relay.signOutEveryDevice()
  const tab = await page.context().newPage()
  await stubClerk(tab)
  await tab.goto(web.appUrl)
  await tab.getByRole("button", { name: "Continue with GitHub", exact: true }).click()
  await expect(sidebar(tab)).toBeVisible()
  expect(web.relay.deviceName(await browserCredential(tab))).toBe("HinaCode in a browser")
})

test("signing in from a pull request window's link returns to that window", async ({ page, web }) => {
  const entry = "/thread/t1/pull-request?url=https%3A%2F%2Fgithub.com%2Fo%2Fr%2Fpull%2F1"
  await page.goto(`${web.appUrl}?${new URLSearchParams({ entry })}`)
  await signIn(page, web)
  await expect(page.getByRole("heading", { name: "Sign in to HinaCode", exact: true })).toBeHidden()
  expect(new URL(page.url()).searchParams.get("entry")).toBe(entry)
})

test("a hard reload, which skips the service worker, still loads the app", async ({ page, web }) => {
  await openSignedIn(page, web)
  const devtools = await page.context().newCDPSession(page)
  await devtools.send("Page.reload", { ignoreCache: true })
  await expect(sidebar(page)).toBeVisible()
})

test("the app links a manifest whose icons load", async ({ page, web }) => {
  await openSignedIn(page, web)
  const devtools = await page.context().newCDPSession(page)
  const { errors, manifest } = await devtools.send("Page.getAppManifest", {})
  expect(errors).toEqual([])
  expect(manifest).toMatchObject({ name: "HinaCode", display: "kStandalone" })
  for (const icon of manifest?.icons ?? [])
    expect((await page.request.get(icon.url)).headers()["content-type"], icon.url).toBe("image/png")
})

test("markup injected into the page cannot run script", async ({ page, web }) => {
  await openSignedIn(page, web)
  const ran = await page.evaluate(async () => {
    const host = document.createElement("div")
    host.innerHTML = `<img src="data:," onerror="window.injected = true">`
    const image = host.querySelector("img")!
    const failed = new Promise((resolve) => image.addEventListener("error", resolve))
    document.body.append(host)
    await failed
    host.remove()
    return "injected" in window
  })
  expect(ran).toBe(false)
})

test("an image in the project previews through the service worker", async ({ page, web, repo, uniqueName }) => {
  const project = uniqueName("pics")
  writeFileSync(join(repo, "pixel.png"), Buffer.from(ONE_PIXEL_PNG, "base64"))
  await openSignedIn(page, web)
  await addProject(page, repo, project)
  await startThread(page, web, project)
  const served = page.waitForResponse((response) => new URL(response.url()).pathname.startsWith("/_r/"))
  await openFile(page, "pixel.png")
  const image = page.getByRole("img", { name: "pixel.png", exact: true })
  await expect(image).toHaveJSProperty("naturalWidth", 1)
  expect((await served).headers()["content-security-policy"]).toBe("sandbox allow-scripts")
})

test("a voice sample in a reply plays and seeks, and web media stays blocked", async ({
  page,
  web,
  repo,
  uniqueName,
}) => {
  const project = uniqueName("voices")
  cpSync(join(repoRoot, "packages/message-ui/examples/media"), join(repo, "media"), { recursive: true })
  await openSignedIn(page, web)
  await addProject(page, repo, project)
  await startThread(page, web, project)
  await sendMessage(page, "Show me the voice")
  await expect(page.getByRole("article").last()).toBeVisible()
  await page.evaluate(
    (environment) => window.hinacode.rpc("settings.set", { experimental: { messageUi: true } } as never, environment),
    web.machine.environmentId,
  )
  const db = new DatabaseSync(join(web.machine.userData, "hinacode.sqlite"))
  const thread = db
    .prepare("SELECT t.id FROM thread t JOIN project p ON p.id = t.project_id WHERE p.name = ?")
    .get(project)
  const block =
    '```ui\n<audio label="Warm" src="media/voice-warm.mp3" />\n<video label="Clip" src="https://cdn.example.com/a.mp4" />\n```'
  const at = "2099-01-01T00:00:00.000Z"
  db.prepare(
    "INSERT INTO message(id, thread_id, role, parts, created_at, completed_at) VALUES (?, ?, 'assistant', ?, ?, ?)",
  ).run(randomUUID(), String(thread?.["id"]), JSON.stringify([{ type: "text", text: block }]), at, at)
  db.close()
  await page.reload()
  const sample = page.getByRole("group", { name: "Warm", exact: true })
  await sample.getByRole("button", { name: "Play", exact: true }).click()
  const audio = sample.locator("audio")
  await expect.poll(() => audio.evaluate((element: HTMLAudioElement) => element.currentTime)).toBeGreaterThan(0)
  await audio.evaluate((element: HTMLAudioElement) => {
    element.pause()
    element.currentTime = 7
  })
  await expect
    .poll(() => audio.evaluate((element: HTMLAudioElement) => (element.seeking ? 0 : element.currentTime)))
    .toBeGreaterThanOrEqual(7)
  await expect(page.getByText("opens only in the desktop app")).toBeVisible()
  await expect(page.getByRole("button", { name: "Load", exact: true })).toHaveCount(0)
})

test("an HTML preview stays sandboxed after it navigates", async ({ page, web, repo, uniqueName }) => {
  const project = uniqueName("html")
  const elsewhere = "https://elsewhere.example/"
  await page.route(elsewhere, (route) => route.fulfill({ contentType: "text/html", body: "<p>Elsewhere</p>" }))
  writeFileSync(join(repo, "pixel.png"), Buffer.from(ONE_PIXEL_PNG, "base64"))
  writeFileSync(
    join(repo, "page.html"),
    `<img src="pixel.png" alt="pixel"><button onclick="location.href = '${elsewhere}'">Leave</button>`,
  )
  await openSignedIn(page, web)
  await addProject(page, repo, project)
  await startThread(page, web, project)
  await openFile(page, "page.html")
  const preview = page.frameLocator('iframe[title="page.html"]')
  await expect(preview.getByRole("img", { name: "pixel" })).toHaveJSProperty("naturalWidth", 1)
  expect(await preview.locator("body").evaluate(() => origin)).toBe("null")
  await preview.getByRole("button", { name: "Leave" }).click()
  await expect(preview.getByText("Elsewhere")).toBeVisible()
  expect(await preview.locator("body").evaluate(() => window.open("about:blank") !== null)).toBe(false)
})

test("the app shows when the machine drops and comes back", async ({ page, web }) => {
  await openSignedIn(page, web)
  await web.machine.stop()
  let resources = await openMachineResources(page)
  await expect(resources.getByText(/^(Offline|Connecting)/)).toBeVisible({ timeout: 25_000 })
  await page.keyboard.press("Escape")
  await web.machine.start()
  resources = await openMachineResources(page)
  await expect(resources.getByText(/^(Offline|Connecting)/)).toHaveCount(0, { timeout: 25_000 })
})

test("a message written while the machine is away survives a reload and arrives once from two tabs", async ({
  page,
  web,
  repo,
  uniqueName,
}) => {
  const project = uniqueName("shop")
  await openSignedIn(page, web)
  await addProject(page, repo, project)
  await startThread(page, web, project)
  await sendMessage(page, "First message")
  const transcript = (tab: Page) => tab.getByRole("main")
  await expect(transcript(page).getByText("First message", { exact: true })).toBeVisible()
  const other = await page.context().newPage()
  await other.goto(web.appUrl)
  const openThread = (tab: Page) =>
    sidebar(tab)
      .getByRole("listitem")
      .filter({ has: tab.getByRole("button", { name: `New thread in ${project}`, exact: true }) })
      .locator('a[href^="/thread/"]')
      .click()
  await openThread(other)
  await expect(transcript(other).getByText("First message", { exact: true })).toBeVisible()

  await web.machine.stop()
  const waiting = (tab: Page) => tab.getByRole("list", { name: "Messages waiting to be sent" })
  await sendMessage(page, "Written while away")
  await expect(waiting(page).getByText("Written while away")).toBeVisible({ timeout: 25_000 })
  await expect(waiting(other).getByText("Written while away")).toBeVisible({ timeout: 25_000 })
  await page.reload()

  await web.machine.start()
  await expect(sidebar(page)).toBeVisible({ timeout: 25_000 })
  await openThread(page)
  for (const tab of [page, other]) {
    await expect(waiting(tab)).toHaveCount(0, { timeout: 25_000 })
    await expect(transcript(tab).getByText("Written while away", { exact: true })).toHaveCount(1)
  }
})

const ownMessages = (page: Page) => page.getByRole("article", { name: "You", exact: true })

const storedMessages = (web: WebStack, project: string) => {
  const db = new DatabaseSync(join(web.machine.userData, "hinacode.sqlite"), { readOnly: true })
  const inProject = "FROM thread t JOIN project p ON p.id = t.project_id"
  try {
    const queued = db.prepare(`SELECT t.queue ${inProject} WHERE p.name = ?`).all(project)
    const sent = db
      .prepare(`SELECT m.parts ${inProject} JOIN message m ON m.thread_id = t.id WHERE p.name = ? AND m.role = 'user'`)
      .all(project)
    return [
      ...sent.flatMap(({ parts }) => JSON.parse(String(parts)) as Array<{ text: string }>),
      ...queued.flatMap(({ queue }) => JSON.parse(String(queue)) as Array<{ text: string }>),
    ].map(({ text }) => text)
  } finally {
    db.close()
  }
}

const unsentMessages = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((done, fail) => {
        const opening = indexedDB.open("hinacode.outbox")
        opening.onerror = () => fail(opening.error)
        opening.onsuccess = () => {
          const count = opening.result.transaction("messages").objectStore("messages").count()
          count.onerror = () => fail(count.error)
          count.onsuccess = () => {
            opening.result.close()
            done(count.result)
          }
        }
      }),
  )

test("Enter in a Project sends the message once and empties the box", async ({ page, web, uniqueName }) => {
  await openSignedIn(page, web)
  const project = uniqueName("billing")
  await openProject(page, web, project)
  await composer(page).click()
  await page.keyboard.type("Plan the migration")
  await page.keyboard.press("Enter")
  await expect(composer(page).locator(".cm-line")).toHaveText("")
  await expect(ownMessages(page)).toHaveCount(1)
  await expect.poll(() => unsentMessages(page)).toBe(0)
  expect(storedMessages(web, project)).toEqual(["Plan the migration"])
})

test("text typed after Enter stays when the machine answers late", async ({ page, web, uniqueName }) => {
  const held: Array<() => void> = []
  let holding = false
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1/, (socket) => {
    const server = socket.connectToServer()
    server.onMessage((message) => {
      if (holding) held.push(() => socket.send(message))
      else socket.send(message)
    })
  })
  await openSignedIn(page, web)
  const project = uniqueName("billing")
  await openProject(page, web, project)
  await composer(page).click()
  await page.keyboard.type("Plan the migration")
  holding = true
  await page.keyboard.press("Enter")
  await expect.poll(() => storedMessages(web, project)).toEqual(["Plan the migration"])
  await expect(ownMessages(page)).toHaveCount(0)
  await page.keyboard.type("Then the rollback")
  await expect(composer(page).locator(".cm-line")).toHaveText("Then the rollback")
  holding = false
  for (const release of held) release()
  await expect(ownMessages(page)).toHaveCount(1)
  await expect.poll(() => unsentMessages(page)).toBe(0)
  expect(storedMessages(web, project)).toEqual(["Plan the migration"])
  await expect(composer(page).locator(".cm-line")).toHaveText("Then the rollback")
})

test("a browser the relay does not list joins once its code is entered on the machine, with no question after", async ({
  page,
  stack,
}) => {
  await stack.machine.start()
  await openSignedIn(page, stack)
  await page.getByRole("button", { name: "Account Web E2E", exact: true }).click()
  await page.getByRole("menuitem", { name: "Connected devices", exact: true }).click()
  const prompt = page.getByText(/^Enter [0-9A-Z]{3}-[0-9A-Z]{3} on Web E2E Machine, in Settings, Connections\.$/)
  await expect(prompt).toBeVisible({ timeout: 20_000 })
  const [code] = /[0-9A-Z]{3}-[0-9A-Z]{3}/.exec((await prompt.textContent()) ?? "") ?? []
  approveDevice(stack.machine, code!)

  await expect(prompt).toBeHidden()
  await expect(page.getByText("Did Web E2E Machine accept the code?", { exact: true })).toHaveCount(0)
})

test("a machine renamed in Settings keeps its name after the page reloads", async ({ page, web }) => {
  await openSignedIn(page, web)
  await page.getByRole("button", { name: "Account Web E2E", exact: true }).click()
  await page.getByRole("menuitem", { name: "Connected devices", exact: true }).click()
  await page.getByRole("button", { name: "Rename", exact: true }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue(web.machine.name)
  await dialog.getByLabel("Name", { exact: true }).fill("Studio")
  await Promise.all([page.waitForEvent("load"), dialog.getByRole("button", { name: "Save", exact: true }).click()])
  await expect(page.getByRole("button", { name: "Rename", exact: true })).toBeVisible()
  await page.getByRole("button", { name: "Rename", exact: true }).click()
  await expect(page.getByRole("dialog").getByLabel("Name", { exact: true })).toHaveValue("Studio")
})

test("a file the agent shared downloads whole from the machine that holds it", async ({
  page,
  web,
  repo,
  uniqueName,
}) => {
  const project = uniqueName("files")
  const bytes = randomBytes(3 * 1024 * 1024 + 17)
  const path = join(repo, "handoff.zip")
  writeFileSync(path, bytes)
  await openSignedIn(page, web)
  await addProject(page, repo, project)
  await startThread(page, web, project)
  await sendMessage(page, `/mock-files ${path} | Handoff`)
  const card = page.getByRole("button", { name: "Download Handoff", exact: true })
  await expect(card).toBeVisible()
  rmSync(path)
  const downloading = page.waitForEvent("download")
  await card.click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe("handoff.zip")
  expect(readFileSync(await download.path()).equals(bytes)).toBe(true)
})
