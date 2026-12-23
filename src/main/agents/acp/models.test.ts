import { describe, expect, test } from "@effect/vitest"
import { effortLevels, modelSelector, toModelInfos } from "./models.ts"

const model = (id: string, label: string) => ({
  id,
  label,
  provider: "opencode" as const,
  efforts: [],
  defaultEffort: null,
  fastMode: false,
  autoMode: false,
})

const configOptions = [
  {
    id: "model",
    category: "model",
    type: "select",
    currentValue: "opencode/big-pickle",
    options: [
      { value: "opencode/beam-free", name: "OpenCode/Beam Free" },
      { group: "more", name: "More", options: [{ value: "opencode/big-pickle", name: "OpenCode/Big Pickle" }] },
    ],
  },
  { id: "mode", category: "mode", type: "select", currentValue: "build", options: [] },
]

describe("toModelInfos", () => {
  test("lists the model config option with the agent's current model first", () => {
    expect(toModelInfos({ configOptions }, "opencode")).toStrictEqual([
      model("opencode/big-pickle", "OpenCode/Big Pickle"),
      model("opencode/beam-free", "OpenCode/Beam Free"),
    ])
  })

  test("lists nothing when the agent offers no model choice", () => {
    expect(toModelInfos({}, "opencode")).toStrictEqual([])
  })
})

describe("effortLevels", () => {
  test("runs from the lowest to the highest, whatever order the agent lists", () => {
    const options = ["high", "default", "medium", "low"].map((value) => ({ value, name: value }))
    const effort = { id: "effort", category: "thought_level", type: "select", currentValue: "high", options }
    expect(effortLevels({ configOptions: [effort] })).toStrictEqual(["low", "medium", "high"])
  })
})

describe("modelSelector", () => {
  test("prefers set_config_option over the older set_model", () => {
    const models = { currentModelId: "sonnet", availableModels: [] }
    expect(modelSelector({ configOptions, models })).toStrictEqual({
      via: "config",
      configId: "model",
      current: "opencode/big-pickle",
    })
    expect(modelSelector({ models })).toStrictEqual({ via: "legacy", current: "sonnet" })
    expect(modelSelector({ configOptions: [configOptions[1]!] })).toBeNull()
  })
})
