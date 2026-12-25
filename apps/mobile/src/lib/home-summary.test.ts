import type { ApprovalRequest, QuestionRequest } from "@shared/agent.ts"
import { describe, expect, it } from "vitest"
import type { ThreadHistory } from "@/stores/messages"
import { firstRequestKinds, openRequests, stopwatch } from "./home-summary"
import { unpackThreadTags } from "./thread-tags"

const approval = (id: string) => ({ id }) as ApprovalRequest
const question = (id: string) => ({ id }) as QuestionRequest
const history = (approvals: readonly ApprovalRequest[], questions: readonly QuestionRequest[] = []): ThreadHistory => ({
  status: "ready",
  messages: [],
  messageIds: [],
  byId: {},
  todoVersion: 0,
  hasEarlier: false,
  loadingEarlier: false,
  approvals,
  questions,
  secretRequests: [],
})

describe("firstRequestKinds", () => {
  it("names what each loaded history asks for first, and survives a round trip", () => {
    const packed = firstRequestKinds({
      both: history([approval("a")], [question("q")]),
      none: history([]),
      asks: history([], [question("q")]),
      loading: { status: "loading", pending: [] },
    })
    expect(unpackThreadTags(packed)).toEqual(
      new Map([
        ["both", "approval"],
        ["asks", "question"],
      ]),
    )
    expect(unpackThreadTags(firstRequestKinds({}))).toEqual(new Map())
  })
})

describe("openRequests", () => {
  it("lists approvals before questions", () => {
    expect(openRequests(history([approval("a")], [question("q")])).map((open) => open.request.id)).toEqual(["a", "q"])
  })

  it("is empty while the history loads", () => {
    expect(openRequests({ status: "loading", pending: [] })).toEqual([])
    expect(openRequests(undefined)).toEqual([])
  })
})

describe("stopwatch", () => {
  it("reads minutes and seconds under an hour", () => {
    expect(stopwatch(0)).toBe("00:00")
    expect(stopwatch(65_400)).toBe("01:05")
    expect(stopwatch(59 * 60_000 + 59_999)).toBe("59:59")
  })

  it("adds hours from the first hour", () => {
    expect(stopwatch(3_600_000)).toBe("1:00:00")
    expect(stopwatch(12 * 3_600_000 + 3 * 60_000 + 7_000)).toBe("12:03:07")
  })

  it("reads zero for a start slightly in the future", () => {
    expect(stopwatch(-4_000)).toBe("00:00")
  })
})
