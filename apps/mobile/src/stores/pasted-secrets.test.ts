import { beforeEach, describe, expect, it, vi } from "vitest"
import { useDrafts } from "./drafts"
import {
  detectPastedSecrets,
  forgetSecrets,
  isSavingSecrets,
  pastedSecrets,
  saveSecrets,
  withSecretMentions,
} from "./pasted-secrets"

const attach = vi.hoisted(() => vi.fn<(method: string, payload: { name: string }) => Promise<void>>())
vi.mock("@/lib/connection", () => ({ call: attach }))
vi.mock("@/lib/draft-file-store", () => ({ keepsDraftFiles: true, deleteDraftFiles: () => {} }))
vi.mock("@/lib/storage", () => ({ documentStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } }))

const openai = `sk-proj-${"a1B2c3D4e5F6g7H8".repeat(3)}`
const github = `ghp_${"a1B2c3D4e5F6g7H8".repeat(3).slice(0, 36)}`

const edit = (after: string, before = useDrafts.getState().byThreadId["t"] ?? "") => {
  useDrafts.getState().setText("t", after)
  detectPastedSecrets("t", before, after)
}
const names = () => pastedSecrets("t").map(({ name }) => name)
const draft = () => useDrafts.getState().byThreadId["t"]

beforeEach(() => {
  forgetSecrets("t", pastedSecrets("t"))
  useDrafts.setState({ byThreadId: {} })
  attach.mockReset().mockResolvedValue()
})

describe("detectPastedSecrets", () => {
  it("finds a key pasted into the middle of a draft, or over a selection", () => {
    edit("use  please")
    edit(`use ${openai} please`)
    expect(names()).toEqual(["OPENAI_API_KEY"])
    edit(github)
    expect(names()).toContain("GITHUB_TOKEN")
  })

  it("stays quiet while a key is typed", () => {
    for (let length = 1; length <= openai.length; length++) edit(openai.slice(0, length))
    expect(names()).toEqual([])
  })

  it("does not ask again about a key kept as text", () => {
    edit(openai)
    forgetSecrets("t", pastedSecrets("t"))
    edit(`${openai} and a long pasted sentence`)
    expect(names()).toEqual([])
  })
})

describe("withSecretMentions", () => {
  const secret = { match: openai, value: openai, name: "OPENAI_API_KEY" }

  it("replaces every copy, and leaves room to type after a chip that ends the draft", () => {
    expect(withSecretMentions(`${openai} or ${openai}`, [secret])).toBe(
      "@secret:OPENAI_API_KEY or @secret:OPENAI_API_KEY ",
    )
    expect(withSecretMentions(`use ${openai}, please`, [secret])).toBe("use @secret:OPENAI_API_KEY, please")
  })

  it("replaces the value of an assignment where it is repeated", () => {
    const password = { match: "DB_PASSWORD=correct-horse-42", value: "correct-horse-42", name: "DB_PASSWORD" }
    expect(withSecretMentions("DB_PASSWORD=correct-horse-42\nlog in with correct-horse-42.", [password])).toBe(
      "@secret:DB_PASSWORD\nlog in with @secret:DB_PASSWORD.",
    )
  })

  it("keeps a key apart from a longer key that starts with it", () => {
    const longer = { match: `${openai}Z9`, value: `${openai}Z9`, name: "LONGER" }
    expect(withSecretMentions(`${openai}\n${openai}Z9 `, [secret, longer])).toBe(
      "@secret:OPENAI_API_KEY\n@secret:LONGER ",
    )
  })
})

describe("saveSecrets", () => {
  it("attaches the value and leaves only its name in the draft", async () => {
    edit(`use ${openai}`)
    const save = saveSecrets("t", [{ ...pastedSecrets("t")[0]!, name: "MY_KEY" }])
    expect(isSavingSecrets("t")).toBe(true)
    await save
    expect(attach).toHaveBeenCalledExactlyOnceWith("secrets.attach", { threadId: "t", name: "MY_KEY", value: openai })
    expect(draft()).toBe("use @secret:MY_KEY ")
    expect(names()).toEqual([])
    expect(isSavingSecrets("t")).toBe(false)
  })

  it("keeps the key that failed on offer and reports why", async () => {
    edit(`${openai} ${github}`)
    attach.mockImplementation(async (_, { name }) => {
      if (name === "GITHUB_TOKEN") throw new Error("keyring locked")
    })
    await expect(saveSecrets("t", pastedSecrets("t"))).rejects.toThrow("keyring locked")
    expect(draft()).toBe(`@secret:OPENAI_API_KEY ${github}`)
    expect(names()).toEqual(["GITHUB_TOKEN"])
    expect(isSavingSecrets("t")).toBe(false)
  })
})
