import { expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { MessagePart } from "../../shared/domain.ts"
import "../index.css"
import { ArtifactCard } from "./ArtifactCard.tsx"
import { FindPatternContext } from "./FindHighlight.tsx"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

const markdown = `# Release plan

> [!NOTE]
> Ship the editor **on Friday**, after one [dogfood](https://example.com) week.

## Problem

Agents write documents nobody can edit.

## Design

- [x] Store
- [ ] Editor
`

const publishDocument = (input: Record<string, unknown>, status: ToolCall["status"] = "done"): ToolCall => ({
  type: "tool_call",
  callId: "call-1",
  name: "mcp__hinacode__publish_document",
  input,
  status,
})

const published = 'Published document doc-1 version 2: "Release plan". To update it, pass id "doc-1" and revision 4.'

test("opens the published artifact by its id", async () => {
  const onOpen = vi.fn()
  await render(
    <ArtifactCard call={publishDocument({ title: "Release plan", markdown })} result={published} onOpen={onOpen} />,
  )

  await page.getByRole("button", { name: "Open Release plan" }).click()

  expect(onOpen).toHaveBeenCalledWith("doc-1")
})

test("says it is publishing while the call runs", async () => {
  await render(
    <ArtifactCard
      call={publishDocument({ title: "Release plan", markdown }, "running")}
      result={null}
      onOpen={() => {}}
    />,
  )

  const card = page.getByRole("button", { name: "Open Release plan" })
  await expect.element(card).toMatchTextContent(/^Document·Publishing…Release plan/)
  await expect.element(card).not.toMatchTextContent(/v2/)
})

test("highlights a search match in the title", async () => {
  await render(
    <FindPatternContext value={/plan/giu}>
      <ArtifactCard call={publishDocument({ title: "Release plan", markdown })} result={published} onOpen={() => {}} />
    </FindPatternContext>,
  )

  await expect
    .element(page.getByRole("button", { name: "Open Release plan" }).getByText("plan", { exact: true }))
    .toBeVisible()
  expect(document.querySelector("mark[data-find-match]")?.textContent).toBe("plan")
})
