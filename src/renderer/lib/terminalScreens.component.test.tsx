import { expect, test } from "vitest"
import "../index.css"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { TerminalSession } from "../../shared/domain.ts"
import { terminalColors } from "./terminalColors.ts"
import { attachTerminal, attachTerminalOutput, showTerminal, writeTerminal } from "./terminalScreens.ts"

const osc52 = (text: string) => `\x1b]52;c;${btoa(text)}\x07`

const session: TerminalSession = {
  id: "terminal-1",
  threadId: "thread-1",
  cwd: "/home/studio/web",
  cols: 80,
  rows: 24,
  status: "running",
  exitCode: null,
  title: null,
  command: null,
  lastExitCode: null,
}

const history = `ssh studio\r\n${osc52("copied before the drawer opened")}history line\r\n`

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "terminal.attach") return { result: { session, offset: 0, data: history } }
    if (method === "terminal.resize" || method === "terminal.write") return { result: undefined }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const copied: Array<string> = []
Object.defineProperty(navigator, "clipboard", {
  value: {
    writeText: async (text: string) => {
      copied.push(text)
    },
  },
})

test("a program on a remote pty copies to this machine's clipboard with OSC 52, and replayed output does not", async () => {
  await attachTerminalOutput(session.id)
  const container = document.createElement("div")
  container.style.cssText = "width: 640px; height: 320px; display: flex"
  document.body.append(container)
  attachTerminal(session.id, container)
  await expect.poll(() => container.textContent).toContain("history line")
  expect(copied).toEqual([])

  writeTerminal(session.id, osc52("copied in vim over ssh"), history.length)

  await expect.poll(() => copied).toEqual(["copied in vim over ssh"])
})

test("keeps protocol effects like OSC 52 active while hidden with rendering paused", async () => {
  const pausedSession: TerminalSession = { ...session, id: "terminal-paused" }
  const container = document.createElement("div")
  container.style.cssText = "width: 640px; height: 320px; display: flex"
  document.body.append(container)
  const detach = attachTerminal(pausedSession.id, container)
  writeTerminal(pausedSession.id, "visible-before\r\n")
  await expect.poll(() => container.textContent).toContain("visible-before")

  showTerminal(pausedSession.id, false)
  copied.length = 0
  writeTerminal(pausedSession.id, `${osc52("copied while hidden")}hidden-output\r\n`)
  await expect.poll(() => copied).toEqual(["copied while hidden"])

  showTerminal(pausedSession.id, true)
  await expect.poll(() => container.textContent).toContain("hidden-output")
  detach()
  container.remove()
})

test("paints ANSI colors from the app theme, and repaints them when the theme changes", async () => {
  const container = document.createElement("div")
  container.style.cssText = "width: 640px; height: 320px; display: flex"
  document.body.append(container)
  const detach = attachTerminal("terminal-colors", container)
  writeTerminal("terminal-colors", "\x1b[36mcyan path\x1b[0m \x1b[2mfaint\x1b[0m\r\n")
  const painted = () => {
    const cell = [...container.querySelectorAll("span")].find((span) => span.textContent.includes("cyan path"))
    return cell && getComputedStyle(cell).color
  }
  const cyan = () => {
    const value = terminalColors().palette[6]!
    return `rgb(${value >> 16}, ${(value >> 8) & 255}, ${value & 255})`
  }
  const light = cyan()
  await expect.poll(painted).toBe(light)
  const faint = [...container.querySelectorAll("span")].find((span) => span.textContent.includes("faint"))
  expect(faint && getComputedStyle(faint).opacity).toBe("1")
  const muted = document.createElement("span")
  muted.className = "text-muted-foreground"
  container.append(muted)
  expect(faint && getComputedStyle(faint).color).toBe(getComputedStyle(muted).color)

  document.documentElement.classList.add("dark")
  expect(cyan()).not.toBe(light)
  await expect.poll(painted).toBe(cyan())

  document.documentElement.classList.remove("dark")
  detach()
  container.remove()
})
