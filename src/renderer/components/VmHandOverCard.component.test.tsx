import { RegistryProvider } from "@effect/atom-react"
import { expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import { stillRunning } from "../../shared/agent.ts"
import type { MessagePart, ThreadVm } from "../../shared/domain.ts"
import "../index.css"
import { VmHandOverCard } from "./VmHandOverCard.tsx"

const request = "Sign in to GitHub"

const call: Extract<MessagePart, { type: "tool_call" }> = {
  type: "tool_call",
  callId: "call-1",
  name: "mcp__hinacode__vm_hand_over",
  input: { request },
  status: "done",
  output: stillRunning("vm_hand_over", "pending-1"),
}

const handedOver: ThreadVm = {
  status: "running",
  provider: "boat",
  sandboxId: "vm-1",
  template: "default",
  profile: "off",
  control: "user",
  agentWaiting: true,
  request,
}

const handedBack: ThreadVm = {
  status: "running",
  provider: "boat",
  sandboxId: "vm-1",
  template: "default",
  profile: "off",
  control: "agent",
}

const renderCard = (threadId: string, vm: ThreadVm, output: unknown = call.output) => {
  vi.stubGlobal("hinacode", { rpc: async () => ({ result: vm }), onEvent: () => () => {} })
  return render(
    <RegistryProvider>
      <VmHandOverCard threadId={threadId} call={{ ...call, output }} />
    </RegistryProvider>,
  )
}

const card = page.getByRole("button", { name: `Open the VM: ${request}` })

test("keeps waiting for you while the agent waits across calls", async () => {
  await renderCard("waiting", handedOver)
  await expect.element(card).toMatchTextContent(/^Waiting for you/)
})

test.each<[string, ThreadVm, unknown]>([
  ["you handed back", handedBack, call.output],
  ["the agent stopped waiting", { ...handedOver, agentWaiting: false }, call.output],
  ["a later hand over asks for something else", { ...handedOver, request: "Enter the code" }, call.output],
  ["the call returned the screen", handedOver, "The user handed control back."],
])("is done once %s", async (name, vm, output) => {
  await renderCard(name, vm, output)
  await expect.element(card).toBeVisible()
  await expect.element(card).not.toMatchTextContent(/^Waiting for you/)
})
