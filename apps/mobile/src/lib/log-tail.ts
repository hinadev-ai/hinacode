// oxlint-disable-next-line no-control-regex -- matches the CSI and OSC sequences a setup script prints for colors and titles
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const SCAN_CHARS = 65_536

export const logTail = (log: string, maxLines: number, maxChars: number) => {
  const lines = log
    .slice(-SCAN_CHARS)
    .replace(ANSI, "")
    .split("\n")
    .map((line) => line.replace(/\r+$/, "").split("\r").at(-1) ?? "")
  while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop()
  const tail = lines.slice(-maxLines).join("\n")
  return tail.length > maxChars ? tail.slice(-maxChars) : tail
}
