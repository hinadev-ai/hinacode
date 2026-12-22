import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import type { Thread } from "../../shared/domain.ts"
import { useThreads } from "../stores/threads.ts"
import "../index.css"
import { RaceBar } from "./RaceBar.tsx"

const baseThread = (overrides: Partial<Thread> & { id: string }): Thread => ({
  projectId: "p-1",
  worktreeId: "w-1",
  title: "Compare",
  provider: "claude",
  accountId: null,
  model: "claude-opus-5-5",
  effort: null,
  fastMode: false,
  accessMode: "auto",
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  raceId: "race-1",
  status: "idle",
  usageLimit: null,
  turnEndedAt: null,
  sortIndex: 0,
  pinnedAt: null,
  snoozedUntil: null,
  settledAt: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-12-19T00:00:00.000Z",
  updatedAt: "2026-12-19T00:00:00.000Z",
  ...overrides,
})

let picked: Array<unknown> = []

const first = baseThread({ id: "t-1", provider: "claude", model: "claude-opus-5-5" })
const second = baseThread({
  id: "t-2",
  provider: "codex",
  model: "gpt-6.3-astra",
  createdAt: "2026-12-19T00:00:01.000Z",
})

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "threads.pickRaceWinner") {
      picked.push(payload)
      return {
        result: {
          winner: { ...first, raceId: null },
          archived: [{ ...second, status: "archived" }],
        },
      }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

test("shows all race contenders and archives losers when picking a winner", async () => {
  picked = []
  useThreads.setState({ byId: { [first.id]: first, [second.id]: second }, sidechats: {} })
  await render(<RaceBar thread={first} />)

  await expect.element(page.getByRole("button", { name: /claude-opus-5-5/ })).toBeVisible()
  await expect.element(page.getByRole("button", { name: /gpt-6\.3-astra/ })).toBeVisible()

  await page.getByRole("button", { name: "Pick winner" }).click()

  await expect.element(page.getByRole("alertdialog").getByText(second.model)).toBeVisible()
  await page.getByRole("button", { name: "Cancel" }).click()
  expect(picked).toStrictEqual([])
  await page.getByRole("button", { name: "Pick winner" }).click()
  await page.getByRole("button", { name: "Keep this run" }).click()
  expect(picked).toStrictEqual([{ threadId: "t-1" }])
  expect(useThreads.getState().byId["t-1"]?.raceId).toBeNull()
  expect(useThreads.getState().byId["t-2"]?.status).toBe("archived")
})
