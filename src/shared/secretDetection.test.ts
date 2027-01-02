import { describe, expect, test } from "@effect/vitest"
import { detectSecrets, maskSecret } from "./secretDetection.ts"

const random = (length: number) => "a1B2c3D4e5F6g7H8".repeat(Math.ceil(length / 16)).slice(0, length)

const anthropic = `sk-ant-api03-${random(40)}`
const openai = `sk-proj-${random(40)}`
const github = `ghp_${random(36)}`
const githubPat = `github_pat_${random(30)}`
const slack = `xoxb-1234567890-${random(24)}`
const google = `AIza${random(35)}`
const aws = `AKIA${random(16).toUpperCase()}`
const stripe = `sk_live_${random(24)}`
const jwt = `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.${random(43)}`

const names = (text: string) => detectSecrets(text).map(({ name }) => name)

describe("detectSecrets", () => {
  test.each([
    ["ANTHROPIC_API_KEY", anthropic],
    ["OPENAI_API_KEY", openai],
    ["GITHUB_TOKEN", github],
    ["GITHUB_TOKEN", githubPat],
    ["SLACK_TOKEN", slack],
    ["GOOGLE_API_KEY", google],
    ["AWS_ACCESS_KEY_ID", aws],
    ["STRIPE_SECRET_KEY", stripe],
    ["JWT", jwt],
  ])("names a pasted %s by its shape", (name, value) => {
    expect(detectSecrets(`use ${value} for this`)).toEqual([{ match: value, value, name }])
  })

  test("keeps Bearer in the text and takes only the token", () => {
    const token = random(32)
    expect(detectSecrets(`curl -H "Authorization: Bearer ${token}"`)).toEqual([
      { match: token, value: token, name: "BEARER_TOKEN" },
    ])
  })

  test("names a JWT after Bearer as a JWT", () => {
    expect(names(`Authorization: Bearer ${jwt}`)).toEqual(["JWT"])
  })

  test("takes a whole .env line and names it by its key", () => {
    const text = `# local\nexport DATABASE_PASSWORD="hunter2hunter2"\nDEBUG=true\nOPENAI_API_KEY=${openai}\n`
    expect(detectSecrets(text)).toEqual([
      { match: 'export DATABASE_PASSWORD="hunter2hunter2"', value: "hunter2hunter2", name: "DATABASE_PASSWORD" },
      { match: `OPENAI_API_KEY=${openai}`, value: openai, name: "OPENAI_API_KEY" },
    ])
  })

  test("takes a quoted .env value with spaces", () => {
    expect(detectSecrets(`DB_PASSWORD='correct horse battery'`)).toEqual([
      { match: "DB_PASSWORD='correct horse battery'", value: "correct horse battery", name: "DB_PASSWORD" },
    ])
  })

  test("takes a key-like name only for a long random value", () => {
    expect(names(`SERVICE_KEY=${random(24)}`)).toEqual(["SERVICE_KEY"])
    expect(names("CACHE_KEY=user-profile-v2")).toEqual([])
  })

  test("takes a known token under any env name", () => {
    expect(names(`LLM=${anthropic}`)).toEqual(["LLM"])
  })

  test.each([
    ["a placeholder", "OPENAI_API_KEY=your-api-key-here"],
    ["an elided example", "OPENAI_API_KEY=sk-..."],
    ["AWS's documented example key", "AKIAIOSFODNN7EXAMPLE"],
    ["a masked value", "GITHUB_TOKEN=ghp_****************************"],
    ["a variable reference", "API_TOKEN=${{ secrets.API_TOKEN }}"],
    ["a public key", `NEXT_PUBLIC_SUPABASE_KEY=${random(32)}`],
    ["a non-secret setting", "LOG_LEVEL=debugging"],
    ["a CSS class that starts with sk-", "<div class=sk-loading-spinner-container-wide>"],
    ["a versioned identifier that starts with sk-", "import 'sk-loading-spinner-v2-container-wide'"],
    ["prose", "The token expires after 30 days, so rotate it with the password manager."],
    ["a commit hash", "fixed in 249c1b2c8a1f0e7d6c5b4a39281706f5e4d3c2b1"],
  ])("ignores %s", (_, text) => {
    expect(detectSecrets(text)).toEqual([])
  })

  test("reports a value pasted twice once", () => {
    expect(names(`${github} and again ${github}`)).toEqual(["GITHUB_TOKEN"])
  })

  test("numbers different values that share a name", () => {
    expect(names(`${github}\n${`ghp_${random(40)}`}`)).toEqual(["GITHUB_TOKEN", "GITHUB_TOKEN_2"])
  })

  test("orders secrets by where they appear", () => {
    expect(names(`${slack} then ${anthropic}`)).toEqual(["SLACK_TOKEN", "ANTHROPIC_API_KEY"])
  })
})

describe("maskSecret", () => {
  test("shows the ends of a long value and nothing of a short one", () => {
    expect(maskSecret(anthropic)).toBe(`sk-a…${anthropic.slice(-4)}`)
    expect(maskSecret("hunter2hunter2")).toBe("••••••••")
  })
})
