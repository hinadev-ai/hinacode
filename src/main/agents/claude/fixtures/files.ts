import { SHARE_FILE_TOOL } from "../../../../shared/agent.ts"
import type { MockStep } from "../play.ts"
import { say } from "./transcript.ts"

const fileIn = (line: string) => {
  const [path = "", name = ""] = line.split("|").map((field) => field.trim())
  return { path, ...(name !== "" && { name }) }
}

export const shareSteps = (prompt: string): Array<MockStep> => [
  ...prompt
    .replace(/^\s*\/mock-files\b/, "")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line): MockStep => ({ type: "mcp", name: SHARE_FILE_TOOL, input: fileIn(line) })),
  ...say("The files are ready to download."),
]
