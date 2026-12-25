import { expect, test } from "@effect/vitest"
import { agentInstructions, instructionsUpdate } from "./instructions.ts"
import { projectInstructions } from "./projectInstructions.ts"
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

test("omits cloud sandbox guidance when sandboxes are not enabled", () => {
  const brief = { name: "Billing", instructions: "# Billing\n", memory: "# Memory\n" }
  const localCoord = projectInstructions({
    role: "coordinator",
    brief,
    sandboxesEnabled: false,
    folders: [{ id: "f-1", name: "api-server", rootPath: "/secret/local/path", repository: "acme/api" }],
  })
  expect(localCoord).not.toContain("boat.dev")
  expect(localCoord).not.toContain('runOn: "cloud"')
  expect(localCoord).not.toContain("Placement policy")
  expect(localCoord).not.toContain("/secret/local/path")
  expect(localCoord).toContain("write_project_note")

  const cloudCoord = projectInstructions({
    role: "coordinator",
    brief,
    placement: "cloud",
    sandboxesEnabled: true,
    folders: [],
  })
  expect(cloudCoord).toContain("boat.dev")
  expect(cloudCoord).toContain('runOn: "cloud"')
  expect(cloudCoord).toContain("Placement policy for this project: cloud")

  const localWorker = projectInstructions({ role: "thread", brief, inCloudSandbox: false })
  expect(localWorker).not.toContain("cloud sandbox")

  const cloudWorker = projectInstructions({ role: "thread", brief, inCloudSandbox: true })
  expect(cloudWorker).toContain("cloud sandbox")
})

test.each([false, true])(
  "asks a project's thread to say what it did not check (cloud sandbox: %s)",
  (inCloudSandbox) => {
    const brief = { name: "Launch", instructions: null, memory: null }
    expect(projectInstructions({ role: "thread", brief, inCloudSandbox })).toContain(
      "Say what you did not check and why",
    )
  },
)
