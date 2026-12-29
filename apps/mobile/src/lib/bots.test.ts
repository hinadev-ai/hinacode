import type { BotConnector, Project } from "@shared/domain.ts"
import { expect, it } from "vitest"
import { isBotChat, waitingSenders } from "./bots"

const project = (id: string, kind: Project["kind"]) => ({ id, kind }) as Project

it("treats only a bot's own chat as the bot chat", () => {
  const projects = [project("bot", "bot"), project("repo", "folder")]
  expect(isBotChat({ projectId: "bot", sideOf: null }, projects)).toBe(true)
  expect(isBotChat({ projectId: "bot", sideOf: "chat" }, projects)).toBe(false)
  expect(isBotChat({ projectId: "repo", sideOf: null }, projects)).toBe(false)
  expect(isBotChat({ projectId: "gone", sideOf: null }, projects)).toBe(false)
})

it("lists everyone who waits for approval with the service they wrote from", () => {
  const request = (id: string) => ({
    id,
    name: id,
    requestId: `request-${id}`,
    text: "Is the build green?",
    conversation: "general",
    at: "2026-12-22T00:00:00.000Z",
  })
  const connector = (id: string, config: BotConnector["config"], senders: readonly string[]): BotConnector => ({
    id,
    projectId: "bot",
    config,
    allowed: [],
    pending: senders.map(request),
    listening: true,
    error: null,
  })
  const waiting = waitingSenders([
    connector("slack", { kind: "slack", team: "Acme" }, ["mika", "sam"]),
    connector("linear", { kind: "linear", teamKeys: [] }, []),
    connector("github", { kind: "github", repositories: ["acme/app", "acme/site"] }, ["lee"]),
  ])
  expect(waiting.map(({ connectorId, service, request }) => [connectorId, service, request.name])).toEqual([
    ["slack", "Slack, Acme", "mika"],
    ["slack", "Slack, Acme", "sam"],
    ["github", "GitHub, acme/app, acme/site", "lee"],
  ])
})
