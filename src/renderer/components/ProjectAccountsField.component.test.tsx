import { RegistryProvider } from "@effect/atom-react"
import { expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import { defaultSettings } from "../../shared/domain.ts"
import "../index.css"
import { ProjectAccountsField } from "./ProjectAccountsField.tsx"

const account = (id: string, name: string) => ({
  id,
  provider: "claude",
  name,
  configDir: `/tmp/${id}`,
  binary: "claude",
})

vi.stubGlobal("hinacode", {
  rpc: async (method: string) => {
    if (method === "accounts.list") return { result: [account("personal", "Personal"), account("work", "Work")] }
    if (method === "settings.get")
      return {
        result: { ...defaultSettings, defaultAccount: { ...defaultSettings.defaultAccount, claude: "personal" } },
      }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
})

const renderField = (value: { readonly claude?: string }, onChange = vi.fn()) =>
  render(
    <RegistryProvider>
      <ProjectAccountsField environment={null} value={value} onChange={onChange} />
    </RegistryProvider>,
  )

test("offers each agent that has accounts, inheriting the Settings account until one is picked", async () => {
  const onChange = vi.fn()
  await renderField({}, onChange)
  const claude = page.getByRole("combobox", { name: "Claude Code account" })
  await expect.element(claude).toHaveTextContent("Same as Settings (Personal)")
  expect(page.getByRole("combobox", { name: "Codex account" }).query()).toBeNull()

  await claude.click()
  await page.getByRole("option", { name: "Work" }).click()
  expect(onChange).toHaveBeenLastCalledWith({ claude: "work" })
})

test("shows a removed account as the Settings account", async () => {
  await renderField({ claude: "gone" })
  await expect
    .element(page.getByRole("combobox", { name: "Claude Code account" }))
    .toHaveTextContent("Same as Settings (Personal)")
})

test("clears a picked account back to the Settings account", async () => {
  const onChange = vi.fn()
  await renderField({ claude: "work" }, onChange)
  const picked = page.getByRole("combobox", { name: "Claude Code account" })
  await expect.element(picked).toHaveTextContent("Work")
  await picked.click()
  await page.getByRole("option", { name: "Same as Settings (Personal)" }).click()
  expect(onChange).toHaveBeenLastCalledWith({ claude: null })
})
