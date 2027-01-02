import { wcagContrast } from "culori"
import { describe, expect, test } from "vitest"
import "../index.css"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { TerminalSession } from "../../shared/domain.ts"
import { terminalColors } from "./terminalColors.ts"
import type { ThemeId } from "../../shared/domain.ts"
import { applyAppearance } from "./appearance.ts"
import { readableCell } from "./terminalCells.ts"
import { attachTerminal, attachTerminalOutput, showTerminal, writeTerminal } from "./terminalScreens.ts"

const osc52 = (text: string) => `\x1b]52;c;${btoa(text)}\x07`

const rgb = (value: number) => `rgb(${value >> 16}, ${(value >> 8) & 255}, ${value & 255})`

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
  const cyan = () => rgb(terminalColors().palette[6]!)
  const light = cyan()
  await expect.poll(painted).toBe(light)
  const faint = [...container.querySelectorAll("span")].find((span) => span.textContent.includes("faint"))
  expect(faint && getComputedStyle(faint).opacity).toBe("1")
  expect(faint && getComputedStyle(faint).color).toBe(rgb(terminalColors().muted))

  document.documentElement.classList.add("dark")
  expect(cyan()).not.toBe(light)
  await expect.poll(painted).toBe(cyan())

  document.documentElement.classList.remove("dark")
  detach()
  container.remove()
})

const REVERSE = 0x20
const DIM = 0x02

const colorsFor = (theme: ThemeId, contrast = 0) => {
  applyAppearance({ theme, fontSize: 16, uiFont: null, monoFont: null, contrast })
  const colors = terminalColors()
  applyAppearance({ theme: "light", fontSize: 16, uiFont: null, monoFont: null, contrast: 0 })
  return colors
}

const cellOf = (cell: { char?: number; flags?: number; fgRgb?: number | undefined; bgRgb?: number | undefined }) =>
  ({ char: 65, fg: 256, bg: 256, flags: 0, width: 1, ...cell }) as Parameters<typeof readableCell>[0]

describe.each(["light", "default", "hina-light", "hina-dark"] as const)("the %s terminal palette", (theme) => {
  test.each([-100, 0, 100])("keeps every text and label pair readable at contrast %i", (contrast) => {
    const colors = colorsFor(theme, contrast)
    const options = [undefined, ...colors.palette]
    const failing = options.flatMap((bgRgb) =>
      options.flatMap((fgRgb) =>
        [0, REVERSE, DIM, REVERSE | DIM].flatMap((flags) => {
          const cell = readableCell(cellOf({ flags, fgRgb, bgRgb }), colors)
          const ratio = wcagContrast(
            rgb(cell.fgRgb ?? colors.foreground).replaceAll(" ", ""),
            rgb(cell.bgRgb ?? colors.background).replaceAll(" ", ""),
          )
          return ratio >= 4.5 ? [] : [`${fgRgb} on ${bgRgb} flags ${flags}: ${ratio.toFixed(2)}`]
        }),
      ),
    )
    expect(failing).toStrictEqual([])
  })
})

test("leaves colors a program chose alone", () => {
  const colors = colorsFor("hina-dark")
  const black = colors.palette[0]
  const ownPage = { foreground: 0x000000, background: 0xffffff }
  expect(readableCell(cellOf({ fgRgb: black }), colors, ownPage).fgRgb).toBe(black)
  expect(readableCell(cellOf({ flags: DIM, fgRgb: 0xff00ff }), colors)).toEqual(cellOf({ fgRgb: 0xff00ff }))
  expect(readableCell(cellOf({ flags: DIM, fgRgb: 0xffffff, bgRgb: 0x0a0b0c }), colors).flags).toBe(0)
  const block = cellOf({ char: 0x2580, fgRgb: colors.palette[1], bgRgb: black })
  expect(readableCell(block, colors)).toBe(block)
})

test("paints a readable label in the terminal", async () => {
  const container = document.createElement("div")
  container.style.cssText = "width: 640px; height: 320px; display: flex"
  document.body.append(container)
  const detach = attachTerminal("terminal-labels", container)
  writeTerminal("terminal-labels", "\x1b[30;42m PASS \x1b[0m \x1b[37;40m NOTE \x1b[0m\r\n")
  const ratio = (text: string) => {
    const label = [...container.querySelectorAll("span")].find((span) => span.textContent.includes(text))
    if (!label) return 0
    const { color, backgroundColor } = getComputedStyle(label)
    return wcagContrast(color, backgroundColor)
  }
  await expect.poll(() => ratio("PASS")).toBeGreaterThanOrEqual(4.5)
  expect(ratio("NOTE")).toBeGreaterThanOrEqual(4.5)
  detach()
  container.remove()
})

test("repaints plain black when a program sets and resets the page color", async () => {
  const container = document.createElement("div")
  container.style.cssText = "width: 640px; height: 320px; display: flex"
  document.body.append(container)
  document.documentElement.classList.add("dark")
  const detach = attachTerminal("terminal-own-page", container)
  writeTerminal("terminal-own-page", "\x1b[30mplain\x1b[0m\r\n")
  const plain = () => {
    const span = [...container.querySelectorAll("span")].find(({ textContent }) => textContent.includes("plain"))
    return span && getComputedStyle(span).color
  }
  const lifted = rgb(terminalColors().foreground)
  await expect.poll(plain).toBe(lifted)
  writeTerminal("terminal-own-page", "\x1b]10;#000000\x07\x1b]11;#ffffff\x07")
  await expect.poll(plain).toBe(rgb(terminalColors().palette[0]!))
  writeTerminal("terminal-own-page", "\x1b]110\x07\x1b]111\x07")
  await expect.poll(plain).toBe(lifted)
  const themeForeground = terminalColors().foreground.toString(16).padStart(6, "0")
  writeTerminal("terminal-own-page", `\x1b]10;#${themeForeground}\x07`)
  await expect.poll(plain).toBe(rgb(terminalColors().palette[0]!))
  document.documentElement.classList.remove("dark")
  detach()
  container.remove()
})
