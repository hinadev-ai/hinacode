import { describe, expect, it } from "vitest"
import { homeStatus } from "./home-status"

describe("homeStatus", () => {
  it("shows the list once projects are known", () => {
    expect(homeStatus("loading", true, "offline")).toBeNull()
    expect(homeStatus("ready", true, "connected")).toBeNull()
  })

  it("loads while the server is connected", () => {
    expect(homeStatus("loading", false, "connected")).toBe("loading")
  })

  it("says it is still reaching the server when it never answered", () => {
    expect(homeStatus("loading", false, "connecting")).toBe("connecting")
    expect(homeStatus("loading", false, "offline")).toBe("connecting")
  })

  it("offers to add a project when the server has none", () => {
    expect(homeStatus("ready", false, "connected")).toBe("noProjects")
  })

  it("leaves a failed load to the error notice", () => {
    expect(homeStatus("error", false, "connected")).toBeNull()
  })
})
