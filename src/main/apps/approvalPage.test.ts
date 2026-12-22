import { describe, expect, test } from "vitest"
import { type Approver, localeOf, signInFailedPage, waitingPage } from "./approvalPage.ts"

const SIGNED_OUT: Approver = { signedIn: false, signInPath: "/oauth/sign-in?request=r" }
const SIGNED_IN: Approver = { signedIn: true, email: "dev@example.com", answerPath: "/oauth/answer", request: "r" }

const tileOf = (appName: string, redirectHost: string) =>
  waitingPage({ appName, redirectHost, approver: SIGNED_OUT, locale: "en" }).html.match(
    /<span class="tile ([^"]+)"/,
  )?.[1]

describe("waiting page", () => {
  test("shows the mark of a known app, by its own domain or, on loopback, by its name", () => {
    expect(tileOf("Grok Bot", "grok.com")).toBe("glyph grok")
    expect(tileOf("Connector", "x.ai")).toBe("glyph grok")
    expect(tileOf("Connector", "connectors.claude.ai")).toBe("glyph claude")
    expect(tileOf("Claude Code", "localhost:4567")).toBe("glyph claude")
    expect(tileOf("MCP client", "chatgpt.com")).toBe("glyph chatgpt")
    expect(tileOf("hermes-agent", "127.0.0.1:9000")).toBe("hermes")
  })

  test("does not lend a brand's mark to an app that only borrows its name", () => {
    expect(tileOf("Claude", "claude.evil.example")).toBe("letter")
    expect(tileOf("Claude", "evil.example")).toBe("letter")
    expect(tileOf("Connector", "evilclaude.ai")).toBe("letter")
    expect(tileOf("Grok Bot", "grok.com.evil.example:8443")).toBe("letter")
  })

  test("falls back to the first letter of any other app", () => {
    const html = waitingPage({
      appName: "  ōtter <i>",
      redirectHost: "otter.example",
      approver: SIGNED_OUT,
      locale: "en",
    }).html
    expect(html).toContain('<span class="tile letter" aria-hidden="true">ō</span>')
    expect(html).toContain("ōtter &#60;i&#62; wants to connect to HinaCode")
  })
})

describe("localeOf", () => {
  test("picks the first acceptable supported language", () => {
    expect(localeOf(undefined)).toBe("en")
    expect(localeOf("")).toBe("en")
    expect(localeOf("en-US,en;q=0.9")).toBe("en")
    expect(localeOf("ja")).toBe("ja")
    expect(localeOf("ja-JP,ja;q=0.9,en;q=0.8")).toBe("ja")
    expect(localeOf("zh-TW")).toBe("zh-TW")
    expect(localeOf("zh-Hant-TW")).toBe("zh-TW")
    expect(localeOf("zh-Hant")).toBe("zh-TW")
  })

  test("orders ranges by quality and skips zero", () => {
    expect(localeOf("en;q=0.4,ja;q=0.9")).toBe("ja")
    expect(localeOf("ja;q=0,en;q=0.5")).toBe("en")
    expect(localeOf("fr-FR,zh-TW;q=0.7")).toBe("zh-TW")
  })

  test("falls back to English for unsupported languages", () => {
    expect(localeOf("zh-CN")).toBe("en")
    expect(localeOf("zh-Hans")).toBe("en")
    expect(localeOf("fr-FR,de;q=0.8")).toBe("en")
    expect(localeOf("*")).toBe("en")
  })
})

describe("rendering", () => {
  test("renders the signed-in approve and deny buttons in the chosen locale", () => {
    const japanese = waitingPage({ appName: "Grok", redirectHost: "grok.com", approver: SIGNED_IN, locale: "ja" }).html
    expect(japanese).toContain(">承認</button>")
    expect(japanese).toContain(">拒否</button>")
    expect(japanese).toContain("サインイン中： <strong>dev@example.com</strong>")
    expect(japanese).not.toContain('http-equiv="refresh"')
  })

  test("shows the raw sign-in failure reason only in English", () => {
    expect(signInFailedPage("en", "relay said no").html).toContain("relay said no")
    expect(signInFailedPage("zh-TW", "relay said no").html).toContain("登入時發生問題")
    expect(signInFailedPage("zh-TW", "relay said no").html).not.toContain("relay said no")
    expect(signInFailedPage("ja", "relay said no").html).toContain("サインイン中に問題が発生しました")
    expect(signInFailedPage("ja", "relay said no").html).not.toContain("relay said no")
  })
})
