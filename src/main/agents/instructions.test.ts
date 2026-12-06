import { expect, test } from "@effect/vitest"
import { agentInstructions, instructionsUpdate } from "./instructions.ts"
import { defaultSettings } from "../../shared/domain.ts"

const { experimental } = defaultSettings
const environment = {
  gitRepository: true,
  branch: "feat/x",
  cwd: "/wt",
  rootPath: "/repo",
  remote: "git@github.com:o/r.git",
  platform: "darwin",
  scratchDirectory: "/data/scratch/20261029-080509-fix-login-t1",
  tmpDirectory: "/tmp/hc-t1",
} as const

test("keeps a token in an https remote out of the prompt", () => {
  const instructions = agentInstructions(
    experimental,
    {
      ...environment,
      remote: "https://x-access-token:ghp_secret@github.com/o/r.git",
    },
    [],
  )
  expect(instructions).not.toContain("ghp_secret")
  expect(instructions).toContain("remote: `https://github.com/o/r.git`")
})

test("sends only the blocks that changed since the agent last read its instructions", () => {
  const seen = agentInstructions({ ...experimental, devices: true }, environment, [])
  const current = agentInstructions(experimental, { ...environment, branch: "fix/y" }, [])

  const update = instructionsUpdate(seen, current) ?? ""
  expect(update).toContain("git branch: `fix/y`")
  expect(update).toContain("<devices>\nNo longer applies.\n</devices>")
  expect(update).not.toContain("<hinacode>")
  expect(instructionsUpdate(current, current)).toBeNull()
})
