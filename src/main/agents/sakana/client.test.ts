import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, test } from "@effect/vitest"
import { Effect } from "effect"
import {
  DEFAULT_SAKANA_ORIGIN,
  formatSakanaModelLabel,
  parseEnvFileKey,
  resolveConnection,
  sakanaLaunchEnv,
  sakanaModelInfo,
  sakanaModelInfos,
} from "./client.ts"

const dirs: Array<string> = []

const tempHome = () => {
  const dir = mkdtempSync(join(tmpdir(), "kk-sakana-home-"))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("parseEnvFileKey", () => {
  test("reads plain, exported, and quoted SAKANA_API_KEY lines and uses the last one", () => {
    expect(parseEnvFileKey("SAKANA_API_KEY=fish_first\n")).toBe("fish_first")
    expect(parseEnvFileKey('export SAKANA_API_KEY="fish_quoted"\n')).toBe("fish_quoted")
    expect(parseEnvFileKey("# comment\nSAKANA_API_KEY=fish_old\nexport SAKANA_API_KEY='fish_new'\n")).toBe("fish_new")
    expect(parseEnvFileKey("OTHER_KEY=123\n")).toBeNull()
  })
})

describe("resolveConnection", () => {
  it.effect("prefers the saved key over environment and CLI files", () =>
    Effect.gen(function* () {
      const home = tempHome()
      mkdirSync(join(home, ".claude"), { recursive: true })
      writeFileSync(join(home, ".claude", ".fugu-env"), "SAKANA_API_KEY=fish_cli\n")

      const connection = yield* resolveConnection("  fish_saved  ", { SAKANA_API_KEY: "fish_env" }, home)
      expect(connection).toStrictEqual({
        origin: DEFAULT_SAKANA_ORIGIN,
        key: "fish_saved",
        source: "apiKey",
      })
    }),
  )

  it.effect("uses SAKANA_API_KEY when no key is saved in Settings", () =>
    Effect.gen(function* () {
      const home = tempHome()
      const connection = yield* resolveConnection(null, { SAKANA_API_KEY: "fish_env" }, home)
      expect(connection).toStrictEqual({
        origin: DEFAULT_SAKANA_ORIGIN,
        key: "fish_env",
        source: "apiKey",
      })
    }),
  )

  it.effect("reads claude-fugu's .fugu-env file before codex-fugu's .env", () =>
    Effect.gen(function* () {
      const home = tempHome()
      mkdirSync(join(home, ".claude"), { recursive: true })
      mkdirSync(join(home, ".codex"), { recursive: true })
      writeFileSync(join(home, ".claude", ".fugu-env"), "SAKANA_API_KEY=fish_claude_cli\n")
      writeFileSync(join(home, ".codex", ".env"), "SAKANA_API_KEY=fish_codex_cli\n")

      const connection = yield* resolveConnection(null, {}, home)
      expect(connection).toStrictEqual({
        origin: DEFAULT_SAKANA_ORIGIN,
        key: "fish_claude_cli",
        source: "cli",
      })
    }),
  )

  it.effect("falls back to codex-fugu's .env and claude-fugu's settings file", () =>
    Effect.gen(function* () {
      const home = tempHome()
      mkdirSync(join(home, ".codex"), { recursive: true })
      writeFileSync(join(home, ".codex", ".env"), "export SAKANA_API_KEY=fish_codex\n")

      expect(yield* resolveConnection(null, {}, home)).toStrictEqual({
        origin: DEFAULT_SAKANA_ORIGIN,
        key: "fish_codex",
        source: "cli",
      })

      rmSync(join(home, ".codex", ".env"))
      mkdirSync(join(home, ".claude"), { recursive: true })
      writeFileSync(
        join(home, ".claude", ".fugu-settings.json"),
        JSON.stringify({
          env: {
            ANTHROPIC_AUTH_TOKEN: "fish_settings",
            ANTHROPIC_BASE_URL: "https://custom.sakana.example/v1/",
          },
        }),
      )

      expect(yield* resolveConnection(null, {}, home)).toStrictEqual({
        origin: "https://custom.sakana.example",
        key: "fish_settings",
        source: "cli",
      })
    }),
  )

  it.effect("normalizes CLAUDE_FUGU_BASE_URL and SAKANA_BASE_URL overrides", () =>
    Effect.gen(function* () {
      const home = tempHome()
      expect(
        (yield* resolveConnection("fish_k", { CLAUDE_FUGU_BASE_URL: "http://127.0.0.1:8080/v1/" }, home)).origin,
      ).toBe("http://127.0.0.1:8080")
      expect((yield* resolveConnection("fish_k", { SAKANA_BASE_URL: "http://127.0.0.1:9090/" }, home)).origin).toBe(
        "http://127.0.0.1:9090",
      )
    }),
  )

  it.effect("fails with an actionable error when no key is configured", () =>
    Effect.gen(function* () {
      const home = tempHome()
      const error = yield* Effect.flip(resolveConnection(null, {}, home))
      expect(error._tag).toBe("SakanaError")
      expect(error.message).toContain("No Sakana API key found")
    }),
  )
})

describe("sakanaModelInfos", () => {
  test("maps known models with readable labels and Fugu efforts, and sorts flagship models first", () => {
    const models = sakanaModelInfos([
      { id: "sakana-namazu" },
      { id: "fugu-ultra-v1.1" },
      { id: "fugu" },
      { id: "fugu-max-v2.0" },
      { id: "fugu-max" },
      { id: "fugu-ultra-v2.0" },
      { id: "fugu-ultra" },
    ])

    expect(models.map((model) => [model.id, model.label, model.efforts, model.defaultEffort])).toStrictEqual([
      ["fugu-max", "Fugu Max", ["high", "xhigh"], "high"],
      ["fugu-max-v2.0", "Fugu Max v2.0", ["high", "xhigh"], "high"],
      ["fugu-ultra", "Fugu Ultra", ["high", "xhigh"], "high"],
      ["fugu-ultra-v2.0", "Fugu Ultra v2.0", ["high", "xhigh"], "high"],
      ["fugu", "Fugu", ["high", "xhigh"], "high"],
      ["fugu-ultra-v1.1", "Fugu Ultra v1.1", ["high", "xhigh", "max"], "high"],
      ["sakana-namazu", "Sakana Namazu", [], null],
    ])
  })

  test("formats future model ids cleanly and prefers API display_name or reasoning_levels when sent", () => {
    expect(formatSakanaModelLabel("fugu-max-v3.0")).toBe("Fugu Max v3.0")
    expect(formatSakanaModelLabel("fugu-ultra-20270115")).toBe("Fugu Ultra (20270115)")
    expect(
      sakanaModelInfo({
        id: "fugu-next",
        display_name: "Fugu Next",
        reasoning_levels: ["medium", "high", "xhigh", "unsupported"],
      }),
    ).toStrictEqual({
      id: "fugu-next",
      label: "Fugu Next",
      provider: "sakana",
      efforts: ["medium", "high", "xhigh"],
      defaultEffort: "high",
      fastMode: false,
      autoMode: true,
    })
  })
})

describe("sakanaLaunchEnv", () => {
  test("points Claude Code at Sakana, pins all tiers, declares Fugu efforts, and strips inherited fast speed", () => {
    const env = sakanaLaunchEnv(
      { origin: "https://api.sakana.ai", key: "fish_secret" },
      { id: "fugu-max-v2.0" },
      '{"speed":"fast","metadata":{"team":"a"}}',
    )
    expect(env).toStrictEqual({
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_CUSTOM_HEADERS: "",
      CLAUDE_CODE_USE_BEDROCK: "",
      CLAUDE_CODE_USE_VERTEX: "",
      CLAUDE_CODE_USE_FOUNDRY: "",
      CLAUDE_CODE_USE_ANTHROPIC_AWS: "",
      CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: "",
      CLAUDE_CODE_USE_MANTLE: "",
      ANTHROPIC_BASE_URL: "https://api.sakana.ai",
      ANTHROPIC_AUTH_TOKEN: "fish_secret",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "fugu-max-v2.0",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "fugu-max-v2.0",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "fugu-max-v2.0",
      ANTHROPIC_DEFAULT_FABLE_MODEL: "fugu-max-v2.0",
      ANTHROPIC_SMALL_FAST_MODEL: "fugu-max-v2.0",
      CLAUDE_CODE_SUBAGENT_MODEL: "fugu-max-v2.0",
      CLAUDE_CODE_MODEL_CAPABILITIES: "fugu-max-v2.0=effort,xhigh_effort",
      CLAUDE_CODE_EXTRA_BODY: '{"metadata":{"team":"a"}}',
    })
  })
})
