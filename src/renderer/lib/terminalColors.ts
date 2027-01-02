import type { WTerm } from "@wterm/dom"

export type TerminalColors = Parameters<WTerm["setThemeColors"]>[0] & { readonly muted: number }

const ANSI_COLORS = Array.from({ length: 16 }, (_, index) => `--term-color-${index}`)

export const terminalColors = (): TerminalColors => {
  const probe = document.createElement("div")
  probe.className = "ansi-output"
  probe.hidden = true
  document.body.append(probe)
  const context = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!
  const resolve = (variable: string) => {
    probe.style.color = `var(${variable})`
    context.fillStyle = getComputedStyle(probe).color
    context.fillRect(0, 0, 1, 1)
    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
    return (red! << 16) | (green! << 8) | blue!
  }
  const foreground = resolve("--foreground")
  const colors = {
    foreground,
    background: resolve("--background"),
    cursor: foreground,
    muted: resolve("--muted-foreground"),
    palette: ANSI_COLORS.map(resolve),
  }
  probe.remove()
  return colors
}
