const FENCE = /^ {0,3}(`{3,}|~{3,})/
const CLOSING_FENCE = /^ *(`{3,}|~{3,})[ \t]*$/
const INTERACTIVE_FENCE = /^ {0,3}(`{3,}|~{3,})ui[ \t]*$/

export const replaceInteractiveBlocks = (markdown: string, replacement: ReadonlyArray<string>) => {
  if (!markdown.includes("ui")) return markdown
  let fence: { readonly marker: string; readonly hidden: boolean } | null = null
  const lines: Array<string> = []
  for (const line of markdown.split("\n")) {
    if (fence !== null) {
      const closing = CLOSING_FENCE.exec(line)?.[1]
      if (!fence.hidden) lines.push(line)
      if (closing !== undefined && closing[0] === fence.marker[0] && closing.length >= fence.marker.length) fence = null
      continue
    }
    const marker = FENCE.exec(line)?.[1]
    const hidden = INTERACTIVE_FENCE.test(line)
    if (marker !== undefined) fence = { marker, hidden }
    lines.push(...(hidden ? replacement : [line]))
  }
  return lines.join("\n")
}
