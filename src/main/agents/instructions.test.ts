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
  repositories: [],
  environmentVariables: [],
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

test("lists each repository of a folder of repositories, and asks for a pull request in each one changed", () => {
  const instructions = agentInstructions(
    experimental,
    {
      ...environment,
      gitRepository: false,
      branch: null,
      remote: null,
      repositories: [
        {
          name: "api",
          path: "/wt/api",
          branch: "hinacode/add-field",
          remote: "https://x-access-token:ghp_secret@github.com/o/api.git",
        },
        { name: "sdk", path: "/oss/sdk", branch: null, remote: null },
      ],
    },
    [],
  )
  const block = instructions.slice(instructions.indexOf("<environment>"), instructions.indexOf("</environment>"))
  expect(block).toContain("- `api` at `/wt/api`: branch `hinacode/add-field`, remote `https://github.com/o/api.git`")
  expect(block).toContain("- `sdk` at `/oss/sdk`: branch `(none)`, remote `(none)`")
  expect(block).toMatch(/own git repository.*pull request in each/)
  expect(instructions).not.toContain("ghp_secret")
})

test("leaves repositories out of the environment of a single repository", () => {
  expect(agentInstructions(experimental, environment, [])).not.toContain("own git repository")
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

test("names the project's environment variables in the environment block", () => {
  const instructions = agentInstructions(
    experimental,
    { ...environment, environmentVariables: ["API_URL", "STRIPE_KEY"] },
    [],
  )
  const block = instructions.slice(instructions.indexOf("<environment>"), instructions.indexOf("</environment>"))
  expect(block).toContain("project environment variables: API_URL, STRIPE_KEY")
})

test("leaves environment variables out when the project has none", () => {
  expect(agentInstructions(experimental, environment, [])).not.toContain("project environment variables")
})
