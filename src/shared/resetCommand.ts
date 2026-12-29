import type { AgentCommand } from "./agent.ts"

export const resetCommand = (description: string): AgentCommand => ({
  trigger: "/",
  name: "reset",
  description,
  argumentHint: "",
  builtin: true,
})

export const isResetCommand = (text: string) => /^\/reset(?:\s|$)/.test(text.trim())

export const withResetCommand = (commands: ReadonlyArray<AgentCommand>, description: string) => [
  resetCommand(description),
  ...commands.filter(({ trigger, name }) => trigger !== "/" || name !== "reset"),
]
