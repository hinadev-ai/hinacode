import type { BotItem, Project } from "@shared/domain.ts"
import { expect, it } from "vitest"
import { askingItems, isBotChat } from "./bots"

const project = (id: string, kind: Project["kind"]) => ({ id, kind }) as Project

const item = (number: number, fields: Partial<BotItem>): BotItem => ({
  id: `item-${number}`,
  projectId: "bot",
  number,
  threadId: null,
  targetThreadId: null,
  title: `Item ${number}`,
  status: "in_progress",
  note: null,
  ask: null,
  steps: [],
  createdAt: "2026-12-22T00:00:00.000Z",
  updatedAt: "2026-12-22T00:00:00.000Z",
  ...fields,
})

it("treats only a bot's own chat as the bot chat", () => {
  const projects = [project("bot", "bot"), project("repo", "folder")]
  expect(isBotChat({ projectId: "bot", sideOf: null }, projects)).toBe(true)
  expect(isBotChat({ projectId: "bot", sideOf: "chat" }, projects)).toBe(false)
  expect(isBotChat({ projectId: "repo", sideOf: null }, projects)).toBe(false)
  expect(isBotChat({ projectId: "gone", sideOf: null }, projects)).toBe(false)
})

it("keeps the items that ask the owner something", () => {
  const asking = item(2, { status: "needs_you", ask: { question: "Ship it?", options: ["Yes", "No"] } })
  expect(askingItems([item(1, {}), asking, item(3, { status: "done" })])).toEqual([asking])
})
