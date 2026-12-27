import { beforeEach, expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { ApprovalRequest } from "../../shared/agent.ts"
import type { HinacodeBridge } from "../../shared/contract.ts"
import "../index.css"
import { ApprovalCard } from "./ApprovalCard.tsx"

let answers: Array<unknown> = []

const bridge: HinacodeBridge = {
  rpc: async (_method, payload) => {
    answers.push(payload)
    return { result: undefined } as never
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(() => {
  answers = []
})

const request: ApprovalRequest = {
  id: "approval-1",
  threadId: "thread-1",
  provider: "claude",
  kind: "tool",
  title: "Run generate_video on studio",
  detail: '{\n  "prompt": "a cat"\n}',
  allowForSession: false,
  userOnly: true,
}

test("a service's tool shows its name, arguments and claim, and can always be allowed", async () => {
  const serviceTool = { service: "studio", tool: "generate_video", readOnly: false }
  await render(<ApprovalCard request={{ ...request, serviceTool }} providerLabel="Claude Code" />)
  await expect.element(page.getByText("Run generate_video on studio")).toBeVisible()
  await expect.element(page.getByText('"prompt": "a cat"', { exact: false })).toBeVisible()
  await expect.element(page.getByText("may change data or spend credits", { exact: false })).toBeVisible()
  await expect.element(page.getByRole("button", { name: "Allow for session" })).not.toBeInTheDocument()
  await page.getByRole("button", { name: "Always allow" }).click()
  await expect.poll(() => answers).toEqual([{ requestId: "approval-1", decision: "allow_always" }])
})

test("a read-only claim is shown as the service's own word", async () => {
  const serviceTool = { service: "studio", tool: "list_models", readOnly: true }
  await render(<ApprovalCard request={{ ...request, serviceTool }} providerLabel="Claude Code" />)
  await expect.element(page.getByText("studio says this tool only reads.", { exact: false })).toBeVisible()
})

test("other approvals have no Always allow", async () => {
  await render(<ApprovalCard request={request} providerLabel="Claude Code" />)
  await expect.element(page.getByRole("button", { name: "Always allow" })).not.toBeInTheDocument()
})
